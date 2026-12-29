import { describe, expect, it } from 'vitest'
import { lireFeuille } from '../feuille-resolue.harness'

const feuille = lireFeuille('components/ChatView.css')
const css = feuille.texte

describe('confinement du Markdown dans les bulles', () => {
  it('autorise les longues chaînes inline à se couper sans élargir les conteneurs flex', () => {
    for (const bloc of ['.msg-body', '.msg-turn']) {
      expect(feuille.valeur(bloc, 'min-width'), bloc).toBe('0')
      expect(feuille.valeur(bloc, 'max-width'), bloc).toBe('100%')
    }
    expect(css).toMatch(/\.md code\s*\{[^}]*overflow-wrap:\s*anywhere;/s)
    expect(css).toMatch(/\.md\s*\{[^}]*max-width:\s*100%;[^}]*overflow-wrap:\s*anywhere;/s)
  })

  it('style les tableaux GFM (entête, bordures, zébrage) sans déborder de la bulle', () => {
    // Aucune barre horizontale dans le fil : le cadre ne defile pas, le tableau tient.
    expect(css).toMatch(/\.md-table-wrap\s*\{[^}]*max-width:\s*100%;[^}]*overflow-x:\s*hidden;/s)
    expect(css).not.toMatch(/\.md-table th\s*\{[^}]*white-space:\s*nowrap/s)
    expect(css).toMatch(/\.md-table\s*\{[^}]*border-collapse:\s*collapse;/s)
    for (const cellule of ['th', 'td'])
      expect(feuille.regle(`.md-table ${cellule}`), cellule).toMatch(/border-bottom:/)
    expect(css).toMatch(/\.md-table tbody tr:nth-child\(even\) td\s*\{/)
    for (const level of ['good', 'warn', 'bad']) {
      expect(css).toMatch(new RegExp(`\\.md-badge-${level}\\s*\\{[^}]*color:`, 's'))
    }
  })
})
