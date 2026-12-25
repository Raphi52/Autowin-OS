// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  phraseDuRefus,
  refusDePublication,
  REGLAGE_INCOMPLET
} from '../../../shared/echec-publication'
import { ChatMessageRow } from './ChatMessageRow'
import type { Msg } from './chat-view-types'

const phrase = (detail: string): string =>
  phraseDuRefus(refusDePublication({ status: 'skipped', reason: 'publication-interdite', detail })!)

/** La vraie ligne du fil, avec le réglage tenu par un faux processus principal. */
async function rendre(
  texte: string,
  reglage: { enabled: boolean; gitApresFil: boolean },
  echec = false
): Promise<{ hote: HTMLElement; bouton: () => HTMLButtonElement | null }> {
  vi.stubGlobal(
    'api',
    Object.assign(window.api ?? {}, {
      getAutoClose: async () => ({ ...reglage }),
      setAutoClose: async (enabled: boolean) => ({ ...Object.assign(reglage, { enabled }) }),
      setGitApresFil: async (gitApresFil: boolean) => {
        if (echec) throw new Error('disque plein')
        return { ...Object.assign(reglage, { gitApresFil }) }
      }
    })
  )
  const hote = document.createElement('div')
  document.body.appendChild(hote)
  const message = {
    role: 'assistant',
    parts: [{ kind: 'text', text: texte }],
    done: true,
    messageId: 'm1'
  } as unknown as Msg
  await act(async () => {
    createRoot(hote).render(
      createElement(ChatMessageRow, { message, conversationId: 'A' } as never)
    )
  })
  return {
    hote,
    bouton: () => hote.querySelector<HTMLButtonElement>('[data-testid="activer-publication-auto"]')
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('bouton « Activer » sous l’avis du réglage de publication', () => {
  it('n’allume rien tout seul, puis allume les deux accords au clic', async () => {
    const reglage = { enabled: true, gitApresFil: false }
    const { hote, bouton } = await rendre(phrase(REGLAGE_INCOMPLET), reglage)
    expect(bouton()?.textContent).toBe('Activer la publication auto')
    expect(reglage).toEqual({ enabled: true, gitApresFil: false })
    await act(async () => bouton()!.click())
    expect(reglage).toEqual({ enabled: true, gitApresFil: true })
    expect(bouton()).toBeNull()
    expect(hote.textContent).toContain('Publication auto activée')
  })

  it('un réglage non enregistré se dit, et le bouton reste', async () => {
    const reglage = { enabled: true, gitApresFil: false }
    const { hote, bouton } = await rendre(phrase(REGLAGE_INCOMPLET), reglage, true)
    await act(async () => bouton()!.click())
    expect(bouton()).not.toBeNull()
    expect(hote.textContent).toContain('Impossible de conserver ce réglage')
  })

  it('un vrai refus n’a pas de bouton : aucun réglage ne le lève', async () => {
    const texte = phrase('publication interdite par une demande du fil')
    expect(texte).toMatch(/^⛔ Envoi refusé/)
    const { bouton } = await rendre(texte, { enabled: true, gitApresFil: false })
    expect(bouton()).toBeNull()
  })
})
