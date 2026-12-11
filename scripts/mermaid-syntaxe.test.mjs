import { describe, expect, it } from 'vitest'
import { verifierMermaid } from './mermaid-syntaxe.mjs'

/**
 * Un schéma faux retombe en texte brut dans le fil : le script doit le dire AVANT qu'on le montre.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : faire rendre `valide: true` à `verifierMermaid` sans appeler
 * l'analyseur de mermaid (le schéma cassé passerait alors pour valide).
 */
describe('verifierMermaid', () => {
  it('reconnaît un schéma valide et son type, accents compris', async () => {
    const verdict = await verifierMermaid(
      'mindmap\n  root((Idée))\n    Données\n      Sources du premier essai\n'
    )
    expect(verdict).toEqual({ valide: true, type: 'mindmap' })
  })

  it('refuse un schéma cassé, avec un message', async () => {
    const verdict = await verifierMermaid('mindmap\n  root((x))\n    A(\n')
    expect(verdict.valide).toBe(false)
    expect(verdict.erreur.length).toBeGreaterThan(0)
  })

  it('refuse un type de schéma inconnu', async () => {
    const verdict = await verifierMermaid('pasunschema\n  A --> B\n')
    expect(verdict.valide).toBe(false)
  })
})
