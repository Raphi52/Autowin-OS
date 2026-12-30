import { mkdtempSync } from 'node:fs'
import * as fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreLesAjouts, viderLesAjoutsEnAttente } from '../gel/ajout-hors-fil'
import {
  appendConvActivity,
  lireActiviteSansBloquer,
  loadConvActivity,
  removeConvActivity
} from './conv-activity'

/**
 * NOTER UN APPEL NE TIENT PAS LA FENÊTRE. Chaque appel d'un agent ajoutait sa ligne au journal du fil en
 * bloquant : 32 s figées en deux jours (`gels.jsonl`, 2026-12-21).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, appendFileSync: vi.fn(original.appendFileSync) }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})
const racine = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'activite-sans-gel-'))
  dossiers.push(d)
  return d
}
const noter = (root: string, n: number): void =>
  appendConvActivity('conv-1', { kind: 'exec', label: `appel ${n}` }, root)
const libelles = (entrees: Array<{ label: string }>): string[] => entrees.map((e) => e.label)

describe('le journal d’activité d’un fil — sans gel', () => {
  it('garde chaque ligne, dans l’ordre, lisible aussitôt, sans écriture bloquante', async () => {
    const root = racine()
    vi.mocked(fs.appendFileSync).mockClear()
    const attendus: string[] = []
    for (let n = 0; n < 6; n++) {
      noter(root, n)
      attendus.push(`appel ${n}`)
      expect(libelles(loadConvActivity('conv-1', root))).toEqual(attendus)
      if (n % 2) await new Promise((r) => setTimeout(r, 5))
    }
    expect(libelles(await lireActiviteSansBloquer('conv-1', root))).toEqual(attendus)
    expect(fs.appendFileSync).not.toHaveBeenCalled()
    await attendreQue(
      async () =>
        (await readFile(join(root, 'conv-1.jsonl'), 'utf8').catch(() => '')).trim().split('\n')
          .length === 6
    )
  })

  it('un fil supprimé pendant qu’une ligne part ne laisse pas de journal derrière lui', async () => {
    const root = racine()
    noter(root, 0)
    // La ligne est partie vers le disque ; une autre attend.
    await Promise.resolve()
    noter(root, 1)
    expect(removeConvActivity('conv-1', root)).toBe(true)
    expect(loadConvActivity('conv-1', root)).toEqual([])
    await attendreLesAjouts(join(root, 'conv-1.jsonl'))
    expect(fs.existsSync(join(root, 'conv-1.jsonl'))).toBe(false)
  })

  it('l’app se ferme juste après : aucune ligne n’est perdue ni doublée', async () => {
    const root = racine()
    for (let n = 0; n < 3; n++) noter(root, n)
    viderLesAjoutsEnAttente()
    await new Promise((r) => setTimeout(r, 50))
    const lignes = (await readFile(join(root, 'conv-1.jsonl'), 'utf8')).trim().split('\n')
    expect(lignes.map((l) => JSON.parse(l).label)).toEqual(['appel 0', 'appel 1', 'appel 2'])
  })
})
