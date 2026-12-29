import { describe, expect, it, vi } from 'vitest'
import type { IssueDuTour, PlanDeLots } from '../../shared/plan-de-lots'
import { CORRECTIONS_MAX, correctionDuJuge } from '../../shared/plan-de-lots-correction'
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
    await b.fin(3, { ok: false, erreur: 'erreur locale' })
    expect(b.plan().statut).toBe('bloque')
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.reveils).toHaveLength(1)
  })

  it('un juge indisponible ne lance aucune correction', async () => {
    const b = banc()
    b.juger.mockRejectedValueOnce(new Error('service hors ligne'))
    await b.jusquAuJuge()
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
