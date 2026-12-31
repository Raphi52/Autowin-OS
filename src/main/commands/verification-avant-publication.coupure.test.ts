import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { AppCommandBus } from './commands'
import type { MesureVerifiee } from './publication'
import { verifierAvantPublication } from './verification-avant-publication'
import { verifyTimeoutOutcome } from './verify-command'

/**
 * UNE SUITE COUPÉE PAR LE TEMPS N'EST PAS UN TEST ROUGE. Sur un poste saturé, un lot de plan vérifié a été
 * refusé « tests rouges » alors qu'aucun test n'avait échoué, et rien ne le reprenait : seul un contrôle
 * « non vérifié » suit la reprise automatique. Il ne vaut jamais un vert.
 */
const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) supprimerArbre(d)
})

function depot(scriptDeTest: string): string {
  const repo = mkdtempSync(join(tmpdir(), 'autowin-coupure-'))
  dossiers.push(repo)
  mkdirSync(join(repo, 'src'))
  writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: scriptDeTest } }))
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(repo, 'src', 'a.test.ts'), "import './a'\n")
  execFileSync('git', ['init', '-q'], { cwd: repo })
  execFileSync('git', ['add', '-A'], { cwd: repo })
  return repo
}

const coupee = (output: string): MesureVerifiee => ({
  allowed: true,
  ...verifyTimeoutOutcome('vitest related', 600_000, output),
  parPortee: true
})

function controler(repo: string, output: string) {
  const mesurerAvecRapport = vi.fn(async () => coupee(output))
  const bus = { mesurerAvecRapport } as unknown as AppCommandBus
  return verifierAvantPublication(bus, repo, ['src/a.ts'])
}

describe('suite de tests coupée par le temps', () => {
  it('aucun test en échec : non vérifié, avec sa cause', async () => {
    const verdict = await controler(depot('vitest run'), ' ✓ src/b.test.ts (3 tests) 12ms')
    expect(verdict.statut).toBe('non-verifie')
    expect(verdict).toMatchObject({
      raison: expect.stringMatching(/coupés par le temps, aucun test en échec/)
    })
  })

  it('un test déjà nommé en échec avant la coupure : reste rouge', async () => {
    const verdict = await controler(
      depot('vitest run'),
      ' \u001b[31m❯\u001b[39m src/a.test.ts (3 tests | 1 failed) 12ms\n ✓ src/b.test.ts (1 test) 2ms'
    )
    expect(verdict).toMatchObject({ statut: 'echec', testsEnEchec: ['src/a.test.ts'] })
  })

  it('même règle pour la suite d’un projet sans vitest', async () => {
    const verdict = await controler(depot('node lancer-tests.js'), 'test 12 sur 77')
    expect(verdict).toMatchObject({
      statut: 'non-verifie',
      raison: expect.stringMatching(/coupés par le temps/)
    })
  })

  it('deux projets de tests, l’un fini rouge, l’autre coupé : rouge', async () => {
    const repo = depot('vitest run')
    mkdirSync(join(repo, 'web'))
    writeFileSync(join(repo, 'web', 'package.json'), '{"scripts":{"test":"vitest run"}}')
    writeFileSync(join(repo, 'web', 'b.ts'), 'export const b = 1\n')
    const rouge = join(repo, 'web', 'b.test.ts')
    writeFileSync(rouge, "import './b'\n")
    execFileSync('git', ['add', '-A'], { cwd: repo })
    const rapport = JSON.stringify({
      success: false,
      numTotalTests: 1,
      numFailedTests: 1,
      testResults: [
        {
          name: rouge,
          status: 'failed',
          assertionResults: [{ status: 'failed', fullName: 'b', failureMessages: ['Error: b'] }]
        }
      ]
    })
    const mesurerAvecRapport = vi.fn(async (racine: string) =>
      /web$/u.test(racine)
        ? { ...coupee(''), exitCode: 1, rougesAvantCoupure: undefined, rapport }
        : coupee(' ✓ src/a.test.ts (1 test) 2ms')
    )
    const bus = { mesurerAvecRapport } as unknown as AppCommandBus
    expect(await verifierAvantPublication(bus, repo, ['src/a.ts', 'web/b.ts'])).toMatchObject({
      statut: 'echec',
      testsEnEchec: ['web/b.test.ts']
    })
    expect(mesurerAvecRapport).toHaveBeenCalledTimes(2)
  })
})
