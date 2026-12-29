import { resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import { watchdogClaimsFromEvidence } from './orchestrator-contrats'

const chemins = vi.hoisted(() => ({ resolus: 0 }))
vi.mock('node:path', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:path')>()
  return {
    ...reel,
    resolve: (...morceaux: string[]): string => {
      chemins.resolus += 1
      return reel.resolve(...morceaux)
    }
  }
})

/**
 * Lue dans le processus qui fait vivre la fenêtre, à chaque publication d'un travail d'agent
 * (`os.ts`, `orchestrator-run.ts`). Mesuré le 06/11/2026 : 10,3 s pour 2 344 fichiers, parce que
 * chaque chemin était cherché parmi tous ceux de la preuve.
 */
describe('watchdogClaimsFromEvidence — sans tenir la fenêtre', () => {
  it('3 000 fichiers publiés : lignes et marqueurs relus sans comparer les chemins deux à deux', () => {
    const publies = Array.from({ length: 3_000 }, (_, i) => `src/dossier-${i % 50}/fichier-${i}.ts`)
    const parChemin = <T>(valeur: (i: number) => T): Record<string, T> =>
      Object.fromEntries(publies.map((chemin, i) => [chemin, valeur(i)]))
    const preuve = {
      ok: true,
      kind: 'mutation',
      type: 'workspace_delta',
      paths: publies,
      writtenLineFingerprintsByPath: parChemin((i) => [`ligne-${i}`]),
      pathGenerationMarkers: parChemin((i) => `marqueur-${i}`)
    } as unknown as ExecutionEvidence

    chemins.resolus = 0
    const claims = watchdogClaimsFromEvidence([preuve], 'C:/depot')
    const resolus = chemins.resolus

    const dernier = resolve('C:/depot', publies[2_999]!)
    expect(claims.mutatedPaths).toHaveLength(3_000)
    expect(claims.mutatedLineFingerprints?.[dernier]).toEqual(['ligne-2999'])
    expect(claims.mutatedPathGenerationMarkers?.[dernier]).toBe('marqueur-2999')
    // Un compte proportionnel aux fichiers ; comparés deux à deux, il passerait les 4 millions.
    expect(resolus).toBeLessThan(3_000 * 10)
  })

  it('un chemin écrit avec des barres inverses retrouve ses lignes, la première entrée gagne', () => {
    const preuve = {
      ok: true,
      kind: 'mutation',
      type: 'workspace_delta',
      paths: ['src/a.ts'],
      writtenLineFingerprintsByPath: { 'src\\a.ts': ['premiere'], './src/a.ts': ['seconde'] },
      pathGenerationMarkers: { 'src\\a.ts': 'm1' }
    } as unknown as ExecutionEvidence

    const claims = watchdogClaimsFromEvidence([preuve], 'C:/depot')

    const absolu = resolve('C:/depot', 'src/a.ts')
    expect(claims.mutatedLineFingerprints?.[absolu]).toEqual(['premiere'])
    expect(claims.mutatedPathGenerationMarkers?.[absolu]).toBe('m1')
  })
})
