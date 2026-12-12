import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BrainTrace } from '../activity/brain-trace-spool'
import {
  EN_TETE_EXTRAITS,
  decouperExtraitsNotesProches,
  extraireNotesProches,
  type Condenseur
} from './brain-condenseur'
import { createBrainTitresDuTour } from './brain-titres-du-tour'
import { POINT_EXTRAITS_NOTES_PROCHES, creerExtraitsNotesProches } from './notes-proches-extraits'

/*
 * Les notes proches arrivaient en CHEMINS seuls, une sur trois hors sujet. Le petit modèle les trie
 * maintenant EN PARALLÈLE du tour (11 à 12 s par appel, mesuré le 12/12) : ces tests tiennent que
 * le tour ne l'attend pas, que seuls des chemins de la liste sortent, et qu'une panne ne dépose rien.
 */
const NOTES = [
  { path: 'knowledge/lessons/a.md', texte: 'note A : le port est 8765' },
  { path: 'perso:knowledge/domain/b.md', texte: 'note B : sans rapport' },
  { path: 'knowledge/decisions/c.md', texte: 'note C : choix de Haiku' }
]

describe('extraireNotesProches — la réponse du petit modèle', () => {
  it('garde les notes utiles avec leur extrait, dans l’ordre rendu', async () => {
    const trier = vi.fn<Condenseur>(async () => '[3]\n- Haiku choisi\n[1]\n- port 8765')
    const bloc = await extraireNotesProches('quel port ?', NOTES, trier, 'conv-1')
    expect(bloc).toBe(
      [
        EN_TETE_EXTRAITS,
        '- knowledge/decisions/c.md\n- Haiku choisi',
        '- knowledge/lessons/a.md\n- port 8765',
        '(`brain_read` pour la note entière.)'
      ].join('\n')
    )
    const [charge, fil, tache] = trier.mock.calls[0]
    expect(tache).toBe('notesProches')
    expect(fil).toBe('conv-1')
    expect(charge).toContain('MESSAGE : quel port ?')
    expect(charge).toContain('[2] perso:knowledge/domain/b.md')
  })

  it('aucune note utile : rien', async () => {
    expect(await extraireNotesProches('q', NOTES, async () => 'AUCUN_RAPPORT')).toBe('')
  })

  it('une réponse illisible jette : l’appelant ne dépose rien', async () => {
    await expect(extraireNotesProches('q', NOTES, async () => 'je ne sais pas')).rejects.toThrow(
      'illisible'
    )
  })

  it('un numéro hors liste, en double ou vide ne sort jamais', () => {
    expect(decouperExtraitsNotesProches('[9]\n- x\n[1]\n- a\n[1]\n- encore\n[2]\n', 3)).toEqual([
      { indice: 0, extrait: '- a' }
    ])
  })
})

describe('creerExtraitsNotesProches — lire, trier, déposer', () => {
  function monter(trier: Condenseur | undefined) {
    const deposes: Array<{ fil: string; texte: string }> = []
    const traces: BrainTrace[] = []
    const extraits = creerExtraitsNotesProches({
      lire: async (path) => NOTES.find((n) => n.path === path)?.texte,
      trieur: () => trier,
      deposer: (fil, texte) => deposes.push({ fil, texte }),
      onBrainTrace: (t) => traces.push(t)
    })
    const titres = NOTES.map((n) => ({ path: n.path, title: n.path }))
    return { extraits, deposes, traces, titres }
  }

  it('dépose le bloc pour le fil et trace les notes réellement servies', async () => {
    const { extraits, deposes, traces, titres } = monter(async () => '[1]\n- port 8765')
    await extraits(titres, 'quel port ?', { conversationId: 'conv-1', turnId: 't-1' })
    expect(deposes).toHaveLength(1)
    expect(deposes[0].fil).toBe('conv-1')
    expect(deposes[0].texte).toContain('- knowledge/lessons/a.md\n- port 8765')
    expect(traces[0]).toMatchObject({
      point: POINT_EXTRAITS_NOTES_PROCHES,
      status: 'found',
      turnId: 't-1',
      notes: ['knowledge/lessons/a.md']
    })
  })

  it('panne du petit modèle : rien de déposé, la trace le dit', async () => {
    const { extraits, deposes, traces, titres } = monter(async () => {
      throw new Error('529')
    })
    await extraits(titres, 'q', { conversationId: 'conv-1' })
    expect(deposes).toHaveLength(0)
    expect(traces[0]).toMatchObject({ status: 'unavailable', injectedChars: 0 })
  })

  it('sans petit modèle câblé : aucun appel, aucune trace', async () => {
    const { extraits, deposes, traces, titres } = monter(undefined)
    await extraits(titres, 'q', { conversationId: 'conv-1' })
    expect(deposes).toHaveLength(0)
    expect(traces).toHaveLength(0)
  })
})

describe('le tour n’attend pas le tri', () => {
  beforeEach(() => vi.stubEnv('AUTOWIN_BRAIN_CORPUS', '*'))
  afterEach(() => vi.unstubAllEnvs())

  it('rend les chemins tout de suite, puis lance le tri avec les notes servies', async () => {
    let finirLeTri: () => void = () => undefined
    const apresTitres = vi.fn(
      () =>
        new Promise<void>((r) => {
          finirLeTri = r
        })
    )
    const titres = createBrainTitresDuTour({
      retrieve: async () => ({
        context: 'liste',
        status: 'found',
        navigation: {
          query: 'q',
          minDense: 0.25,
          candidates: [
            {
              rank: 1,
              path: 'knowledge/lessons/a.md',
              type: 'lesson',
              denseCos: 0.7,
              retained: true
            }
          ]
        }
      }),
      onBrainTrace: () => undefined,
      apresTitres
    })
    const bloc = await titres('pourquoi le watchdog Teams ne répond pas', {
      conversationId: 'conv-1',
      turnId: 't-1'
    })
    expect(bloc).toContain('knowledge/lessons/a.md')
    await vi.waitFor(() => expect(apresTitres).toHaveBeenCalledTimes(1))
    expect(apresTitres).toHaveBeenCalledWith(
      [{ path: 'knowledge/lessons/a.md', title: 'knowledge/lessons/a.md' }],
      'pourquoi le watchdog Teams ne répond pas',
      { conversationId: 'conv-1', turnId: 't-1' }
    )
    finirLeTri()
  })
})
