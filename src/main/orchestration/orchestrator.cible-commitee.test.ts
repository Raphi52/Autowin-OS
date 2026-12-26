import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { RoleModelConfig, type RoleBinding } from '../profil/roles'
import { TrustLedger } from '../trust/ledger'
import { Orchestrator } from './orchestrator'
import { makeTestWorktrees } from './orchestrator.test-helpers'

let racine = ''
let copie = ''
const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    'git',
    ['-c', 'user.name=essai', '-c', 'user.email=essai@example.invalid', ...args],
    { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
  )

/** Écrit `fichier` puis le commite, et ne déclare qu'un AUTRE fichier : le relevé d'un script. */
class AgentQuiCommite implements ProviderAdapter {
  readonly id = 'claude'
  readonly supportsExecution = true
  constructor(readonly fichier: string) {}

  // eslint-disable-next-line require-yield
  async *send(
    _messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const juge = (options.systemBlocks ?? []).some((b) => b.name === 'consigne:judge')
    if (!juge) {
      writeFileSync(join(copie, this.fichier), `export const n = ${Math.random()}\n`)
      git(copie, 'commit', '-qam', 'travail')
    }
    const preuve = { type: 'x', status: 'completed', ok: true, summary: 's' } as const
    return {
      text: juge ? 'VALIDE' : 'travail fait',
      provider: this.id,
      systemInjected: Boolean(options.system),
      executionEvidence: juge
        ? undefined
        : [
            { ...preuve, kind: 'mutation', paths: ['src/declare.ts'] },
            { ...preuve, kind: 'verification' }
          ]
    }
  }

  async auth(): Promise<boolean> {
    return true
  }
}

const ROLE: RoleBinding = { provider: 'claude', model: 'claude-opus-5-5' }

async function motifs(fichier: string): Promise<string> {
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(new AgentQuiCommite(fichier)),
    roles: new RoleModelConfig({ subagent: ROLE, judge: ROLE, orchestrator: ROLE }, []),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: copie,
    worktrees: makeTestWorktrees(copie),
    classifyPhases: () => ['build']
  })
  const rendu = await orch.run('Corrige `src/cible.ts:1`.')
  return JSON.stringify(rendu)
}

beforeEach(() => {
  racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-cible-commitee-')))
  const depot = join(racine, 'depot')
  copie = join(racine, 'copie')
  mkdirSync(join(depot, 'src'), { recursive: true })
  git(depot, 'init', '-q', '-b', 'main')
  for (const nom of ['cible', 'autre']) writeFileSync(join(depot, 'src', `${nom}.ts`), '\n')
  git(depot, 'add', '-A')
  git(depot, 'commit', '-qm', 'départ')
  git(depot, 'worktree', 'add', '-q', '--detach', copie)
})

afterEach(() => {
  rmSync(racine, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

describe('contrôle final — cible écrite par un script puis commitée', () => {
  it('ne refuse pas le travail quand la cible est dans un commit du run', async () => {
    expect(await motifs('src/cible.ts')).not.toContain('Cible nommee')
  })

  it('refuse toujours un run qui n’a commité qu’un autre fichier', async () => {
    expect(await motifs('src/autre.ts')).toContain('Cible nommee')
  })
})
