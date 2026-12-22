import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { constants, getPriority, setPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AppCommandBus } from './commands'
import { spawnVerify } from './verification'

const bus = { workspaceDuTour: undefined } as unknown as AppCommandBus

/**
 * Une suite de tests lancée par l'app occupe tous les cœurs : à priorité égale, la fenêtre attend son
 * tour derrière elle. Vrai process : seule la priorité que Windows lui donne compte.
 */
describe.runIf(process.platform === 'win32')('spawnVerify — passe derrière la fenêtre', () => {
  it('la commande et ce qu’elle lance tournent en priorité réduite', async () => {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-priorite-'))
    const script = join(dossier, 'priorite.cjs')
    writeFileSync(
      script,
      "process.stdout.write('priorite=' + require('node:os').getPriority() + '\\n')\n"
    )
    // Suite lancée par un agent : sa priorité réduite s'hériterait, et le test passerait à vide.
    const avant = getPriority()
    setPriority(constants.priority.PRIORITY_NORMAL)
    try {
      const issue = await spawnVerify(bus, ['node', script], dossier, 'priorite')
      expect(issue.output).toContain(`priorite=${constants.priority.PRIORITY_BELOW_NORMAL}`)
    } finally {
      setPriority(avant)
      rmSync(dossier, { recursive: true, force: true })
    }
  }, 30_000)
})
