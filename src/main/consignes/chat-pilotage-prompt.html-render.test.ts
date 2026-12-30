import { describe, expect, it } from 'vitest'
import {
  REGLES_VISUELLES,
  buildChatPilotagePrompt,
  tourTouchantAuVisuel
} from './chat-pilotage-prompt'

describe('chat HTML rendering contract', () => {
  it('teaches every orchestrator the explicit local-only fence without replacing normal text', () => {
    const prompt = buildChatPilotagePrompt([])
    expect(prompt).toContain('```html-render')
    expect(prompt).toContain('HTML/CSS')
    expect(prompt).toContain('sans JavaScript')
    expect(prompt).toContain('sans réseau')
    expect(prompt).toContain('texte ou le Markdown normal')
    expect(prompt).toContain("Au-delà d'environ 1 Mo")
    expect(prompt).toContain('artefact `.html`')
    /**
     * Ces assertions gardent le SENS du defaut, pas seulement la presence des mots. La consigne a ete
     * desserree le 2026-08-07 (« reponds-moi en HTML pour que ce soit plus lisible ») : le test
     * precedent passait encore APRES l'inversion du defaut, parce qu'il ne verifiait que des chaines
     * qui avaient survecu. Une garde qui ne voit pas le changement qu'elle est censee garder ne garde
     * rien.
     */
    expect(prompt).toContain('tu peux répondre en HTML mis en forme')
    expect(prompt).toMatch(/Dès que ta réponse a une STRUCTURE/u)
    expect(prompt).toContain('prefers-color-scheme')
    // Le garde-fou inverse : le HTML ne doit pas devenir obligatoire pour deux phrases.
    expect(prompt).toContain('court et purement')
  })

  it('dit que le bloc vit dans une colonne de largeur variable et donne l outil qui le montre ainsi', () => {
    // Tour 1d9c0c1d-e6c2-4794-a927-191c11f2aaf8 : scene fixe de 1600 px coupee dans la
    // colonne, verifiee sur une copie a 1640 px — saisie ts=1791619766383 « je vois les 6 memes ».
    const prompt = buildChatPilotagePrompt([])
    // La regle de base sert a TOUT bloc, tableau d'une reponse ordinaire compris : servie a chaque tour.
    expect(prompt).toMatch(/COLONNE de réponse/u)
    expect(prompt).toMatch(/dessine-le FLUIDE \(largeur 100 %, flex-wrap/u)
    // Le detail des maquettes (2026-10-28) ne part qu'aux tours visuels : il n'est plus
    // dans le corps, il est entier dans le bloc visuel, et une demande de maquette ouvre ce bloc.
    expect(prompt).not.toContain('html-render-apercu')
    // Le détail des maquettes (html-render-apercu) a quitté le bloc visuel (revue 2026-11-06) :
    // aucune plainte sur un bloc depuis le 10/10.
    expect(REGLES_VISUELLES).not.toContain('LARGEUR DU BLOC')
    expect(tourTouchantAuVisuel('montre-moi six variantes de la maquette du menu')).toBe(true)
    expect(tourTouchantAuVisuel('/draft la page des réglages')).toBe(true)
  })

  /**
   * DÉFAUT VÉCU (conv-570) : une planche demandée, rendue par son seul chemin. Le message (« montre les
   * moi toutes sur une planche ») n'ouvre pas le bloc visuel : la règle doit être servie à CHAQUE tour.
   * Et le bloc visuel affirmait que l'utilisateur « voit ce que tu as vu », alors que l'image est repliée.
   */
  it('dit à chaque tour qu une image demandée se pose ouverte dans le fil', () => {
    expect(
      tourTouchantAuVisuel("attend montre les moi toutes sur une planche et j'en elimine un")
    ).toBe(false)
    const prompt = buildChatPilotagePrompt([])
    expect(prompt).toMatch(/IMAGE À MONTRER[^\n]*`montrer_bloc`[^\n]*REPLIÉE/u)
    expect(REGLES_VISUELLES).not.toContain('qui voit ce que tu as vu')
    expect(REGLES_VISUELLES).toContain('repliée')
  })
})
