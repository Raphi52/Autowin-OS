import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { arbresSuivis } from '../verify/verify-extinction'
import type { AppCommandBus } from './commands'
import { spawnVerify } from './verification'

/**
 * UNE COMMANDE FINIE REND SON CODE, même si un processus qu'elle a lancé vit encore et tient sa sortie.
 *
 * Vrais processus : le parent lance un survivant qui hérite de ses tuyaux, puis sort. Attendre la
 * fermeture des tuyaux au lieu de la sortie rendait « coupée, sans verdict » sur une suite finie.
 */
const bus = { workspaceDuTour: undefined } as unknown as AppCommandBus
const PLAFOND = { silenceMs: 15_000, totalMs: 30_000 }

let dossier: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'autowin-sortie-gardee-'))
})
afterEach(async () => {
  try {
    process.kill(Number(readFileSync(join(dossier, 'pid'), 'utf8')))
  } catch {
    // Le survivant a fini seul.
  }
  await supprimerArbreAsync(dossier, { tentatives: 50 })
})

/** Joue un parent qui lance `survivant`, écrit une ligne et sort avec `code`. */
function jouer(survivant: string, code: number): ReturnType<typeof spawnVerify> {
  writeFileSync(join(dossier, 'survivant.cjs'), survivant)
  writeFileSync(
    join(dossier, 'parent.cjs'),
    `const enfant = require('node:child_process').spawn(process.execPath, ['survivant.cjs'], {
  detached: true, windowsHide: true, stdio: 'inherit'
})
require('node:fs').writeFileSync('pid', String(enfant.pid))
enfant.unref()
console.log('ligne du parent')
process.exitCode = ${code}`
  )
  return spawnVerify(
    bus,
    [process.execPath, 'parent.cjs'],
    dossier,
    'parent',
    undefined,
    undefined,
    undefined,
    PLAFOND
  )
}

const survivantVivant = (): boolean =>
  process.kill(Number(readFileSync(join(dossier, 'pid'), 'utf8')), 0)

describe('spawnVerify — la commande est finie, un processus qu’elle a lancé ne l’est pas', () => {
  it.each([0, 3])(
    'rend le code %i de la commande sans attendre le survivant, ni le tuer',
    async (code) => {
      const issue = await jouer('setTimeout(() => {}, 60_000)', code)
      expect(issue).toMatchObject({ ok: code === 0, exitCode: code })
      expect(issue.coupure).toBeUndefined()
      expect(issue.output).toContain('ligne du parent')
      expect(issue.output).toContain('garde sa sortie ouverte')
      expect(survivantVivant()).toBe(true)
      expect(arbresSuivis()).toEqual([])
    },
    40_000
  )

  it('ne perd pas ce qui s’écrit encore juste après la sortie', async () => {
    const issue = await jouer(
      `let n = 0
const t = setInterval(() => {
  console.log('suite ' + 'x'.repeat(100_000))
  if (++n === 20) { clearInterval(t); console.log('dernière ligne') }
}, 100)`,
      0
    )
    expect(issue).toMatchObject({ ok: true, exitCode: 0 })
    expect(issue.output).toContain('dernière ligne')
    // Tout s'est fermé : le verdict est venu de la fermeture, sans la réserve.
    expect(issue.output).not.toContain('garde sa sortie ouverte')
  }, 40_000)

  it('un survivant qui écrit sans fin ne retient pas le code', async () => {
    const issue = await jouer("setInterval(() => console.log('encore'), 100)", 0)
    expect(issue).toMatchObject({ ok: true, exitCode: 0 })
    expect(issue.coupure).toBeUndefined()
    expect(survivantVivant()).toBe(true)
  }, 40_000)
})
