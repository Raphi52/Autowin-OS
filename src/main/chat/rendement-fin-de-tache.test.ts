import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { estUneRepriseAutomatique } from './relance-taches-de-fond'
import {
  ajouterReleves,
  annonceDuPassage,
  decisionDePassage,
  ecrireLeviers,
  EN_COULISSES,
  effetDuLevier,
  lireLeviers,
  lirePassages,
  lireReleves,
  promptDePassage,
  relevesDuFil,
  rendementEnFinDeTache,
  type CauseDeCout,
  type DependancesDuRendement,
  type Levier,
  type ReleveDuTour
} from './rendement-fin-de-tache'

const JOUR = 86_400_000
const T0 = Date.parse('2026-12-26T12:00:00Z')

const releve = (ts: number, reste: Partial<ReleveDuTour> = {}): ReleveDuTour => ({
  ts,
  fil: 'conv-1',
  tour: `t-${ts}`,
  usd: 5,
  minutes: 10,
  modele: 'opus',
  reflexion: 'low',
  contexte: 50_000,
  causes: [],
  ...reste
})
const serie = (n: number, depart: number, reste: Partial<ReleveDuTour> = {}): ReleveDuTour[] =>
  Array.from({ length: n }, (_, i) => releve(depart + i * 1000, reste))
const levier = (reste: Partial<Levier> = {}): Levier => ({
  id: 'L1',
  depuis: T0 - 3 * JOUR,
  cause: 'fil-trop-long',
  geste: 'pousse',
  membre: 'résumé à 300 000',
  annuler: 'git revert',
  ...reste
})

describe('le relevé d’un tour', () => {
  const ligne = (tour: string, minute: number, reste: object): object => ({
    ts: new Date(T0 + minute * 60_000).toISOString(),
    kind: 'chat-usage',
    turnId: tour,
    model: 'opus',
    reasoningEffort: 'low',
    ...reste
  })

  it('additionne les coûts, mais garde le temps écoulé le plus grand', () => {
    const [r] = relevesDuFil('conv-1', [
      ligne('a', 1, { costUsd: 1, durationMs: 60_000 }),
      ligne('a', 3, { costUsd: 2, durationMs: 180_000 })
    ])
    expect(r).toMatchObject({ usd: 3, minutes: 3, causes: [] })
  })

  it('nomme chaque cause, et écarte un tour sans coût mesuré', () => {
    const releves = relevesDuFil(
      'conv-1',
      [
        ligne('a', 0, { costUsd: 1, durationMs: 0, derniereEntree: 350_000 }),
        ligne('vide', 5, { costUsd: 0 }),
        ligne('b', 120, {
          costUsd: 9,
          durationMs: 40 * 60_000,
          derniereEntree: 90_000,
          cacheCreationTokens: 350_000
        })
      ],
      new Map([['b', '/kaizen tu as oublié la capture']]),
      new Set(['b'])
    )
    expect(releves.map((r) => [r.tour, r.causes])).toEqual([
      ['a', ['fil-trop-long']],
      ['b', ['reprise-a-froid', 'tour-sans-fin', 'repris-par-kaizen', 'tour-echoue']]
    ])
  })

  it('une longue pause sans réécriture n’est pas une reprise à froid', () => {
    // Une reprise automatique repart d'une session neuve : 18 000 jetons écrits, 0,20 $.
    const causesApresUnePause = (reste: object): CauseDeCout[] | undefined =>
      relevesDuFil('conv-1', [
        ligne('a', 0, { costUsd: 1, derniereEntree: 250_000 }),
        ligne('b', 120, { costUsd: 0.2, ...reste })
      ])[1]?.causes
    expect(causesApresUnePause({ cacheCreationTokens: 18_000 })).toEqual([])
    expect(causesApresUnePause({})).toEqual([])
    expect(causesApresUnePause({ cacheCreationTokens: 250_000 })).toEqual(['reprise-a-froid'])
  })
})

describe('l’effet d’un levier', () => {
  const avant = serie(30, T0 - 6 * JOUR, { usd: 5 })
  const apres = (reste: Partial<ReleveDuTour>, n = 30): ReleveDuTour[] =>
    serie(n, T0 - 2 * JOUR, reste)
  const verdict = (suite: ReleveDuTour[]): string =>
    effetDuLevier(levier(), [...avant, ...suite]).verdict

  it('ne juge pas sur trop peu de tours', () => {
    expect(verdict(apres({ usd: 1 }, 29))).toBe('a-l-essai')
  })

  it('distingue gain, absence d’effet et aggravation', () => {
    expect(verdict(apres({ usd: 3 }))).toBe('gagne')
    expect(verdict(apres({ minutes: 5 }))).toBe('gagne')
    expect(verdict(apres({ usd: 4.9 }))).toBe('sans-effet')
    expect(verdict(apres({ usd: 8 }))).toBe('pire')
  })

  it('moins cher mais plus souvent corrigé n’est pas un gain', () => {
    const corriges = apres({ usd: 1 }).map((r, i) =>
      i % 5 ? r : { ...r, causes: ['repris-par-kaizen' as CauseDeCout] }
    )
    expect(verdict(corriges)).toBe('pire')
  })

  it('un changement de modèle ne passe pas pour l’effet du levier', () => {
    expect(verdict(apres({ usd: 1, modele: 'haiku' }))).toBe('a-l-essai')
  })
})

describe('la décision de payer un passage', () => {
  const longs = serie(5, T0 - JOUR, { causes: ['fil-trop-long'] })

  it('attend qu’une cause se répète et pèse', () => {
    expect(decisionDePassage(longs.slice(1), [], [], T0)).toBeUndefined()
    expect(
      decisionDePassage(
        longs.map((r) => ({ ...r, usd: 1 })),
        [],
        [],
        T0
      )
    ).toBeUndefined()
    expect(decisionDePassage(longs, [], [], T0)).toMatchObject({
      type: 'pousser',
      cause: 'fil-trop-long',
      usd: 25
    })
  })

  it('un passage par jour au plus, et une cause traitée est laissée 7 jours', () => {
    const passe = (jours: number): object[] => [
      { ts: T0 - jours * JOUR, motif: 'fil-trop-long' as const }
    ]
    expect(
      decisionDePassage(longs, [], [{ ts: T0 - JOUR / 2, motif: 'tour-echoue' }], T0)
    ).toBeUndefined()
    expect(decisionDePassage(longs, [], passe(3) as never, T0)).toBeUndefined()
    expect(decisionDePassage(longs, [], passe(8) as never, T0)).toBeDefined()
  })

  it('une cause dont le levier est à l’essai attend son verdict', () => {
    expect(decisionDePassage(longs, [levier()], [], T0)).toBeUndefined()
  })

  it('un levier gagnant ne répond que des tours qui le suivent', () => {
    const gagnant = levier({ depuis: T0 - JOUR / 2, verdict: 'gagne', clos: 'gardé : gain mesuré' })
    expect(decisionDePassage(longs, [gagnant], [], T0)).toBeUndefined()
    // Une autre cause, ou la même qui revient malgré lui, mérite toujours un passage.
    expect(decisionDePassage(longs, [{ ...gagnant, cause: 'tour-echoue' }], [], T0)).toMatchObject({
      cause: 'fil-trop-long'
    })
    const revenus = serie(5, T0 - JOUR / 4, { causes: ['fil-trop-long'] })
    expect(decisionDePassage([...longs, ...revenus], [gagnant], [], T0)).toMatchObject({
      type: 'pousser',
      cause: 'fil-trop-long',
      usd: 25
    })
  })

  it('un levier sans effet passe avant une cause neuve', () => {
    const releves = [
      ...serie(30, T0 - 6 * JOUR),
      ...serie(30, T0 - 2 * JOUR),
      ...serie(5, T0 - JOUR, { causes: ['tour-echoue'], usd: 50 })
    ]
    const decision = decisionDePassage(releves, [levier()], [], T0)
    expect(decision).toMatchObject({ type: 'couper', levier: { id: 'L1' } })
    expect(promptDePassage(decision!)).toContain('git revert')
  })
})

describe('après une tâche', () => {
  let donnees: string
  beforeEach(() => {
    donnees = mkdtempSync(join(tmpdir(), 'rendement-'))
  })
  afterEach(() => rmSync(donnees, { recursive: true, force: true }))

  const deps = (reste: Partial<DependancesDuRendement> = {}) => ({
    donnees,
    actif: () => true,
    activite: vi.fn(async (fil: string) => [
      {
        ts: new Date(T0).toISOString(),
        kind: 'chat-usage',
        turnId: `tour-${fil}`,
        costUsd: 6,
        durationMs: 60_000,
        model: 'opus',
        reasoningEffort: 'low',
        derniereEntree: 400_000
      }
    ]),
    ouvrirUnFil: vi.fn(() => 'conv-99'),
    envoyerTour: vi.fn(async () => undefined),
    maintenant: () => T0 + 1000,
    ...reste
  })
  const tache = (fil: string, reste = {}) => ({
    conversationId: fil,
    turnId: `tour-${fil}`,
    ok: true,
    annule: false,
    demande: 'Corrige la marge',
    ...reste
  })

  it('mesure chaque tâche, puis lance UN passage quand la cause se répète', async () => {
    const envoyer = vi.fn(async (_fil: string, _prompt: string) => undefined)
    const d = deps({ envoyerTour: envoyer })
    // Finies ensemble : sans file d'attente, plusieurs verraient « aucun passage aujourd'hui ».
    const rendus = await Promise.all(
      [1, 2, 3, 4, 5, 6, 7].map((n) => rendementEnFinDeTache(d, tache(`conv-${n}`)))
    )
    expect(rendus.filter(Boolean)).toEqual(['conv-99'])
    expect(await lireReleves(donnees)).toHaveLength(7)
    expect(envoyer).toHaveBeenCalledOnce()
    const [fil, prompt] = envoyer.mock.calls[0]
    expect(fil).toBe('conv-99')
    // Écrit par l'app : jamais pris pour une demande de l'utilisateur, donc jamais publié en son nom.
    expect(estUneRepriseAutomatique(prompt)).toBe(true)
    expect(prompt).toContain('fil-trop-long')
  })

  it('un lot de plan est long par construction : mesuré, jamais compté « sans fin »', async () => {
    const long = {
      ts: new Date(T0).toISOString(),
      kind: 'chat-usage',
      costUsd: 6,
      durationMs: 45 * 60_000,
      model: 'opus',
      reasoningEffort: 'low',
      derniereEntree: 400_000
    }
    const d = deps({
      activite: async (fil) => [{ ...long, turnId: `tour-${fil}` }],
      envoyerTour: undefined
    })
    await rendementEnFinDeTache(d, tache('conv-1', { lotDePlan: true }))
    await rendementEnFinDeTache(d, tache('conv-2', { lotDePlan: false }))
    const causes = new Map((await lireReleves(donnees)).map((r) => [r.fil, r.causes]))
    // Les autres causes d'un lot restent des gaspillages.
    expect(causes.get('conv-1')).toEqual(['fil-trop-long'])
    expect(causes.get('conv-2')).toEqual(['fil-trop-long', 'tour-sans-fin'])
    expect((await lireReleves(donnees)).map((r) => r.minutes)).toEqual([45, 45])
  })

  it('ne se mesure pas lui-même, et se tait si la skill est éteinte ou le tour arrêté', async () => {
    await ajouterReleves(donnees, serie(5, T0 - JOUR, { causes: ['fil-trop-long'] }))
    const d = deps()
    expect(await rendementEnFinDeTache(d, tache('conv-1'))).toBe('conv-99')
    const mesures = (await lireReleves(donnees)).length
    await rendementEnFinDeTache(d, tache('conv-99'))
    await rendementEnFinDeTache(d, tache('conv-2', { annule: true }))
    await rendementEnFinDeTache(deps({ actif: () => false }), tache('conv-3'))
    expect(await lireReleves(donnees)).toHaveLength(mesures)
    expect(await lirePassages(donnees)).toHaveLength(1)
  })

  describe('le résultat d’un passage en coulisses', () => {
    const lancer = async (): Promise<ReturnType<typeof deps>> => {
      await ajouterReleves(donnees, serie(5, T0 - JOUR, { causes: ['fil-trop-long'] }))
      const d = deps()
      await rendementEnFinDeTache(d, tache('conv-1'))
      return d
    }

    it('se dit une seule fois, à la fin de la tâche suivante', async () => {
      const d = await lancer()
      expect(await annonceDuPassage(donnees, 'conv-2')).toBeUndefined()
      await ecrireLeviers(donnees, [levier({ membre: 'résumé des\n longs fils' })])
      await rendementEnFinDeTache(d, tache('conv-99'))
      expect(await annonceDuPassage(donnees, 'conv-2')).toBe('levier posé : résumé des longs fils')
      // Son propre fil n'est lu par personne : l'y afficher perdrait l'annonce.
      expect(await annonceDuPassage(donnees, 'conv-99')).toBeUndefined()
      // Une tâche dont la réponse n'a pas de bloc de fin ne l'a pas montrée : elle attend la suivante.
      await rendementEnFinDeTache(d, tache('conv-2', { reponse: 'Bonjour.' }))
      expect(await annonceDuPassage(donnees, 'conv-3')).toBeDefined()
      await rendementEnFinDeTache(
        d,
        tache('conv-3', { reponse: `2. Rendement — 2 min · ${EN_COULISSES}levier posé` })
      )
      expect(await annonceDuPassage(donnees, 'conv-4')).toBeUndefined()
    })

    it('ne dit pas « posé » d’un code qui attend un accord', async () => {
      const d = await lancer()
      await ecrireLeviers(donnees, [levier()])
      await rendementEnFinDeTache(d, tache('conv-99', { travailRetenu: async () => true }))
      expect(await annonceDuPassage(donnees, 'conv-2')).toBe(
        'levier prêt : résumé à 300 000 · code à valider dans conv-99'
      )
    })

    it('dit aussi un passage sans levier, ou coupé', async () => {
      const d = await lancer()
      await rendementEnFinDeTache(d, tache('conv-99'))
      expect(await annonceDuPassage(donnees, 'conv-2')).toContain('aucun levier posé')
      await rendementEnFinDeTache(d, tache('conv-99', { ok: false }))
      expect(await annonceDuPassage(donnees, 'conv-2')).toContain('analyse interrompue')
    })
  })

  it('garde sans rien payer un levier qui a gagné', async () => {
    await ecrireLeviers(donnees, [levier()])
    await ajouterReleves(donnees, [
      ...serie(30, T0 - 6 * JOUR, { usd: 10 }),
      ...serie(30, T0 - 2 * JOUR, { usd: 2 })
    ])
    const d = deps()
    await rendementEnFinDeTache(d, tache('conv-1'))
    expect((await lireLeviers(donnees))[0]).toMatchObject({ verdict: 'gagne' })
    expect(d.envoyerTour).not.toHaveBeenCalled()
  })
})
