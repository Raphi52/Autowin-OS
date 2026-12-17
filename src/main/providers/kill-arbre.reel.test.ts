import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSurvivable } from '../runs/survivable-spawn'
import { killEscalate } from './watchdog'

/**
 * Le Stop joué sur de VRAIS processus, pour les deux façons de lancer un CLI : en direct, et par le
 * relais de survie. Avec des doubles, la perte du sous-processus restait invisible : Windows termine la
 * racine dès `SIGTERM`, et `taskkill` ne retrouve plus l'arbre d'une racine morte.
 */
const vivant = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const attendre = async (condition: () => boolean, delaiMs: number): Promise<boolean> => {
  const limite = Date.now() + delaiMs
  while (!condition() && Date.now() < limite) await new Promise((r) => setTimeout(r, 50))
  return condition()
}

// Durées bornées : même un test interrompu ne laisse pas ces processus derrière lui.
const VEILLE = 'setTimeout(()=>{},60000)'

describe.skipIf(process.platform !== 'win32')('killEscalate sur un vrai arbre Windows', () => {
  let racine: ChildProcess | undefined
  let dossier: string | undefined
  let arbre: number[] = []

  afterEach(() => {
    for (const pid of arbre) if (vivant(pid)) process.kill(pid)
    if (racine && racine.exitCode === null && racine.signalCode === null) racine.kill()
    if (dossier) rmSync(dossier, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    racine = undefined
    dossier = undefined
    arbre = []
  })

  it('lancement direct : arrête aussi le processus lancé par la racine', async () => {
    const cli = spawn(
      'cmd.exe',
      ['/d', '/s', '/c', `""${process.execPath}" -e "console.log(process.pid);${VEILLE}""`],
      {
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ['ignore', 'pipe', 'ignore']
      }
    )
    racine = cli
    cli.stdout.on('data', (texte: Buffer) => arbre.push(Number(String(texte).trim())))
    expect(await attendre(() => arbre.length === 1, 20_000)).toBe(true)
    expect(arbre.every(vivant)).toBe(true)

    killEscalate(cli)

    expect(await attendre(() => !arbre.some(vivant), 20_000)).toBe(true)
    expect(await attendre(() => cli.signalCode !== null || cli.exitCode !== null, 5_000)).toBe(true)
  }, 50_000)

  it('par le relais : la coupe est immédiate et emporte le CLI et son sous-processus', async () => {
    dossier = mkdtempSync(join(tmpdir(), 'autowin-arret-relais-'))
    const programme =
      `const e=require('node:child_process').spawn(process.execPath,['-e','${VEILLE}'],{stdio:'ignore'});` +
      `console.log(JSON.stringify([process.pid,e.pid]));${VEILLE}`
    const run = spawnSurvivable({
      bin: process.execPath,
      args: ['-e', programme],
      journalRoot: dossier,
      detachedEnabled: true,
      stdin: ''
    })
    racine = run.child
    const journal = run.journalPath!
    const lire = (): boolean => {
      const ligne = readFileSync(journal, 'utf8').split('\n')[0].trim()
      if (ligne.endsWith(']')) arbre = JSON.parse(ligne) as number[]
      return arbre.length === 2
    }
    expect(await attendre(lire, 30_000)).toBe(true)
    expect(arbre.every(vivant)).toBe(true)

    killEscalate(run.child, { relais: run.relais })

    // Le signal est déjà parti au retour de l'appel : l'agent n'a pas le temps d'un geste de plus.
    expect(run.child.killed).toBe(true)
    expect(await attendre(() => !arbre.some(vivant), 20_000)).toBe(true)
    run.release()
  }, 70_000)
})
