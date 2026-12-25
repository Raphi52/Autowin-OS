import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const styles = readFileSync(new URL('./ChatView.css', import.meta.url), 'utf8')

/**
 * LE ROND DU MODE AUTO — geometrie et couleur figees par l'oeil de l'utilisateur, donc verifiees
 * ici : une retouche qui le rend OVALE ou plus gros que le bouton d'envoi repasse inapercue
 * autrement.
 *
 * Deux defauts vecus le 2026-09-07 : (1) `align-self: stretch` etirait le bouton sur la hauteur
 * de la rangee, la largeur restait a 34 px et le cercle rendait un ovale ; (2) l'etat allume
 * etait rose (accent du theme) alors que la demande etait DOREE.
 */
describe('bouton mode auto du composer — rond, petit, dore', () => {
  const base = /\.composer-auto\s*{([^}]*)}/s.exec(styles)?.[1] ?? ''
  const actif = /\.composer-auto\.actif:not\(:disabled\)\s*{([^}]*)}/s.exec(styles)?.[1] ?? ''

  it('est un vrai ROND : largeur = hauteur, jamais etire sur la rangee', () => {
    expect(base).not.toBe('')
    const largeur = Number(/(?:^|\s)width:\s*(\d+)px/.exec(base)?.[1])
    const hauteur = Number(/(?:^|\s)height:\s*(\d+)px/.exec(base)?.[1])
    expect(largeur).toBe(hauteur)
    expect(base).toMatch(/border-radius:\s*50%/)
    // `stretch` reintroduirait l'ovale : la hauteur suivrait la rangee, la largeur non.
    expect(base).not.toMatch(/align-self:\s*stretch/)
  })

  // Le micro de 34 px est devenu le bouton d'envoi quand le champ est vide (2026-12-02) : le
  // rond se mesure à ce bouton-là, dans la règle « COMPOSER PLUS BAS » de ChatView.css.
  it('reste PLUS PETIT que le bouton d envoi, qui porte le micro champ vide (34 px)', () => {
    const envoi = Number(
      /^\.composer-input-row > \.composer-send,\s*\.cosmic-outline \.composer-input-row > \.composer-send\s*\{[^}]*?\swidth:\s*(\d+)px/m.exec(
        styles
      )?.[1]
    )
    const largeur = Number(/(?:^|\s)width:\s*(\d+)px/.exec(base)?.[1])
    expect(envoi).toBe(34)
    expect(largeur).toBeLessThan(envoi)
  })

  it('allume, il est DORE et non rose', () => {
    expect(actif).not.toBe('')
    // Le dore est rattache au jeton --gold-clair (#e3ba55 en sombre) depuis le chantier
    // jetons de theme (2026-09-09) : on verrouille le jeton, plus le hex fige.
    expect(actif).toMatch(/var\(--gold-clair\)/)
    // Intégration du chantier jetons (branche run-2e9d0a027dc3-1, 2026-09-10) : le hex figé est
    // interdit explicitement. Sans ce garde, un retour au `#e3ba55` en dur repasserait
    // inaperçu — il reste doré en sombre, mais ne suit plus les thèmes clairs.
    expect(actif).not.toMatch(/#e3ba55/i)
    // Contour et fond suivent le même jeton que le tracé : chaque thème donne son doré.
    expect(actif).toMatch(/border-color: color-mix\(in srgb, var\(--gold-clair\)/)
    expect(actif).toMatch(/background: color-mix\(in srgb, var\(--gold-clair\)/)
    expect(actif).not.toMatch(/239, 63, 145/)
  })
})
