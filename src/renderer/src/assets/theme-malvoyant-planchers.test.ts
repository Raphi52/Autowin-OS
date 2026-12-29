import { describe, expect, it } from 'vitest'
import { exigerAJour } from '../../../../scripts/feuilles-generees.mjs'
import { genererGrisClair, genererPlanchers } from '../../../../scripts/gen-malvoyant-planchers.mjs'

describe('planchers de taille des themes malvoyants', () => {
  it('le fichier genere est a jour avec les feuilles de style', () => {
    exigerAJour('theme-malvoyant-planchers.css')
  })
  it('ne touche que les themes malvoyants', () => {
    const actuel: string = genererPlanchers()
    const selecteurs = actuel.split('\n').filter((l) => l.startsWith(':root') || l.startsWith('.'))
    expect(selecteurs.length).toBeGreaterThan(100)
    for (const s of selecteurs) expect(s.startsWith(":root[data-theme^='malvoyant-']")).toBe(true)
  })
})

describe('gris en dur des themes clairs', () => {
  it('le fichier genere est a jour', () => {
    exigerAJour('theme-clair-gris.css')
  })
  it('ne touche que les themes clairs', () => {
    const lignes = genererGrisClair()
      .split('\n')
      .filter((l) => l.startsWith(':root') || l.startsWith('.'))
    expect(lignes.length).toBeGreaterThan(0)
    for (const s of lignes) expect(s.startsWith(":root[data-base='clair']")).toBe(true)
  })
})
