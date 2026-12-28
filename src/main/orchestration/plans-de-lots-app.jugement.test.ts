import { randomUUID } from 'node:crypto'
import { readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import {
  libelleDuStatut,
  refaireLaRelecture,
  renoncerALaRelecture,
  type IssueDuTour,
  type PlanDeLots
} from '../../shared/plan-de-lots'
import { CoordinateurDesPlans, stockageFichier, type DepsPlans } from './plans-de-lots-app'

const preuve = { ok: true, orchestrationReussie: true }
const reception = { preuve: 'Test rejoué sur le résultat du lot, code 0', ecart: 'aucun' }
const accord = { ok: true, detail: 'Parcours complet vérifié.' }
const lot = (rang: number) => ({
  titre: `Écran ${rang}`,
  demande: `Corrige l’écran ${rang}`,
  critere: 'Le parcours de cet écran passe ses tests.'
})
const lies = { lots: [lot(1), { ...lot(2), apres: [1] }] }
const paralleles = { lots: [lot(1), lot(2)] }

function banc(extra: Partial<DepsPlans> = {}) {
  let contenu = ''
  let prochain = 1
  const departs: string[] = []
  const reveils: string[] = []
  const juger = vi.fn(async (_plan: PlanDeLots) => accord)
  const deps: DepsPlans = {
    creerFil: () => `fil-${prochain++}`,
    tourActif: () => false,
    existe: () => true,
    ecrire: vi.fn(),
    lancer: async (fil, texte) => {
      if (fil === 'chef') reveils.push(texte)
      else departs.push(fil)
      return { ok: true, turnId: `tour-${fil}` }
    },
    stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
    jugerPlan: juger,
    ...extra
  }
  const coord = new CoordinateurDesPlans(deps)
  return {
    coord,
    deps,
    juger,
    reveils,
    departs,
    lancer: (plan: unknown = lies) => coord.outil('chef', { plan }),
    plan: () => coord.plans()[0],
    fin: (rang: number, issue: IssueDuTour = preuve) => coord.surFinDeTour(`fil-${rang}`, issue)
  }
}

describe('reprise et refus du jugement', () => {
  it('un jugement interrompu au redémarrage reste bloqué et réveille une seule fois', async () => {
    const b = banc()
    let debloquer!: () => void
    b.juger.mockImplementation(async () => {
      await new Promise<void>((resoudre) => {
        debloquer = resoudre
      })
      return accord
    })
    await b.lancer()
    await b.fin(1)
    const fin = b.fin(2)
    await vi.waitFor(() => expect(b.juger).toHaveBeenCalledTimes(1))
    expect(b.plan().statut).toBe('en-cours')
    let copie = b.deps.stockage!.lire()
    const deps = {
      ...b.deps,
      stockage: { lire: () => copie, ecrire: (c: string) => void (copie = c) }
    }
    const reprise = new CoordinateurDesPlans(deps)
    debloquer()
    await fin
    await reprise.lancerApresDemarrage()
    await new CoordinateurDesPlans(deps).lancerApresDemarrage()
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(reprise.plans()[0].statut).toBe('bloque')
    expect(b.reveils).toHaveLength(1)
    expect(b.reveils[0]).toMatch(/jugement final.*redémarrage/i)
  })

  it.each([
    [
      'exception',
      async () => {
        throw new Error('service hors ligne')
      },
      /service hors ligne/
    ],
    ['absence', undefined, /indisponible/i]
  ] as const)(
    'clore ne contourne pas le juge (%s), même si le chef est occupé',
    async (_, jugerPlan, motif) => {
      let occupe = true
      const b = banc({ jugerPlan, tourActif: (fil) => fil === 'chef' && occupe })
      await b.lancer()
      await b.fin(1, { ok: true })
      const resultat = await b.coord.outil('chef', { action: 'clore', ...reception })
      expect(resultat.plan).toMatchObject({
        statut: expect.stringMatching(/bloqué/),
        raison: expect.stringMatching(motif)
      })
      expect(resultat.detail).not.toMatch(/terminé|plan clos/i)
      expect(b.reveils).toEqual([])
      occupe = false
      await b.coord.surFinDeTour('chef', { ok: true })
      expect(b.reveils).toHaveLength(1)
      expect(b.reveils[0]).toMatch(motif)
      expect(b.reveils[0]).not.toMatch(/À RECEVOIR/)
      const relu = new CoordinateurDesPlans(b.deps)
      await relu.lancerApresDemarrage()
      expect(relu.plans()[0].statut).toBe('bloque')
      expect(b.reveils).toHaveLength(1)
      await expect(relu.outil('chef', { action: 'clore', ...reception })).rejects.toThrow(
        /rien à clore/
      )
    }
  )

  it('clore ne contourne pas un refus du juge : la correction part, même si le chef est occupé', async () => {
    const b = banc({
      jugerPlan: async () => ({ ok: false, detail: 'Navigation cassée' }),
      tourActif: (fil) => fil === 'chef'
    })
    await b.lancer()
    await b.fin(1, { ok: true })
    const resultat = await b.coord.outil('chef', { action: 'clore', ...reception })
    expect(resultat.plan).toMatchObject({ statut: expect.stringMatching(/en cours/) })
    expect(resultat.detail).not.toMatch(/terminé|plan clos/i)
    expect(b.plan().lots).toHaveLength(3)
    expect(b.plan().lots[2]).toMatchObject({
      etat: 'en-cours',
      demande: expect.stringMatching(/Navigation cassée/)
    })
    expect(b.reveils).toEqual([])
  })

  it('juge une fin en attente au démarrage, jamais un ancien plan terminé', async () => {
    const b = banc()
    await b.lancer()
    const lots = b.plan().lots.map((l) => ({ ...l, etat: 'fait' }))
    const plans = [
      { ...b.plan(), lots, id: 'ancien', statut: 'termine' },
      { ...b.plan(), lots, id: 'en-attente' }
    ]
    b.deps.stockage!.ecrire(JSON.stringify({ plans }))
    const relu = new CoordinateurDesPlans(b.deps)
    await relu.lancerApresDemarrage()
    expect(b.juger.mock.calls.map(([p]) => p.id)).toEqual(['en-attente'])
    expect(relu.plans()[0].jugementFinal).toBeUndefined()
  })

  it('une reprise prouvée laisse la décision au juge, une seule fois', async () => {
    const b = banc()
    await b.lancer()
    await b.fin(1)
    const relu = new CoordinateurDesPlans(b.deps)
    await relu.surFinDeTour('fil-2', { ...preuve, repris: true })
    expect(b.juger).toHaveBeenCalledTimes(1)
    await new CoordinateurDesPlans(b.deps).lancerApresDemarrage()
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.reveils).toEqual([])
  })
})

describe('protections pendant le jugement', () => {
  it('un lot relancé au-delà de l’ancien plafond libère son dépendant, sans réveil de plus', async () => {
    const b = banc()
    await b.lancer(lies)
    await b.fin(1, { ok: false, erreur: 'erreur locale' })
    await b.coord.outil('chef', { action: 'relancer', lot: 1 })
    await b.coord.surFinDeTour('chef', { ok: true })
    // 2 tours pour 2 lots : un plafond donné à 2 arrêtait ici le plan, dépendant à faire.
    expect(b.plan().toursLances).toBe(2)
    await b.fin(1)
    expect(b.plan().statut).toBe('en-cours')
    expect(b.plan().lots.map((l) => l.etat)).toEqual(['fait', 'en-cours'])
    expect(b.reveils).toHaveLength(1)
    expect(b.juger).not.toHaveBeenCalled()
  })

  it('une décision incomplète sur disque ne vaut ni accord ni autorisation de rejuger', async () => {
    const b = banc()
    await b.lancer()
    const lots = b.plan().lots.map((l) => ({ ...l, etat: 'fait' }))
    const plan = { ...b.plan(), lots, jugementFinal: { etat: 'accepte' } }
    b.deps.stockage!.ecrire(JSON.stringify({ plans: [plan] }))
    const reprise = new CoordinateurDesPlans(b.deps)
    await reprise.lancerApresDemarrage()
    expect(reprise.plans()[0].statut).toBe('bloque')
    expect(b.reveils[0]).toMatch(/jugement final indisponible/i)
    expect(b.juger).not.toHaveBeenCalled()
  })

  it('ne paie aucun appel quand la réservation sur disque échoue', async () => {
    const b = banc()
    b.deps.stockage!.attendre = async () => false
    await b.lancer()
    await b.fin(1)
    await b.fin(2)
    expect(b.juger).not.toHaveBeenCalled()
    expect(b.plan().statut).toBe('bloque')
    expect(b.reveils).toHaveLength(1)
    expect(b.reveils[0]).toMatch(/disque/)
  })

  it('un arrêt pendant le jugement conserve le refus, la reprise lance la correction sans nouvel appel', async () => {
    const b = banc()
    await b.lancer()
    await b.fin(1)
    const id = b.plan().id
    b.juger.mockImplementation(async () => {
      b.coord.arreter('chef', id)
      return { ok: false, detail: 'Dernier écran manquant' }
    })
    await b.fin(2)
    expect(b.plan().statut).toBe('arrete')
    expect(b.reveils).toEqual([])
    await b.coord.reprendre('chef', id)
    expect(b.plan().statut).toBe('en-cours')
    expect(b.plan().lots[2].demande).toMatch(/Dernier écran manquant/)
    expect(b.reveils).toEqual([])
    expect(b.juger).toHaveBeenCalledTimes(1)
  })

  it('une clôture manuelle ne fait pas repartir le plan sous quota', async () => {
    const b = banc()
    await b.lancer()
    await b.fin(1, { ok: false, erreur: "You've hit your session limit · resets 2am" })
    await b.coord.outil('chef', { action: 'clore', ...reception })
    expect(b.plan().statut).toBe('suspendu-quota')
    expect(b.juger).not.toHaveBeenCalled()
    await b.coord.reprendre('chef', b.plan().id)
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.plan().statut).toBe('termine')
  })

  it('un avis devenu périmé ne termine pas un plan étendu entre-temps', async () => {
    const b = banc()
    await b.lancer()
    b.juger.mockImplementationOnce(async () => {
      await b.coord.outil('chef', { action: 'ajouter', lots: [lot(3)] })
      return accord
    })
    await b.fin(1)
    await b.fin(2)
    expect(b.plan().statut).toBe('en-cours')
    expect(b.plan().jugementFinal).toBeUndefined()
    await b.fin(3)
    expect(b.juger.mock.calls.map(([p]) => p.lots.length)).toEqual([2, 3])
    expect(b.plan().statut).toBe('termine')
  })

  it('retire la copie de la branche prouvée avant de libérer la suite', async () => {
    const retirerBranche = vi.fn(async () => 'copie retirée')
    const b = banc({
      dossierDeBranche: () => 'copie',
      ouvrirBranche: async () => ({ ok: true }),
      retirerBranche,
      journaliser: vi.fn()
    })
    await b.lancer({
      lots: [{ ...lot(1), branche: 'Feature/A', base: 'origin/dev' }, lies.lots[1]]
    })
    await b.fin(1)
    expect(retirerBranche).toHaveBeenCalledTimes(1)
    expect(b.departs).toEqual(['fil-1', 'fil-2'])
    expect(b.reveils).toEqual([])
  })

  it('une publication pendant une demande de commit ne perd aucune des deux fins', async () => {
    let publier!: () => void
    const b = banc({
      proprietaires: () => ['autre'],
      ordonner: async () =>
        new Promise<void>((resoudre) => {
          publier = resoudre
        })
    })
    await b.lancer(paralleles)
    const fin = b.fin(1, {
      ok: true,
      echecOrchestration: 'blocage d’intégration: base-dirty — fichiers en cause: a.ts'
    })
    await b.fin(2)
    expect(b.juger).not.toHaveBeenCalled()
    for (const publication of ['blocked', 'published'])
      b.coord.surActiviteDesRuns([
        { agentId: 'actif', conversationId: 'fil-1', publication, verdict: 'green' }
      ])
    publier()
    await fin
    await vi.waitFor(() => expect(b.plan().statut).toBe('termine'))
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.reveils).toEqual([])
  })
})

describe('contrôles automatiques et jugement final du plan', () => {
  it('enchaîne les lots liés sans réveil, puis juge uniquement leur ensemble', async () => {
    const b = banc()
    const depot = await b.lancer()
    expect(b.departs).toEqual(['fil-1'])
    await b.fin(1)
    expect(b.plan().lots.map((l) => l.etat)).toEqual(['fait', 'en-cours'])
    expect(b.plan().lots[0].raison).toMatch(/contrôles automatiques/i)
    expect(b.departs).toEqual(['fil-1', 'fil-2'])
    expect(b.juger).not.toHaveBeenCalled()
    await b.fin(2)
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.juger.mock.calls[0][0].lots.map((l) => l.etat)).toEqual(['fait', 'fait'])
    expect(b.plan()).toMatchObject({ statut: 'termine', toursLances: 2 })
    expect(b.reveils).toEqual([])
    expect(depot.detail).toMatch(/anomalie.*juge/i)
  })

  it.each([
    [{ ok: true, texte: 'Tests verts selon moi.' }, 'a-recevoir'],
    [{ ...preuve, texte: '⛔ Bloqué : j’attends la réponse du chef' }, 'attend-chef'],
    [{ ...preuve, texte: '⚠️ Non résolu : test rouge' }, 'echec'],
    [{ ...preuve, echecOrchestration: 'preuve absente' }, 'echec'],
    [{ ...preuve, ok: false, erreur: 'erreur du tour' }, 'echec'],
    [{ ...preuve, annule: true }, 'echec']
  ] as const)('garde la protection et réveille le chef pour %j', async (issue, etat) => {
    const b = banc()
    await b.lancer()
    await b.fin(1, issue)
    expect(b.plan().lots.map((l) => l.etat)).toEqual([etat, 'a-faire'])
    expect(b.reveils).toHaveLength(1)
    expect(b.juger).not.toHaveBeenCalled()
  })

  it('ne termine pas avec un échec isolé et juge après la validation manuelle', async () => {
    const b = banc()
    await b.lancer(paralleles)
    await b.fin(1, { ok: false, erreur: 'échec local' })
    await b.fin(2)
    expect(b.plan().statut).toBe('bloque')
    expect(b.reveils).toHaveLength(1)
    expect(b.juger).not.toHaveBeenCalled()
    await b.coord.outil('chef', { action: 'valider', lot: 1, ...reception })
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.plan().statut).toBe('termine')
  })

  // Vécu le 25/12/2026 : la validation du dernier lot rendait « timed out after 720s », donc un échec
  // apparent, alors que le lot était validé et que le juge travaillait.
  it.each([
    ['valider', { action: 'valider', lot: 1, ...reception }],
    ['clore', { action: 'clore', ...reception }]
  ])(
    '« %s » répond sans attendre une relecture longue, et le verdict arrive ensuite',
    async (_, args) => {
      const b = banc()
      let rendre!: () => void
      b.juger.mockImplementation(async () => {
        await new Promise<void>((resoudre) => {
          rendre = resoudre
        })
        return accord
      })
      await b.lancer(paralleles)
      await b.fin(1, { ok: true })
      await b.fin(2)
      const reponse = await b.coord.outil('chef', args)
      expect(reponse).toMatchObject({ ok: true, plan: { jugementFinal: { etat: 'en-cours' } } })
      expect(reponse.detail).not.toMatch(/plan terminé|plan clos/i)
      rendre()
      await vi.waitFor(() => expect(b.plan().statut).toBe('termine'))
      expect(b.juger).toHaveBeenCalledTimes(1)
    }
  )

  // Remplacer un fichier créé l'instant d'avant tient 20 à 28 s sous l'antivirus du poste : la limite
  // du test se place au-delà de l'attente que l'écriture s'accorde (`ecriture-hors-fil.ts`).
  it('réserve sur disque avant l’appel, même pour deux fins simultanées et des doublons', async () => {
    const fichier = join(tmpdir(), `plan-test-${randomUUID()}.json`)
    const lire = (): PlanDeLots => JSON.parse(readFileSync(fichier, 'utf8')).plans[0]
    const b = banc({ stockage: stockageFichier(fichier) })
    let avant: PlanDeLots | undefined
    b.juger.mockImplementation(async () => {
      avant = lire()
      return accord
    })
    try {
      await b.lancer(paralleles)
      await Promise.all([b.fin(1), b.fin(2), b.fin(1), b.fin(2)])
      expect(avant).toMatchObject({ statut: 'en-cours', jugementFinal: { etat: 'en-cours' } })
      expect(lire()).toMatchObject({
        statut: 'termine',
        jugementFinal: { etat: 'accepte', detail: accord.detail }
      })
      const relu = new CoordinateurDesPlans(b.deps)
      await relu.lancerApresDemarrage()
      expect(relu.plans()[0].statut).toBe('termine')
      expect(b.juger).toHaveBeenCalledTimes(1)
      expect(b.reveils).toEqual([])
    } finally {
      await attendreFichier(fichier)
      unlinkSync(fichier)
    }
  }, 60_000)
})

/*
 * PLAN ENTIÈREMENT FAIT, RELECTURE FINALE EN ÉCHEC : l'utilisateur en sort, l'agent seul jamais.
 * Entrée qui rougit si la correction est fausse : un plan 2/2 faits dont le juge a levé, puis « Terminer
 * sans relecture » (il restait « bloqué », et `clore` répondait « rien à clore »).
 */
describe('relecture finale en échec : renoncer ou refaire', () => {
  const panne = async (): Promise<never> => {
    throw new Error('service hors ligne')
  }
  async function bloque(jugerPlan: DepsPlans['jugerPlan'] = panne, extra: Partial<DepsPlans> = {}) {
    const b = banc({ jugerPlan, ...extra })
    await b.lancer()
    await b.fin(1)
    await b.fin(2)
    expect(b.plan().statut).toBe('bloque')
    return b
  }

  it('l’utilisateur renonce : plan terminé, jamais présenté comme un avis favorable, même relu du disque', async () => {
    const b = await bloque()
    const r = b.coord.terminerSansRelecture('chef', b.plan().id)
    expect(r.ok).toBe(true)
    expect(b.plan()).toMatchObject({
      statut: 'termine',
      jugementFinal: { etat: 'renonce', le: expect.any(Number), avisEcarte: 'service hors ligne' }
    })
    expect(b.plan().raison).toMatch(/sans relecture finale.*utilisateur/i)
    expect(b.plan().raison).not.toMatch(/(?<!dé)favorable/i)
    expect(libelleDuStatut(b.plan())).toBe('terminé sans relecture finale')
    const relu = new CoordinateurDesPlans(b.deps)
    await relu.lancerApresDemarrage()
    expect(relu.plans()[0]).toEqual(b.plan())
  })

  it('l’agent chef reste refusé, et sait où l’utilisateur clique', async () => {
    const b = await bloque()
    await expect(b.coord.outil('chef', { action: 'clore', ...reception })).rejects.toThrow(
      /Terminer sans relecture.*Refaire la relecture/
    )
    await expect(
      b.coord.outil('chef', { action: 'terminer-sans-relecture', ...reception })
    ).rejects.toThrow(/inconnue/)
    expect(b.plan().statut).toBe('bloque')
  })

  it('refaire : seul le juge repasse, aucun lot ne repart', async () => {
    let enPanne = true
    const juge = vi.fn(async () => (enPanne ? panne() : accord))
    const b = await bloque(juge)
    enPanne = false
    const departs = b.departs.length
    expect((await b.coord.refaireRelecture('chef', b.plan().id)).ok).toBe(true)
    await vi.waitFor(() => expect(b.plan().statut).toBe('termine'))
    expect(juge).toHaveBeenCalledTimes(2)
    expect(b.departs).toHaveLength(departs)
    expect(b.plan().jugementFinal?.etat).toBe('accepte')
    expect(b.plan().lots).toHaveLength(2)
  })

  it('après un avis défavorable, l’avis écarté reste rappelé au juge suivant', async () => {
    const b = await bloque(panne)
    // Essais de correction épuisés : le refus laisse le plan bloqué (cas des plans du 25/12).
    const refuse: PlanDeLots = {
      ...b.plan(),
      correctionsDuJuge: 3,
      jugementFinal: { etat: 'refuse', detail: 'Le total est faux.', chefPrevenu: true }
    }
    const renonce = renoncerALaRelecture(refuse, 5000)
    expect(renonce.ok && renonce.plan).toMatchObject({
      statut: 'termine',
      refusPrecedents: ['Le total est faux.']
    })
    const refaite = refaireLaRelecture(refuse)
    expect(refaite.ok && refaite.plan).toMatchObject({
      statut: 'en-cours',
      jugementFinal: undefined,
      refusPrecedents: ['Le total est faux.']
    })
  })

  it('jumeaux refusés : lot encore ouvert, plan accepté, ou fil qui ne mène pas ce plan', async () => {
    const b = banc()
    await b.lancer()
    const id = b.plan().id
    expect(b.coord.terminerSansRelecture('chef', id).ok).toBe(false)
    expect((await b.coord.refaireRelecture('chef', id)).ok).toBe(false)
    await b.fin(1)
    await b.fin(2)
    expect(b.plan().statut).toBe('termine')
    expect(b.coord.terminerSansRelecture('chef', id).ok).toBe(false)
    const c = await bloque()
    expect(c.coord.terminerSansRelecture('fil-1', c.plan().id).ok).toBe(false)
    expect(c.plan().statut).toBe('bloque')
  })
})
