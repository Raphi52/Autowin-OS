import { describe, expect, it, vi } from 'vitest'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'
import { tacheDeJugementDuPlan } from './jugement-du-plan'

const preuve = { ok: true, orchestrationReussie: true }
const reception = { preuve: 'Test rejoué sur le résultat du lot, code 0', ecart: 'aucun' }
const verte = { etat: 'verte', detail: 'npm test : code 0', commit: 'abc123' } as const
const lot = (rang: number) => ({
  titre: `Écran ${rang}`,
  demande: `Corrige l’écran ${rang}`,
  critere: 'Le parcours de cet écran passe ses tests.'
})

type Suite = NonNullable<DepsPlans['jouerSuiteComplete']>

function banc(extra: Partial<DepsPlans> = {}) {
  let contenu = ''
  let prochain = 1
  const reveils: string[] = []
  const ordre: string[] = []
  const juger = vi.fn(async (_plan: PlanDeLots) => {
    ordre.push('juge')
    return { ok: true, detail: 'Parcours vérifié.' }
  })
  const suite = vi.fn<Suite>(async () => {
    ordre.push('suite')
    return verte
  })
  const deps: DepsPlans = {
    creerFil: () => `fil-${prochain++}`,
    tourActif: () => false,
    existe: () => true,
    ecrire: vi.fn(),
    lancer: async (fil, texte) => {
      if (fil === 'chef') reveils.push(texte)
      return { ok: true, turnId: `tour-${fil}` }
    },
    stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
    dossierDuFil: () => 'D:/projet',
    jugerPlan: juger,
    jouerSuiteComplete: suite,
    ...extra
  }
  const coord = new CoordinateurDesPlans(deps)
  return {
    coord,
    deps,
    juger,
    suite,
    reveils,
    ordre,
    lancer: () => coord.outil('chef', { plan: { lots: [lot(1), lot(2)] } }),
    plan: () => coord.plans()[0],
    fin: (rang: number, issue = preuve) => coord.surFinDeTour(`fil-${rang}`, issue)
  }
}

/** Une suite qui attend : `rendre` la termine. */
function enAttente(suite: ReturnType<typeof banc>['suite']) {
  const rendus: Array<(r: Awaited<ReturnType<Suite>>) => void> = []
  suite.mockImplementation(() => new Promise((resoudre) => rendus.push(resoudre)))
  return rendus
}

describe('la suite complète de fin de plan', () => {
  it('se joue une seule fois, avant le juge, qui en reçoit la preuve', async () => {
    const b = banc()
    await b.lancer()
    b.coord.noterControleDesLots(['fil-1'], { suiteEntiere: false, nonCouverts: ['art/a.png'] })
    await b.fin(1)
    expect(b.suite).not.toHaveBeenCalled()
    await Promise.all([b.fin(2), b.fin(2)])
    expect(b.ordre).toEqual(['suite', 'juge'])
    expect(b.suite.mock.calls[0][1]).toBe('D:/projet')
    expect(b.plan()).toMatchObject({ statut: 'termine', suiteFinale: verte })
    const tache = tacheDeJugementDuPlan(b.juger.mock.calls[0][0])
    expect(tache).toContain('abc123')
    expect(tache).toContain('npm test : code 0')
    expect(tache).toContain('art/a.png')
    expect(b.reveils).toEqual([])
  })

  it.each([
    ['rouge', { etat: 'rouge', detail: 'tests/test_jeu.gd en échec' }, /rouge.*test_jeu\.gd/i],
    ['indisponible', { etat: 'indisponible', detail: 'copie impossible' }, /indisponible.*copie/i]
  ] as const)(
    '%s : le plan n’est pas terminé, le chef est réveillé, le juge ne part pas',
    async (_, issue, motif) => {
      const b = banc()
      b.suite.mockResolvedValue(issue)
      await b.lancer()
      await b.fin(1)
      await b.fin(2)
      expect(b.plan()).toMatchObject({ statut: 'bloque', raison: expect.stringMatching(motif) })
      expect(b.plan().raison).not.toMatch(/jugement final/i)
      expect(b.juger).not.toHaveBeenCalled()
      expect(b.reveils).toHaveLength(1)
      expect(b.reveils[0]).toMatch(motif)
      const relu = new CoordinateurDesPlans(b.deps)
      await relu.lancerApresDemarrage()
      expect(relu.plans()[0].statut).toBe('bloque')
      expect(b.reveils).toHaveLength(1)
    }
  )

  it('une exception vaut contrôle indisponible, jamais un vert', async () => {
    const b = banc()
    b.suite.mockRejectedValue(new Error('disque plein'))
    await b.lancer()
    await b.fin(1)
    await b.fin(2)
    expect(b.plan()).toMatchObject({
      statut: 'bloque',
      raison: expect.stringMatching(/disque plein/)
    })
    expect(b.juger).not.toHaveBeenCalled()
  })

  it('un lot de correction ajouté après un rouge rejoue la suite', async () => {
    const b = banc()
    b.suite.mockResolvedValueOnce({ etat: 'rouge', detail: 'test_a' })
    await b.lancer()
    await b.fin(1)
    await b.fin(2)
    await b.coord.outil('chef', { action: 'ajouter', lots: [lot(3)] })
    await b.fin(3)
    expect(b.suite).toHaveBeenCalledTimes(2)
    expect(b.plan().statut).toBe('termine')
  })

  it('un redémarrage au milieu la rejoue, sans la sauter ni réveiller le chef', async () => {
    const b = banc()
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.fin(1)
    void b.fin(2)
    await vi.waitFor(() => expect(b.suite).toHaveBeenCalledTimes(1))
    expect(b.juger).not.toHaveBeenCalled()
    let copie = b.deps.stockage!.lire()
    const suite = vi.fn<Suite>(async () => verte)
    const juger = vi.fn(async () => ({ ok: true, detail: 'ok' }))
    const relu = new CoordinateurDesPlans({
      ...b.deps,
      stockage: { lire: () => copie, ecrire: (c) => void (copie = c) },
      jouerSuiteComplete: suite,
      jugerPlan: juger
    })
    await relu.lancerApresDemarrage()
    expect(suite).toHaveBeenCalledTimes(1)
    expect(juger).toHaveBeenCalledTimes(1)
    expect(relu.plans()[0].statut).toBe('termine')
    expect(b.reveils).toEqual([])
    rendus[0](verte)
  })

  it('dit quel fil un redémarrage couperait, et depuis quand la suite tourne', async () => {
    const b = banc({ maintenant: () => new Date(2026, 11, 26, 21, 8).getTime() })
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.fin(1)
    expect(b.coord.filsEnControleFinal()).toEqual([])
    const fin = b.fin(2)
    await vi.waitFor(() => expect(rendus).toHaveLength(1))
    expect(b.coord.filsEnControleFinal()).toEqual(['chef'])
    expect(b.plan().raison).toMatch(/depuis 21:08/)
    rendus[0](verte)
    await fin
    expect(b.coord.filsEnControleFinal()).toEqual([])
  })

  it('une fermeture de l’app pendant la suite n’écrit aucun faux rouge', async () => {
    let fermeture = false
    const b = banc({ fermetureEngagee: () => fermeture })
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.fin(1)
    const fin = b.fin(2)
    await vi.waitFor(() => expect(rendus).toHaveLength(1))
    fermeture = true
    rendus[0]({ etat: 'rouge', detail: 'processus tué' })
    await fin
    expect(b.plan().statut).toBe('en-cours')
    expect(b.plan().jugementFinal).toBeUndefined()
    expect(b.reveils).toEqual([])
  })

  it('ne la rejoue pas quand chaque lot a joué la suite entière', async () => {
    const b = banc()
    await b.lancer()
    for (const fil of ['fil-1', 'fil-2'])
      b.coord.noterControleDesLots([fil], { suiteEntiere: true })
    await b.fin(1)
    await b.fin(2)
    expect(b.suite).not.toHaveBeenCalled()
    expect(b.plan()).toMatchObject({
      statut: 'termine',
      suiteFinale: { etat: 'verte', detail: expect.stringMatching(/chaque lot/i) }
    })
  })

  it('la joue si un seul lot est resté aux tests ciblés, même après une suite entière', async () => {
    const b = banc()
    await b.lancer()
    b.coord.noterControleDesLots(['fil-1', 'fil-2'], { suiteEntiere: true })
    b.coord.noterControleDesLots(['fil-2'], { suiteEntiere: false })
    await b.fin(1)
    await b.fin(2)
    expect(b.suite).toHaveBeenCalledTimes(1)
  })

  it('un lot ajouté et fini pendant la suite la fait rejouer sur l’ensemble', async () => {
    const b = banc()
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.fin(1)
    const fin = b.fin(2)
    await vi.waitFor(() => expect(rendus).toHaveLength(1))
    await b.coord.outil('chef', { action: 'ajouter', lots: [lot(3)] })
    await b.fin(3)
    rendus[0](verte)
    await vi.waitFor(() => expect(rendus).toHaveLength(2))
    expect(b.juger).not.toHaveBeenCalled()
    rendus[1](verte)
    await fin
    expect(b.juger).toHaveBeenCalledTimes(1)
    expect(b.juger.mock.calls[0][0].lots).toHaveLength(3)
  })

  it('un plan arrêté pendant la suite ne reçoit ni verdict ni juge', async () => {
    const b = banc()
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.fin(1)
    const fin = b.fin(2)
    await vi.waitFor(() => expect(rendus).toHaveLength(1))
    b.coord.arreter('chef', b.plan().id)
    rendus[0]({ etat: 'rouge', detail: 'x' })
    await fin
    expect(b.plan().statut).toBe('arrete')
    expect(b.plan().jugementFinal).toBeUndefined()
    expect(b.juger).not.toHaveBeenCalled()
  })

  it('« valider » répond sans attendre la suite, et ne dit pas le plan terminé', async () => {
    const b = banc()
    const rendus = enAttente(b.suite)
    await b.lancer()
    await b.coord.surFinDeTour('fil-1', { ok: true })
    await b.fin(2)
    const r = await b.coord.outil('chef', { action: 'valider', lot: 1, ...reception })
    expect(r.ok).toBe(true)
    expect(r.detail).not.toMatch(/plan terminé|plan clos/i)
    expect(b.plan().raison).toMatch(/suite complète/i)
    rendus[0](verte)
    await vi.waitFor(() => expect(b.plan().statut).toBe('termine'))
  })

  it('au démarrage, la suite d’un plan ne retient pas les lots d’un autre', async () => {
    const b = banc()
    await b.lancer()
    const base = b.plan()
    const faits = base.lots.map((l) => ({ ...l, etat: 'fait' }))
    const aFaire = base.lots.map((l) => ({ ...l, etat: 'a-faire', fil: undefined }))
    b.deps.stockage!.ecrire(
      JSON.stringify({
        plans: [
          { ...base, id: 'fini', lots: faits },
          { ...base, id: 'reste', chef: 'chef-2', lots: aFaire }
        ]
      })
    )
    const rendus = enAttente(b.suite)
    const relu = new CoordinateurDesPlans(b.deps)
    const demarrage = relu.lancerApresDemarrage()
    await vi.waitFor(() =>
      expect(relu.plans()[1].lots.map((l) => l.etat)).toEqual(['en-cours', 'en-cours'])
    )
    rendus[0](verte)
    await demarrage
  })
})
