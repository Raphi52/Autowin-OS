import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { Orchestrator } from '../orchestration/orchestrator'
import { makeTestWorktrees } from '../orchestration/orchestrator.test-helpers'
import { RoleModelConfig } from '../profil/roles'
import { ProviderRegistry } from '../providers/registry'
import type { ProviderAdapter } from '../providers/types'
import { TrustLedger } from '../trust/ledger'

/**
 * LE REJEU DU JUGE EST BRANCHÉ DANS LE RUN. Seul le rejeu est simulé (il lancerait vitest) ; ses propres
 * règles sont dans `src/main/juge/objections-juge.rejeu.test.ts`.
 */
const rejouer = vi.hoisted(() => vi.fn())
vi.mock('./objections-juge', async (original) => ({
  ...(await original<typeof import('./objections-juge')>()),
  rejouerTestsDuJuge: rejouer
}))
afterEach(() => rejouer.mockReset())

const REPROCHE = 'DEFAUT: a.ts est cassé\nOBJECTIONS:\n- MAJEUR: a.ts | TEST: a.test.ts'
const DOSSIER = 'C:\\ws'

/** Un run dont le juge rend toujours `verdict`. */
function lancerJugePar(verdict: string): ReturnType<Orchestrator['run']> {
  const fournisseur: ProviderAdapter = {
    id: 'simule',
    supportsExecution: true,
    auth: async () => true,
    async *send(_messages, options = {}) {
      yield { delta: '' }
      return {
        text: options.model === 'judge' ? verdict : 'Cadrage rendu.',
        provider: 'simule',
        systemInjected: Boolean(options.system)
      }
    }
  }
  return new Orchestrator({
    registry: new ProviderRegistry().register(fournisseur),
    roles: new RoleModelConfig({
      subagent: { provider: 'simule', model: 'worker' },
      judge: { provider: 'simule', model: 'judge' }
    }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: DOSSIER,
    worktrees: makeTestWorktrees(DOSSIER),
    execPhases: ['frame']
  }).run('cadre les pistes')
}

describe('le verdict est rejoué dans le dossier du run AVANT d’être lu', () => {
  it('un reproche levé par le rejeu ne bloque plus le run', async () => {
    rejouer.mockResolvedValue({ texte: 'VALIDE', rejeux: [] })
    const run = await lancerJugePar(REPROCHE)
    expect(rejouer).toHaveBeenCalledWith(REPROCHE, DOSSIER)
    expect(run.valid).toBe(true)
  })

  it('jumeau — un reproche que le rejeu confirme bloque toujours', async () => {
    rejouer.mockImplementation(async (texte: string) => ({ texte, rejeux: [] }))
    const run = await lancerJugePar(REPROCHE)
    expect(rejouer).toHaveBeenCalled()
    expect(run.valid).toBe(false)
  })
})
