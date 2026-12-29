import { describe, expect, it } from 'vitest'
import { FeuilleResolue } from './feuille-resolue.harness'

const f = (css: string): FeuilleResolue => new FeuilleResolue(css)

describe('lecture structurée d’une feuille', () => {
  it('rend la même règle entière, découpée, groupée, commentée ou remise en forme', () => {
    const attendu = f('.a > .b { color: red; padding: 0 4px; }').regle('.a > .b')
    expect(attendu).toBe('  color: red;\n  padding: 0 4px;')
    for (const css of [
      '.a > .b { color: red } .z { top: 0 } .a > .b { padding: 0 4px }',
      '.a>.b, .c { color: red }\n.a\n> .b { padding: 0\n 4px }',
      '/* .a > .b { color: blue } */ .a > .b { color: red; /* note */ padding: 0 4px }'
    ])
      expect(f(css).regle('.a > .b'), css).toBe(attendu)
  })

  it('voit l’effet annulé plus bas : dernière déclaration, !important, raccourci', () => {
    expect(f('.a { top: 0 } .a { top: 4px }').valeur('.a', 'top')).toBe('4px')
    expect(f('.a { top: 0 !important } .a { top: 4px }').valeur('.a', 'top')).toBe('0')
    expect(f('.a { padding-top: 9px } .a { padding: 0 }').valeur('.a', 'padding-top')).toBe(
      undefined
    )
    expect(f('.a { border-radius: 9px } .a { border: 0 }').valeur('.a', 'border-radius')).toBe(
      '9px'
    )
  })

  it('ne crédite ni un sélecteur voisin ni une règle réservée à une largeur', () => {
    const feuille = f('.x .a { top: 0 } @media (max-width: 9px) { .a { left: 0 } }')
    expect(feuille.regle('.a')).toBe('')
    expect(feuille.valeur('.a', 'left', '@media (max-width: 9px)')).toBe('0')
  })

  it('garde les chaînes telles quelles et connaît @property', () => {
    expect(f(`.a { content: 'a ,  b' }`).valeur('.a', 'content')).toBe(`'a ,  b'`)
    expect(f('@property --p { initial-value: 4px }').valeur('@property --p', 'initial-value')).toBe(
      '4px'
    )
  })

  it('écrit la feuille entière avec un seul bloc par sélecteur', () => {
    expect(f('.a{top:0}.b{top:1px}.a{left:0}@media print{.a{top:2px}}').texte).toBe(
      '\n.a {\n  left: 0;\n  top: 0;\n}\n.b {\n  top: 1px;\n}\n@media print {\n  .a {\n    top: 2px;\n  }\n}'
    )
  })

  it('ignore le blanc et les guillemets d’un sélecteur, jamais son sens', () => {
    const feuille = new FeuilleResolue('.a:has( > .b),\n.c[data-x="1"] { color: red }')
    expect(feuille.valeur('.a:has(> .b)', 'color')).toBe('red')
    expect(feuille.valeur(".c[data-x='1']", 'color')).toBe('red')
    expect(feuille.valeur('.a:has(.b)', 'color')).toBeUndefined()
  })
})
