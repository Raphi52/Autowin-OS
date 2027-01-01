import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { IssueDuTour, PlanDeLots } from '../../shared/plan-de-lots'
import {
  LOT_SANS_AGENT_MS,
  RAPPEL_AU_CHEF_MS,
  RAPPELS_AU_CHEF_MAX,
  REPIT_AVANT_RELANCE_MS,
  REPRISE_EN_FILE_MAX_MS,
  VEILLE_ANCIENNETE_MAX_MS
} from '../../shared/plan-de-lots-veille'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * UN PLAN NE S'ENDORT PAS. Cas vécus du 18 au 30/12/2026 : à chaque redémarrage, ou à la première panne
 * passagère, l'utilisateur relançait ses lots à la main. Ici, plus aucun événement n'arrive après la
 * panne : seule la passe périodique peut faire repartir le plan.
 */

const PLAN = {
  titre: 'Traduction',
  parallele: 1,
  lots: [1, 2].map((n) => ({
    titre: `Écrans ${n}`,
    demande: `/build traduis le groupe ${n}`,
    critere: 'le résultat se constate et ses tests passent',
    fichiers: [`src/groupe-${n}.tsx`]
  }))
}

function banc(extra: Partial<DepsPlans> = {}) {
  const lancements: { fil: string; prompt: string }[] = []
  const actifs = new Set<string>()
  const etat = { horloge: 1_000_000, stocke: '', refuse: false, comptes: 0, ferme: false }
  let prochain = 100
  const deps: DepsPlans = {
    creerFil: () => `conv-${prochain++}`,
    lancer: async (fil, prompt) => {
      if (etat.refuse) return { ok: false, error: 'occupé' }
      lancements.push({ fil, prompt })
      actifs.add(fil)
      return { ok: true, turnId: `tour-${lancements.length}` }
    },
    tourActif: (fil) => actifs.has(fil),
    existe: () => true,
    ecrire: () => undefined,
    comptesLibres: async () => etat.comptes,
    appSeFerme: () => etat.ferme,
    stockage: { lire: () => etat.stocke, ecrire: (c) => void (etat.stocke = c) },
    maintenant: () => etat.horloge,
    nouvelId: () => 'p1',
    journaliser: () => undefined,
    ...extra
  }
  let coord = new CoordinateurDesPlans(deps)
  const b = {
    etat,
    actifs,
    lancements,
    get coord() {
      return coord
    },
    get plan(): PlanDeLots {
      return coord.plans()[0]
    },
    lot: (rang: number) => coord.plans()[0].lots[rang - 1],
    fils: () => lancements.map((l) => l.fil),
    async fin(fil: string, issue: IssueDuTour) {
      actifs.delete(fil)
      await coord.surFinDeTour(fil, issue)
    },
    async redemarrer(retouche?: (plan: PlanDeLots) => void) {
      const lu = JSON.parse(etat.stocke) as { plans: PlanDeLots[] }
      if (retouche) lu.plans.forEach(retouche)
      etat.stocke = JSON.stringify(lu)
      etat.ferme = false
      lancements.length = 0
      actifs.clear()
      coord = new CoordinateurDesPlans(deps)
      await coord.lancerApresDemarrage()
      await coord.reprendreApresRedemarrage()
    },
    async passe(ms: number) {
      etat.horloge += ms
      await coord.veiller()
    }
  }
  return b
}

async function lance(extra?: Partial<DepsPlans>): Promise<ReturnType<typeof banc>> {
  const b = banc(extra)
  await b.coord.outil('conv-1', { plan: PLAN })
  await b.coord.reprendreApresRedemarrage()
  expect(b.fils()).toEqual(['conv-100'])
  return b
}

describe('une panne passagère ne bloque plus un lot', () => {
  it('git trop lent après un redémarrage (plan-502d009e, lot 3) : le lot repart avec la cause', async () => {
    const b = await lance()
    await b.fin('conv-100', { ok: true, echecOrchestration: 'spawnSync git ETIMEDOUT' })
    expect(b.fils()).toEqual(['conv-100', 'conv-100'])
    expect(b.lancements[1].prompt).toContain('spawnSync git ETIMEDOUT')
    expect(b.lancements[1].prompt).not.toContain('rejoue ces tests')
  })

  it('un lancement refusé attend le répit, puis repart', async () => {
    const b = banc()
    b.etat.refuse = true
    await b.coord.outil('conv-1', {
      plan: { ...PLAN, lots: PLAN.lots.slice(0, 1).concat(PLAN.lots[1]) }
    })
    await b.coord.reprendreApresRedemarrage()
    b.etat.refuse = false
    b.lancements.length = 0
    await b.passe(REPIT_AVANT_RELANCE_MS - 1)
    expect(b.fils()).not.toContain('conv-100')
    await b.passe(1)
    expect(b.fils()).toContain('conv-100')
  })
})

describe('un redémarrage ne laisse aucun plan à l’arrêt', () => {
  it('un tour coupé par la fermeture ne compte pas comme un échec', async () => {
    const b = await lance()
    b.etat.ferme = true
    await b.fin('conv-100', { ok: true, annule: true })
    expect(b.lot(1).etat).toBe('en-cours')
    await b.redemarrer()
    expect(b.fils()).toEqual(['conv-100'])
  })

  it('l’envoi qui attendait un nouvel essai repart avec le lot', async () => {
    const b = await lance()
    await b.redemarrer((plan) => {
      plan.lots[0].etat = 'attend-publication'
      plan.lots[0].fin = b.etat.horloge
      plan.lots[0].raison =
        'travail fini, pas encore publié : le contrôle d’envoi n’a pas pu juger. L’app le réessaie une fois, dans l’heure.'
    })
    await b.fin('conv-101', { ok: true, orchestrationReussie: true })
    await b.passe(REPIT_AVANT_RELANCE_MS)
    expect(b.fils()).toContain('conv-100')
    expect(b.lot(1).etat).toBe('en-cours')
  })

  it('un lot rendu avant l’arrêt réveille le chef dès le démarrage', async () => {
    const b = await lance()
    b.actifs.add('conv-1')
    await b.fin('conv-100', { ok: true, texte: 'fini' })
    expect(b.lot(1).etat).toBe('a-recevoir')
    await b.redemarrer()
    expect(b.fils()).toContain('conv-1')
  })

  it('une reprise qui dort dans la file est remplacée, et ne partira pas en double', async () => {
    const b = await lance()
    const tour = b.lot(1).tour
    b.actifs.clear()
    await b.redemarrer((plan) => {
      plan.lots[0].repriseEnFile = { depuis: b.etat.horloge, tour }
    })
    b.coord.repriseEnFile('conv-100', tour)
    b.lancements.length = 0
    b.actifs.clear()
    b.coord.plans()[0].lots[0].repriseEnFile = { depuis: b.etat.horloge, tour }
    await b.passe(REPRISE_EN_FILE_MAX_MS - 1)
    expect(b.fils()).toEqual([])
    await b.passe(1)
    expect(b.fils()).toEqual(['conv-100'])
    expect(b.coord.repriseAbandonnee('conv-100', tour)).toBe(true)
  })
})

describe('la veille relance ce que plus aucun événement ne relancerait', () => {
  it('un lot « en cours » sans agent repart ; un agent repris, lui, garde sa place', async () => {
    const repris = new Set<string>()
    const b = await lance({ travailRepris: (fil) => repris.has(fil) })
    b.actifs.clear()
    repris.add('conv-100')
    await b.passe(0)
    await b.passe(LOT_SANS_AGENT_MS)
    expect(b.fils()).toHaveLength(1)
    repris.clear()
    await b.passe(0)
    await b.passe(LOT_SANS_AGENT_MS - 1)
    expect(b.fils()).toHaveLength(1)
    await b.passe(1)
    expect(b.fils()).toEqual(['conv-100', 'conv-100'])
  })

  it('le plan coupé par la limite d’usage repart dès qu’un compte répond', async () => {
    const b = await lance()
    await b.fin('conv-100', { ok: false, erreur: "You've hit your session limit · resets 2am" })
    expect(b.plan.statut).toBe('suspendu-quota')
    b.lancements.length = 0
    await b.passe(1)
    expect(b.fils()).toEqual([])
    b.etat.comptes = 1
    await b.passe(1)
    expect(b.fils()).toEqual(['conv-100'])
    expect(b.plan.statut).toBe('en-cours')
  })

  it('un lot que le chef oublie lui est rappelé, un nombre borné de fois', async () => {
    const b = await lance()
    await b.fin('conv-100', { ok: true, texte: 'fini' })
    const reveils = (): number => b.fils().filter((f) => f === 'conv-1').length
    for (let i = 0; i < 4; i++) await b.fin('conv-1', { ok: true })
    const avant = reveils()
    for (let i = 0; i < RAPPELS_AU_CHEF_MAX + 3; i++) {
      await b.passe(RAPPEL_AU_CHEF_MS)
      await b.fin('conv-1', { ok: true })
    }
    expect(reveils() - avant).toBe(RAPPELS_AU_CHEF_MAX)
  })
})

describe('contrôle négatif : ce que l’utilisateur a arrêté le reste', () => {
  it('lot arrêté, chef arrêté, plan arrêté, échec trop ancien : rien ne part', async () => {
    const stop = { ok: true, echecOrchestration: "arret demande par l'utilisateur (Stop du chat)" }
    const lot = await lance()
    await lot.fin('conv-100', stop)
    await lot.fin('conv-101', stop)
    lot.actifs.clear()
    lot.lancements.length = 0
    for (let i = 0; i < 5; i++) await lot.passe(RAPPEL_AU_CHEF_MS)
    expect(lot.fils().filter((f) => f !== 'conv-1')).toEqual([])

    const chef = await lance()
    await chef.fin('conv-100', { ok: true, texte: 'fini' })
    await chef.fin('conv-1', { ok: true, annule: true })
    await chef.fin('conv-1', { ok: true, annule: true })
    chef.lancements.length = 0
    for (let i = 0; i < 5; i++) await chef.passe(RAPPEL_AU_CHEF_MS)
    expect(chef.fils()).not.toContain('conv-1')

    const plan = await lance()
    plan.coord.arreter('conv-1', plan.plan.id)
    plan.actifs.clear()
    for (let i = 0; i < 5; i++) await plan.passe(LOT_SANS_AGENT_MS)
    await plan.redemarrer()
    expect(plan.fils()).toEqual([])

    const vieux = await lance()
    await vieux.redemarrer((p) => {
      p.statut = 'bloque'
      for (const l of p.lots)
        Object.assign(l, {
          etat: 'echec',
          raison: 'panne',
          fin: vieux.etat.horloge - VEILLE_ANCIENNETE_MAX_MS
        })
    })
    for (let i = 0; i < 5; i++) await vieux.passe(RAPPEL_AU_CHEF_MS)
    expect(vieux.fils()).toEqual([])
  })

  it('rien avant que les agents survivants soient reconnus', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: PLAN })
    b.actifs.clear()
    await b.passe(LOT_SANS_AGENT_MS)
    await b.passe(LOT_SANS_AGENT_MS)
    expect(b.fils()).toHaveLength(1)
  })
})

it('la passe est branchée dans l’app', () => {
  const code = readFileSync('src/main/ipc/chat-plans-et-taches.ts', 'utf8')
  expect(code).toMatch(/setInterval\([\s\S]{0,200}coordinateurDesPlans\s*\.veiller\(\)/)
  expect(code).toContain('travailRepris: (fil) => bus.travailReprisSurLeFil(fil)')
})
