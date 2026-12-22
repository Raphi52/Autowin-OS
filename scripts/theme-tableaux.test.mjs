import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  contraste,
  FONDS,
  genererPalettes,
  jetons,
  meler,
  NUITS,
  PARTS_DE_VERRE
} from './theme-tableaux.mjs'

/**
 * LES COULEURS DES TABLEAUX VIVANTS : un fond, puis des panneaux clairs, sombres ou en verre, choisis
 * à part. Aucune de ces combinaisons n'est regardée une à une : c'est ce test qui les lit toutes.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un texte sous 4,5:1 sur une surface de son panneau, un
 * verre si mince que le fond mange le texte, un fond sans son image, ou une feuille retouchée à la main.
 */
const TEXTES = ['texte', 'second', 'faible', 'or', 'accent-texte', 'ok', 'warn', 'err', 'info']
const combinaisons = Object.keys(FONDS).flatMap((code) =>
  ['clair', 'sombre'].map((panneaux) => [code, panneaux])
)

describe('tableaux vivants : chaque fond avec chaque panneau', () => {
  it('compte le Quartier, neuf matières et vingt tableaux', () => {
    const familles = Object.values(FONDS).map((f) => f.famille)
    expect(familles.filter((f) => f === 'autowin')).toHaveLength(1)
    expect(familles.filter((f) => f === 'matiere')).toHaveLength(9)
    expect(familles.filter((f) => f === 'tableau')).toHaveLength(20)
    expect(NUITS).toContain('bouquet')
    expect(NUITS).not.toContain('sakura')
  })

  it.each(combinaisons)('%s, panneaux %s : tous les textes passent 4,5:1', (code, panneaux) => {
    const j = jetons(code, panneaux)
    for (const texte of TEXTES)
      for (const fond of ['carte', 'relevee', 'creux'])
        expect(contraste(j[texte], j[fond]), `${texte} sur ${fond}`).toBeGreaterThanOrEqual(4.5)
    expect(contraste(j['sur-accent'], j.accent), 'texte sur l accent').toBeGreaterThanOrEqual(4.5)
    expect(contraste(j['sur-fond'], j['voile-page']), 'texte sur la page').toBeGreaterThanOrEqual(
      4.5
    )
  })

  it.each(combinaisons)(
    '%s, verre %s : le texte se lit sur le clair et le sombre du fond',
    (code, panneaux) => {
      const j = jetons(code, panneaux)
      const part = PARTS_DE_VERRE(code, panneaux)
      expect(part).toBeLessThanOrEqual(0.94)
      for (const extreme of FONDS[code].extremes)
        for (const texte of ['texte', 'second'])
          expect(contraste(j[texte], meler(extreme, j.carte, part)), texte).toBeGreaterThanOrEqual(
            4.5
          )
    }
  )

  it('chaque fond a sa peinture et son image floue sur le disque', () => {
    const css = genererPalettes()
    const images = [...css.matchAll(/url\('\.\/([^']+)'\)/g)].map((m) => m[1])
    expect(images.length).toBeGreaterThanOrEqual(60)
    for (const image of images)
      expect(
        existsSync(new URL(`../src/renderer/src/assets/${image}`, import.meta.url)),
        image
      ).toBe(true)
  })

  it('la feuille sur disque est celle du générateur', () => {
    const feuille = new URL(
      '../src/renderer/src/assets/theme-tableaux.palettes.css',
      import.meta.url
    )
    expect(readFileSync(feuille, 'utf8')).toBe(genererPalettes())
  })
})
