import { expect, it } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { RoleModelConfig } from '../profil/roles'
import type { DemandeDeReglement, IssueDuReglement } from '../store/reglement-de-conflit'
import { TrustLedger } from '../trust/ledger'
import { Orchestrator } from './orchestrator'
import type { OrchestrationResult } from './orchestrator-contrats'

/*
 * UN TRAVAIL FINI, REPRIS APRÈS UN REDÉMARRAGE, puis en conflit avec la branche principale : l'agent qui
 * l'a écrit doit encore pouvoir régler les zones. La session ne vivait qu'en mémoire : trois reprises d'un
 * même lot ont été refusées sur « aucune session de l'agent ne peut être reprise ».
 */

type Sorties = OrchestrationResult['phaseOutputs']

interface Banc {
  envois: { consigne: string; options: SendOptions }[]
  reprises: DemandeDeReglement['reprendre'][]
  gardees: Sorties[]
  lancer: (acquis?: Sorties) => Promise<OrchestrationResult>
}

function monter(avecSession = true): Banc {
  const envois: Banc['envois'] = []
  const reprises: Banc['reprises'] = []
  const gardees: Sorties[] = []
  const fournisseur: ProviderAdapter = {
    id: 'local',
    supportsExecution: true,
    honoursSessionResume: true,
    auth: async () => true,
    // eslint-disable-next-line require-yield
    async *send(
      messages: Message[],
      options: SendOptions = {}
    ): AsyncGenerator<StreamChunk, SendResult, void> {
      envois.push({ consigne: String(messages.at(-1)?.content), options })
      return {
        provider: 'local',
        systemInjected: true,
        text: 'Travail fait.',
        ...(avecSession ? { sessionId: 'session-du-build' } : {}),
        executionEvidence: [
          { type: 'Edit', kind: 'mutation', status: 'completed', ok: true, summary: 'm' },
          {
            type: 'Bash',
            kind: 'verification',
            status: 'completed',
            ok: true,
            command: 'npx vitest run a.test.ts',
            exitCode: 0,
            summary: 'v'
          }
        ]
      }
    }
  }
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(fournisseur),
    roles: new RoleModelConfig({
      subagent: { provider: 'local', model: 'ouvrier' },
      judge: { provider: 'local', model: 'juge' }
    }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: 'C:\\base',
    execPhases: ['build'],
    onPhaseCompleted: ({ phaseOutputs }) => gardees.push(phaseOutputs),
    worktrees: {
      begin: () => 'C:\\copie',
      end: () => ({ outcome: 'merged', agentId: 'run-repris', committed: true }),
      reglerLeConflit: async (_runId, demande): Promise<IssueDuReglement> => {
        reprises.push(demande.reprendre)
        await demande.reprendre?.('CONFLIT À RÉGLER', new AbortController().signal)
        return { etat: 'sans-conflit' }
      }
    }
  })
  const lancer = (acquis?: Sorties): Promise<OrchestrationResult> => {
    const args: Parameters<Orchestrator['run']> = ['Modifie le catalogue et teste la correction']
    args[6] = acquis
    args[15] = { jugementPlan: 'lot', ...(acquis ? { resumeRunId: 'run-repris' } : {}) }
    return orch.run(...args)
  }
  return { envois, reprises, gardees, lancer }
}

/** Ce que l'app relit après un redémarrage : du JSON, rien de la mémoire. */
const relu = (sorties: Sorties | undefined): Sorties => JSON.parse(JSON.stringify(sorties))

it('un build repris du disque rend la session de son agent au règlement du conflit', async () => {
  const avant = monter()
  await avant.lancer()
  const apres = monter()
  await apres.lancer(relu(avant.gardees.at(-1)))

  // Le build n'est pas repayé : le seul envoi est le règlement, dans la session et la copie d'origine.
  expect(apres.envois).toHaveLength(1)
  expect(apres.envois[0].consigne).toContain('CONFLIT À RÉGLER')
  expect(apres.envois[0].options).toMatchObject({
    resumeSessionId: 'session-du-build',
    model: 'ouvrier',
    execution: { cwd: 'C:\\copie' }
  })
  expect(apres.envois[0].options.system).toContain('nommée « copie »')
})

it('sans session enregistrée, la reprise n’en invente aucune', async () => {
  const avant = monter(false)
  await avant.lancer()
  const apres = monter()
  await apres.lancer(relu(avant.gardees.at(-1)))
  expect(apres.reprises).toEqual([undefined])
  expect(apres.envois).toHaveLength(0)
})
