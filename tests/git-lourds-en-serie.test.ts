import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/*
 * LE GROUPE `git-lourd` SE JOUE UN FICHIER A LA FOIS, APRES `unite`.
 *
 * Un réglage de configuration peut être écrit et ignoré : `maxThreads: 1` posé sur le groupe l'a été
 * pendant des mois. Ce test lance donc un VRAI Vitest avec les vrais réglages du dépôt, sur des fichiers
 * témoins qui notent leur départ et leur fin, et regarde combien ont vécu en même temps.
 */
vi.setConfig({ hookTimeout: 120_000 })

const DEPOT = resolve(__dirname, '..').replace(/\\/gu, '/')
/** Leurs chemins tombent dans les motifs de `GIT_LOURDS` : Vitest les range lui-même dans le groupe. */
const TEMOINS_GIT = [1, 2, 3].map((n) => `src/main/store/worktree-temoin-${n}.test.ts`)
const TEMOINS_UNITE = [1, 2].map((n) => `src/shared/temoin-${n}.test.ts`)

interface Trace {
  fichier: string
  groupe: string
  quoi: 'debut' | 'fin'
}

/**
 * Chaque témoin attend de voir partir un AUTRE témoin de son groupe avant de finir. Ceux d'`unite` se
 * rencontrent : c'est la preuve que la sonde sait voir deux fichiers à la fois. En série, le premier de
 * `git-lourd` attend `patience` en vain, puis les suivants voient sa trace et finissent aussitôt.
 */
function temoin(fichier: string, groupe: string, journal: string, patience: number): string {
  return `import { appendFileSync, readFileSync } from 'node:fs'
const moi = ${JSON.stringify({ fichier, groupe })}
const noter = (quoi) => appendFileSync(${JSON.stringify(journal)}, JSON.stringify({ ...moi, quoi }) + '\\n')
const unAutreEstParti = () =>
  readFileSync(${JSON.stringify(journal)}, 'utf8').trim().split('\\n').map((l) => JSON.parse(l))
    .some((t) => t.groupe === moi.groupe && t.fichier !== moi.fichier)
it('témoin', async () => {
  noter('debut')
  const limite = Date.now() + ${patience}
  while (Date.now() < limite && !unAutreEstParti()) await new Promise((suite) => setTimeout(suite, 20))
  noter('fin')
})
`
}

/** Le plus grand nombre de fichiers du groupe entre leur début et leur fin au même moment. */
function enMemeTemps(traces: Trace[], groupe: string): number {
  let ouverts = 0
  let maximum = 0
  for (const trace of traces.filter((t) => t.groupe === groupe)) {
    ouverts += trace.quoi === 'debut' ? 1 : -1
    maximum = Math.max(maximum, ouverts)
  }
  return maximum
}

describe('groupe git-lourd — joué en série, mesuré sur une vraie exécution', () => {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-serie-'))
  const journal = join(racine, 'journal.jsonl')
  let code: number | null = null
  let sortie = ''
  let traces: Trace[] = []

  beforeAll(async () => {
    const poser = (chemin: string, contenu: string): void => {
      mkdirSync(dirname(join(racine, chemin)), { recursive: true })
      writeFileSync(join(racine, chemin), contenu)
    }
    for (const f of TEMOINS_GIT) poser(f, temoin(f, 'git-lourd', journal, 4_000))
    for (const f of TEMOINS_UNITE) poser(f, temoin(f, 'unite', journal, 15_000))
    // Les réglages du dépôt, tels quels, sur une racine de témoins : seules les préparations du dépôt
    // sautent (place du poste, nettoyage), et le chemin d'un pool maison devient absolu.
    poser(
      'vitest.config.ts',
      `import reelle from ${JSON.stringify(`${DEPOT}/vitest.config.ts`)}
const adapter = (test) => ({
  ...test, globals: true, globalSetup: [], setupFiles: [],
  ...(test.pool?.startsWith('./') ? { pool: ${JSON.stringify(DEPOT)} + test.pool.slice(1) } : {})
})
export default {
  test: {
    ...adapter(reelle.test),
    projects: reelle.test.projects.map((groupe) => ({ ...groupe, test: adapter(groupe.test) }))
  }
}
`
    )
    // Sans les variables du Vitest qui joue CE test : l'enfant se croirait dans un de ses threads.
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([nom]) => !/^(VITEST|TINYPOOL)/u.test(nom))
    )
    code = await new Promise<number | null>((fini, rate) => {
      const enfant = spawn(
        process.execPath,
        [join(DEPOT, 'node_modules/vitest/vitest.mjs'), 'run', '--root', racine],
        { cwd: racine, env, windowsHide: true }
      )
      enfant.stdout.on('data', (bout) => (sortie += String(bout)))
      enfant.stderr.on('data', (bout) => (sortie += String(bout)))
      enfant.on('error', rate)
      enfant.on('close', fini)
    })
    traces = readFileSync(journal, 'utf8')
      .trim()
      .split('\n')
      .map((ligne) => JSON.parse(ligne) as Trace)
  })

  afterAll(() => rmSync(racine, { recursive: true, force: true }))

  it('joue tous les fichiers, sans en sauter', () => {
    expect(code, sortie).toBe(0)
    const finis = traces.filter((t) => t.quoi === 'fin').map((t) => t.fichier)
    expect(finis.sort()).toEqual([...TEMOINS_GIT, ...TEMOINS_UNITE].sort())
  })

  it('la sonde voit bien deux fichiers à la fois dans `unite`', () => {
    expect(enMemeTemps(traces, 'unite')).toBe(2)
  })

  it('un seul fichier git-lourd à la fois', () => {
    expect(enMemeTemps(traces, 'git-lourd')).toBe(1)
  })

  it('le groupe part après la fin d’`unite`', () => {
    expect(traces.slice(0, 4).map((t) => t.groupe)).toEqual(Array(4).fill('unite'))
  })
})
