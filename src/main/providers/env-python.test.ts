/**
 * Un agent qui affiche ou écrit « → » avec Python plantait : sous Windows, Python prend l'ancien
 * encodage du poste (cp1252). Chacun des six lancements d'agent doit poser `PYTHONUTF8=1`, même si le
 * poste impose autre chose.
 * Entrée qui rend ces tests rouges : retirer `ENV_PYTHON` d'un des six lancements, ou le poser avant
 * l'environnement hérité.
 */
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { QuestionsACote } from '../chat/question-a-cote'
import { AgyAdapter } from './agy'
import { environnementAgent } from './claude'
import { environnementCodex } from './codex'
import { GrokAdapter } from './grok'
import { creerOutilsAgentDirect } from './outils-agent-direct'

let dossier: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'autowin-env-python-'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(dossier, { recursive: true, force: true })
})

/** Un enfant qui rend `sortie` puis se ferme : assez pour qu'un moteur termine son tour. */
function fauxSpawn(sortie: string, envs: NodeJS.ProcessEnv[]): never {
  return ((_bin: string, _args: string[], o: { env?: NodeJS.ProcessEnv }) => {
    envs.push(o.env ?? {})
    const stdout = new PassThrough()
    const enfant = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout,
      stderr: new PassThrough(),
      kill: () => undefined
    })
    setImmediate(() => {
      stdout.end(sortie)
      setImmediate(() => enfant.emit('close', 0))
    })
    return enfant
  }) as never
}

async function jusquAuBout(tour: AsyncGenerator<unknown, unknown, void>): Promise<void> {
  for (;;) if ((await tour.next()).done) return
}

const QUESTION = [{ role: 'user' as const, content: 'q' }]

const LANCEMENTS: Array<[string, () => Promise<string | undefined>]> = [
  ['Claude', async () => environnementAgent(process.env).PYTHONUTF8],
  ['Codex', async () => environnementCodex(process.env).PYTHONUTF8],
  [
    'agy',
    async () => {
      const envs: NodeJS.ProcessEnv[] = []
      const sortie = '{"event":"result","result":{"status":"SUCCESS","response":"ok"}}'
      await jusquAuBout(
        new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(sortie, envs) }).send(QUESTION)
      )
      return envs[0]!.PYTHONUTF8
    }
  ],
  [
    'Grok',
    async () => {
      const envs: NodeJS.ProcessEnv[] = []
      const sortie = '{"type":"text","data":"ok"}\n{"type":"end","stopReason":"end_turn"}'
      await jusquAuBout(
        new GrokAdapter({ bin: () => 'grok.exe', spawnFn: fauxSpawn(sortie, envs) }).send(QUESTION)
      )
      return envs[0]!.PYTHONUTF8
    }
  ],
  [
    'la question à côté (agy)',
    async () => {
      let env: NodeJS.ProcessEnv | undefined
      const service = new QuestionsACote({
        catalogue: () => [],
        comptes: () => [{ id: 'default', addedAt: '' }],
        sessions: () => ({ 'conv-1': { key: 'agy:gemini::D:\\X:c0:w0', sessionId: 's' } }),
        tourEnCours: () => undefined,
        binaireAgy: () => 'agy.exe',
        ouvrirOutils: (async () => ({
          mcp: { mcpServers: [] },
          arreter: async () => undefined
        })) as never,
        executerAgyAcp: async (_entree, deps) => {
          env = deps.env
          return 0
        }
      })
      await service.poser('conv-1', 'q')
      return env?.PYTHONUTF8
    }
  ],
  [
    'la commande d’un modèle direct',
    async () => {
      const commande = creerOutilsAgentDirect({ cwd: dossier, scriptGarde: () => '' }).find(
        (o) => o.nom === 'commande'
      )!
      const lire = process.platform === 'win32' ? '%PYTHONUTF8%' : '$PYTHONUTF8'
      const sortie = await commande.executer({ commande: `echo [${lire}]` }, {} as never)
      return /\[(.*)\]/u.exec(sortie)?.[1]
    }
  ]
]

describe('PYTHONUTF8 dans l’environnement de chaque agent lancé', () => {
  it.each(LANCEMENTS)(
    '%s : vaut 1, que le poste ne dise rien ou impose autre chose',
    async (_n, lire) => {
      for (const duPoste of [undefined, '', '0', 'oui']) {
        vi.stubEnv('PYTHONUTF8', duPoste)
        expect(await lire(), `poste : ${String(duPoste)}`).toBe('1')
      }
    }
  )

  it('un PYTHONIOENCODING posé sur le poste reste tel quel', () => {
    expect(environnementCodex({ PYTHONIOENCODING: 'cp1252' }).PYTHONIOENCODING).toBe('cp1252')
    expect(environnementAgent({ PYTHONIOENCODING: 'cp1252' }).PYTHONIOENCODING).toBe('cp1252')
  })
})

const python = spawnSync('python', ['--version']).status === 0

describe.skipIf(!python || process.platform !== 'win32')('avec un vrai Python', () => {
  it('« → ✓ » s’affiche et s’écrit avec l’environnement de l’agent, et plante sans lui', () => {
    const script = join(dossier, 'fleche.py')
    const ecrit = join(dossier, 'sortie.txt')
    writeFileSync(
      script,
      'import sys\nif sys.argv[1] == "affiche":\n    print("→ ✓")\nelse:\n    open(sys.argv[2], "w").write("→ ✓")\n',
      'utf8'
    )
    const poste: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '0' }
    delete poste.PYTHONIOENCODING
    const jouer = (env: NodeJS.ProcessEnv, geste: string): ReturnType<typeof spawnSync> =>
      spawnSync('python', [script, geste, ecrit], { env })
    for (const geste of ['affiche', 'ecrit']) {
      const sans = jouer(poste, geste)
      expect(sans.status, `${geste} sans le réglage`).not.toBe(0)
      expect(String(sans.stderr)).toContain('UnicodeEncodeError')
      expect(jouer(environnementAgent(poste), geste).status, `${geste}, Claude`).toBe(0)
      expect(jouer(environnementCodex(poste), geste).status, `${geste}, Codex`).toBe(0)
    }
    expect(String(jouer(environnementAgent(poste), 'affiche').stdout).trim()).toBe('→ ✓')
    expect(readFileSync(ecrit, 'utf8')).toBe('→ ✓')
  })
})
