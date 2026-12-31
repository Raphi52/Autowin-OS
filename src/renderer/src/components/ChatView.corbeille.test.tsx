// @vitest-environment happy-dom
/**
 * La corbeille des conversations à l'écran : une suppression (un fil ou un lot) n'affiche aucun avis,
 * la carte Corbeille restaure (brouillon compris) ou efface pour de bon. La carte de
 * suppression reste ouverte et dit pourquoi quand le fil n'a pas pu partir.
 */
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

let harness: ChatHarness | null = null
beforeAll(installRafShim)
beforeEach(() => window.localStorage.clear())
afterEach(async () => {
  await harness?.unmount()
  harness = null
  document.body.replaceChildren()
})

const attendre = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve()
    await new Promise((fin) => setTimeout(fin, 5))
  })

const trouver = (selecteur: string, texte?: string): HTMLElement => {
  const el = [...document.querySelectorAll<HTMLElement>(selecteur)].find(
    (e) => !texte || e.textContent?.includes(texte)
  )
  if (!el) throw new Error(`introuvable : ${selecteur} ${texte ?? ''}`)
  return el
}
const cliquer = async (selecteur: string, texte?: string): Promise<void> => {
  const el = trouver(selecteur, texte)
  await act(async () => el.click())
  await attendre()
}
const ligne = (id: string): string => `.conv-item[data-conversation-id="${id}"]`

/** Une app qui tient sa liste et sa corbeille en mémoire. */
function app(ids: string[], surcharge: Record<string, unknown> = {}) {
  const liste = new Map(ids.map((id) => [id, conversation(id)]))
  const poubelle = new Map<string, Record<string, unknown>>()
  const jeter = (id: string): boolean => {
    const fil = liste.get(id)
    if (!fil) return false
    liste.delete(id)
    poubelle.set(id, fil)
    return true
  }
  const api = chatApi({
    conversations: vi.fn(async () => [...liste.values()]),
    conversation: vi.fn(async (id: string) => liste.get(id)),
    conversationsRemove: vi.fn(async (id: string) => jeter(id)),
    conversationsRemoveMany: vi.fn(async (lot: string[]) => ({
      removed: lot.filter(jeter),
      echecs: []
    })),
    conversationsCorbeille: vi.fn(async () => ({
      fils: [...poubelle.values()].map((fil) => ({
        id: fil.id,
        titre: fil.title,
        messages: 3,
        supprimeLe: Date.parse('2026-12-25T12:00:00Z'),
        joursRestants: 29
      })),
      illisibles: []
    })),
    conversationsRestaurer: vi.fn(async (id: string) => {
      const fil = poubelle.get(id)
      if (!fil) return { ok: false, raison: 'absent' }
      poubelle.delete(id)
      liste.set(id, fil)
      return { ok: true }
    }),
    conversationsEffacerDefinitivement: vi.fn(async (id: string) => poubelle.delete(id)),
    ...surcharge
  })
  return { api: api as Record<string, ReturnType<typeof vi.fn>>, liste, poubelle }
}

async function demanderSuppression(id: string): Promise<void> {
  await cliquer(`${ligne(id)} .conv-menu-trigger`)
  await cliquer('.conv-menu-pop button[role="menuitem"]', 'Supprimer')
}

async function selectionner(ids: string[]): Promise<void> {
  await cliquer(`${ligne(ids[0])} .conv-menu-trigger`)
  await cliquer('[data-testid="conv-menu-select-mode"]')
  for (const id of ids.slice(1)) await cliquer(`${ligne(id)} input[type="checkbox"]`)
  await cliquer('.conv-bulk-del')
}

describe('après une suppression', () => {
  it('le fil part sans aucun avis à l’écran', async () => {
    const { api, liste } = app(['A', 'B'])
    harness = await mountChat(api)
    await demanderSuppression('A')
    await cliquer('.delete-confirm-gel')
    expect(liste.has('A')).toBe(false)
    expect(document.querySelector('.delete-confirm-layer')).toBeNull()
    expect(document.body.textContent).not.toContain('dans la corbeille')
  })

  it('un lot part sans aucun avis à l’écran', async () => {
    const { api, liste } = app(['A', 'B', 'C'])
    harness = await mountChat(api)
    await selectionner(['A', 'B'])
    await cliquer('.delete-confirm-gel')
    expect([...liste.keys()]).toEqual(['C'])
    expect(document.body.textContent).not.toContain('dans la corbeille')
  })
})

describe('une suppression qui échoue', () => {
  it('garde la carte d’un seul fil ouverte et dit pourquoi', async () => {
    const { api, liste } = app(['A', 'B'], {
      conversationsRemove: vi.fn().mockRejectedValue(new Error('disque plein'))
    })
    harness = await mountChat(api)
    await demanderSuppression('A')
    await cliquer('.delete-confirm-gel')
    expect(trouver('.delete-confirm-layer').textContent).toContain('disque plein')
    expect(liste.has('A')).toBe(true)
  })

  it('un lot à moitié parti nomme le fil resté', async () => {
    const { api } = app(['A', 'B', 'C'], {
      conversationsRemoveMany: vi.fn(async () => ({
        removed: ['A'],
        echecs: [{ id: 'B', raison: 'disque plein' }]
      }))
    })
    harness = await mountChat(api)
    await selectionner(['A', 'B'])
    await cliquer('.delete-confirm-gel')
    const carte = trouver('.delete-confirm-layer')
    expect(carte.querySelector('.c-danger')?.textContent).toContain('Conversation B (disque plein)')
  })
})

describe('la carte Corbeille', () => {
  it('montre le fil, ses jours restants, et le restaure', async () => {
    const { api } = app(['A', 'B'])
    harness = await mountChat(api)
    await demanderSuppression('A')
    await cliquer('.delete-confirm-gel')
    await cliquer('[data-testid="conv-corbeille"]')
    const texte = trouver('[data-testid="corbeille-carte"] li').textContent
    expect(texte).toContain('Conversation A')
    expect(texte).toContain('3 msg')
    expect(texte).toContain('25/12/2026')
    expect(texte).toContain('encore 29 jours')
    await cliquer('[data-testid="corbeille-restaurer"]')
    expect(document.querySelector(ligne('A'))).not.toBeNull()
    expect(trouver('[data-testid="corbeille-carte"]').textContent).toContain(
      'La corbeille est vide'
    )
  })

  it('restaurer rend aussi le texte pas encore envoyé', async () => {
    const { api } = app(['A', 'B'])
    harness = await mountChat(api)
    await cliquer(`${ligne('A')} .conv-pick`)
    await harness.type('un texte pas encore envoyé')
    await demanderSuppression('A')
    await cliquer('.delete-confirm-gel')
    await cliquer('[data-testid="conv-corbeille"]')
    await cliquer('[data-testid="corbeille-restaurer"]')
    await cliquer(`${ligne('A')} .conv-pick`)
    expect(harness.textarea().value).toBe('un texte pas encore envoyé')
  })

  it('n’efface pour de bon qu’au second clic', async () => {
    const { api, poubelle } = app(['A', 'B'])
    harness = await mountChat(api)
    await demanderSuppression('A')
    await cliquer('.delete-confirm-gel')
    await cliquer('[data-testid="conv-corbeille"]')
    await cliquer('[data-testid="corbeille-effacer"]')
    expect(api.conversationsEffacerDefinitivement).not.toHaveBeenCalled()
    await cliquer('[data-testid="corbeille-effacer"]', 'Confirmer')
    expect(api.conversationsEffacerDefinitivement).toHaveBeenCalledWith('A')
    expect(poubelle.size).toBe(0)
  })

  it('nomme les fichiers illisibles, dit un refus et se ferme par Échap', async () => {
    const { api } = app(['A'], {
      conversationsCorbeille: vi.fn(async () => ({
        fils: [{ id: 'Z', titre: 'Sans date', messages: 1 }],
        illisibles: ['conv-77.json']
      })),
      conversationsRestaurer: vi.fn(async () => ({ ok: false, raison: 'illisible' }))
    })
    harness = await mountChat(api)
    await cliquer('[data-testid="conv-corbeille"]')
    const carte = trouver('[data-testid="corbeille-carte"]')
    expect(carte.textContent).toContain('date inconnue')
    expect(carte.textContent).toContain('conv-77.json')
    await cliquer('[data-testid="corbeille-restaurer"]')
    expect(carte.querySelector('[role="alert"]')?.textContent).toContain('illisible')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(document.querySelector('[data-testid="corbeille-carte"]')).toBeNull()
  })
})
