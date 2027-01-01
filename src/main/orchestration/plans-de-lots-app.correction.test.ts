import { describe, expect, it, vi } from 'vitest'
import type { IssueDuTour, PlanDeLots } from '../../shared/plan-de-lots'
import {
  CORRECTION_A_LIVRER_MS,
  CORRECTIONS_MAX,
  correctionDuJuge,
  ordreDeLivrer,
  RAPPEL_DE_LIVRAISON_MS
} from '../../shared/plan-de-lots-correction'
import { ciblesNommees } from '../gardes/root-execution-contract'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * APRÈS LE JUGE FINAL, ON CORRIGE (2026-12-26). Mesuré sur les 39 plans jugés du poste : 16 refus,
 * aucun corrigé puis rejugé. Le plan s'arrêtait sur « bloqué », l'avis du juge collé sous les lots.
 */

const preuve = { ok: true, orchestrationReussie: true }
const DEFAUT = 'Combat est montré par des épées (`src/ecrans/equipe.ts:353`) et par un bouclier.'
const refus = { ok: false, detail: `1. ${DEFAUT}`, objections: [DEFAUT] }
const accord = { ok: true, detail: 'Le juge a validé le plan réuni.' }
const lot = (rang: number) => ({
  titre: `Écran ${rang}`,
  demande: `Corrige l’écran ${rang}`,
  critere: 'Le parcours de cet écran passe ses tests.'
})

function banc(extra: Partial<DepsPlans> = {}) {
  let contenu = ''
  let prochain = 1
  const demandes: Record<string, string> = {}
  const reveils: string[] = []
  const annonces: [string, string][] = []
  const juger = vi.fn<NonNullable<DepsPlans['jugerPlan']>>(async () => accord)
  const deps: DepsPlans = {
    creerFil: () => `fil-${prochain++}`,
    tourActif: () => false,
    existe: () => true,
    ecrire: vi.fn(),
    annoncer: (fil, texte) => void annonces.push([fil, texte]),
    lancer: async (fil, texte) => {
      if (fil === 'chef') reveils.push(texte)
      else demandes[fil] = texte
      return { ok: true, turnId: `tour-${fil}` }
    },
    stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
    jugerPlan: juger,
    ...extra
  }
  const coord = new CoordinateurDesPlans(deps)
  const lancer = () => coord.outil('chef', { plan: { lots: [lot(1), lot(2)] } })
  const fin = (rang: number, issue: IssueDuTour = preuve) =>
    coord.surFinDeTour(`fil-${rang}`, issue)
  return {
    coord,
    deps,
    juger,
    reveils,
    annonces,
    demandes,
    lancer,
    fin,
    plan: (): PlanDeLots => coord.plans()[0],
    /** Les deux lots finissent : le juge rend son premier avis. */
    jusquAuJuge: async () => {
      await lancer()
      await fin(1)
      await fin(2)
    }
  }
}

/** Le plan tel qu'il reste sur disque quand l'app se ferme juste après un refus du juge. */
async function relireApresRefus(chefPrevenu?: true) {
  const b = banc()
  await b.lancer()
  const plan = {
    ...b.plan(),
    lots: b.plan().lots.map((l) => ({ ...l, etat: 'fait' })),
    statut: 'bloque',
    jugementFinal: { etat: 'refuse', detail: refus.detail, objections: [DEFAUT], chefPrevenu }
  }
  b.deps.stockage?.ecrire(JSON.stringify({ plans: [plan] }))
  const relu = new CoordinateurDesPlans(b.deps)
  await relu.lancerApresDemarrage()
  await relu.lancerApresDemarrage()
  return { b, relu }
}

describe('refus du juge final : la correction part toute seule', () => {
  it('lance un lot qui porte les défauts, sans réveiller le chef, puis fait rejuger', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()

    expect(b.plan().statut).toBe('en-cours')
    expect(b.plan().lots.map((l) => l.etat)).toEqual(['fait', 'fait', 'en-cours'])
    expect(b.demandes['fil-3']).toMatch(/^\/build /)
    expect(b.demandes['fil-3']).toContain(DEFAUT)
    expect(b.demandes['fil-3']).toContain('résiste à deux réglages mesurés')
    expect(b.reveils).toEqual([])

    await b.fin(3)
    expect(b.juger).toHaveBeenCalledTimes(2)
    // Le second juge sait ce que le premier avait refusé.
    expect(b.juger.mock.calls[1][0].refusPrecedents).toEqual([refus.detail])
    expect(b.plan().statut).toBe('termine')
    expect(b.reveils).toEqual([])
  })

  it('le dit dans le fil du chef : les défauts, puis l’accord', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    expect(b.annonces).toHaveLength(1)
    const [fil, texte] = b.annonces[0]
    expect(fil).toBe('chef')
    expect(texte).toContain('1 défaut à corriger')
    expect(texte).toContain(DEFAUT)
    expect(texte).toContain('lot 3')
    await b.fin(3)
    expect(b.annonces).toHaveLength(2)
    expect(b.annonces[1][1]).toMatch(/plus aucun défaut/)
  })

  it('un plan accepté du premier coup n’écrit rien dans le fil', async () => {
    const b = banc()
    await b.jusquAuJuge()
    expect(b.plan().statut).toBe('termine')
    expect(b.annonces).toEqual([])
  })

  it('part même pendant un tour du chef', async () => {
    const b = banc({ tourActif: (fil) => fil === 'chef' })
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    expect(b.plan().lots.map((l) => l.etat)).toEqual(['fait', 'fait', 'en-cours'])
  })

  // Le contrôle final d'un lot exige la modification de tout « chemin:ligne » de sa demande. Le juge en
  // cite comme constats : la bonne correction peut n'en toucher aucun.
  it('les fichiers cités par le juge ne deviennent pas des fichiers à modifier', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    expect(ciblesNommees(b.demandes['fil-3'])).toEqual([])
    expect(ciblesNommees('Corrige src/ecrans/equipe.ts:353')).toEqual(['src/ecrans/equipe.ts'])
  })

  // plan-502d009e, 31/12/2026 : le juge réclamait un essai de 23 min, la demande interdisait toute commande
  // de plus de 10 min. Le lot ne pouvait que désobéir ou se faire refuser une deuxième fois.
  it('une preuve longue que le défaut réclame reste permise, à la limite de temps comprise', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    expect(b.demandes['fil-3']).toContain('jamais une commande de plus de 10 min')
    expect(b.demandes['fil-3']).toMatch(/Seule exception : la preuve qu’un défaut réclame/)
    expect(ordreDeLivrer(b.plan().lots[2], Date.now())).toMatch(
      /sauf la preuve qu’un défaut réclame/
    )
  })

  it('des défauts très longs tiennent dans la demande, et chacun y figure', async () => {
    const b = banc()
    const objections = Array.from({ length: 9 }, (_, i) => `Défaut n° ${i + 1} ${'x'.repeat(900)}`)
    b.juger.mockResolvedValueOnce({ ok: false, detail: 'long', objections })
    await b.jusquAuJuge()
    expect(b.plan().lots).toHaveLength(3)
    for (let i = 1; i <= 9; i++) expect(b.plan().lots[2].demande).toContain(`Défaut n° ${i} `)
  })
})

it('dans le fil du chef, « … » annonce un défaut coupé, jamais un défaut entier', async () => {
  const b = banc()
  await b.lancer()
  const vus = { entiers: 0, coupes: 0 }
  // Toutes les longueurs, pour passer par la limite sans la nommer.
  for (let longueur = 1; longueur <= 1000; longueur++) {
    const defaut = 'X'.repeat(longueur)
    const annonce = correctionDuJuge({
      ...b.plan(),
      statut: 'bloque',
      jugementFinal: { etat: 'refuse', detail: defaut, objections: [defaut] }
    })?.annonce
    const affiche = annonce?.split('\n').at(-1)?.replace('1. ', '') ?? ''
    const entier = affiche.replace('…', '') === defaut
    vus[entier ? 'entiers' : 'coupes']++
    expect(affiche.endsWith('…'), `défaut de ${longueur} caractères`).toBe(!entier)
  }
  expect(vus.entiers).toBeGreaterThan(0)
  expect(vus.coupes).toBeGreaterThan(0)
})

describe('refus du juge final : les corrections ont une fin', () => {
  it(`rend la main au chef après ${CORRECTIONS_MAX} corrections sans accord`, async () => {
    const b = banc()
    b.juger.mockResolvedValue(refus)
    await b.jusquAuJuge()
    for (let i = 0; i < CORRECTIONS_MAX; i++) {
      expect(b.reveils).toEqual([])
      await b.fin(3 + i)
    }
    expect(b.juger).toHaveBeenCalledTimes(CORRECTIONS_MAX + 1)
    expect(b.plan().lots).toHaveLength(2 + CORRECTIONS_MAX)
    expect(b.plan().statut).toBe('bloque')
    expect(b.reveils).toHaveLength(1)
    expect(b.reveils[0]).toContain(`déjà fait corriger ${CORRECTIONS_MAX} fois`)
  })

  /*
   * plan-b5c66240 et plan-39b038a7 (29 et 30/12/2026) : 845 et 537 min dans une seule correction, surtout
   * en simulations, sans que rien ne l'arrête.
   */
  it('ordonne à une correction trop longue de livrer, même chef occupé, puis le rappelle', async () => {
    let horloge = 1_000
    const ordres: string[][] = []
    const occupes = new Set<string>()
    const b = banc({
      maintenant: () => horloge,
      tourActif: (fil) => occupes.has(fil),
      ordonner: async (...o) => void ordres.push(o)
    })
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    occupes.add('chef').add('fil-3')
    const passe = async (ms: number): Promise<void> => {
      horloge += ms
      await b.coord.signalerLesLotsQuiTrainent()
    }
    await passe(CORRECTION_A_LIVRER_MS - 1)
    expect(ordres).toEqual([])
    await passe(1)
    expect(ordres).toHaveLength(1)
    expect(ordres[0].slice(0, 2)).toEqual(['chef', 'fil-3'])
    expect(ordres[0][2]).toMatch(/depuis 60 min[\s\S]*Arrête tes simulations[\s\S]*écart/)
    await passe(60_000)
    expect(ordres).toHaveLength(1)
    await passe(RAPPEL_DE_LIVRAISON_MS)
    expect(ordres).toHaveLength(2)
  })

  it('un lot ordinaire, même long, ne reçoit aucun ordre de livrer', async () => {
    let horloge = 1_000
    const occupes = new Set<string>()
    const ordonner = vi.fn(async () => undefined)
    const b = banc({ maintenant: () => horloge, tourActif: (f) => occupes.has(f), ordonner })
    await b.lancer()
    occupes.add('fil-1').add('fil-2')
    horloge += 10 * CORRECTION_A_LIVRER_MS
    await b.coord.signalerLesLotsQuiTrainent()
    expect(ordonner).not.toHaveBeenCalled()
  })

  it('après 2 h de corrections, un refus de plus revient au chef au lieu de relancer', async () => {
    let horloge = 1_000
    const b = banc({ maintenant: () => horloge })
    b.juger.mockResolvedValue(refus)
    await b.jusquAuJuge()
    horloge += 2 * CORRECTION_A_LIVRER_MS
    await b.fin(3)
    expect(b.plan().lots).toHaveLength(3)
    expect(b.plan().statut).toBe('bloque')
    expect(b.reveils).toHaveLength(1)
    expect(b.reveils[0]).toContain('accepter la valeur obtenue')
  })

  it('un plan accepté puis étendu retrouve tous ses essais', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    expect(b.plan().correctionsDuJuge).toBe(1)
    await b.fin(3)
    expect(b.plan().statut).toBe('termine')
    await b.coord.outil('chef', { action: 'ajouter', plan: { lots: [lot(4)] } })
    expect(b.plan().correctionsDuJuge).toBeUndefined()
  })

  it('une correction qui échoue réveille le chef, comme tout lot en échec', async () => {
    const b = banc()
    b.juger.mockResolvedValueOnce(refus)
    await b.jusquAuJuge()
    await b.fin(3, { ok: false, annule: true, erreur: 'erreur locale' })
    expect(b.plan().statut).toBe('bloque')
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.reveils).toHaveLength(1)
  })

  it('un juge indisponible est rappelé une fois, sans correction, puis le chef est prévenu', async () => {
    const b = banc()
    b.juger.mockRejectedValue(new Error('service hors ligne'))
    await b.jusquAuJuge()
    expect(b.juger).toHaveBeenCalledTimes(2)
    expect(b.plan().lots).toHaveLength(2)
    expect(b.reveils).toHaveLength(1)
    expect(b.annonces).toEqual([])
  })

  it('l’app fermée juste après le refus : la correction part au redémarrage, une seule fois', async () => {
    const { b, relu } = await relireApresRefus()
    expect(relu.plans()[0].lots).toHaveLength(3)
    expect(b.reveils).toEqual([])
  })

  it('un refus déjà rendu au chef ne repart pas au redémarrage', async () => {
    const { b, relu } = await relireApresRefus(true)
    expect(relu.plans()[0].lots).toHaveLength(2)
    expect(b.reveils).toEqual([])
  })
})
