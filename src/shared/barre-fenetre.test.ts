import { describe, expect, it } from 'vitest'
import type ts from 'typescript'
import { appelUnique, lireLeCode, option } from '../main/app/structure-du-code.test-helpers'
import { lireFeuille } from '../renderer/src/feuille-resolue.harness'
import { HAUTEUR_BOUTONS_FENETRE } from './barre-fenetre'

/**
 * Le gris de survol des boutons de fenêtre (dessinés par Windows) débordait de 4 px sur le haut
 * de la vue : boutons de 28 px, vue qui commence à 24 px (constaté le 2026-10-28).
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : remonter `HAUTEUR_BOUTONS_FENETRE` au-dessus de `--s5`,
 * changer la marge du haut de `.main`, ou remettre une hauteur en dur à la création de la fenêtre ou au
 * changement de thème.
 */
describe('hauteur des boutons de fenêtre', () => {
  const theme = lireFeuille('assets/theme.css')
  const coque = lireFeuille('assets/app-shell.css')

  it('tient dans la marge du haut de la vue (.main padding = --s5)', () => {
    expect(HAUTEUR_BOUTONS_FENETRE).toBeLessThanOrEqual(
      Number.parseInt(theme.valeur(':root', '--s5')!, 10)
    )
    expect(coque.valeur('.main', 'padding')).toBe('var(--s5)')
  })

  /*
   * SOUS 100 % DE ZOOM, les boutons (en pixels d'écran) deviennent plus hauts que var(--s5) (en
   * pixels de page) : la marge du haut doit suivre leur hauteur convertie au zoom, que Chromium
   * donne par `env(titlebar-area-height)` (mesuré le 2026-10-28, 30 px à 80 %).
   * ENTRÉE QUI DOIT FAIRE ÉCHOUER : remettre var(--s5) en haut de `.main` ou du menu, dans
   * app-shell.css ou dans un thème qui redéfinit la marge du menu.
   */
  it('la marge du haut de la vue et du menu suit le zoom', () => {
    expect(theme.valeur(':root', '--marge-haut-vue')).toBe(
      'max(var(--s5), env(titlebar-area-height, 0px))'
    )
    expect(coque.valeur('.main', 'padding-top')).toBe('var(--marge-haut-vue)')
    expect(coque.valeur('.rail', 'margin-block')).toBe('var(--marge-haut-vue) var(--s5)')
    expect(coque.valeur('.shell::before', 'height')).toBe('var(--marge-haut-vue)')

    for (const nom of ['nebuleuse-verre', 'holographique-clair']) {
      const feuille = lireFeuille(`assets/theme-${nom}.css`)
      const menus = feuille.selecteurs('').filter((s) => s.endsWith('.theme-serious .rail'))
      const marges = menus.flatMap((s) => feuille.valeur(s, 'margin') ?? [])
      expect(marges, nom).toHaveLength(1)
      expect(marges[0], nom).toMatch(/^var\(--marge-haut-vue\) /)
    }
  })

  // La fenêtre d'Electron ne s'ouvre pas en test : on lit les deux réglages par leur structure.
  it('est la même valeur à la création de la fenêtre et au changement de thème', () => {
    const creation = option(
      appelUnique(lireLeCode('src/main/app/window.ts'), 'BrowserWindow'),
      'titleBarOverlay'
    ) as ts.ObjectLiteralExpression
    const theme = appelUnique(
      lireLeCode('src/main/ipc/chat-application.ts'),
      'fenetre.setTitleBarOverlay'
    ).arguments![0] as ts.ObjectLiteralExpression
    for (const reglage of [creation, theme])
      expect(reglage.properties.find((p) => p.name?.getText() === 'height')?.getText()).toBe(
        'height: HAUTEUR_BOUTONS_FENETRE'
      )
  })
})
