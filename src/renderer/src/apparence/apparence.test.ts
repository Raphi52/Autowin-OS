// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FONDS as COULEURS, NUITS } from '../../../../scripts/theme-tableaux.mjs'
import { lireThemeMode, THEMES } from '../theme-mode'
import { THEMES_EN } from '../textes'
import {
  APPARENCE_STORAGE_KEY,
  choisirApparence,
  choisirTheme,
  etatApparence,
  lireApparence,
  poserApparence,
  themeDuFond
} from './apparence'
import { FONDS, FONDS_DESSINES } from './fonds'

/**
 * LE CHOIX DE L'APPARENCE : fond, panneaux, icônes et taille des textes, chacun à part.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : changer de fond qui remet les panneaux à leur défaut, un
 * fond proposé sans couleurs ou sans dessin, un thème de la liste qui contredit les panneaux gardés,
 * ou un stockage abîmé qui bloque le démarrage.
 */
const racine = document.documentElement

beforeEach(() => {
  localStorage.clear()
  for (const nom of racine.getAttributeNames()) racine.removeAttribute(nom)
})

describe('les fonds proposés', () => {
  it('ont tous leurs couleurs, dans la même famille et la même clarté', () => {
    expect(FONDS.map((f) => f.code).sort()).toEqual(Object.keys(COULEURS).sort())
    for (const f of FONDS)
      expect(f.famille, f.code).toBe(COULEURS[f.code as keyof typeof COULEURS].famille)
    expect(
      FONDS.filter((f) => f.nuit)
        .map((f) => f.code)
        .sort()
    ).toEqual([...NUITS].sort())
  })

  it('ont tous leur dessin, sauf Le Quartier qui garde sa propre scène', () => {
    expect(Object.keys(FONDS_DESSINES).sort()).toEqual(
      FONDS.filter((f) => f.code !== 'quartier')
        .map((f) => f.code)
        .sort()
    )
  })

  it('forment deux thèmes du registre, un clair et un sombre', () => {
    for (const base of ['clair', 'sombre'] as const) {
      const theme = THEMES.find((t) => t.id === `tableaux-${base}`)
      expect(theme?.base).toBe(base)
      expect(THEMES_EN[`tableaux-${base}`]).toBeTruthy()
    }
  })
})

describe('le fond et les panneaux se choisissent séparément', () => {
  it('« selon le fond » est teinté sur tous les fonds ; seul le verre suit le jour et la nuit', () => {
    expect(themeDuFond({ fond: 'sakura', panneaux: 'fond' })).toBe('tableaux-sombre')
    expect(themeDuFond({ fond: 'bouquet', panneaux: 'fond' })).toBe('tableaux-sombre')
    expect(themeDuFond({ fond: 'sakura', panneaux: 'verre' })).toBe('tableaux-clair')
    expect(themeDuFond({ fond: 'bouquet', panneaux: 'verre' })).toBe('tableaux-sombre')
    expect(themeDuFond({ fond: 'bouquet', panneaux: 'clair' })).toBe('tableaux-clair')
    expect(themeDuFond({ fond: 'sakura', panneaux: 'sombre' })).toBe('tableaux-sombre')
  })

  it('« sombre » demande le noir, « selon le fond » la teinte du fond', () => {
    choisirApparence({ fond: 'sakura', panneaux: 'sombre' })
    expect(racine.dataset.panneaux).toBe('noir')
    choisirApparence({ panneaux: 'fond' })
    expect(racine.dataset.panneaux).toBe('plein')
    expect(etatApparence().theme).toBe('tableaux-sombre')
  })

  it('changer de fond garde les panneaux, et changer de panneaux garde le fond', () => {
    choisirApparence({ fond: 'orange', panneaux: 'sombre' })
    choisirApparence({ fond: 'glacier' })
    expect(etatApparence()).toMatchObject({ panneaux: 'sombre', theme: 'tableaux-sombre' })
    choisirApparence({ panneaux: 'verre' })
    expect(etatApparence()).toMatchObject({ fond: 'glacier', theme: 'tableaux-clair' })
    expect(racine.dataset).toMatchObject({ tableau: 'glacier', panneaux: 'verre' })
  })

  it('la liste des thèmes accorde les panneaux au thème choisi', () => {
    choisirApparence({ fond: 'bouquet', panneaux: 'fond' })
    choisirTheme('tableaux-clair')
    expect(etatApparence()).toMatchObject({ fond: 'bouquet', panneaux: 'clair' })
    choisirTheme('ninja-claude')
    expect(etatApparence()).toMatchObject({ theme: 'ninja-claude', fond: 'bouquet' })
    expect(lireThemeMode()).toBe('ninja-claude')
  })
})

describe('les icônes et la taille des textes valent sous tous les thèmes', () => {
  it("ne changent pas le thème, et s'écrivent sur la racine", () => {
    choisirTheme('ninja-claude')
    choisirApparence({ icones: 'vives' })
    choisirApparence({ taille: 85 })
    expect(etatApparence().theme).toBe('ninja-claude')
    expect(racine.dataset.icones).toBe('vives')
    expect(racine.style.getPropertyValue('--taille-texte')).toBe('0.85')
    choisirApparence({ icones: 'autowin', taille: 100 })
    expect(racine.dataset.icones).toBeUndefined()
    expect(racine.style.getPropertyValue('--taille-texte')).toBe('')
  })

  it('la taille reste entre 60 et 120, par pas de 5', () => {
    choisirApparence({ taille: 12 })
    expect(etatApparence().taille).toBe(60)
    choisirApparence({ taille: 400 })
    expect(etatApparence().taille).toBe(120)
    choisirApparence({ taille: 83 })
    expect(etatApparence().taille).toBe(85)
  })
})

describe('le choix est retenu', () => {
  it('revient au démarrage suivant', async () => {
    choisirApparence({ fond: 'aurore', panneaux: 'verre', icones: 'trait', taille: 110 })
    // Un module neuf ne connaît que le stockage, comme l'app qu'on rouvre.
    vi.resetModules()
    const neuf = await import('./apparence')
    expect(neuf.etatApparence()).toEqual({
      fond: 'aurore',
      panneaux: 'verre',
      icones: 'trait',
      taille: 110,
      theme: 'tableaux-sombre'
    })
  })

  it('un stockage abîmé ne garde que ce qui est lisible', () => {
    localStorage.setItem(
      APPARENCE_STORAGE_KEY,
      '{"fond":"inconnu","taille":"grand","icones":"vives"}'
    )
    expect(lireApparence()).toEqual({
      fond: 'bouquet',
      panneaux: 'fond',
      icones: 'vives',
      taille: 100
    })
    localStorage.setItem(APPARENCE_STORAGE_KEY, 'pas du json')
    expect(() => poserApparence(lireApparence())).not.toThrow()
  })
})
