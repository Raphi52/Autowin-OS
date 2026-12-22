import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import { tailleDesTextes } from './taille-des-textes.mjs'

/**
 * LA TAILLE DES TEXTES : chaque taille de police de l'interface suit la jauge de l'apparence.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une taille en `em` multipliée deux fois (elle suit déjà
 * celle de son parent), une hauteur de ligne ou une bordure agrandie avec le texte, ou une forme
 * d'écriture oubliée qui laisserait un texte à sa taille au milieu des autres.
 */
const passer = (css) => postcss([tailleDesTextes()]).process(css, { from: undefined }).css

describe('les tailles de police suivent la jauge', () => {
  it.each([
    ['font-size: 13px', 'font-size: calc(13px * var(--taille-texte, 1))'],
    ['font-size: 1.2rem', 'font-size: calc(1.2rem * var(--taille-texte, 1))'],
    ['font: 700 11px/1 var(--mono)', 'font: 700 calc(11px * var(--taille-texte, 1))/1 var(--mono)'],
    ['font: 12px/18px serif', 'font: calc(12px * var(--taille-texte, 1))/18px serif'],
    [
      'font-size: clamp(12px, 2vw, 20px)',
      'font-size: clamp(calc(12px * var(--taille-texte, 1)), 2vw, calc(20px * var(--taille-texte, 1)))'
    ],
    ['--module-title-size: 22px', '--module-title-size: calc(22px * var(--taille-texte, 1))']
  ])('%s', (avant, apres) => {
    expect(passer(`.a { ${avant}; }`)).toBe(`.a { ${apres}; }`)
  })

  it.each([
    'font-size: 0.9em',
    'font-size: 90%',
    'font-size: inherit',
    'font-size: 0',
    'font-size: var(--module-title-size)',
    'font: inherit',
    'line-height: 18px',
    'border: 1px solid red',
    '--aw-atom-size: 18px'
  ])('%s reste telle quelle', (declaration) => {
    expect(passer(`.a { ${declaration}; }`)).toBe(`.a { ${declaration}; }`)
  })

  it('repassée deux fois, une feuille ne change plus', () => {
    const une = passer('.a { font-size: 13px; }')
    expect(passer(une)).toBe(une)
  })
})
