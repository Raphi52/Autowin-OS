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
 * et le titre « Conversations » disparait (il prenait une ligne pour ne rien dire). La recherche et
 * « + » tiennent sur une ligne, puis vient le classement, dans le même panneau que la liste
 * (2026-12-25 : la recherche dans un bloc à part « rendait moins bien »).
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

  it('pose la recherche et « + » sur une ligne, puis les onglets et le classement en tête de la liste, sans titre', async () => {
    h = await mountChat(chatApi())
    const panneau = h.container.querySelector('.conv-colonne')
    const nouveau = panneau?.querySelector('.conv-new-row')
    const recherche = panneau?.querySelector('.conv-search')
    // Le raccourci marche toujours, mais ne s'affiche pas dans le champ.
    expect(recherche?.querySelector('kbd')).toBeNull()
    const liste = panneau?.querySelector('.conv-list')
    const onglets = panneau?.querySelector('.conv-onglets')
    const vues = panneau?.querySelector('.conv-vues')
    expect(onglets).toBeTruthy()
    expect(nouveau).toBeTruthy()
    expect(recherche).toBeTruthy()
    expect(liste).toBeTruthy()

    // Hors du conteneur qui defile : sinon le bouton et le classement partent avec le defilement.
    expect(liste!.contains(nouveau!)).toBe(false)
    expect(liste!.contains(vues!)).toBe(false)
    // Ordre visuel, dans un seul panneau : la ligne « recherche, + », les onglets, le classement, puis la liste.
    const ligne = recherche!.parentElement!
    expect(nouveau!.parentElement).toBe(ligne)
    expect(Array.from(ligne.children)).toEqual([recherche, nouveau])
    expect(liste!.parentElement!.classList.contains('est-liste')).toBe(true)
    expect(Array.from(liste!.parentElement!.children)).toEqual([
      ligne,
      onglets,
      vues,
      liste
    ])
    // « + » seul à l'écran, mais nommé pour un lecteur d'écran.
    expect(nouveau!.textContent).toBe('Nouveau fil')

    // Plus de titre « Conversations » ni de ligne d'en-tete hors mosaique.
    expect(panneau!.querySelector('h1')).toBeNull()
    expect(panneau!.querySelector('.conv-head')).toBeNull()
  })
  /*
   * « sépare aussi la partie liste de conv en plusieurs panels ». Chaque panneau est un `.conv-pane`,
   * la classe que chaque thème peint. ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : la recherche sortie du
   * panneau de la liste, le pied remis dedans, ou un panneau vide quand rien n'attend de réponse.
   */
  it('sépare la colonne en panneaux : la recherche avec la liste, puis le pied', async () => {
    h = await mountChat(chatApi())
    const colonne = h.container.querySelector('.conv-colonne')!
    const panneaux = Array.from(colonne.querySelectorAll(':scope > .conv-pane'))
    const pleins = panneaux.filter((p) => p.childElementCount > 0)
    expect(pleins.map((p) => p.className.split(' ').at(-1))).toEqual(['est-liste', 'est-pied'])
    expect(pleins[0].querySelector('.conv-search')).not.toBeNull()
    expect(pleins[0].querySelector('.conv-list')).not.toBeNull()
    expect(pleins[1].querySelector('.conv-foot')).not.toBeNull()
    // Sans collègue ni demande reçue, le seul autre panneau est celui des demandes, vide donc masqué.
    expect(panneaux.filter((p) => p.childElementCount === 0).map((p) => p.className)).toEqual([
      'lisere-dessus conv-pane chat-demandes-recues'
    ])
  })
  // « Tout fermer » en mosaique : couvert par ChatView.mosaique-fermer-tout.test.tsx.
  // fix-ok: cause mesuree — un 2e test « Tout fermer » ajoute ici avait une mauvaise mise en place et
  // doublonnait ce fichier, qui clique deja `conv-mosaic-close-all` : retire.
})
