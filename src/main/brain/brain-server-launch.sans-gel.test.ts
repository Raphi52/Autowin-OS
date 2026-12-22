import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { ensureBrainIndexFresh, resetBrainIndexRefreshAttempt } from './brain-index-refresh'
import { ensureBrainServerStarted, resetBrainLaunchAttempt } from './brain-server-launch'

/**
 * RELANCER LE BRAIN NE TIENT PAS LA FENÊTRE. Chaque lancement relisait `pyvenv.cfg`, trois lignes, en
 * bloquant : 21 s figées en deux jours, 4,6 s d'un coup (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const dossiers: string[] = []
afterEach(async () => {
  resetBrainIndexRefreshAttempt()
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

function fauxBrain(): { env: NodeJS.ProcessEnv; base: string } {
  const root = mkdtempSync(join(tmpdir(), 'brain-sans-gel-'))
  dossiers.push(root)
  const venv = join(root, 'venv')
  const base = join(root, 'python-de-base')
  const tooling = join(root, 'outils')
  for (const d of [join(venv, 'Scripts'), base, tooling, join(root, 'knowledge')])
    mkdirSync(d, { recursive: true })
  const python = join(venv, 'Scripts', 'python.exe')
  for (const f of [python, join(venv, 'Scripts', 'pythonw.exe'), join(base, 'pythonw.exe')])
    writeFileSync(f, '')
  for (const f of ['brain_index.py', 'brain_server.py']) writeFileSync(join(tooling, f), '')
  writeFileSync(join(venv, 'pyvenv.cfg'), `home = ${base}\nuv = 0.9.1\n`)
  return {
    base: join(base, 'pythonw.exe'),
    env: { AUTOWIN_BRAIN_ROOT: root, AUTOWIN_BRAIN_TOOLING: tooling, AUTOWIN_BRAIN_PYTHON: python }
  }
}

const lecturesDuVenv = (): unknown[] =>
  vi.mocked(fs.readFileSync).mock.calls.filter(([chemin]) => String(chemin).includes('pyvenv.cfg'))

describe('lancement du Brain — sans gel', () => {
  it('reconstruit l’index avec le Python de base, sans lire le venv en bloquant', async () => {
    const { env, base } = fauxBrain()
    const lancements: string[] = []
    vi.mocked(fs.readFileSync).mockClear()
    const r = await ensureBrainIndexFresh({
      env,
      readHealth: async () => ({
        state: 'degraded',
        reasons: ['index freshness mismatch (content_fresh=false): knowledge notes changed']
      }),
      spawnFn: ((bin: string) => {
        lancements.push(bin)
        return { unref: () => undefined, once: () => undefined }
      }) as never
    })
    expect(r.status).toBe('launched')
    expect(lancements).toEqual([base])
    expect(lecturesDuVenv()).toEqual([])
  })

  it('démarre le serveur sans lire le venv en bloquant', async () => {
    const { env } = fauxBrain()
    resetBrainLaunchAttempt(env)
    const lancer = vi.fn(async () => undefined)
    vi.mocked(fs.readFileSync).mockClear()
    await ensureBrainServerStarted(async () => false, env, lancer as never)
    expect(lancer).toHaveBeenCalled()
    expect(lecturesDuVenv()).toEqual([])
  })
})
