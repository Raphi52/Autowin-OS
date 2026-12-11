import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * L'orbite de l'atome tourne et déborde de sa boîte carrée. Sans confinement, ce débord compte
 * pour l'ascenseur du conteneur : une liste qui tient au pixel près (liste des lots, 101 px pour
 * 101) voit son contenu passer à 103 px au rythme de la rotation, et l'ascenseur clignote
 * (mesuré dans le moteur de l'app : 8 à 12 bascules en 150 images, aucune avec le confinement).
 * Le confinement va sur les PLANS : posé sur .aw-atom, il lui retire sa ligne de base et
 * l'atome remonte d'environ 1 px dans le texte.
 */
const css = readFileSync(join(__dirname, 'theme.css'), 'utf8')

function bloc(selecteur: string): string {
  const debut = css.indexOf(`\n${selecteur} {`)
  expect(debut, `règle ${selecteur} introuvable dans theme.css`).toBeGreaterThanOrEqual(0)
  return css.slice(debut, css.indexOf('}', debut))
}

describe("le débord de l'atome ne compte pas pour l'ascenseur", () => {
  it('les plans qui tournent sont confinés', () => {
    expect(bloc('.aw-atom__plane')).toMatch(/\n\s*contain:\s*layout;/)
  })

  it("l'atome lui-même n'est pas confiné, pour garder sa ligne de base", () => {
    expect(bloc('.aw-atom')).not.toMatch(/\n\s*contain:/)
  })
})
