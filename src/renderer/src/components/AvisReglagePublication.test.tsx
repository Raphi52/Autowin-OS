// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEMANDE_INTROUVABLE,
  phraseDuRefus,
  promptPublierLeFil,
  refusDePublication,
  REGLAGE_INCOMPLET
} from '../../../shared/echec-publication'
import { askReponseDuFil } from './chat-message-keys'
import { ChatMessageRow } from './ChatMessageRow'
import type { Msg } from './chat-view-types'

const phrase = (detail: string): string =>
  phraseDuRefus(refusDePublication({ status: 'skipped', reason: 'publication-interdite', detail })!)

/** La vraie ligne du fil, avec le réglage tenu par un faux processus principal. */
async function rendre(
  texte: string,
  reglage: { enabled: boolean; gitApresFil: boolean },
  { echec = false, suite }: { echec?: boolean; suite?: string } = {}
): Promise<{
  hote: HTMLElement
  bouton: () => HTMLButtonElement | null
  publier: () => HTMLButtonElement | null
  envoyer: ReturnType<typeof vi.fn>
}> {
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
  const envoyer = vi.fn()
  const fil = [message, ...(suite ? [{ role: 'user', content: suite } as unknown as Msg] : [])]
  await act(async () => {
    createRoot(hote).render(
      createElement(ChatMessageRow, {
        message,
        conversationId: 'A',
        askReponse: askReponseDuFil(fil, 0),
        onAnswerAsk: envoyer
      } as never)
    )
  })
  return {
    hote,
    envoyer,
    publier: () => hote.querySelector<HTMLButtonElement>('[data-testid="publier-ce-travail"]'),
    bouton: () => hote.querySelector<HTMLButtonElement>('[data-testid="activer-publication-auto"]')
  }
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('l’app demande s’il faut publier, au lieu de laisser le travail bloqué', () => {
  it('« Publier ce travail » envoie le /git du fil, une fois, sans toucher au réglage', async () => {
    const reglage = { enabled: true, gitApresFil: false }
    const { hote, bouton, publier, envoyer } = await rendre(phrase(REGLAGE_INCOMPLET), reglage)
    expect(hote.textContent).toContain('Tu veux le publier ?')
    expect(envoyer).not.toHaveBeenCalled()
    const clic = publier()!
    await act(async () => {
      clic.click()
      clic.click()
    })
    expect(envoyer).toHaveBeenCalledExactlyOnceWith(promptPublierLeFil('A'))
    expect(reglage).toEqual({ enabled: true, gitApresFil: false })
    expect([publier(), bouton()]).toEqual([null, null])
    expect(hote.textContent).toContain('Publication demandée')
  })

  it('« Toujours » allume les deux accords et publie aussi ce qui attend', async () => {
    const reglage = { enabled: true, gitApresFil: false }
    const { hote, bouton, envoyer } = await rendre(phrase(REGLAGE_INCOMPLET), reglage)
    expect(hote.textContent).toContain('tous tes projets')
    expect(reglage).toEqual({ enabled: true, gitApresFil: false })
    await act(async () => bouton()!.click())
    expect(reglage).toEqual({ enabled: true, gitApresFil: true })
    expect(envoyer).toHaveBeenCalledExactlyOnceWith(promptPublierLeFil('A'))
    expect(bouton()).toBeNull()
    expect(hote.textContent).toContain('Publication auto activée')
  })

  it('réglage allumé mais aucune demande retrouvée : la même offre, sans « Toujours »', async () => {
    const texte = phrase(DEMANDE_INTROUVABLE)
    expect(texte).not.toContain('⛔')
    const { bouton, publier } = await rendre(texte, { enabled: true, gitApresFil: true })
    expect(publier()?.textContent).toBe('Publier ce travail')
    expect(bouton()).toBeNull()
  })

  it.each([
    { suite: '/git', close: true },
    { suite: 'Corrige aussi le titre', close: false }
  ])('un message suivant « $suite » ferme la question : $close', async ({ suite, close }) => {
    const { publier } = await rendre(
      phrase(REGLAGE_INCOMPLET),
      { enabled: true, gitApresFil: false },
      { suite }
    )
    expect(publier() === null).toBe(close)
  })

  it('un réglage non enregistré se dit, et le bouton reste', async () => {
    const reglage = { enabled: true, gitApresFil: false }
    const { hote, bouton, envoyer } = await rendre(phrase(REGLAGE_INCOMPLET), reglage, {
      echec: true
    })
    await act(async () => bouton()!.click())
    expect(bouton()).not.toBeNull()
    expect(envoyer).not.toHaveBeenCalled()
    expect(hote.textContent).toContain('Impossible de conserver ce réglage')
  })

  it('un vrai refus n’a pas de bouton : aucun réglage ne le lève', async () => {
    const texte = phrase('publication interdite par une demande du fil')
    expect(texte).toMatch(/^⛔ Envoi refusé/)
    const { bouton, publier } = await rendre(texte, { enabled: true, gitApresFil: false })
    expect([bouton(), publier()]).toEqual([null, null])
  })
})
