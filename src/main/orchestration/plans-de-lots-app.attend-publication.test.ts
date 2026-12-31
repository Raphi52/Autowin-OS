import { describe, expect, it, vi } from 'vitest'
import { SUITE_NOUVEL_ESSAI } from '../../shared/echec-publication'
import { activiteDeLEnvoi } from '../../shared/plan-de-lots-preuves'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * LE LOT BLOQUÉ PAR LE TRAVAIL NON COMMITÉ D'UN AUTRE FIL (2026-11-06).
 *
 * Mesuré sur les trois plans du 06/11 : 27 des 58 essais des fils de lots ont fini VÉRIFIÉS mais
 * refusés à l'intégration, parce que leurs fichiers portaient le travail non commité d'un autre fil
 * dans le dossier partagé. Le plan les notait « échec », le chef les relançait, chaque relance
 * refaisait tout le travail et retombait sur le même mur (lot 2 du coffre : 12 essais, 9 refusés),
 * et l'utilisateur intervenait pour faire commiter le fil qui bloquait. Ici : le lot ATTEND sa
 * publication, l'app demande le commit au fil qui tient les fichiers, et le lot est noté fait
 * quand le travail gardé de côté finit publié (republication automatique).
 */

// La forme exacte du motif d’un vrai refus (lot 2 du coffre, 06/11).
const ECHEC_BASE =
  'refusé par le contrôle final : intégration locale non terminée ; blocage d’intégration: base-dirty — cause: des fichiers non committés de la base bloquent la publication — fichiers en cause: src/main/providers/claude.ts, src/main/commands/types.ts'

const plan2 = {
  titre: 'Coffre',
  parallele: 1,
  lots: [
    {
      titre: 'Injection',
      demande: '/build injecte les clés',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: ['src/main/providers/claude.ts']
    },
    {
      titre: 'Revue',
      demande: '/build relis le coffre',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: [],
      apres: [1]
    }
  ]
}

function banc(options: { proprietaires?: string[]; ordreRefuse?: boolean } = {}) {
  const lancements: Array<{ fil: string; prompt: string }> = []
  const ordres: Array<{ de: string; a: string; texte: string }> = []
  const ecrits: Array<{ de: string; a: string; texte: string }> = []
  const demandesProprietaires: Array<{ chef: string; fichiers: readonly string[] }> = []
  const fils = new Set(['conv-1', 'conv-1650'])
  let prochain = 100
  let horloge = 1_000
  let stocke = ''
  const deps: DepsPlans = {
    creerFil: () => {
      const fil = `conv-${prochain++}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil, prompt) => {
      lancements.push({ fil, prompt })
      return { ok: true, turnId: `tour-${lancements.length}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.has(fil),
    ecrire: (de, a, texte) => {
      ecrits.push({ de, a, texte })
    },
    proprietaires: (chef, fichiers) => {
      demandesProprietaires.push({ chef, fichiers })
      return options.proprietaires ?? []
    },
    ordonner: async (de, a, texte) => {
      if (options.ordreRefuse) throw new Error('plafond horaire des messages atteint')
      ordres.push({ de, a, texte })
    },
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => ++horloge,
    nouvelId: () => 'p1'
  }
  const coord = new CoordinateurDesPlans(deps)
  const lot = (rang: number) => coord.plans()[0]?.lots.find((l) => l.rang === rang)
  return {
    coord,
    lancements,
    ordres,
    ecrits,
    demandesProprietaires,
    lot,
    relire: () => stocke,
    deps
  }
}

async function lotBloqueParLaBase(b: ReturnType<typeof banc>): Promise<void> {
  await b.coord.outil('conv-1', { plan: plan2 })
  expect(b.lot(1)?.fil).toBe('conv-100')
  await b.coord.surFinDeTour('conv-100', {
    ok: true,
    tour: 'tour-1',
    texte: 'Échec du workflow : refusé par le contrôle final.',
    echecOrchestration: ECHEC_BASE
  })
}

describe('lot vérifié mais bloqué par le travail non commité d’un autre fil', () => {
  it('le lot attend sa publication, n’est pas en échec, et le plan reste en cours malgré le plafond', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    expect(b.lot(1)?.etat).toBe('attend-publication')
    expect(b.lot(1)?.raison).toMatch(/src\/main\/providers\/claude\.ts/)
    expect(b.lot(1)?.raison).toMatch(/conv-1650/)
    const plan = b.coord.plans()[0]
    // Ni « bloqué » ni arrêté : le plan attend la publication du lot 1.
    expect(plan.statut).toBe('en-cours')
    expect(plan.raison).toMatch(/publication/)
    // Le lot 2 dépend du lot 1 : il ne part pas sur une base qui n'a pas encore son travail.
    expect(b.lancements.map((l) => l.fil)).not.toContain('conv-101')
  })

  it('l’app demande le commit au fil qui tient les fichiers, au nom du lot, avec les fichiers nommés', async () => {
    const b = banc({ proprietaires: ['conv-1650', 'conv-100', 'conv-1650'] })
    await lotBloqueParLaBase(b)
    expect(b.demandesProprietaires).toEqual([
      { chef: 'conv-1', fichiers: ['src/main/providers/claude.ts', 'src/main/commands/types.ts'] }
    ])
    // Une seule demande, jamais au fil du lot lui-même.
    expect(b.ordres).toHaveLength(1)
    expect(b.ordres[0].de).toBe('conv-100')
    expect(b.ordres[0].a).toBe('conv-1650')
    expect(b.ordres[0].texte).toMatch(/src\/main\/providers\/claude\.ts/)
    expect(b.ordres[0].texte).toMatch(/src\/main\/commands\/types\.ts/)
    expect(b.ordres[0].texte).toMatch(/commite/i)
    expect(b.ordres[0].texte).toMatch(/sans pousser/)
  })

  it('le réveil du chef dit d’attendre : ni relance, ni report à la main', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    const reveil = b.lancements.find((l) => l.fil === 'conv-1')?.prompt ?? ''
    expect(reveil).toMatch(/attend sa publication/)
    expect(reveil).toMatch(/ne le relance pas/)
    expect(reveil).toMatch(/à la main/)
  })

  it('le chef ne peut pas relancer un lot qui attend sa publication : il referait le travail', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    await expect(b.coord.outil('conv-1', { action: 'relancer', lot: 1 })).rejects.toThrow(
      /attend sa publication/
    )
    expect(b.lot(1)?.etat).toBe('attend-publication')
  })

  it('le travail publié avec contrôles réussis libère son dépendant sans nouveau réveil', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    // Le run bloqué du lot, vu dans l'activité : il est retenu comme celui qui publiera le lot.
    b.coord.surActiviteDesRuns([
      { agentId: 'run-a', conversationId: 'conv-100', publication: 'blocked', verdict: 'green' },
      // Le travail publié d'un AUTRE fil ne touche pas le lot.
      { agentId: 'run-x', conversationId: 'conv-1650', publication: 'published', verdict: 'green' }
    ])
    expect(b.lot(1)?.etat).toBe('attend-publication')
    b.coord.surActiviteDesRuns([
      { agentId: 'run-a', conversationId: 'conv-100', publication: 'published', verdict: 'green' }
    ])
    await new Promise((r) => setTimeout(r, 0))
    expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(1)
    expect(
      b.ecrits.some((e) => e.a === 'conv-1' && /Lot 1\/2 « Injection » : fait/.test(e.texte))
    ).toBe(true)
    expect(b.lot(1)?.etat).toBe('fait')
    expect(b.lot(2)?.fil).toBe('conv-101')
    expect(b.lancements.map((l) => l.fil)).toContain('conv-101')
  })

  it('un ancien run du même fil déjà publié avant le blocage ne fait pas passer le lot', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    b.coord.surActiviteDesRuns([
      {
        agentId: 'run-ancien',
        conversationId: 'conv-100',
        publication: 'complete',
        verdict: 'green'
      },
      { agentId: 'run-a', conversationId: 'conv-100', publication: 'blocked', verdict: 'green' }
    ])
    b.coord.surActiviteDesRuns([
      {
        agentId: 'run-ancien',
        conversationId: 'conv-100',
        publication: 'complete',
        verdict: 'green'
      },
      { agentId: 'run-a', conversationId: 'conv-100', publication: 'blocked', verdict: 'green' }
    ])
    expect(b.lot(1)?.etat).toBe('attend-publication')
  })

  describe('le travail publié AVANT la fin du tour', () => {
    const duTour = { conversationId: 'conv-100', turnId: 'tour-1', verdict: 'green' }

    it('libère le lot à la fin du tour, sans attendre un événement déjà passé', async () => {
      const b = banc({ proprietaires: ['conv-1650'] })
      b.deps.activiteDesRuns = () => [
        { ...duTour, agentId: 'run-a', startedAtMs: 10, publication: 'complete' }
      ]
      await lotBloqueParLaBase(b)
      await vi.waitFor(() => expect(b.lancements.map((l) => l.fil)).toContain('conv-101'))
      expect(b.lot(1)?.etat).toBe('fait')
      // Rien à commiter ni à arbitrer : personne n'est dérangé.
      expect(b.ordres).toEqual([])
      expect(b.lancements.map((l) => l.fil)).not.toContain('conv-1')
      expect(b.ecrits.filter((e) => /Lot 1\/2 « Injection »/.test(e.texte))).toHaveLength(1)
    })

    it('est aussi reconnu par l’activité suivante, quand la fin du tour n’a pas pu la lire', async () => {
      const b = banc()
      b.deps.activiteDesRuns = () => {
        throw new Error('activité illisible')
      }
      await lotBloqueParLaBase(b)
      expect(b.lot(1)?.etat).toBe('attend-publication')
      b.coord.surActiviteDesRuns([
        { ...duTour, agentId: 'run-a', startedAtMs: 10, publication: 'published' }
      ])
      expect(b.lot(1)?.etat).toBe('fait')
    })

    it.each([
      ['un autre tour du fil', [{ turnId: 'tour-0', publication: 'complete' }]],
      [
        'un premier essai publié, le dernier retenu',
        [{ publication: 'complete' }, { publication: 'blocked' }]
      ],
      [
        'un premier essai encore retenu, le dernier publié',
        [{ publication: 'blocked' }, { publication: 'complete' }]
      ],
      [
        'un dernier essai refusé par ses contrôles',
        [{ publication: 'complete' }, { publication: 'blocked', verdict: 'red' }]
      ]
    ])('%s ne libère pas le lot', async (_cas, runs) => {
      const b = banc()
      b.deps.activiteDesRuns = () =>
        runs.map((r, i) => ({ ...duTour, agentId: `run-${i}`, startedAtMs: i, ...r }))
      await lotBloqueParLaBase(b)
      expect(b.lot(1)?.etat).toBe('attend-publication')
      expect(b.lot(2)?.etat).toBe('a-faire')
    })
  })

  /*
   * LIVRÉ PAR UN AUTRE CHEMIN, SUR ORDRE DU CHEF (kaizen, conv-621, 2026-12-31). Le fichier bloquant ne
   * se libérait pas : le chef a fait livrer le lot sans lui. Entré dans main à 17 h 47, ce travail venait
   * d'un tour que le plan ne connaissait pas : dix lots l'attendaient encore à 18 h 38.
   */
  describe('le travail livré dans le tour ordonné par le chef', () => {
    const livre = (champs: object = {}): never =>
      ({
        agentId: 'run-b',
        conversationId: 'conv-100',
        turnId: 'tour-ordre',
        startedAtMs: 20,
        publication: 'published',
        verdict: 'green',
        ...champs
      }) as never
    const ancien = {
      agentId: 'run-a',
      conversationId: 'conv-100',
      turnId: 'tour-1',
      publication: 'blocked',
      verdict: 'green'
    }
    async function lotLivreSurOrdre(de: string): Promise<ReturnType<typeof banc>> {
      const b = banc()
      await lotBloqueParLaBase(b)
      b.coord.surActiviteDesRuns([ancien])
      await b.coord.lancerParOrdre(de, 'conv-100', 'Livre sans ce fichier.', async () => ({
        ok: true,
        turnId: 'tour-ordre'
      }))
      expect(b.lot(1)?.etat).toBe('attend-publication')
      return b
    }

    it('fait passer le lot et libère la suite, même si l’ancienne livraison reste bloquée', async () => {
      const b = await lotLivreSurOrdre('conv-1')
      b.coord.surActiviteDesRuns([ancien, livre()])
      await vi.waitFor(() => expect(b.lancements.map((l) => l.fil)).toContain('conv-101'))
      expect(b.lot(1)?.etat).toBe('fait')
    })

    it.each([
      ['l’ordre d’un fil qui n’est pas le chef', 'conv-1650', {}],
      ['un tour que le chef n’a pas ordonné', 'conv-1', { turnId: 'tour-libre' }],
      ['un travail pas encore entré', 'conv-1', { publication: 'integrating' }]
    ])('%s ne fait pas passer le lot', async (_cas, de, champs) => {
      const b = await lotLivreSurOrdre(de)
      b.coord.surActiviteDesRuns([ancien, livre(champs)])
      expect(b.lot(1)?.etat).toBe('attend-publication')
      expect(b.lot(2)?.etat).toBe('a-faire')
    })
  })

  it('l’attente survit à un redémarrage : le run retenu est relu du disque et le plan reste en cours', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await lotBloqueParLaBase(b)
    b.coord.surActiviteDesRuns([
      { agentId: 'run-a', conversationId: 'conv-100', publication: 'blocked', verdict: 'green' }
    ])
    const relu = new CoordinateurDesPlans({
      ...b.deps,
      stockage: { lire: () => b.relire(), ecrire: () => undefined }
    })
    expect(relu.plans()[0].statut).toBe('en-cours')
    expect(relu.plans()[0].lots[0].etat).toBe('attend-publication')
    relu.surActiviteDesRuns([
      {
        agentId: 'run-a',
        conversationId: 'conv-100',
        publication: 'cleanup-pending',
        verdict: 'green'
      }
    ])
    expect(relu.plans()[0].lots[0].etat).toBe('fait')
    expect(relu.plans()[0].lots[1].etat).toBe('en-cours')
  })

  it('la publication tardive du dernier lot déclenche un seul jugement', async () => {
    const b = banc()
    const juger = vi.fn(async () => ({ ok: true, detail: 'Ensemble vérifié.' }))
    b.deps.jugerPlan = juger
    await b.coord.outil('conv-1', { plan: plan2 })
    await b.coord.surFinDeTour('conv-100', { ok: true, orchestrationReussie: true })
    await b.coord.surFinDeTour('conv-101', { ok: true, echecOrchestration: ECHEC_BASE })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    const run = { agentId: 'dernier', conversationId: 'conv-101', verdict: 'green' }
    b.coord.surActiviteDesRuns([{ ...run, publication: 'blocked' }])
    expect(juger).not.toHaveBeenCalled()
    for (const publication of ['published', 'complete'])
      b.coord.surActiviteDesRuns([{ ...run, publication }])
    await vi.waitFor(() => expect(b.coord.plans()[0].statut).toBe('termine'))
    expect(juger).toHaveBeenCalledTimes(1)
    expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(1)
  })

  it('une publication sans preuve garde le contrôle du chef', async () => {
    const b = banc()
    await lotBloqueParLaBase(b)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    const run = { agentId: 'inconnu', conversationId: 'conv-100' }
    for (const publication of ['blocked', 'published'])
      b.coord.surActiviteDesRuns([{ ...run, publication }])
    expect(b.lot(1)?.etat).toBe('a-recevoir')
    expect(b.lot(2)?.etat).toBe('a-faire')
    await vi.waitFor(() => expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(2))
  })

  it('aucun fil connu ne tient les fichiers : aucune demande, et le chef est chargé de les trier', async () => {
    const b = banc({ proprietaires: [] })
    await lotBloqueParLaBase(b)
    expect(b.ordres).toEqual([])
    expect(b.lot(1)?.etat).toBe('attend-publication')
    expect(b.lot(1)?.raison).toMatch(/aucun fil connu.*au chef de les trier/i)
    // La consigne « dis-le à l'utilisateur » a fait reposer la même question pendant des heures.
    const reveil = b.lancements.filter((l) => l.fil === 'conv-1').at(-1)?.prompt ?? ''
    expect(reveil).toMatch(/c’est à toi de les trier dès ce tour/)
    expect(reveil).toMatch(/question UNE fois/)
    expect(reveil).not.toMatch(/ne tient les fichiers, dis-le à l’utilisateur/)
  })

  it('une demande de commit refusée ne casse pas la note du lot', async () => {
    const b = banc({ proprietaires: ['conv-1650'], ordreRefuse: true })
    await lotBloqueParLaBase(b)
    expect(b.lot(1)?.etat).toBe('attend-publication')
    expect(b.lancements.some((l) => l.fil === 'conv-1')).toBe(true)
  })

  it('une opération git en cours dans la base : le lot attend, personne n’est prié de commiter, et l’entrée le libère', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await b.coord.outil('conv-1', { plan: plan2 })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-1',
      texte: 'Échec du workflow : refusé par le contrôle final.',
      // Le motif réel du 26/12/2026 : l'app a fait entrer ce travail seule, 24 min plus tard.
      echecOrchestration:
        "refusé par le contrôle final : intégration locale non terminée ; blocage d’intégration: base-in-progress — cause: fatal: in 'prepared' phase, update aborted by the reference-transaction hook — fichiers en cause: src/main/providers/claude.ts"
    })
    expect(b.lot(1)?.etat).toBe('attend-publication')
    expect(b.lot(1)?.raison).toMatch(/réessaie/)
    expect(b.lot(1)?.raison).not.toMatch(/commit/)
    expect(b.demandesProprietaires).toEqual([])
    expect(b.ordres).toEqual([])
    expect(b.lancements.map((l) => l.fil)).not.toContain('conv-101')

    const run = { agentId: 'run-x', conversationId: 'conv-100', verdict: 'green' }
    b.coord.surActiviteDesRuns([{ ...run, publication: 'blocked' }])
    b.coord.surActiviteDesRuns([{ ...run, publication: 'published' }])
    expect(b.lot(1)?.etat).toBe('fait')
    await vi.waitFor(() => expect(b.lancements.map((l) => l.fil)).toContain('conv-101'))
  })

  it('un contrôle qui n’a pas pu finir (suite coupée par le temps) : le lot attend la reprise de l’app', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await b.coord.outil('conv-1', { plan: plan2 })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-1',
      echecOrchestration:
        'refusé par le contrôle final : intégration locale non terminée ; blocage d’intégration: controle-indisponible — cause: tests coupés par le temps, aucun test en échec'
    })
    expect(b.lot(1)?.etat).toBe('attend-publication')
    expect(b.lot(1)?.raison).toMatch(/contrôle.*n’a pas pu finir/)
    expect(b.ordres).toEqual([])
  })

  describe('tests coupés par le temps à l’entrée', () => {
    const detail = 'Tests non vérifiés : tests coupés par le temps, aucun test en échec (vitest)'
    const run = { agentId: 'run-x', conversationId: 'conv-100', turnId: 'tour-1', verdict: 'green' }
    const bloque = { ...run, publication: 'blocked', detail }
    const lotCoupe = async () => {
      const b = banc({ proprietaires: ['conv-1650'] })
      await b.coord.outil('conv-1', { plan: plan2 })
      b.coord.surActiviteDesRuns([bloque])
      await b.coord.surFinDeTour('conv-100', {
        ok: true,
        tour: 'tour-1',
        texte: 'Échec du workflow : refusé par le contrôle final.',
        echecOrchestration: `refusé par le contrôle final : intégration locale non terminée ; blocage d’intégration: controle-indisponible — cause: ${detail} — fichiers en cause: src/main/providers/claude.ts`
      })
      return b
    }

    it('le lot attend la reprise, sans demande de commit, puis finit « fait » quand elle passe', async () => {
      const b = await lotCoupe()
      expect(b.lot(1)).toMatchObject({
        etat: 'attend-publication',
        raison: expect.stringMatching(/contrôle.*réessaie/s)
      })
      expect(b.ordres).toEqual([])
      expect(b.demandesProprietaires).toEqual([])
      b.coord.surActiviteDesRuns([bloque])
      b.coord.surActiviteDesRuns([{ ...run, publication: 'pending' }])
      expect(b.lot(1)?.etat).toBe('attend-publication')
      b.coord.surActiviteDesRuns([{ ...run, publication: 'published' }])
      expect(b.lot(1)?.etat).toBe('fait')
      await vi.waitFor(() => expect(b.lancements.map((l) => l.fil)).toContain('conv-101'))
    })

    it('reprises épuisées : le lot échoue avec la cause, le chef est réveillé, la suite ne part pas', async () => {
      const b = await lotCoupe()
      b.coord.surActiviteDesRuns([bloque])
      // Le chef a fini son premier réveil, celui qui lui disait que le lot attend.
      await b.coord.surFinDeTour('conv-1', { ok: true, tour: 'reveil', texte: 'vu' })
      b.lancements.length = 0
      b.coord.surActiviteDesRuns([{ ...bloque, plusDeReprise: true }])
      expect(b.lot(1)).toMatchObject({
        etat: 'echec',
        raison: expect.stringContaining('tests coupés par le temps, aucun test en échec')
      })
      await vi.waitFor(() => expect(b.lancements.map((l) => l.fil)).toContain('conv-1'))
      expect(b.lancements.map((l) => l.fil)).not.toContain('conv-101')
    })

    it('envoi direct du fil : un run entré ne vaut pas l’envoi, seule son issue conclut', async () => {
      const envoi = (publication: string, verdict?: string) => ({
        agentId: activiteDeLEnvoi('conv-100'),
        conversationId: 'conv-100',
        publication,
        verdict
      })
      const lotEnvoye = async () => {
        const b = banc()
        await b.coord.outil('conv-1', { plan: plan2 })
        await b.coord.surFinDeTour('conv-100', {
          ok: true,
          tour: 'tour-1',
          echecOrchestration: detail + SUITE_NOUVEL_ESSAI
        })
        expect(b.lot(1)?.etat).toBe('attend-publication')
        b.coord.surActiviteDesRuns([{ ...run, publication: 'published' }])
        expect(b.lot(1)?.etat).toBe('attend-publication')
        return b
      }
      const reussi = await lotEnvoye()
      reussi.coord.surActiviteDesRuns([envoi('published', 'green')])
      expect(reussi.lot(1)?.etat).toBe('fait')

      const rate = await lotEnvoye()
      rate.coord.surActiviteDesRuns([{ ...envoi('blocked'), plusDeReprise: true, detail }])
      expect(rate.lot(1)).toMatchObject({
        etat: 'echec',
        raison: expect.stringContaining('aucun test en échec')
      })

      // Un nouveau tour dans le fil annule la reprise : c'est lui qui conclut.
      const remplace = await lotEnvoye()
      await remplace.coord.surFinDeTour('conv-100', {
        ok: true,
        tour: 'tour-2',
        orchestrationReussie: true
      })
      expect(remplace.lot(1)?.etat).toBe('fait')

      // La reprise ne survit pas à l'app : le lot ne l'attend pas pour toujours.
      const redemarre = new CoordinateurDesPlans((await lotEnvoye()).deps)
      expect(redemarre.plans()[0].lots[0]).toMatchObject({
        etat: 'echec',
        raison: expect.stringContaining('redémarré')
      })
    })

    it('un vieux run arrêté du même fil ne condamne pas celui que l’app reprend encore', async () => {
      const b = await lotCoupe()
      const vieux = { ...bloque, agentId: 'vieux', turnId: 'tour-0', plusDeReprise: true }
      b.coord.surActiviteDesRuns([vieux, bloque])
      expect(b.lot(1)?.etat).toBe('attend-publication')
    })
  })

  it('un conflit de contenu (merge-failed) repart dans son fil, sans rien demander aux autres', async () => {
    const b = banc({ proprietaires: ['conv-1650'] })
    await b.coord.outil('conv-1', { plan: plan2 })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-1',
      echecOrchestration:
        'refusé par le contrôle final : blocage d’intégration: merge-failed — cause: la fusion dans la base a été refusée — fichiers en cause: src/main/providers/claude.ts'
    })
    expect(b.lot(1)).toMatchObject({ etat: 'en-cours', reparation: { essai: 1 } })
    expect(b.ordres).toEqual([])
  })
})
