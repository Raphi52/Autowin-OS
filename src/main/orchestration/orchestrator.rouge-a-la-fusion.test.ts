import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { AutowinOS } from '../app/os'
import { RoleModelConfig } from '../profil/roles'
import { ProviderRegistry } from '../providers/registry'
import type { Message, ProviderAdapter, SendOptions } from '../providers/types'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import type { IssueDuControleDeFusion } from '../store/controle-de-la-fusion-du-run'
import {
  git,
  manager as vraiGestionnaire,
  nettoyerRacines,
  tempRepo
} from '../store/worktree-manager.test-helpers'
import { TrustLedger } from '../trust/ledger'
import { ExecutionSupervisor } from './execution-supervisor'
import { Orchestrator } from './orchestrator'
import type { OrchestrationResult } from './orchestrator-contrats'

afterEach(nettoyerRacines)
vi.setConfig({ testTimeout: 240_000, hookTimeout: 120_000 })

/*
 * UN TRAVAIL VALIDÉ, ROUGE UNE FOIS RÉUNI À LA BRANCHE PRINCIPALE : vrai dépôt, vraie copie, vrai
 * coordinateur, vrai superviseur. Seuls le modèle et le verdict des tests sont faux.
 */

const DETAIL = 'tests rouges : src/prix.test.ts'
const rouge = (detail = DETAIL): IssueDuControleDeFusion => ({
  etat: 'bloque',
  reason: 'fusion-rouge',
  files: ['travail.txt'],
  detail
})
const PROPRE: IssueDuControleDeFusion = { etat: 'sans-controle' }

interface Rappel {
  copie: string
  consigne: string
  signal?: AbortSignal
}

function monter(options: {
  /** Ce que le contrôle d'entrée rend, dans l'ordre ; propre ensuite. */
  controles: (IssueDuControleDeFusion | ((repo: string) => IssueDuControleDeFusion))[]
  corriger?: (rappel: Rappel) => Promise<void> | void
  avecSession?: boolean
  /** Le travail change aussi la ligne que la branche changera. */
  memeLigne?: boolean
}) {
  const repo = tempRepo()
  const publier = (fichier: string, contenu: string): void => {
    writeFileSync(join(repo, fichier), contenu)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'autre travail')
  }
  publier('partage.txt', 'départ\n')
  const controles = [...options.controles]
  let controlesJoues = 0
  const co = new RunWorktreeCoordinator({
    manager: vraiGestionnaire(repo),
    nowFn: () => 1,
    controlerLaFusion: async () => {
      controlesJoues += 1
      const suivant = controles.shift() ?? PROPRE
      return typeof suivant === 'function' ? suivant(repo) : suivant
    }
  })
  const appels: { reprise?: string; consigne: string }[] = []
  let copie = ''
  const fournisseur: ProviderAdapter = {
    id: 'local',
    supportsExecution: true,
    honoursSessionResume: true,
    auth: async () => true,
    // eslint-disable-next-line require-yield
    async *send(messages: Message[], envoi: SendOptions = {}) {
      const consigne = String(messages.at(-1)?.content)
      appels.push({ reprise: envoi.resumeSessionId, consigne })
      if (consigne.startsWith('ROUGE À L’ENTRÉE')) {
        await options.corriger?.({ copie, consigne, signal: envoi.signal })
      } else if (consigne.startsWith('CONFLIT À RÉGLER')) {
        writeFileSync(join(copie, 'partage.txt'), 'du travail\nde la branche\n')
      } else {
        copie = envoi.execution?.cwd ?? ''
        writeFileSync(join(copie, 'travail.txt'), 'travail\n')
        if (options.memeLigne) writeFileSync(join(copie, 'partage.txt'), 'du travail\n')
        publier('branche.txt', 'entré entre-temps\n')
      }
      return {
        provider: 'local',
        systemInjected: true,
        text: 'Fait.',
        ...(options.avecSession === false ? {} : { sessionId: 'session-du-build' }),
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.5 },
        executionEvidence: [
          {
            type: 'file_change',
            kind: 'mutation' as const,
            status: 'completed',
            ok: true,
            summary: 'édition'
          },
          {
            type: 'command_execution',
            kind: 'verification' as const,
            status: 'completed',
            ok: true,
            command: 'npx vitest run prix.test.ts',
            exitCode: 0,
            summary: 'test'
          }
        ]
      }
    }
  }
  const executionSupervisor = new ExecutionSupervisor()
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(fournisseur),
    roles: new RoleModelConfig({
      subagent: { provider: 'local', model: 'ouvrier' },
      judge: { provider: 'local', model: 'juge' }
    }),
    currentExecutionQuote: () => executionSupervisor.currentQuote(),
    classifyPhases: () => ['build'],
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: repo,
    worktrees: co
  })
  const os = Object.create(AutowinOS.prototype) as AutowinOS
  Object.assign(os, {
    executionSupervisor,
    worktrees: co,
    liveOrchestrationRunIds: new Set<string>(),
    poseConversationWorkflow: async () => undefined,
    orchestrateurPour: () => orch
  })
  const lancer = (signal?: AbortSignal): Promise<OrchestrationResult> => {
    const args: Parameters<AutowinOS['runTask']> = ['Modifie le prix et teste la correction']
    args[4] = signal
    args[17] = { jugementPlan: 'lot' }
    return os.runTask(...args)
  }
  return {
    repo,
    lancer,
    appels,
    publier,
    copie: () => copie,
    controlesJoues: () => controlesJoues,
    rappels: () => appels.filter((a) => a.consigne.startsWith('ROUGE À L’ENTRÉE')),
    sauve: (fichier: string) =>
      git(repo, 'show', `refs/autowin/rescue/${basename(copie)}:${fichier}`)
  }
}

const entre = (repo: string, fichier: string): string => git(repo, 'show', `HEAD:${fichier}`)
const estEntre = (repo: string): boolean =>
  git(repo, 'ls-tree', '--name-only', 'HEAD').includes('travail.txt')

describe('un travail validé, rouge à l’entrée', () => {
  it('l’agent qui l’a écrit est rappelé une fois, avec le nom du test, et le travail entre', async () => {
    let avecLaBranche = false
    const banc = monter({
      controles: [rouge()],
      corriger: ({ copie }) => {
        avecLaBranche = existsSync(join(copie, 'branche.txt'))
        // Un fichier étranger au travail : un conflit l'interdirait, un rouge non.
        writeFileSync(join(copie, 'branche.txt'), 'corrigé\n')
      }
    })
    const r = await banc.lancer()
    expect(r.gateReasons).toEqual([])
    expect(r).toMatchObject({ valid: true, gateBlocked: false })
    expect(avecLaBranche).toBe(true)
    expect(banc.appels).toHaveLength(2)
    expect(banc.appels[1].reprise).toBe('session-du-build')
    expect(banc.appels[1].consigne).toContain('src/prix.test.ts')
    expect(entre(banc.repo, 'travail.txt')).toBe('travail')
    expect(entre(banc.repo, 'branche.txt')).toBe('corrigé')
    expect(banc.controlesJoues()).toBe(2)
    expect(r.costUsd).toBe(1)
    expect(r.quote?.limits.maxRecoveries).toBe(0)
  })

  it('toujours rouge : deux rappels, pas un de plus, et le travail est gardé', async () => {
    let fois = 0
    const banc = monter({
      controles: [rouge(), rouge(), rouge(), rouge()],
      // Le second rappel ne change rien : il compte quand même.
      corriger: ({ copie }) => {
        fois += 1
        if (fois === 1) writeFileSync(join(copie, 'travail.txt'), 'essai\n')
      }
    })
    const r = await banc.lancer()
    expect(banc.rappels()).toHaveLength(2)
    expect(r.gateBlocked).toBe(true)
    expect(r.gateReasons.join('\n')).toContain('src/prix.test.ts')
    expect(estEntre(banc.repo)).toBe(false)
    expect(banc.sauve('travail.txt')).toBe('essai')
  })

  it('aucun détail : rappel quand même, et la consigne le dit ; un détail énorme est coupé', async () => {
    const banc = monter({ controles: [rouge(''), rouge(DETAIL + 'x'.repeat(90_000))] })
    const r = await banc.lancer()
    expect(r.gateBlocked).toBe(false)
    const [muet, bavard] = banc.rappels()
    expect(muet.consigne).toContain('n’a nommé aucun test')
    expect(bavard.consigne).toContain('src/prix.test.ts')
    expect(bavard.consigne.length).toBeLessThan(6_000)
  })

  it('sans session à reprendre : refus actuel, avec la raison', async () => {
    const banc = monter({ controles: [rouge()], avecSession: false })
    const r = await banc.lancer()
    expect(banc.appels).toHaveLength(1)
    expect(r.gateReasons.join('\n')).toContain('aucune session de l’agent ne peut être reprise')
    expect(estEntre(banc.repo)).toBe(false)
  })

  it('un contrôle qui n’a rien pu juger ne rappelle personne', async () => {
    const banc = monter({
      controles: Array.from({ length: 4 }, () => ({
        etat: 'bloque' as const,
        reason: 'controle-indisponible' as const,
        files: [],
        detail: 'disque plein'
      }))
    })
    await banc.lancer()
    expect(banc.appels).toHaveLength(1)
  })

  it('la branche a aussi changé les mêmes lignes : le conflit se règle, puis le rouge', async () => {
    const banc = monter({
      memeLigne: true,
      controles: [
        (repo) => {
          writeFileSync(join(repo, 'partage.txt'), 'de la branche\n')
          git(repo, 'commit', '-qam', 'même ligne')
          return rouge()
        },
        PROPRE,
        rouge()
      ],
      corriger: ({ copie }) => writeFileSync(join(copie, 'travail.txt'), 'corrigé\n')
    })
    const r = await banc.lancer()
    expect(r.gateReasons).toEqual([])
    expect(banc.appels.map((a) => a.consigne.split('.')[0])).toEqual([
      expect.any(String),
      'CONFLIT À RÉGLER',
      'ROUGE À L’ENTRÉE'
    ])
    expect(entre(banc.repo, 'partage.txt')).toBe('du travail\nde la branche')
    expect(entre(banc.repo, 'travail.txt')).toBe('corrigé')
  })

  it('arrêt demandé pendant le rappel : rien n’entre, le travail d’avant est rendu', async () => {
    const arret = new AbortController()
    const banc = monter({
      controles: [rouge()],
      corriger: async ({ copie, signal }) => {
        writeFileSync(join(copie, 'travail.txt'), 'à moitié\n')
        arret.abort(new Error('arrêt demandé'))
        await new Promise((_, rejeter) => {
          if (signal?.aborted) rejeter(new Error('coupé'))
          signal?.addEventListener('abort', () => rejeter(new Error('coupé')))
        })
      }
    })
    const r = await banc.lancer(arret.signal).catch(() => undefined)
    expect(r?.valid ?? false).toBe(false)
    expect(banc.rappels()).toHaveLength(1)
    expect(estEntre(banc.repo)).toBe(false)
    expect(banc.sauve('travail.txt')).toBe('travail')
  })

  it.each([
    ['quota épuisé', 'session limit · resets 1pm', undefined],
    ['commit écrit par l’agent', 'l’agent a touché à git', 'commit']
  ])(
    '%s pendant le rappel : refus avec sa raison, travail d’avant rendu',
    async (_, motif, geste) => {
      const banc = monter({
        controles: [rouge(), rouge()],
        corriger: ({ copie }) => {
          writeFileSync(join(copie, 'travail.txt'), 'à moitié\n')
          if (!geste) throw new Error(motif)
          git(copie, 'commit', '-qam', 'à moi')
        }
      })
      const r = await banc.lancer()
      expect(banc.rappels()).toHaveLength(1)
      expect(r.gateReasons.join('\n')).toContain(motif)
      expect(estEntre(banc.repo)).toBe(false)
      expect(banc.sauve('travail.txt')).toBe('travail')
      if (existsSync(banc.copie()))
        expect(readFileSync(join(banc.copie(), 'travail.txt'), 'utf8').trim()).toBe('travail')
    }
  )
})
