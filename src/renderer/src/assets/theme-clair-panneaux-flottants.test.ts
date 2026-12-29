import { describe, expect, it } from 'vitest'
import { lireFeuille } from '../feuille-resolue.harness'

const feuille = lireFeuille('assets/theme-modes.css')

/**
 * PANNEAUX FLOTTANTS EN MODE CLAIR (signalé avec capture le 2026-09-18).
 * Deux panneaux restaient peints en couleurs de nuit EN DUR :
 *  - « Quotas fournisseurs » : `background: rgba(0, 0, 0, 0.98)` (ModelQuotaIndicator.css l.147) ;
 *  - le menu « Orchestrateur » : `rgba(8, 8, 10, 0.985)` (ChatView.css l.3517), dont les libellés
 *    prennent les jetons de texte du mode clair — donc du sombre sur du sombre, illisible.
 * La surcharge se pose ICI, jamais au point d'usage.
 */
const regle = (selecteur: string): string => feuille.regle(selecteur)

describe('mode clair : panneaux flottants repeints', () => {
  it('le panneau des quotas a un fond clair', () => {
    const bloc = regle(":root[data-base='clair'] .model-quota-popover")
    expect(bloc, 'surcharge claire de .model-quota-popover absente').not.toBe('')
    expect(bloc).toMatch(/background:\s*#f/i)
  })

  it('les libellés secondaires du panneau des quotas sont assombris', () => {
    for (const libelle of [
      '.model-quota-popover small',
      '.model-quota-values small',
      '.model-quota-window > strong'
    ])
      expect(regle(`:root[data-base='clair'] ${libelle}`), libelle).toMatch(/(^|\n) *color: /)
  })

  it('le menu Orchestrateur a un fond clair', () => {
    const bloc = regle(":root[data-base='clair'] .model-select-menu")
    expect(bloc, 'surcharge claire de .model-select-menu absente').not.toBe('')
    expect(bloc).toMatch(/background:\s*#f/i)
  })
})
