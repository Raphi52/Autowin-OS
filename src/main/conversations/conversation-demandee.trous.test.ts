import { describe, expect, it } from 'vitest'
import {
  conversationRecenteEquivalente,
  FENETRE_DOUBLON_MS,
  titreDeConversationDemandee,
  type ConversationCandidate
} from './conversation-demandee'
import { LONGUEUR_TITRE } from '../../shared/titre-sans-homonyme'

/** Les bornes du double envoi : un doublon raté crée deux fils, un faux doublon en fait perdre un. */
describe('le même geste envoyé deux fois', () => {
  const NEE = 1_000_000
  const conv = (champs: Partial<ConversationCandidate> = {}): ConversationCandidate => ({
    id: 'conv-1',
    title: 'Range le menu',
    provider: 'claude',
    createdAt: NEE,
    ...champs
  })
  const trouver = (
    maintenant: number,
    existantes = [conv()],
    champs: { title?: string; provider?: string; fenetreMs?: number } = {}
  ): string | undefined =>
    conversationRecenteEquivalente(existantes, {
      title: 'Range le menu',
      provider: 'claude',
      maintenant,
      ...champs
    })?.id

  it('dans la même milliseconde et jusqu’à la fin de la fenêtre ; ni avant, ni après', () => {
    expect(trouver(NEE)).toBe('conv-1')
    expect(trouver(NEE + FENETRE_DOUBLON_MS)).toBe('conv-1')
    expect(trouver(NEE + FENETRE_DOUBLON_MS + 1)).toBeUndefined()
    expect(trouver(NEE - 1)).toBeUndefined()
  })

  it('une fenêtre demandée remplace celle par défaut, même nulle', () => {
    expect(trouver(NEE + 11, undefined, { fenetreMs: 10 })).toBeUndefined()
    expect(trouver(NEE + 10, undefined, { fenetreMs: 10 })).toBe('conv-1')
    expect(trouver(NEE + 1, undefined, { fenetreMs: 0 })).toBeUndefined()
  })

  it('entre deux doublons, rend le plus récent, quel que soit leur ordre', () => {
    const deux = [conv({ id: 'a', createdAt: NEE }), conv({ id: 'b', createdAt: NEE + 5 })]
    expect(trouver(NEE + 9, deux)).toBe('b')
    expect(trouver(NEE + 9, [...deux].reverse())).toBe('b')
  })

  it('un fil sans fournisseur, sans date ou sans titre n’est pas pris pour un doublon', () => {
    expect(trouver(NEE, [conv({ provider: undefined })])).toBeUndefined()
    expect(trouver(NEE, [conv({ provider: undefined })], { provider: '' })).toBe('conv-1')
    expect(trouver(NEE, [conv({ createdAt: undefined })])).toBeUndefined()
    expect(trouver(NEE, [conv({ title: undefined as unknown as string })])).toBeUndefined()
    expect(trouver(NEE, [conv({ title: '…' })], { title: '…' })).toBeUndefined()
  })
})

describe('le titre pris dans le message', () => {
  it('un titre qui tient pile reste entier, un signe de plus le coupe', () => {
    expect(titreDeConversationDemandee(undefined, 'b'.repeat(LONGUEUR_TITRE))).not.toContain('…')
    expect(titreDeConversationDemandee(undefined, 'b'.repeat(LONGUEUR_TITRE + 1))).toBe(
      `${'b'.repeat(LONGUEUR_TITRE)}…`
    )
  })
})
