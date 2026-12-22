import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { Spinner } from './Spinner'
import { BOOT_SPLASH_MARKUP } from '../../../shared/boot-splash'

/**
 * L'ÉTOILE DE L'ATOME S'ANIME D'UN BLOC. Un élément à la fois animé et découpé (`clip-path`) oblige la
 * carte graphique à composer une surface à part, à chaque image : trois par atome, soit 27 calques par
 * image pour huit fils en cours au lieu de 3, et 59 % du travail de la carte. Le battement va donc sur
 * le groupe, la découpe sur ses trois couches.
 */
const css = readFileSync(join(__dirname, '../assets/theme.css'), 'utf8')

/** Le corps de la règle `selecteur`, espaces retirés. */
function regle(feuille: string, selecteur: string): string {
  const nue = feuille.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, '')
  const debut = nue.search(new RegExp(`(^|[};>])${selecteur.replace(/[.#]/g, '\\$&')}\\{`))
  expect(debut, `règle ${selecteur} introuvable`).toBeGreaterThanOrEqual(0)
  return nue.slice(nue.indexOf('{', debut), nue.indexOf('}', nue.indexOf('{', debut)))
}

describe("l'étoile de l'atome", () => {
  it.each([
    ['theme.css', css, '.aw-atom__etoile', '.aw-atom__star'],
    [
      "l'écran d'attente",
      BOOT_SPLASH_MARKUP,
      '#autowin-boot.aw-atom__etoile',
      '#autowin-boot.aw-atom__star'
    ]
  ])('%s : le groupe bat, ses couches découpées ne bougent pas', (_, feuille, groupe, couche) => {
    expect(regle(feuille, groupe)).toContain('animation:aw-atom-tw')
    expect(regle(feuille, groupe)).not.toContain('clip-path')
    expect(regle(feuille, couche)).toContain('clip-path')
    expect(regle(feuille, couche)).not.toContain('animation')
  })

  it.each([
    ['le composant', renderToStaticMarkup(<Spinner />)],
    ["l'écran d'attente", BOOT_SPLASH_MARKUP]
  ])('%s range les trois couches dans le groupe', (_, balisage) => {
    const groupe = balisage.slice(balisage.indexOf('class="aw-atom__etoile"'))
    expect(groupe).toMatch(/aw-atom__star--edge[\s\S]*aw-atom__star--core[\s\S]*aw-atom__star--hot/)
    expect(balisage.match(/class="aw-atom__star /g)).toHaveLength(3)
  })
})
