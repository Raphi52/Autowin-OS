import { describe, expect, it } from 'vitest'
import type { Message } from '../providers/types'
import { messageDuTour } from './message-du-tour'

/**
 * « GO », « OK », « VAS-Y » : LA CIBLE EST JOINTE PAR LE CODE (revue règle par règle, 2026-11-06).
 *
 * Avant, seule une règle du bloc style disait au modèle qu'un « go » est l'ordre d'exécuter la
 * rubrique « 👉 Recommandé » de sa dernière clôture, ou la demande d'un tour interrompu ; ses ~1 100
 * caractères partaient à chaque message pour un cas rare. Le message d'ouverture du tour joint
 * maintenant cette cible lui-même, lue dans l'historique, et seulement sur une relance sans objet.
 */
const ouverture = (history: Message[]): string =>
  messageDuTour({
    history,
    conversationId: undefined,
    workspaceDuTour: '',
    resumeSessionId: undefined,
    snapshot: {},
    retrievedContext: '',
    tourCoupePourCeMessage: undefined,
    lectureRetenue: undefined,
    bus: {} as never,
    growDejaEnvoye: new Set(),
    rappelDejaEnvoye: new Map(),
    dernierEtatPousse: new Map(),
    consommerCompteRendu: () => undefined
  }).blocsDuTour.find((bloc) => bloc.name === 'relanceSansCible')?.text ?? ''

const CLOTURE =
  'J’ai corrigé le tri.\n\n✅ Fait\n1. Tri corrigé — test vert.\n📍 Maintenant\nLe rail trie par date.\n' +
  '⏳ Reste à faire\nAucune limite connue.\n👉 Recommandé : Relancer le test de ChatComposer sur le thème clair.\n' +
  'AUTOWIN_PROMPT_V1: [85] Relance le test de ChatComposer sur le thème clair.'

describe('relance sans cible : le message du tour joint la suite désignée', () => {
  it('« go » après une clôture : la formulation explicite du bouton a priorité', () => {
    const texte = ouverture([
      { role: 'user', content: 'corrige le tri du rail' },
      { role: 'assistant', content: CLOTURE },
      { role: 'user', content: 'go' }
    ])
    expect(texte).toContain('RELANCE SANS CIBLE')
    expect(texte).toContain('Relance le test de ChatComposer sur le thème clair.')
    expect(texte).not.toContain('AUTOWIN_PROMPT_V1: [85] Relance le test de ChatComposer')
  })

  const go = (content: string) =>
    ouverture([
      { role: 'assistant', content },
      { role: 'user', content: 'go' }
    ])

  it('lit la dernière rubrique complète y compris au format Markdown sur plusieurs lignes', () => {
    const texte = go(
      '👉 Recommandé : Relis A\r\n### **👉 Recommandé**\r\n- Relis **le rapport**\r\net vérifie les tests.\r\n👉 Recommandé\r\nAUTOWIN_BESOIN_V1: suite'
    )
    expect(texte).toContain('Relis le rapport et vérifie les tests.')
    expect(texte).not.toContain('Relis A')
  })

  it.each(['[15]', '[59]', '[101]', '[abc]'])(
    'ne ressuscite pas une note %s sous la rubrique',
    (note) => {
      expect(go('👉 Recommandé : Relis A\nAUTOWIN_PROMPT_V1: ' + note + ' Relis A')).toBe('')
    }
  )

  it.each([
    '> 👉 Recommandé : Relis A',
    '~~~html-render\n👉 Recommandé : Relis A\n~~~',
    '👉 Recommandé : Relis A\nAUTOWIN_FIN_V1'
  ])('aucun ordre à partir de %s', (reponse) => {
    expect(go(reponse)).toBe('')
  })

  it('ne transforme pas un texte partiel en consigne', () => {
    const reponse = {
      role: 'assistant' as const,
      content: 'AUTOWIN_PROMPT_V1: [95] Relis A',
      arrete: true
    }
    expect(ouverture([reponse, { role: 'user', content: 'go' }])).toBe('')
  })

  it.each([
    ['«', '»'],
    ['«\nIl dit « Bonjour ».', '»'],
    ['<blockquote>', '</blockquote>'],
    ['<pre><code>', '</code></pre>'],
    ['<!--', '-->']
  ])('go conserve la vraie suite après une proposition ou une fin citée dans %s', (debut, fin) => {
    const citer = (texte: string) => [debut, texte, fin].join('\n')
    const suite = '\nAUTOWIN_PROMPT_V1: [80] Relis les tests.'
    expect(go(citer('AUTOWIN_PROMPT_V1: [95] Relis le rapport.') + suite)).toContain(
      'Relis les tests.'
    )
    expect(go(citer('AUTOWIN_FIN_V1') + suite)).toContain('Relis les tests.')
    expect(go(citer('👉 Recommandé\nRelis le rapport.'))).toBe('')
  })

  it('« vas-y » après un tour resté sans réponse : la demande abandonnée est jointe', () => {
    const texte = ouverture([
      { role: 'user', content: 'ajoute un tri par date dans le rail de l’Observatoire' },
      { role: 'user', content: 'vas-y' }
    ])
    expect(texte).toContain('RELANCE SANS CIBLE')
    expect(texte).toContain('ajoute un tri par date dans le rail de l’Observatoire')
  })

  it('jumeau accepté : un message qui nomme son objet ne reçoit rien', () => {
    const texte = ouverture([
      { role: 'assistant', content: CLOTURE },
      { role: 'user', content: 'reprends le découpage de index.ts' }
    ])
    expect(texte).not.toContain('RELANCE SANS CIBLE')
  })

  it('jumeau accepté : « ok » sans suite désignée ne fabrique aucune cible', () => {
    const texte = ouverture([
      { role: 'assistant', content: 'Bonjour, que veux-tu faire ?' },
      { role: 'user', content: 'ok' }
    ])
    expect(texte).not.toContain('RELANCE SANS CIBLE')
  })
})
