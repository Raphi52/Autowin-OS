// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it } from 'vitest'
import { choisirApparence, JEUX_ICONES } from './apparence'
import { Glyphe, IconeGeste } from './icones'

const objets = (html: string): string[] =>
  [...html.matchAll(/data-objet="([^"]+)"/g)].map((m) => m[1])

describe('les icônes de gestes', () => {
  afterEach(() => choisirApparence({ icones: 'autowin' }))

  it("gardent le dessin et le texte d'Autowin avec ses icônes", () => {
    expect(renderToStaticMarkup(<Glyphe>↻ Relancer</Glyphe>)).toBe('↻ Relancer')
    expect(
      renderToStaticMarkup(
        <IconeGeste nom="copier">
          <b />
        </IconeGeste>
      )
    ).toBe('<b></b>')
  })

  it.each(JEUX_ICONES.filter((j) => j !== 'autowin'))('prennent le jeu %s', (jeu) => {
    choisirApparence({ icones: jeu })
    const html = renderToStaticMarkup(<Glyphe>×</Glyphe>)
    expect(html).toContain(`data-jeu="${jeu}"`)
    expect(objets(html)).toEqual(['fermer'])
    expect(html).not.toContain('×')
  })

  it('remplacent le symbole en tête ou en queue, et lui seul', () => {
    choisirApparence({ icones: 'trait' })
    const debut = renderToStaticMarkup(<Glyphe>⚠️ Stop échoué</Glyphe>)
    expect(objets(debut)).toEqual(['alerte'])
    expect(debut).toMatch(/> Stop échoué$/)
    expect(objets(renderToStaticMarkup(<Glyphe>12 ✓</Glyphe>))).toEqual(['valider'])
    expect(renderToStaticMarkup(<Glyphe>Vert → rouge ?</Glyphe>)).toBe('Vert → rouge ?')
    expect(renderToStaticMarkup(<Glyphe>▸</Glyphe>)).toContain('data-tours="3"')
  })
})
