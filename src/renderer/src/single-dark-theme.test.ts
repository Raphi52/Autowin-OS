import { describe, expect, it } from 'vitest'
import { lireFeuille } from './feuille-resolue.harness'

// La classe fixe de la coque se vérifie montée : `App.decor-accueil.test.tsx`.
describe('single Dark theme contract', () => {
  const shellCss = lireFeuille('assets/app-shell.css').texte
  const modesCss = lireFeuille('assets/theme-modes.css').texte
  const systemCss = lireFeuille('assets/ui-system.css').texte

  it('removes global Galaxy branches and theme switch styling', () => {
    for (const css of [shellCss, modesCss, systemCss]) {
      expect(css).not.toMatch(/theme-galaxy|app-theme-switch|theme-switch-option/)
    }
  })
})
