/**
 * L'ÉCOUTEUR DU VEILLEUR NE LIT PAS LE DISQUE (22/12/2026).
 *
 * Il recalculait la forme canonique du chemin à CHAQUE événement, par une lecture bloquante, sur le
 * fil qui dessine la fenêtre : 84 gels et 701 s de fenêtre figée en un jour, nommés
 * `profil: realCanonique` dans gels.jsonl. Le dossier surveillé est déjà canonique : le nom reçu
 * suffit. Second volet : la génération d'un chemin absent compte toujours ses allers-retours.
 */
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureWorkspacePathGenerationMarker } from './workspace-mutation-evidence'

const pause = (ms: number): Promise<void> => new Promise((ok) => setTimeout(ok, ms))
const dossiers: string[] = []
const dossierNeuf = (): string => {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-veilleur-'))
  dossiers.push(dossier)
  return dossier
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const dossier of dossiers.splice(0))
    rmSync(dossier, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

describe('veilleur de génération des chemins absents', () => {
  it('ne relit pas le disque pour les fichiers qui changent autour', async () => {
    const dossier = dossierNeuf()
    await captureWorkspacePathGenerationMarker(dossier, 'absent.txt')
    const canoniques = vi.spyOn(realpathSync, 'native')
    for (let i = 0; i < 40; i += 1) writeFileSync(join(dossier, `voisin-${i}.txt`), 'x')
    await pause(400)
    expect(canoniques).not.toHaveBeenCalled()
  })

  it('voit toujours un chemin absent recréé puis effacé entre deux relevés', async () => {
    const dossier = dossierNeuf()
    const avant = await captureWorkspacePathGenerationMarker(dossier, 'Absent.txt')
    expect(avant).toMatch(/^missing:[0-9a-f-]+:0$/)
    expect(await captureWorkspacePathGenerationMarker(dossier, 'Absent.txt')).toBe(avant)
    writeFileSync(join(dossier, 'Absent.txt'), 'x')
    rmSync(join(dossier, 'Absent.txt'))
    await expect
      .poll(() => captureWorkspacePathGenerationMarker(dossier, 'Absent.txt'), { timeout: 5000 })
      .not.toBe(avant)
  })
})
