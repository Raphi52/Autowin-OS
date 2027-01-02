import { describe, expect, it } from 'vitest'
import { travailGardeDuFil } from '../../shared/plan-de-lots-travail-garde'
import type { IssueDuTour } from '../../shared/plan-de-lots-contrats'
import type { WorktreeAgentActivity } from '../../shared/worktree-activity-model'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/** Le vrai coordinateur, un seul lot, et l'activité des runs qu'un premier essai a laissée. */
async function banc(travailGarde?: DepsPlans['travailGarde'], filOccupe = { vaut: false }) {
  const envois: { fil: string; prompt: string }[] = []
  const coord = new CoordinateurDesPlans({
    creerFil: () => 'conv-lot',
    lancer: async (fil, prompt) => {
      envois.push({ fil, prompt })
      return { ok: true, turnId: `tour-${envois.length}` }
    },
    tourActif: (fil) => fil === 'conv-lot' && filOccupe.vaut,
    existe: () => true,
    ecrire: () => undefined,
    // Sans lui, le plan du test d'avant serait relu sur le disque et jugé « déjà déposé ».
    stockage: { lire: () => '', ecrire: () => undefined },
    travailGarde
  })
  const lots = [
    {
      titre: 'Échanges',
      demande: '/build termine les échanges',
      critere: 'le banc des échanges rend le code 0'
    },
    {
      titre: 'Bilan',
      demande: '/build écris le bilan',
      critere: 'le fichier du bilan existe et se lit',
      apres: [1]
    }
  ]
  await coord.outil('conv-chef', { action: 'deposer', plan: { titre: 'Échanges', lots } })
  return { coord, envois }
}

/** Le refus réel du lot 5 de plan-502d009e (30/12/2026). */
const rouge = {
  ok: true,
  echecOrchestration:
    'refusé par le contrôle final : intégration locale non terminée ; blocage d’intégration: fusion-rouge — cause: La fusion avec la base actuelle est rouge, rien n’a été publié : tests rouges : web/src/composants/Vignette.test.tsx'
}

describe('un lot refusé sur des tests rouges se corrige seul', () => {
  const duLot = (envois: { fil: string }[]): number =>
    envois.filter((e) => e.fil === 'conv-lot').length

  it('repart dans son fil avec le test rouge, sans réveiller le chef', async () => {
    const { coord, envois } = await banc()
    await coord.surFinDeTour('conv-lot', rouge)
    expect(envois.map((e) => e.fil)).toEqual(['conv-lot', 'conv-lot'])
    expect(envois[0].prompt).not.toContain('CE QUI A RETENU TON TRAVAIL')
    expect(envois[1].prompt).toContain('/build termine les échanges')
    expect(envois[1].prompt).toContain('web/src/composants/Vignette.test.tsx')
    expect(coord.plans()[0].lots[0].etat).toBe('en-cours')
  })

  it('après deux corrections sans effet, le chef reprend la main ; sa relance garde le test rouge', async () => {
    const { coord, envois } = await banc()
    for (let i = 0; i < 3; i++) await coord.surFinDeTour('conv-lot', rouge)
    expect(duLot(envois)).toBe(3)
    expect(envois.at(-1)!.fil).toBe('conv-chef')
    expect(coord.plans()[0].lots[0].etat).toBe('echec')
    await coord.outil('conv-chef', { action: 'relancer', lot: 1 })
    expect(envois.at(-1)!.prompt).toContain('Vignette.test.tsx')
    await coord.surFinDeTour('conv-lot', rouge)
    expect(duLot(envois)).toBe(5)
  })

  it('contrôle négatif : un lot arrêté par l’utilisateur ou qui se dit bloqué va au chef ; un plan arrêté ne repart pas', async () => {
    for (const issue of [
      { ok: true, annule: true },
      { ok: true, echecOrchestration: "arret demande par l'utilisateur (Stop du chat)" },
      { ok: true, texte: '⛔ Bloqué : il manque l’accès au serveur' }
    ]) {
      const autre = await banc()
      await autre.coord.surFinDeTour('conv-lot', issue)
      expect(autre.envois.map((e) => e.fil)).toEqual(['conv-lot', 'conv-chef'])
    }
    const arrete = await banc()
    arrete.coord.arreter('conv-chef', arrete.coord.plans()[0].id)
    await arrete.coord.surFinDeTour('conv-lot', rouge)
    expect(duLot(arrete.envois)).toBe(1)
  })

  it('un lot réussi oublie ce qui l’avait retenu', async () => {
    const { coord } = await banc()
    await coord.surFinDeTour('conv-lot', rouge)
    await coord.surFinDeTour('conv-lot', { ok: true, orchestrationReussie: true })
    expect(coord.plans()[0].lots[0]).toMatchObject({ etat: 'fait', reparation: undefined })
  })
})

describe('le travail d’un lot, écrit sans run, refusé sur un contrôle rouge', () => {
  const refus = (noms: string[], detail = '1 test en échec'): IssueDuTour => ({
    ok: true,
    echecOrchestration: detail || 'tests-rouges',
    rougeALEntree: { controle: 'tests-rouges', noms, detail }
  })

  it('son fil reçoit le nom du test, sans sa demande entière, et le lot reste en cours', async () => {
    const { coord, envois } = await banc()
    await coord.surFinDeTour('conv-lot', refus(['src/vignette.test.ts']))
    expect(envois.map((e) => e.fil)).toEqual(['conv-lot', 'conv-lot'])
    expect(envois[1].prompt).toContain('(essai 1/2)')
    expect(envois[1].prompt).toContain('- src/vignette.test.ts')
    expect(envois[1].prompt).not.toContain('/build termine les échanges')
    expect(envois[1].prompt).not.toContain('Panne passagère')
    expect(coord.plans()[0].lots[0].etat).toBe('en-cours')
    await coord.surFinDeTour('conv-lot', { ok: true, orchestrationReussie: true })
    expect(coord.plans()[0].lots[0]).toMatchObject({ etat: 'fait', reparation: undefined })
  })

  it('deux rappels au plus, puis le chef', async () => {
    const { coord, envois } = await banc()
    for (let i = 0; i < 3; i++)
      await coord.surFinDeTour('conv-lot', refus(['src/vignette.test.ts']))
    expect(envois.map((e) => e.fil)).toEqual(['conv-lot', 'conv-lot', 'conv-lot', 'conv-chef'])
    expect(envois[2].prompt).toContain('(essai 2/2)')
    expect(coord.plans()[0].lots[0].etat).toBe('echec')
  })

  it('aucun nom rendu : le message le dit ; un détail énorme est coupé, les noms restent', async () => {
    const muet = await banc()
    await muet.coord.surFinDeTour('conv-lot', refus([], ''))
    expect(muet.envois[1].prompt).toContain('l’app n’en a nommé aucun')
    const bavard = await banc()
    await bavard.coord.surFinDeTour('conv-lot', refus(['src/vignette.test.ts'], 'x'.repeat(50_000)))
    expect(bavard.envois[1].prompt).toContain('- src/vignette.test.ts')
    expect(bavard.envois[1].prompt.length).toBeLessThan(10_000)
  })

  it('un tour tourne déjà dans son fil : aucun second tour, et sa fin conclut le lot', async () => {
    const occupe = { vaut: false }
    const { coord, envois } = await banc(undefined, occupe)
    occupe.vaut = true
    await coord.surFinDeTour('conv-lot', refus(['src/vignette.test.ts']))
    expect(envois).toHaveLength(1)
    expect(coord.plans()[0].lots[0].etat).toBe('en-cours')
    occupe.vaut = false
    await coord.surFinDeTour('conv-lot', { ok: true, tour: 'autre', orchestrationReussie: true })
    expect(coord.plans()[0].lots[0].etat).toBe('fait')
  })

  it('contrôle négatif : un refus qui n’est pas un rouge garde sa relance entière', async () => {
    const { coord, envois } = await banc()
    await coord.surFinDeTour('conv-lot', { ok: true, echecOrchestration: 'contrôle impossible' })
    expect(envois[1].prompt).toContain('/build termine les échanges')
  })
})

describe('relance d’un lot dont le premier essai n’est pas entré', () => {
  const activites: WorktreeAgentActivity[] = []
  const conflit: WorktreeAgentActivity = {
    agentId: 'run-a-1',
    agentName: 'Agent',
    state: 'conflict',
    files: [],
    startedAtMs: 1,
    conversationId: 'conv-lot',
    worktreePath: 'D:/copies/run-a-1',
    worktreeAvailable: true,
    publication: 'blocked',
    conflictFile: 'Serveur/ModuleEchanges.cs'
  }

  it('la demande relancée nomme la copie et le conflit ; la première n’en dit rien', async () => {
    activites.length = 0
    const { coord, envois } = await banc((fil) => travailGardeDuFil(activites, fil))
    expect(envois[0].prompt).not.toContain('NE REPARS PAS DE ZÉRO')
    activites.push(conflit)
    await coord.surFinDeTour('conv-lot', { ok: false, erreur: 'conflit' })
    const relance = envois.filter((e) => e.fil === 'conv-lot').at(-1)!.prompt
    expect(relance).toContain('/build termine les échanges')
    expect(relance).toContain('NE REPARS PAS DE ZÉRO')
    expect(relance).toContain('D:/copies/run-a-1')
    expect(relance).toContain('Serveur/ModuleEchanges.cs')
  })

  it('une adresse illisible ne retient pas le lancement', async () => {
    const { envois } = await banc(() => {
      throw new Error('activité illisible')
    })
    expect(envois).toHaveLength(1)
  })
})
