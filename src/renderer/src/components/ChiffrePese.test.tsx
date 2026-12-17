import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PourcentPese } from './ChiffrePese'
import { pese } from './chiffre-pese'

describe('PourcentPese', () => {
  it('n’épaissit que le nombre : les mots autour gardent la police du texte', () => {
    expect(renderToStaticMarkup(<PourcentPese texte="73 % restant" valeur={73} />)).toBe(
      '<span class="chiffre-pese" style="--valeur:73">73 %</span> restant'
    )
  })

  it('suit la langue, et le grand format part d’un trait plus fin', () => {
    expect(renderToStaticMarkup(<PourcentPese texte="73% left" valeur={73} grand />)).toBe(
      '<span class="chiffre-pese chiffre-pese--grand" style="--valeur:73">73%</span> left'
    )
  })

  it('sans nombre, rend le texte tel quel', () => {
    expect(renderToStaticMarkup(<PourcentPese texte="—" valeur={0} />)).toBe('—')
  })

  it('borne la valeur : un dépassement ne sort pas de la police', () => {
    expect(pese(140)).toEqual({ '--valeur': 100 })
    expect(pese(-3)).toEqual({ '--valeur': 0 })
  })
})

it('la feuille fait monter l’épaisseur avec la valeur, du trait fin au trait plein', () => {
  const css = readFileSync('src/renderer/src/assets/theme.css', 'utf8')
  const regle = /\.chiffre-pese\s*\{([^}]*)\}/.exec(css)?.[1] ?? ''
  expect(regle).toMatch(/font-family:\s*var\(--chiffres\)/)
  expect(regle).toMatch(
    /font-weight:\s*calc\(\s*var\(--pese-mini\) \+ var\(--valeur, 0\) \* \(800 - var\(--pese-mini\)\) \/ 100\s*\)/
  )
})
