import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { nativeSkills } from '../app/native-registry'
import { AppCommandBus } from './commands'

/**
 * Le snapshot injecte a CHAQUE tour doit nommer les skills invocables : sans ca, l'agent du chat
 * ignore `/look` tant que l'utilisateur ne l'a pas tapee (defaut du 2026-08-28).
 */
describe('snapshotForPrompt — skills disponibles', () => {
  it('expose les identifiants des skills actives, jamais leur corps', async () => {
    const actives = nativeSkills().filter((skill) => skill.enabled)
    expect(actives.map((skill) => skill.id)).toContain('look')
    const os = {
      executionWorkspace: process.cwd(),
      conversations: { listResumes: () => [] },
      registry: { ids: () => ['claude'] },
      roles: { all: () => ({}), getBinding: () => undefined },
      runsWithGate: async () => [],
      budget: () => ({ pricedSpendUsd: 0 }),
      getWorktreeActivity: () => [],
      travauxNonPublies: () => [],
      travauxNonPubliesBornes: () => []
    }
    const { skillsDisponibles } = await new AppCommandBus(os as never, () => {}).snapshotForPrompt()
    const identifiants = skillsDisponibles?.map((ligne) => ligne.split(' — ')[0])
    expect(identifiants).toContain('look')
    // Une ligne par skill : le corps, lui, se charge à la demande.
    for (const ligne of skillsDisponibles ?? []) expect(ligne).not.toContain('\n')
    const procedure = readFileSync('skills/look/SKILL.md', 'utf8').replace(/^---[\s\S]*?---/, '')
    expect(skillsDisponibles?.join('\n')).not.toContain(procedure.trim().slice(0, 200))
  })
})
