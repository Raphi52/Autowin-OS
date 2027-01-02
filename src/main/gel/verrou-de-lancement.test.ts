import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lancerSondeCodex } from '../providers/codex-sonde-hors-fil'
import { arreterFilDExecution, execFileHorsFil } from './execution-hors-fil'
import { instrumenterEntreesSortiesDuMain } from './gel-main'
import { lancerDetacheHorsFil } from './lancement-hors-fil'
import { CODE_VERROU_DE_LANCEMENT, sousVerrouDeLancement } from './verrou-de-lancement'

/**
 * GEL TOTAL DE 30 MIN (2027-01-01) : `codex app-server`, lancé par un fil secondaire pendant un
 * `execFileSync git` du fil principal, avait hérité du tuyau de git et le retenait.
 *
 * L'assertion ne dépend pas du hasard de la course : pendant un appel synchrone du fil principal,
 * AUCUN des trois lanceurs ne doit créer de processus. Chaque enfant écrit l'heure de sa naissance.
 */
const modules = createRequire(import.meta.url)(
  'node:child_process'
) as typeof import('node:child_process')
const NAISSANCE = 'process.stdout.write(String(Date.now()))'
const DUREE_MS = 1500
let defaire: () => void

beforeAll(() => {
  defaire = instrumenterEntreesSortiesDuMain(60_000, () => {})
})
afterAll(async () => {
  defaire()
  await arreterFilDExecution()
})

/**
 * Tient le fil principal dans un vrai `execFileSync`, demande un lancement PENDANT cet appel, et
 * rend l'heure de sa fin.
 *
 * fix-ok: src/main/gel/verrou-de-lancement.test.ts — demandé AVANT l'appel, le lancement pouvait
 * prendre le verrou en premier, ordre permis (le fil principal attend alors) que le test refusait.
 * `execFileSync` lit ses options une fois le verrou pris : la demande part donc de cette lecture.
 */
function demanderPendantUneCommandeSynchrone<T>(demander: () => T): { demande: T; fin: number } {
  const demandes: T[] = []
  modules.execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${DUREE_MS})`], {
    get windowsHide() {
      if (demandes.length === 0) demandes.push(demander())
      return true
    }
  })
  const fin = Date.now()
  expect(demandes).toHaveLength(1)
  return { demande: demandes[0], fin }
}

describe('un seul fil crée des processus à la fois', () => {
  it('execFileHorsFil attend la fin de l’appel synchrone du fil principal', async () => {
    await execFileHorsFil(process.execPath, ['-e', '']) // fil déjà prêt : il partirait aussitôt
    const { demande: enfant, fin } = demanderPendantUneCommandeSynchrone(() =>
      execFileHorsFil(process.execPath, ['-e', NAISSANCE])
    )
    expect(Number((await enfant).stdout)).toBeGreaterThanOrEqual(fin - 50)
  })

  it('la sonde Codex aussi', async () => {
    const { demande: sonde, fin } = demanderPendantUneCommandeSynchrone(() =>
      lancerSondeCodex(process.execPath, ['-e', NAISSANCE], process.env)
    )
    let sortie = ''
    sonde.stdout.on('data', (octets) => (sortie += String(octets)))
    await new Promise((ok) => sonde.once('close', ok))
    expect(Number(sortie)).toBeGreaterThanOrEqual(fin - 50)
  })

  it('le lancement détaché aussi', async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import('node:fs')
    const { join } = await import('node:path')
    const { tmpdir } = await import('node:os')
    const dossier = mkdtempSync(join(tmpdir(), 'git-verrou-'))
    const fichier = join(dossier, 'naissance')
    const code = `require('node:fs').writeFileSync(${JSON.stringify(fichier)}, String(Date.now()))`
    const { demande: lance, fin } = demanderPendantUneCommandeSynchrone(() =>
      lancerDetacheHorsFil(process.execPath, ['-e', code], {
        env: process.env,
        detached: true,
        stdio: 'ignore',
        windowsHide: true
      })
    )
    await lance
    const lire = (): number => {
      try {
        return Number(readFileSync(fichier, 'utf8'))
      } catch {
        return 0
      }
    }
    await expect.poll(lire, { timeout: 10_000 }).toBeGreaterThanOrEqual(fin - 50)
    rmSync(dossier, { recursive: true, force: true })
  })

  it('un fil arrêté sans rendre le verrou ne suspend pas l’application', async () => {
    const fil = new Worker(
      `${CODE_VERROU_DE_LANCEMENT}
      lancerSousVerrou(() => { require('node:worker_threads').parentPort.postMessage('tenu'); for (;;); })`,
      { eval: true }
    )
    await new Promise((ok) => fil.once('message', ok))
    await fil.terminate()
    const depart = Date.now()
    expect(sousVerrouDeLancement(() => 'fait', 300)).toBe('fait')
    expect(Date.now() - depart).toBeLessThan(5000)
    // Et le verrou est bien rendu : le lanceur suivant passe.
    await expect(execFileHorsFil(process.execPath, ['-e', NAISSANCE])).resolves.toBeDefined()
  })
})
