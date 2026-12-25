/**
 * 2026-09-14 : un agent lancé par une orchestration doit CONNAÎTRE son fil sans le recopier,
 * pour que `scripts/hdesk-lancer.ps1` relie son bureau caché à la petite TV de CE fil.
 * Canal : la variable AUTOWIN_CONVERSATION_ID posée dans l'environnement du processus de l'agent.
 */
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { CostAggregator } from '../dashboards/cost'
import { Orchestrator } from './orchestrator'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { RoleModelConfig } from '../profil/roles'
import { TrustLedger } from '../trust/ledger'
import { makeTestWorktrees } from './orchestrator.test-helpers'
import { environnementAgent } from '../providers/claude'
import { environnementCodex } from '../providers/codex'

class Espion implements ProviderAdapter {
  readonly id = 'espion'
  readonly supportsExecution = true
  readonly vus: SendOptions[] = []
  async auth(): Promise<boolean> {
    return true
  }
  // eslint-disable-next-line require-yield
  async *send(_m: Message[], o: SendOptions = {}): AsyncGenerator<StreamChunk, SendResult, void> {
    this.vus.push(o)
    return { text: 'VALIDE', provider: this.id, model: 'm', systemInjected: true }
  }
}

function harnais(): { espion: Espion; orch: Orchestrator } {
  const espion = new Espion()
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(espion),
    roles: new RoleModelConfig({
      subagent: { provider: 'espion', model: 'm' },
      judge: { provider: 'espion', model: 'm' }
    }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: 'C:\\ws',
    worktrees: makeTestWorktrees('C:\\ws'),
    execPhases: ['build']
  })
  return { espion, orch }
}

const lancer = (env: NodeJS.ProcessEnv, extra: string[] = []): string => {
  try {
    execFileSync(
      'powershell',
      [
        '-NoProfile',
        '-File',
        join(process.cwd(), 'scripts', 'hdesk-lancer.ps1'),
        '-Id',
        'filtest',
        '-Executable',
        'C:/n-existe/pas.exe',
        '-Travail',
        'preuve',
        ...extra
      ],
      { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }
    )
    return 'exit 0'
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? e)
  }
}

describe('le fil voyage jusqu’à l’agent orchestré', () => {
  it('chaque appel exécutant d’un run porte AUTOWIN_CONVERSATION_ID = son fil', async () => {
    const { espion, orch } = harnais()
    await orch.run(
      'corrige le filtre',
      undefined,
      undefined,
      undefined,
      undefined,
      '',
      [],
      'conv-77'
    )
    const executants = espion.vus.filter((o) => o.execution)
    expect(executants.length).toBeGreaterThan(0)
    for (const o of executants)
      expect(o.execution?.agentEnv?.AUTOWIN_CONVERSATION_ID).toBe('conv-77')
  })

  it('fil inconnu : aucune variable inventée', async () => {
    const { espion, orch } = harnais()
    await orch.run('corrige le filtre')
    for (const o of espion.vus.filter((x) => x.execution))
      expect(o.execution?.agentEnv?.AUTOWIN_CONVERSATION_ID).toBeUndefined()
  })

  // fix-ok: 3 edits — test ajoute au site d appel ; mesure : retirer AUTOWIN_HDESK_ID de orchestrator.ts le rend rouge
  it('chaque appel exécutant porte AUTOWIN_HDESK_ID = le bureau caché de SON run (mod Autowin, conv-58)', async () => {
    const { espion, orch } = harnais()
    await orch.run('corrige le filtre')
    const executants = espion.vus.filter((o) => o.execution)
    expect(executants.length).toBeGreaterThan(0)
    const ids = new Set(executants.map((o) => o.execution?.agentEnv?.AUTOWIN_HDESK_ID))
    expect(ids.size).toBe(1)
    const [id] = [...ids]
    expect(id).toMatch(/^run-[a-z0-9-]+$/)
    expect(id).not.toBe('run-sans-id')
  })

  it('chaque appel exécutant porte AUTOWIN_PHASE = son étape (garde-suite-entiere-scout.ts)', async () => {
    const { espion, orch } = harnais()
    await orch.run('corrige le filtre')
    const executants = espion.vus.filter((o) => o.execution)
    expect(executants.length).toBeGreaterThan(0)
    for (const { execution } of executants) {
      expect(execution?.phaseAppelante).toBeTruthy()
      expect(execution?.agentEnv?.AUTOWIN_PHASE).toBe(execution?.phaseAppelante)
    }
  })

  it('le processus claude reçoit la variable, sans qu’elle écrase les garde-fous non interactifs', () => {
    const env = environnementAgent(
      { PATH: 'x' },
      { AUTOWIN_CONVERSATION_ID: 'conv-77', PAGER: 'less' }
    )
    expect(env.AUTOWIN_CONVERSATION_ID).toBe('conv-77')
    expect(env.PATH).toBe('x')
    expect(env.PAGER).toBe('cat')
  })
})

describe('le fil voyage aussi jusqu’à l’agent Codex', () => {
  it('l’environnement Codex porte AUTOWIN_CONVERSATION_ID du run', () => {
    const env = environnementCodex({ PATH: 'x' }, { AUTOWIN_CONVERSATION_ID: 'conv-77' })
    expect(env.AUTOWIN_CONVERSATION_ID).toBe('conv-77')
    expect(env.PATH).toBe('x')
  })

  it('sans fil : environnement hérité intact, seul Python en UTF-8 s’ajoute', () => {
    const env = environnementCodex({ PATH: 'x' }, undefined)
    expect(env).toEqual({ PATH: 'x', PYTHONUTF8: '1' })
  })

  it('codex.ts remet cet environnement au lancement survivable', () => {
    const src = readFileSync(join(process.cwd(), 'src', 'main', 'providers', 'codex.ts'), 'utf8')
    const debut = src.indexOf('spawnSurvivable({')
    expect(debut).toBeGreaterThanOrEqual(0)
    // L'objet de l'appel, de son accolade ouvrante à sa fermante. Les commentaires ne comptent pas
    // (un `env` commenté ne serait pas lancé), ni les retours à la ligne : une fenêtre de caractères
    // bruts casse dès que l'appel s'allonge.
    let profondeur = 0
    let fin = -1
    for (let i = debut; i < src.length && fin < 0; i++) {
      if (src[i] === '{') profondeur++
      else if (src[i] === '}' && --profondeur === 0) fin = i + 1
    }
    expect(fin).toBeGreaterThan(debut)
    const appel = src
      .slice(debut, fin)
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\s+/g, ' ')
    // L'environnement se calcule avant l'appel : la vérification des contrôles lit le même compte.
    // Les deux maillons comptent, la constante sans son usage ne serait pas lancée.
    expect(src.slice(0, debut)).toMatch(
      /const env = environnementCodex\(process\.env, \{\s*\.\.\.execution\.agentEnv,/
    )
    expect(appel).toMatch(/env: \{ \.\.\.env,/)
  })
})

describe.skipIf(process.platform !== 'win32')('hdesk-lancer lit le fil tout seul', () => {
  const sansFil = { ...process.env }
  delete sansFil.AUTOWIN_CONVERSATION_ID
  // Le script retombe sur le fil du tour de chat : lancé par un agent du chat, ce test l'héritait.
  delete sansFil.AUTOWIN_FIL_DU_CHAT

  it('sans -Conversation ni variable : refus nommé', () => {
    expect(lancer(sansFil)).toMatch(/AUTOWIN_CONVERSATION_ID/)
  })

  it('avec la variable seule : le fil est accepté (il échoue plus loin, sur l’exécutable absent)', () => {
    const r = lancer({ ...sansFil, AUTOWIN_CONVERSATION_ID: 'conv-77' })
    expect(r).toMatch(/Executable introuvable/)
    expect(r).not.toMatch(/AUTOWIN_CONVERSATION_ID/)
  })

  it('variable au format invalide : refusée', () => {
    expect(lancer({ ...sansFil, AUTOWIN_CONVERSATION_ID: 'conv 77; rm' })).toMatch(/invalide/)
  })
})
