import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { spawnSurvivable } from './survivable-spawn'

/**
 * LA FIN D'UN AGENT NE TIENT PAS LA FENÊTRE. À chaque agent fini, l'app relisait son journal ENTIER,
 * en bloquant, pour savoir s'il était vide : 22 lectures, 76 s figées en deux jours, 18 s d'un coup
 * (`gels.jsonl`, 2026-12-22). Un journal garde ses lignes ; vide, il disparaît toujours.
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

async function jouer(script: string): Promise<{ journal: string; diagnostic: string }> {
  const root = mkdtempSync(join(tmpdir(), 'fin-sans-gel-'))
  dossiers.push(root)
  const fichier = join(root, 'agent.mjs')
  writeFileSync(fichier, script)
  vi.mocked(fs.readFileSync).mockClear()
  const run = spawnSurvivable({
    bin: process.execPath,
    args: [fichier],
    journalRoot: root,
    runId: 'run-sans-gel'
  })
  await new Promise<void>((resolve) => run.child.once('close', () => resolve()))
  return { journal: run.journalPath!, diagnostic: run.diagnosticPath! }
}

const lectures = (...chemins: string[]): string[] =>
  vi
    .mocked(fs.readFileSync)
    .mock.calls.map(([chemin]) => String(chemin))
    .filter((chemin) => chemins.includes(chemin))

describe('la fin d’un agent — sans gel', () => {
  it('garde un journal rempli et retire le diagnostic vide, sans lecture synchrone', async () => {
    const { journal, diagnostic } = await jouer(
      `process.stdout.write('\\n'.repeat(5000) + '{"n":1}\\n')`
    )
    await attendreQue(() => !existsSync(diagnostic))
    expect(existsSync(journal)).toBe(true)
    expect(lectures(journal, diagnostic)).toEqual([])
  })

  it('retire un journal qui ne contient que des lignes vides, sans lecture synchrone', async () => {
    const { journal, diagnostic } = await jouer(`process.stdout.write('\\n \\n')`)
    await attendreQue(() => !existsSync(journal))
    expect(lectures(journal, diagnostic)).toEqual([])
  })
})
