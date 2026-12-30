// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import {
  clampVerticalRhythm,
  prefixeIdentifiantsDuBloc,
  prepareChatHtml,
  sanitizeChatHtml,
  scopeChatStyleSheet
} from './chat-html-inline'

const BLOC = '[data-html-scope="abc"]'
const racine = (html: string): ParentNode => {
  const hote = document.createElement('div')
  hote.innerHTML = html
  return hote
}

describe('espacement vertical : la borne elle-même est permise', () => {
  it.each([
    ['margin-top', '12px', '12px'],
    ['margin-top', '12.5px', '12px'],
    ['gap', '1em', '12px'],
    ['gap', '0.75em', '0.75em'],
    ['line-height', '1.550', '1.550'],
    ['line-height', '1.56', '1.55'],
    ['line-height', '1.550em', '1.550em'],
    ['line-height', '1.6rem', '1.55']
  ])('%s: %s devient %s', (propriete, valeur, attendu) => {
    expect(clampVerticalRhythm(propriete, valeur)).toBe(attendu)
  })
})

describe('domaine du bloc', () => {
  it('préfixe avec le domaine, « bloc » quand il manque', () => {
    expect(prefixeIdentifiantsDuBloc(BLOC)).toBe('htm-abc-')
    expect(prefixeIdentifiantsDuBloc('')).toBe('htm-bloc-')
    expect(sanitizeChatHtml('<p id="a">x</p>')).toContain('id="htm-bloc-a"')
    const svg = '<svg><linearGradient id="g"></linearGradient></svg>'
    expect(sanitizeChatHtml(svg)).toContain('id="svg-bloc-g"')
    expect(sanitizeChatHtml(svg, BLOC)).toContain('id="svg-abc-g"')
  })

  it('sans domaine, la feuille du bloc est retirée au lieu de repeindre l’app', () => {
    const source = '<style>p{color:red}</style><p>x</p>'
    expect(sanitizeChatHtml(source)).toBe('<p>x</p>')
    expect(sanitizeChatHtml(source, BLOC)).toContain(`${BLOC} p{color:red}`)
  })

  it('deux sources qui diffèrent par leur dernier caractère ont deux domaines', () => {
    expect(prepareChatHtml('<p>a1</p> ').scopeId).toBe(prepareChatHtml('<p>a1</p> ').scopeId)
    expect(prepareChatHtml('<p>a</p>1').scopeId).not.toBe(prepareChatHtml('<p>a</p>2').scopeId)
  })

  it('réécrit les attributs entre guillemets, entre apostrophes, nus ou vides', () => {
    const css = `[for="a"]{color:red}[for='b']{color:red}[for=c]{color:red}[for=""]{color:red}`
    const sortie = scopeChatStyleSheet(css, BLOC)
    for (const nom of ['a', 'b', 'c', '']) expect(sortie).toContain(`[for="htm-abc-${nom}"]`)
  })
})

describe('style en ligne et champs', () => {
  it('une déclaration sans deux-points est jetée, ses voisines restent', () => {
    expect(sanitizeChatHtml('<p style="color; color: red">x</p>')).toBe(
      '<p style="color: red">x</p>'
    )
  })

  it('un champ sans type part, une case à cocher reste', () => {
    expect(sanitizeChatHtml('<input><input type="checkbox">')).toBe('<input type="checkbox">')
  })
})

describe('feuille de style du bloc', () => {
  it('garde les règles complètes et abandonne celle qui n’est pas refermée', () => {
    expect(scopeChatStyleSheet('p{color:red}', BLOC)).toBe(`${BLOC} p{color:red}`)
    expect(scopeChatStyleSheet('p{color:red} h2{color:blue', BLOC)).toBe(`${BLOC} p{color:red}`)
    expect(scopeChatStyleSheet('p{color:red} texte perdu', BLOC)).toBe(`${BLOC} p{color:red}`)
    expect(scopeChatStyleSheet('', BLOC)).toBe('')
  })

  it('lit une règle qui commence au tout premier caractère, sans sélecteur', () => {
    expect(scopeChatStyleSheet('{color:red}p{color:blue}', BLOC)).toContain(`${BLOC} p{color:blue}`)
  })

  it('un sélecteur illisible ne casse ni la feuille ni le bloc, et ne masque rien', () => {
    const html = '<input type="radio" id="t"><label for="t">x</label><p class="p">y</p>'
    const css = '!!{display:none} .p{color:red} #t:checked ~ !!{display:block}'
    const sortie = scopeChatStyleSheet(css, BLOC, racine(html))
    expect(sortie).toContain(`${BLOC} .p{color:red}`)
    expect(sortie).not.toContain('display:none')
  })

  it('on peut cacher un bouton radio à libellé, jamais un champ sans type', () => {
    const cacher = (type: string): string =>
      scopeChatStyleSheet(
        '#t{opacity:0}',
        BLOC,
        racine(`<input ${type} id="t"><label for="t">x</label>`)
      )
    expect(cacher('type="radio"')).toContain('opacity:0')
    expect(cacher('')).toBe('')
  })
})
