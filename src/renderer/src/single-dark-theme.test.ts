import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { lireFeuille } from './feuille-resolue.harness'

const read = (relativePath: string): string =>
  readFileSync(new URL(relativePath, import.meta.url), 'utf8')

describe('single Dark theme contract', () => {
  const app = read('./App.tsx')
  const shellCss = lireFeuille('assets/app-shell.css').texte
  const modesCss = lireFeuille('assets/theme-modes.css').texte
  const systemCss = lireFeuille('assets/ui-system.css').texte

  it('renders one fixed serious shell without a global Glass control', () => {
    // Le choix sombre / clair existe désormais (Settings · Interface), mais il ne passe PAS par
    // App : il pose `data-theme` sur la racine du document depuis `theme-mode.ts`, et les couleurs
    // claires sont des surcharges de variables dans `theme-modes.css`. La coque garde donc une
    // classe FIXE, et aucun sélecteur de thème ne remonte au niveau App.
    // Le mode visuel du GRAPHE Memory (sombre/galaxy) est un réglage LOCAL à GraphView,
    // persisté par graph-settings — il ne remonte pas dans App.
    expect(app).toContain('className="shell cosmic-outline theme-serious"')
    expect(app).not.toMatch(/Mode glass|setVisualMode|visual-mode\.v1|ThemeIcon|GraphVisualMode/)
    expect(app).not.toMatch(/visualMode/)
    // Ce qu'on garantit est le CÂBLAGE de Knowledge (onglet actif + nettoyage mémoire), pas sa mise
    // en forme : le littéral sur une seule ligne cassait au premier reformatage de Prettier, alors
    // que le montage était intact. On épingle donc les props, pas les retours à la ligne.
    expect(app).toMatch(
      /<KnowledgeView\s+active=\{tab === 'knowledge'\}\s+onCleanMemory=\{openBrainwashConversation\}\s*\/>/
    )
  })

  it('removes global Galaxy branches and theme switch styling', () => {
    for (const css of [shellCss, modesCss, systemCss]) {
      expect(css).not.toMatch(/theme-galaxy|app-theme-switch|theme-switch-option/)
    }
  })
})
