// @vitest-environment happy-dom
/**
 * Un tour en `failed` était une IMPASSE : la bulle ne portait qu'une part texte `⚠️ …`, sans
 * aucune action. Le bloc terminal (déjà présent pour `cancelled`/`interrupted`) couvre désormais
 * `failed` : libellé propre + « ↻ Renvoyer » + « ✎ Reprendre en précisant… ».
 *
 * Cas couvert ICI : les tours DÉJÀ PERSISTÉS en part texte `⚠️ …` (aucune part d'erreur
 * structurée). Les échecs produits en direct portent, eux, une part d'erreur qui embarque sa
 * propre barre d'actions — voir `ChatView.error-part.test.tsx`.
 */
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

// Le module REEL sert de base : le remplacer entierement faisait disparaitre `splitFinalSummary`,
// que `cloture-en-dernier.ts` importe d'ici — les 3 tests de ce fichier tombaient a l'import.
vi.mock('./Markdown', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

function filEnEchec(precisions: string[] = []) {
  return [
    { role: 'user', content: 'Demande témoin' },
    ...precisions.map((content) => ({ role: 'user', content, orientation: true })),
    {
      role: 'assistant',
      content: '⚠️ quota dépassé',
      parts: [{ kind: 'text', text: '⚠️ quota dépassé' }],
      status: 'failed'
    }
  ]
}

describe('ChatView — tour en échec (persisté en texte)', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    window.localStorage.clear()
    window.sessionStorage.clear()
    vi.restoreAllMocks()
  })

  async function ouvrirFil(messages: unknown[] = filEnEchec()) {
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    const resumePilotChat = vi.fn().mockResolvedValue({ ok: true, cancelled: false })
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A', messages)]),
        pilotChat,
        resumePilotChat
      })
    )
    await h.click('.conv-pick')
    return { pilotChat, resumePilotChat }
  }

  async function cliquerEtAttendreFin(selecteur: string): Promise<void> {
    await h!.click(selecteur)
    // La clôture attend deux images avant de libérer la saisie et deux avant de signaler la lecture.
    await act(async () => {
      for (let image = 0; image < 4; image++) {
        await new Promise<void>((fin) => requestAnimationFrame(() => fin()))
      }
    })
  }

  it('affiche un libellé terminal et les deux actions de reprise', async () => {
    await ouvrirFil()
    const terminal = h!.container.querySelector('.msg-terminal')
    expect(terminal).not.toBeNull()
    expect(terminal!.getAttribute('data-status')).toBe('failed')
    expect(terminal!.querySelector('.msg-terminal-text')?.textContent).toBe('Réponse en échec')
    expect(terminal!.querySelector('.msg-terminal-refine')).not.toBeNull()
    const labels = [...h!.container.querySelectorAll('.msg-terminal-action')].map((b) =>
      b.textContent?.trim()
    )
    expect(labels).toEqual(['↻ Renvoyer', '✎ Reprendre en précisant…'])
  })

  describe.each([
    { precisions: [], attendu: 'Demande témoin' },
    { precisions: ['Précision'], attendu: 'Précision' },
    { precisions: ['Précision', 'Dernière précision'], attendu: 'Dernière précision' },
    { precisions: ['/council Faux départ'], attendu: 'Demande témoin' },
    { precisions: ['Précision', '/council'], attendu: 'Précision' }
  ])('interventions $precisions', ({ precisions, attendu }) => {
    it('« ↻ Renvoyer » envoie une seule fois le dernier texte ordinaire', async () => {
      const { pilotChat, resumePilotChat } = await ouvrirFil(filEnEchec(precisions))
      expect(pilotChat).not.toHaveBeenCalled()
      expect(h!.container.querySelector('.msg-terminal-action')?.textContent).toBe('↻ Renvoyer')
      await cliquerEtAttendreFin('.msg-terminal-action')
      expect(resumePilotChat).not.toHaveBeenCalled()
      expect(pilotChat).toHaveBeenCalledTimes(1)
      const dernier = pilotChat.mock.calls[0][0].at(-1)
      expect(dernier).toMatchObject({ role: 'user', content: attendu })
      expect(dernier.council).toBeUndefined()
    })

    it('« ✎ Reprendre en précisant… » prépare ce même texte et le motif sans envoi', async () => {
      const { pilotChat, resumePilotChat } = await ouvrirFil(filEnEchec(precisions))
      expect(h!.textarea().value).toBe('')
      await h!.click('[data-testid="resume-refine"]')
      const value = h!.textarea().value
      expect(value.split('\n\n[reprise] ')[0]).toBe(attendu)
      expect(value).toContain('le tour précédent a échoué : quota dépassé')
      expect(pilotChat).not.toHaveBeenCalled()
      expect(resumePilotChat).not.toHaveBeenCalled()
    })
  })

  it('à la réouverture d’un conseil arrêté, seule la nouvelle saisie ordinaire part', async () => {
    const { pilotChat, resumePilotChat } = await ouvrirFil([
      { role: 'user', content: '/council Avis ?' },
      { role: 'user', content: 'Précision', orientation: true },
      { role: 'user', content: 'Encore une', orientation: true },
      { role: 'assistant', content: 'Avis interrompus', status: 'cancelled' }
    ])
    expect(h!.textarea().value).toBe('')
    expect(h!.container.querySelector('.msg-terminal')?.getAttribute('data-status')).toBe(
      'cancelled'
    )
    expect(h!.container.querySelector('.msg-terminal-action, [data-mode="reprise"]')).toBeNull()
    expect(h!.container.querySelector('[data-testid="composer-send"]')?.textContent).not.toContain(
      'Reprendre'
    )
    await h!.type('Question suivante')
    await cliquerEtAttendreFin('[data-testid="composer-send"]')
    expect(resumePilotChat).not.toHaveBeenCalled()
    expect(pilotChat).toHaveBeenCalledTimes(1)
    const dernier = pilotChat.mock.calls[0][0].at(-1)
    expect(dernier).toMatchObject({ role: 'user', content: 'Question suivante' })
    expect(dernier.council).toBeUndefined()
  })
  /**
   * REPRENDRE APRES UN ECHEC — mesure du 2026-09-13 : 205 tours 'failed' contre 119 'cancelled',
   * et l'utilisateur a tape « reprend » a la main 78 fois, dont 63 juste apres un echec. Le bouton
   * principal du composer n'etait arme que sur 'cancelled'/'interrupted'. Le seul geste offert sur
   * un echec REJOUAIT le prompt depuis zero et jetait le travail partiel.
   */
  it('le bouton principal propose « Reprendre » apres un tour en echec', async () => {
    await ouvrirFil()
    expect(h!.container.querySelector('[data-testid="composer-send"]')?.textContent).toContain(
      'Reprendre'
    )
  })

  it('« Reprendre » POURSUIT la session, il ne renvoie pas le prompt d’origine', async () => {
    const { pilotChat, resumePilotChat } = await ouvrirFil()
    await cliquerEtAttendreFin('[data-testid="composer-send"]')
    expect(resumePilotChat).toHaveBeenCalledExactlyOnceWith('A')
    expect(pilotChat).not.toHaveBeenCalled()
  })
})
