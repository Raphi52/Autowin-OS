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
 * LES COULEURS DES TABLEAUX VIVANTS : un fond, puis des panneaux clairs, teintés, noirs ou en verre,
 * choisis à part. Aucune de ces combinaisons n'est regardée une à une : c'est ce test qui les lit toutes.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un texte sous 4,5:1 sur une surface de son panneau, un
 * verre si mince que le fond mange le texte, des panneaux « Sombre » qui ne sont pas noirs ou « Selon le
 * fond » qui le sont, un fond sans son image, ou une feuille retouchée à la main.
 */
const TEXTES = ['texte', 'second', 'faible', 'or', 'accent-texte', 'ok', 'warn', 'err', 'info']
const croiser = (panneaux) => Object.keys(FONDS).flatMap((code) => panneaux.map((p) => [code, p]))
const combinaisons = croiser(['clair', 'sombre', 'noir'])
/** L'écart entre la composante la plus forte et la plus faible : 0 pour un gris ou un noir. */
const teinte = (h) => {
  const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  return Math.max(...c) - Math.min(...c)
}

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

  it.each(Object.keys(FONDS))(
    '%s : « Sombre » est noir, « Selon le fond » garde sa teinte',
    (code) => {
      const noir = jetons(code, 'noir')
      expect(noir.carte).toBe('#000000')
      for (const nom of ['relevee', 'creux', 'texte']) expect(teinte(noir[nom]), nom).toBe(0)
      // Un champ ou une carte posés sur du noir doivent s'en détacher.
      for (const nom of ['relevee', 'creux']) expect(noir[nom]).not.toBe(noir.carte)
      expect(teinte(jetons(code, 'sombre').carte)).toBeGreaterThan(0)
      expect(genererPalettes()).toContain(
        `:root[data-theme='tableaux-sombre'][data-tableau='${code}'][data-panneaux='noir'] {\n  --tv-carte: #000000;`
      )
    }
  )

  // L'Accueil garde le village sous tous les fonds : son verre se règle sur l'image du village.
  it.each(
    croiser(['clair', 'sombre']).flatMap(([code, panneaux]) => [
      [code, panneaux, code],
      [code, panneaux, 'quartier']
    ])
  )(
    '%s, verre %s sur l image de %s : le texte se lit sur son clair et sur son sombre',
    (code, panneaux, image) => {
      const j = jetons(code, panneaux)
      const part = PARTS_DE_VERRE(code, panneaux, image)
      expect(part).toBeLessThanOrEqual(0.94)
      for (const extreme of FONDS[image].extremes)
        for (const texte of ['texte', 'second'])
          expect(contraste(j[texte], meler(extreme, j.carte, part)), texte).toBeGreaterThanOrEqual(
            4.5
          )
    }
  )

  it('chaque palette porte l épaisseur de son verre sur l Accueil', () => {
    const css = genererPalettes()
    expect(css.match(/--tv-part-de-verre-accueil: 0\.\d+;/g) ?? []).toHaveLength(
      2 * Object.keys(FONDS).length
    )
    expect(css).toContain(
      `--tv-part-de-verre-accueil: ${PARTS_DE_VERRE('glacier', 'clair', 'quartier')};`
    )
  })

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
