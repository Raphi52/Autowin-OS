// @vitest-environment happy-dom
import { createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

const { chatApi, installRafShim, mountChat } = await import('./ChatView.harness')
type Harness = Awaited<ReturnType<typeof mountChat>>

/**
 * Demande du 2026-10-15 : « Nouveau fil » doit etre HORS de la liste qui defile, au-dessus d'elle,
 * et le titre « Conversations » disparait (il prenait une ligne pour ne rien dire). Depuis « Ma vue »
 * (2026-12-17), le classement passe en tete, puis la recherche et « + » sur une meme ligne.
 */
describe('ChatView — tete du panneau des conversations', () => {
  beforeAll(installRafShim)
  let h: Harness | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  it('pose le classement, puis la recherche et « + » sur une ligne, hors de la liste, sans titre', async () => {
    h = await mountChat(chatApi())
    const panneau = h.container.querySelector('.conv-pane')
    const nouveau = panneau?.querySelector('.conv-new-row')
    const recherche = panneau?.querySelector('.conv-search')
    const liste = panneau?.querySelector('.conv-list')
    const vues = panneau?.querySelector('.conv-vues')
    expect(nouveau).toBeTruthy()
    expect(recherche).toBeTruthy()
    expect(liste).toBeTruthy()

    // Hors du conteneur qui defile : sinon le bouton part avec le defilement.
    expect(liste!.contains(nouveau!)).toBe(false)
    // Ordre visuel : le classement, la ligne « recherche, + », puis la liste.
    const ligne = recherche!.parentElement!
    expect(nouveau!.parentElement).toBe(ligne)
    expect(Array.from(ligne.children)).toEqual([recherche, nouveau])
    const enfants = Array.from(panneau!.children)
    const rang = (el: Element): number => enfants.indexOf(el)
    expect(rang(vues!)).toBeGreaterThanOrEqual(0)
    expect(rang(vues!)).toBeLessThan(rang(ligne))
    expect(rang(ligne)).toBeLessThan(rang(liste!))
    // « + » seul à l'écran, mais nommé pour un lecteur d'écran.
    expect(nouveau!.textContent).toBe('Nouveau fil')

    // Plus de titre « Conversations » ni de ligne d'en-tete hors mosaique.
    expect(panneau!.querySelector('h1')).toBeNull()
    expect(panneau!.querySelector('.conv-head')).toBeNull()
  })
  // « Tout fermer » en mosaique : couvert par ChatView.mosaique-fermer-tout.test.tsx.
  // fix-ok: cause mesuree — un 2e test « Tout fermer » ajoute ici avait une mauvaise mise en place et
  // doublonnait ce fichier, qui clique deja `conv-mosaic-close-all` : retire.
})
