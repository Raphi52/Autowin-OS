import { describe, expect, it } from 'vitest'
import { FLUX_LECTURE_RETENUE } from '../../../shared/lecture-retenue'
import {
  coalesceAssistantParts,
  groupAssistantActivity,
  stripAssistantThinking
} from './chat-view-activites'
import type { ChatPart } from './chat-view-types'

const t = (text: string, plus: object = {}): ChatPart =>
  ({ kind: 'text', text, ...plus }) as ChatPart
const action = (name: string, plus: object = {}): ChatPart =>
  ({ kind: 'action', name, ok: true, ...plus }) as ChatPart
const question = (q: string, id?: string, options: string[] = ['Oui', 'Non']): ChatPart =>
  action('ask', { actionId: id, data: { question: q, options } })
const piece = (name: string, plus: object = {}, source: object = { tool: 'capture' }): ChatPart =>
  ({ kind: 'artifact', artifact: { id: name, name, kind: 'image', source, ...plus } }) as ChatPart
const especes = (parts: ChatPart[]): string[] => groupAssistantActivity(parts).map((b) => b.kind)

describe('raisonnement masqué', () => {
  it.each([
    ['avant <think>secret\nsuite</think> après', 'avant  après'],
    ['<THINK type="x">a</think >reste', 'reste'],
    ['début reçu trop tard</think>réponse', 'réponse'],
    ['a</think>b</think>réponse', 'réponse'],
    ['réponse <think>en cours', 'réponse '],
    ['réponse <thi', 'réponse '],
    ['réponse <think foo', 'réponse '],
    ['caché</thi', ''],
    ['un <b>gras</b> normal', 'un <b>gras</b> normal']
  ])('%j → %j', (avant, apres) => expect(stripAssistantThinking(avant)).toBe(apres))
})

describe('parts de texte réunies', () => {
  it('le texte se réunit par ligne, une action le coupe, le vide disparaît', () => {
    expect(
      coalesceAssistantParts([t('a'), t('b'), action('lire'), t('  '), t('c')]).map((p) =>
        p.kind === 'text' ? p.text : p.kind
      )
    ).toEqual(['a\nb', 'action', '  \nc'])
    expect(coalesceAssistantParts([t('  '), t('<think>x</think>')])).toEqual([])
  })

  it('l’heure du bloc est celle de sa première part datée ; sans date, aucune', () => {
    expect(coalesceAssistantParts([t('a'), t('b', { at: 5 }), t('c', { at: 9 })])).toEqual([
      { kind: 'text', text: 'a\nb\nc', at: 5 }
    ])
    expect(coalesceAssistantParts([t('a')])).toEqual([{ kind: 'text', text: 'a' }])
  })

  it('un bloc de code coupé par une action garde son ouverture dans la suite seulement', () => {
    const [un, , deux] = coalesceAssistantParts([
      t('```js\nun()'),
      action('lire'),
      t('deux()\n```')
    ])
    expect(un).not.toHaveProperty('markdownContinuationPrefix')
    expect(deux).toHaveProperty('markdownContinuationPrefix', expect.stringContaining('```'))
  })

  it('la lecture retenue passe en tête, une seule fois, sans couper la réponse', () => {
    const lue = (texte: string, plus: object = {}): ChatPart =>
      t(texte, { streamId: FLUX_LECTURE_RETENUE, ...plus })
    expect(
      coalesceAssistantParts([t('a'), lue('  '), lue(' Lue ', { at: 3 }), lue('Autre'), t('b')])
    ).toEqual([
      { kind: 'text', text: 'Lue', lectureRetenue: true, at: 3 },
      { kind: 'text', text: 'a\nb' }
    ])
    expect(coalesceAssistantParts([lue('Lue')])).toEqual([
      { kind: 'text', text: 'Lue', lectureRetenue: true }
    ])
  })

  it('la lecture retenue ne décale pas la suite d’un bloc de code', () => {
    const parts = coalesceAssistantParts([
      t('Lue', { streamId: FLUX_LECTURE_RETENUE }),
      t('```js\nun()'),
      action('lire'),
      t('deux()\n```')
    ])
    expect(parts[1]).not.toHaveProperty('markdownContinuationPrefix')
    expect(parts[3]).toHaveProperty('markdownContinuationPrefix')
  })
})

describe('blocs visibles d’une réponse', () => {
  it('les actions qui se suivent se regroupent, un texte ouvre un autre groupe', () => {
    const blocs = groupAssistantActivity([action('a'), action('b'), t('x'), action('c')])
    expect(blocs.map((b) => (b.kind === 'activity' ? b.actions.length : b.kind))).toEqual([
      2,
      'text',
      1
    ])
  })

  it('une erreur garde son bloc', () => {
    expect(especes([{ kind: 'error', text: 'panne' } as unknown as ChatPart])).toEqual(['error'])
  })

  it('la lecture retenue n’est jamais lue comme un tableau', () => {
    const tableau = '```json\n[{"titre":"Une piste","url":"https://exemple.test"}]\n```'
    expect(especes([t(tableau, { streamId: FLUX_LECTURE_RETENUE })])).toEqual(['text'])
    expect(especes([t(tableau)])).toEqual(['candidats-pick'])
  })

  it('des candidats de veille gardent la synthèse qui les précède', () => {
    const texte = 'Synthèse.\n```json\n[{"titre":"Une piste","url":"https://exemple.test"}]\n```'
    const blocs = groupAssistantActivity([t(texte)])
    expect(blocs[0]).toMatchObject({ kind: 'text', text: 'Synthèse.' })
    expect(blocs[1]).toMatchObject({ kind: 'candidats-pick', texteScout: texte })
    expect(blocs[1]).not.toHaveProperty('deTableauScout')
  })

  it('seule la dernière question passe après le compte rendu', () => {
    const blocs = groupAssistantActivity([
      question('Une ?', 'q1'),
      t('milieu'),
      question('Deux ?', 'q2'),
      t('fin')
    ])
    expect(blocs.map((b) => (b.kind === 'ask-decision' ? b.askId : b.kind))).toEqual([
      'q1',
      'text',
      'text',
      'q2'
    ])
  })

  it('une question reposée remplace l’ancienne, à la casse et aux espaces près', () => {
    const blocs = groupAssistantActivity([
      question('On  garde ? ', 'q1'),
      question('Autre ?', 'q2'),
      question('on garde ?', 'q3', ['A', 'B'])
    ])
    expect(blocs.map((b) => (b.kind === 'ask-decision' ? b.askId : b.kind))).toEqual(['q2', 'q3'])
  })

  it('une question sans identifiant en reçoit un de sa position', () => {
    expect(groupAssistantActivity([t('x'), question('Q ?')]).at(-1)).toMatchObject({
      askId: 'ask:1'
    })
  })

  it('une question mal formée reste une activité dépliable', () => {
    expect(especes([action('ask', { data: { question: '' } })])).toEqual(['activity'])
  })
})

describe('pièces jointes et piles d’images', () => {
  it('deux images de suite s’empilent, la troisième rejoint la pile', () => {
    const blocs = groupAssistantActivity([
      piece('1.png'),
      piece('2.png'),
      piece('3.svg', { kind: 'vector' })
    ])
    expect(blocs).toHaveLength(1)
    expect(blocs[0]).toMatchObject({
      kind: 'artifact-pile',
      artifacts: [{ name: '1.png' }, { name: '2.png' }, { name: '3.svg' }]
    })
  })

  it('un texte, un document ou une image livrée ne s’empilent pas', () => {
    expect(especes([piece('1.png')])).toEqual(['artifact'])
    expect(especes([piece('1.png'), t('x'), piece('2.png')])).toEqual([
      'artifact',
      'text',
      'artifact'
    ])
    expect(especes([piece('1.png'), piece('a.pdf', { kind: 'pdf' }), piece('2.png')])).toEqual([
      'artifact',
      'artifact',
      'artifact'
    ])
    expect(especes([piece('1.png'), piece('2.png', { openInChat: true }), piece('3.png')])).toEqual(
      ['artifact', 'artifact', 'artifact']
    )
  })

  it('un fichier source modifié ne s’affiche pas, joint exprès il s’affiche', () => {
    const doc = { kind: 'text' }
    expect(especes([piece('a.ts', doc, { tool: 'file_change' })])).toEqual([])
    expect(
      especes([piece('a.md', doc, { tool: 'file_change', originalPath: 'src/a.ts' })])
    ).toEqual([])
    expect(especes([piece('a.ts', doc, { tool: 'joindre' })])).toEqual(['artifact'])
    expect(especes([piece('rapport.pdf', doc, { tool: 'file_change' })])).toEqual(['artifact'])
  })
})
