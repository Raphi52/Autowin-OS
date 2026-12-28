import { afterEach, describe, expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * Gel mesure le 2026-10-10 (`gels.jsonl`, 06:55) : `discover` lisait le workspace en
 * `readdirSync` -- 240 dossiers, 2 860 ms de thread principal tenu pendant
 * `os:behaviourComposition`. L'inventaire doit parcourir les dossiers sans aucune lecture
 * synchrone de repertoire.
 *
 * Decembre 2026 : un seul `existsSync` du meme ecran a tenu la fenetre 24 s sur disque mecanique.
 * Le contrat couvre donc TOUTE lecture synchrone, de l'inventaire a la lecture d'un fichier.
 */
const LECTURES_SYNCHRONES = [
  'existsSync',
  'statSync',
  'lstatSync',
  'readFileSync',
  'readdirSync',
  'openSync',
  'readSync',
  'realpathSync'
] as const

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    existsSync: vi.fn(original.existsSync),
    statSync: vi.fn(original.statSync),
    lstatSync: vi.fn(original.lstatSync),
    readFileSync: vi.fn(original.readFileSync),
    readdirSync: vi.fn(original.readdirSync),
    openSync: vi.fn(original.openSync),
    readSync: vi.fn(original.readSync),
    realpathSync: Object.assign(vi.fn(original.realpathSync), {
      native: original.realpathSync.native
    })
  }
})

vi.mock('../gardes/capability-controls', () => ({
  listCapabilities: vi.fn(async () => [])
}))

const sandboxes: string[] = []
afterEach(async () => {
  for (const dir of sandboxes.splice(0)) await supprimerArbre(dir)
})

describe('listBehaviourFiles — parcours sans gel', () => {
  it('trouve les fichiers imbriques et en lit un, sans une seule lecture synchrone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'behaviour-sans-gel-'))
    sandboxes.push(root)
    const workspace = join(root, 'workspace')
    for (let i = 0; i < 12; i += 1)
      mkdirSync(join(workspace, `p${i}`, 'a', 'b'), { recursive: true })
    writeFileSync(join(workspace, 'p3', 'a', 'b', 'CLAUDE.md'), 'profond', 'utf8')
    writeFileSync(join(workspace, 'p7', 'AGENTS.md'), 'agents', 'utf8')
    mkdirSync(join(root, 'home'), { recursive: true })

    const { listBehaviourFiles, readBehaviourFileFromManifest } = await import('./behaviour-files')
    const requete = {
      workspaceRoot: workspace,
      contextRoot: join(workspace, 'p7'),
      homeRoot: join(root, 'home')
    }
    for (const nom of LECTURES_SYNCHRONES) vi.mocked(fs[nom]).mockClear()
    const files = await listBehaviourFiles(requete)
    const injecte = files.find((file) => file.state === 'injected')
    const texte = await readBehaviourFileFromManifest(injecte?.id ?? '', files, requete)
    const appels = LECTURES_SYNCHRONES.filter((nom) => vi.mocked(fs[nom]).mock.calls.length > 0)

    expect(appels).toEqual([])
    expect(texte).toBe('agents')
    const chemins = files.map((f) => f.path.replace(/\\/g, '/'))
    expect(chemins.some((p) => p.endsWith('p3/a/b/CLAUDE.md'))).toBe(true)
    expect(chemins.some((p) => p.endsWith('p7/AGENTS.md'))).toBe(true)
  })
})
