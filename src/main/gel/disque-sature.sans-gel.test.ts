import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * 2027-01-01 : disque mécanique saturé, 2 à 3 s par accès. La fenêtre a été figée par les accès synchrones de ces
 * trois chemins (gels.jsonl) : 118 s, 98 s et 52 s cumulées en moins d'une heure. Aucun ne doit en refaire un.
 */
const bloquants = vi.hoisted(() => ({ appels: [] as string[] }))
vi.mock('node:fs', async (original) => {
  const reel = await original<typeof import('node:fs')>()
  const suivi = Object.fromEntries(
    (['readFileSync', 'writeFileSync', 'mkdirSync', 'rmSync'] as const).map((nom) => [
      nom,
      (...args: unknown[]) => {
        bloquants.appels.push(`${nom} ${String(args[0])}`)
        return (reel[nom] as (...a: unknown[]) => unknown)(...args)
      }
    ])
  )
  return { ...reel, ...suivi, default: { ...reel, ...suivi } }
})

import { jetonsDeCauseParFichier } from '../hooks/default-gate-hooks'
import { creerGardeRepriseCrash } from '../runs/garde-reprise-plantage'
import { reuseOrCreateConvRun } from '../runs/conv-runs'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'

let dossier: string
const dansLeDossier = (): string[] => bloquants.appels.filter((a) => a.includes(basename(dossier)))

beforeEach(() => {
  dossier = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-sature-')))
  bloquants.appels.length = 0
})

describe('disque saturé : la fenêtre ne l’attend pas', () => {
  it('le jeton de cause se lit sans bloquer, dans la preuve comme dans un fichier non suivi', async () => {
    const ligne = '// fix-ok: la cause est nommee'
    await writeFile(join(dossier, 'a.ts'), `${ligne}\n`)
    await writeFile(join(dossier, 'b.ts'), `${ligne}\n`)
    execFileSync('git', ['init', '-q'], { cwd: dossier, windowsHide: true })
    const preuve = {
      kind: 'mutation',
      workspaceRoot: dossier,
      writtenLineFingerprintsByPath: { 'a.ts': [exactLineFingerprint(ligne)] }
    } as never
    const jetons = await jetonsDeCauseParFichier(undefined, [preuve], ['b.ts'], dossier)
    expect(jetons).toEqual({ 'a.ts': true, 'b.ts': true })
    expect(dansLeDossier()).toEqual([])
  })

  it('le marqueur de reprise est sur le disque quand `poser` rend la main', async () => {
    const fichier = join(dossier, 'reprises.json')
    await creerGardeRepriseCrash(fichier, () => undefined).poser('run-a')
    expect(await readFile(fichier, 'utf8')).toContain('run-a')
    expect(dansLeDossier()).toEqual([])
  })

  it('un RUN.md neuf s’écrit sans bloquer', async () => {
    const { path, reused } = await reuseOrCreateConvRun('conv-1', 'une tâche', dossier)
    expect(reused).toBe(false)
    expect(await readFile(path, 'utf8')).toContain('## Besoin\nune tâche')
    expect(dansLeDossier()).toEqual([])
  })
})
