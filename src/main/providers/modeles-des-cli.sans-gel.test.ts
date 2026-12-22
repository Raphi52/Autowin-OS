import { ChildProcess } from 'node:child_process'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { arreterFilDExecution } from '../gel/execution-hors-fil'
import { catalogueAgy } from './agy-modeles'
import { catalogueGrok } from './grok-modeles'

/**
 * LIRE LES MODÈLES DE GROK ET DE GEMINI NE TIENT PAS LA FENÊTRE. Créer le processus du CLI bloque le fil
 * qui le lance : `grok models` l'a figée 7,2 s et `agy models` 3 s d'un coup (`gels.jsonl`, 2026-12-22).
 * Node tient ici le rôle du CLI : il refuse l'argument `models`, le catalogue garde son entrée « défaut ».
 */
afterAll(() => arreterFilDExecution())

describe('les modèles annoncés par un CLI — sans gel', () => {
  it.each([
    ['grok', catalogueGrok],
    ['agy', catalogueAgy]
  ])('%s : aucun processus créé sur le fil de la fenêtre', async (_nom, catalogue) => {
    const creations = vi.spyOn(
      ChildProcess.prototype as unknown as { spawn: () => unknown },
      'spawn'
    )
    try {
      expect(await catalogue(() => process.execPath)).toHaveLength(1)
      expect(creations).not.toHaveBeenCalled()
    } finally {
      creations.mockRestore()
    }
  })
})
