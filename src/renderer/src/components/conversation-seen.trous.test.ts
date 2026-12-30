import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ecrireConversationsVues,
  estNonVue,
  lireConversationsVues,
  marquerVue
} from './conversation-seen'
import { colonnesPour } from './chat-mosaic-grille'

const rendre = (brut: string | null): { getItem: () => string | null } => ({ getItem: () => brut })
afterEach(() => vi.useRealTimers())

describe('conversations vues', () => {
  it('non vue dès la milliseconde qui suit la dernière visite, jamais à égalité', () => {
    expect(estNonVue({ id: 'a', updatedAt: 6 }, { a: 5 })).toBe(true)
    expect(estNonVue({ id: 'a', updatedAt: 5 }, { a: 5 })).toBe(false)
    expect(estNonVue({ id: 'b', updatedAt: 1 }, { a: 5 })).toBe(true)
    expect(estNonVue({ id: 'b' }, {})).toBe(false)
  })

  it('la visite avance, ne recule jamais, et vaut maintenant sans date', () => {
    const vues = { a: 5 }
    expect(marquerVue(vues, 'a', 5)).toBe(vues)
    expect(marquerVue(vues, 'a', 4)).toBe(vues)
    expect(marquerVue(vues, 'a', 6)).toEqual({ a: 6 })
    expect(marquerVue(vues, 'b', 1)).toEqual({ a: 5, b: 1 })
    vi.useFakeTimers({ now: 900 })
    expect(marquerVue(vues, 'b')).toEqual({ a: 5, b: 900 })
  })

  it('un stockage absent, abîmé ou d’une autre forme vaut aucune visite', () => {
    for (const brut of [null, '', '{abîmé', '[1]', '3', 'null'])
      expect(lireConversationsVues(rendre(brut))).toEqual({})
    expect(lireConversationsVues()).toEqual({})
    const interdit = {
      getItem: (): never => {
        throw new Error('interdit')
      }
    }
    expect(lireConversationsVues(interdit)).toEqual({})
  })

  it('ne garde que les dates lisibles', () => {
    expect(lireConversationsVues(rendre('{"a":5,"b":"hier","c":1e999}'))).toEqual({ a: 5 })
  })

  it('ce qui est écrit se relit, et un stockage plein ne casse rien', () => {
    const tenu = new Map<string, string>()
    const boite = {
      getItem: (cle: string) => tenu.get(cle) ?? null,
      setItem: (cle: string, v: string) => void tenu.set(cle, v)
    }
    ecrireConversationsVues({ a: 5 }, boite)
    expect(lireConversationsVues(boite)).toEqual({ a: 5 })
    const plein = {
      setItem: (): never => {
        throw new Error('plein')
      }
    }
    expect(() => ecrireConversationsVues({ a: 5 }, plein)).not.toThrow()
  })

  it('la mosaïque passe à deux colonnes dès deux fenêtres, à trois dès cinq', () => {
    expect([0, 1, 2, 4, 5].map(colonnesPour)).toEqual([1, 1, 2, 2, 3])
  })
})
