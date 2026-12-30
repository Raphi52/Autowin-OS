import '../fichiers/disque-en-memoire.test-helpers'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { AgyAdapter } from '../providers/agy'
import { ClaudeCliAdapter } from '../providers/claude'
import { CodexAdapter } from '../providers/codex'
import { compteCodexDeTest } from '../providers/fixtures/compte-codex'
import { evidenceDeLErreur } from '../providers/evidence-portee-par-erreur'
import { GrokAdapter } from '../providers/grok'
import { ProviderRegistry } from '../providers/registry'
import type { ProviderAdapter, SendOptions, SendResult, StreamChunk } from '../providers/types'
import { ModeleMuet } from './relancer-modele'

/**
 * AU SITE D'APPEL : le vrai registre et les quatre vrais adaptateurs, sur un CLI factice qui se tait.
 */

const monde = vi.hoisted(() => ({
  lances: [] as unknown[],
  vivant: undefined as boolean | undefined,
  immortel: false,
  permis: false
}))

class CliFactice extends EventEmitter {
  pid = 5151 // non multiple de 4 : jamais un vrai processus Windows
  exitCode: number | null = null
  signalCode: string | null = null
  stdout = new PassThrough()
  stderr = new PassThrough()
  stdin = new PassThrough()
  recu = ''
  kill = vi.fn(() => {
    if (!monde.immortel) monde.vivant = false
    setImmediate(() => this.emit('close', null))
    return true
  })
  unref = (): void => undefined
  recevoirLigne?: (ligne: string) => void
  constructor(readonly args: readonly string[]) {
    super()
    this.stdin.on('data', (morceau: Buffer) => (this.recu += morceau.toString('utf8')))
    const fichier = args[args.indexOf('--prompt-file') + 1]
    if (args.includes('--prompt-file') && existsSync(fichier))
      this.recu = readFileSync(fichier, 'utf8')
  }
  ecrire(evenement: object): void {
    const ligne = JSON.stringify(evenement)
    if (this.recevoirLigne) this.recevoirLigne(ligne)
    else this.stdout.write(`${ligne}\n`)
  }
  finir(): void {
    this.exitCode = 0
    this.stdout.end()
    this.emit('close', 0)
  }
}
const lances = monde.lances as CliFactice[]
const lancer = (_bin: string, args: readonly string[]): CliFactice => {
  const enfant = new CliFactice(args)
  // `taskkill` et consorts ne sont pas le modèle.
  if (!/taskkill|powershell/iu.test(_bin)) lances.push(enfant)
  return enfant
}

vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: (bin: string, args: readonly string[]) => lancer(bin, args)
}))
vi.mock('../runs/survivable-spawn', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../runs/survivable-spawn')>()),
  spawnSurvivable: (spec: { bin: string; args: string[]; stdin?: string }) => {
    const enfant = lancer(spec.bin, spec.args)
    enfant.recu = spec.stdin ?? ''
    return {
      child: enfant,
      pid: 5151,
      spawnToken: 'x',
      journalPath: 'x',
      survivable: true,
      release: () => undefined,
      tail: (recevoir: (ligne: string) => void) => {
        enfant.recevoirLigne = recevoir
        return new Promise<object>((fini) => enfant.once('close', () => fini({})))
      }
    }
  }
}))
vi.mock('../providers/watchdog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../providers/watchdog')>()),
  killEscalate: (enfant: CliFactice) => {
    enfant.kill()
  }
}))
vi.mock('./interrupteur-attentes', () => ({ agirPermis: () => monde.permis }))
vi.mock('./sonde-processus', () => ({
  sonde: {
    localiser: async () => null,
    sonderSiMuette: async () => undefined,
    cliVivant: () => monde.vivant
  }
}))

const SESSION = '01999999-1111-7111-8111-111111111111'

interface Cas {
  id: string
  adaptateur: () => ProviderAdapter
  options?: () => SendOptions
  /** Le début du flux, avec le numéro de session s'il y est. */
  debut: object[]
  texte: (texte: string) => object[]
  ouvre: (id: string, commande: string) => object
  ferme: (id: string, commande: string, ok: boolean) => object
  fin: (texte: string) => object[]
  /** La réponse est écrite, mais le programme ne sort pas. */
  finSansSortie: (texte: string) => object[]
  session: (premier: CliFactice) => string
  /** Les arguments qui reprennent cette session. */
  reprise: (session: string) => string[]
}

const CAS: Cas[] = [
  {
    id: 'claude',
    adaptateur: () => new ClaudeCliAdapter({ bin: 'claude' }),
    debut: [{ type: 'system', subtype: 'init', session_id: SESSION, model: 'claude-x' }],
    texte: (text) => [
      { type: 'assistant', message: { id: `m-${text}`, content: [{ type: 'text', text }] } }
    ],
    ouvre: (id, command) => ({
      type: 'assistant',
      message: {
        id: `m-${id}`,
        content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }]
      }
    }),
    ferme: (id, _commande, ok) => ({
      type: 'user',
      message: {
        content: [{ type: 'tool_result', tool_use_id: id, content: 'vu', is_error: !ok }]
      }
    }),
    fin: (result) => [
      ...CAS[0].texte(result),
      {
        type: 'result',
        subtype: 'success',
        result,
        session_id: SESSION,
        is_error: false,
        usage: { input_tokens: 7, output_tokens: 3, cache_read_input_tokens: 0 }
      }
    ],
    finSansSortie: (result) => CAS[0].fin(result),
    session: () => SESSION,
    reprise: (s) => ['--resume', s]
  },
  {
    id: 'codex',
    adaptateur: () => new CodexAdapter(),
    options: () => ({
      execution: {
        cwd: process.cwd(),
        sandbox: 'read-only',
        agentEnv: { CODEX_HOME: compteCodexDeTest() }
      }
    }),
    debut: [{ type: 'thread.started', thread_id: SESSION }],
    texte: (text) => [{ type: 'item.completed', item: { id: 'm', type: 'agent_message', text } }],
    ouvre: (id, command) => ({
      type: 'item.started',
      item: { id, type: 'command_execution', command }
    }),
    ferme: (id, command, ok) => ({
      type: 'item.completed',
      item: { id, type: 'command_execution', command, exit_code: ok ? 0 : 1, aggregated_output: '' }
    }),
    fin: (text) => [
      { type: 'item.completed', item: { id: 'f', type: 'agent_message', text } },
      { type: 'turn.completed', usage: { input_tokens: 7, output_tokens: 3 } }
    ],
    finSansSortie: (text) => CAS[1].fin(text),
    session: () => SESSION,
    reprise: (s) => ['resume', s, '-']
  },
  {
    id: 'agy',
    adaptateur: () =>
      new AgyAdapter({
        bin: () => 'agy.exe',
        acpRelais: () => undefined,
        spawnFn: lancer as never
      }),
    debut: [{ event: 'init', conversation_id: SESSION }],
    texte: (text) => [
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'ACTIVE',
          step_type: 'agent_response',
          text_delta: text
        }
      }
    ],
    ouvre: (id, CommandLine) => ({
      event: 'step_update',
      step_update: {
        step_index: Number(id),
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine } }
      }
    }),
    ferme: (id, CommandLine, ok) => ({
      event: 'step_update',
      step_update: {
        step_index: Number(id),
        state: 'DONE',
        ...(ok ? {} : { is_error: true }),
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine } }
      }
    }),
    fin: (response) => [
      {
        event: 'result',
        result: {
          status: 'SUCCESS',
          response,
          conversation_id: SESSION,
          usage: { input_tokens: 7, output_tokens: 3 }
        }
      }
    ],
    finSansSortie: (texte) => CAS[2].fin(texte),
    session: () => SESSION,
    reprise: (s) => ['--resume', s]
  },
  {
    id: 'grok',
    adaptateur: () =>
      new GrokAdapter({
        bin: () => 'grok.exe',
        spawnFn: lancer as never
      }),
    debut: [],
    texte: (data) => [{ type: 'text', data }],
    ouvre: (id, command) => ({
      type: 'tool_call',
      toolCallId: id,
      toolName: 'run_terminal_cmd',
      rawInput: { command }
    }),
    ferme: (id, _commande, ok) => ({
      type: 'tool_call_update',
      toolCallId: id,
      status: ok ? 'completed' : 'failed'
    }),
    fin: (data) => [
      { type: 'text', data },
      { type: 'end', sessionId: SESSION, usage: { input_tokens: 7, output_tokens: 3 } }
    ],
    finSansSortie: (texte) => CAS[3].fin(texte),
    // Grok ne la dit qu'à la fin : l'app la choisit au lancement.
    session: ({ args }) => args[args.indexOf('--session-id') + 1],
    reprise: (s) => ['--resume', s]
  }
]

const S = 1_000
const MIN = 60 * S
const DEMANDE = 'Range le garage'
const ancienCodex = process.env.CODEX_BIN
/** Sans `setTimeout` : c'est l'horloge du filet des adaptateurs, qui couperait à la place du suivi. */
const HORLOGE_DU_SUIVI = ['Date', 'setInterval', 'clearInterval'] as const

beforeEach(() => {
  process.env.CODEX_BIN = 'codex-test'
  monde.permis = true
  lances.length = 0
  monde.vivant = true
  monde.immortel = false
  vi.useFakeTimers({ toFake: [...HORLOGE_DU_SUIVI] })
})
afterEach(() => {
  vi.useRealTimers()
  if (ancienCodex === undefined) delete process.env.CODEX_BIN
  else process.env.CODEX_BIN = ancienCodex
})

/**
 * Laisse le code surveillé aller au bout de ce qu'il a commencé, sans que l'heure bouge. Le CLI est factice et
 * le disque en mémoire : tout avance par tours de boucle, dont le compte ne dépend pas de la vitesse du poste.
 * Une vraie pause de 10 ms à chaque tranche de 5 s simulées coûtait 70 s à ce fichier.
 */
async function souffler(tours = 50): Promise<void> {
  for (let i = 0; i < tours; i += 1) await new Promise((suite) => setImmediate(suite))
}

async function attendreQue(condition: () => unknown): Promise<void> {
  let fini = false
  onTestFinished(() => void (fini = true))
  while (!fini && !condition()) await souffler(1)
}

async function demarrer(cas: Cas, suite: SendOptions = {}) {
  const registre = new ProviderRegistry()
  registre.register(cas.adaptateur())
  const morceaux: StreamChunk[] = []
  let issue: { ok?: SendResult; erreur?: ModeleMuet } | undefined
  void registre
    .send(
      cas.id,
      [{ role: 'user', content: DEMANDE }],
      { ...cas.options?.(), ...suite },
      (morceau) => morceaux.push(morceau)
    )
    .then(
      (ok) => (issue = { ok }),
      (erreur: ModeleMuet) => (issue = { erreur })
    )
  const lancement = async (n: number): Promise<CliFactice> => {
    // Une borne à soi abandonnait, poste chargé, un lancement en retard : il tombait dans le test suivant.
    await attendreQue(() => lances.length >= n || issue)
    if (lances.length < n) throw issue?.erreur ?? new Error(`tour fini avant le lancement ${n}`)
    await souffler()
    return lances[n - 1]
  }
  const dire = async (cli: CliFactice, evenements: object[]): Promise<void> => {
    for (const evenement of evenements) cli.ecrire(evenement)
    await souffler()
  }
  /** Laisse passer du temps sans un signe. */
  const seTaire = async (ms: number): Promise<void> => {
    for (let ecoule = 5 * S; ecoule <= ms; ecoule += 5 * S) {
      await vi.advanceTimersByTimeAsync(5 * S)
      await souffler(10)
      if (issue) return
    }
    await souffler()
  }
  /**
   * L'horloge s'arrête à `ms` : la clôture, qui passe par de vraies écritures, finit ensuite à son rythme.
   * La laisser courir ferait compter la lenteur du disque comme du silence.
   */
  const closEn = async (ms: number): Promise<void> => {
    await seTaire(ms)
    await attendreQue(() => issue)
  }
  return {
    lancement,
    dire,
    seTaire,
    closEn,
    issue: () => issue,
    texteDuFil: () => morceaux.map((m) => m.delta).join('')
  }
}

describe.each(CAS)('$id', (cas) => {
  it('muet : une seule relance, même session, aucun geste refait, travail gardé', async () => {
    const tour = await demarrer(cas)
    const premier = await tour.lancement(1)
    await tour.dire(premier, [
      ...cas.debut,
      cas.ouvre('4', 'node ranger.mjs'),
      cas.ferme('4', 'node ranger.mjs', true),
      ...cas.texte('Début du travail.')
    ])
    await tour.seTaire(3 * MIN + 40 * S)
    expect(lances).toHaveLength(1)
    await tour.seTaire(20 * S)
    const second = await tour.lancement(2)
    expect(premier.kill).toHaveBeenCalled()

    const session = cas.session(premier)
    expect(session).toMatch(/^[0-9a-f-]{36}$/u)
    const attendus = cas.reprise(session)
    const rang = second.args.indexOf(attendus[0])
    expect(second.args.slice(rang, rang + attendus.length)).toEqual(attendus)
    // La demande n'est pas rejouée : elle ferait refaire ce qui est déjà fait.
    expect(premier.recu).toContain(DEMANDE)
    expect(second.recu).not.toContain(DEMANDE)
    expect(second.recu).toContain('Ne refais aucun geste déjà fait')

    monde.vivant = true
    await tour.dire(second, [...cas.debut, ...cas.fin('Suite et fin.')])
    second.finir()
    await attendreQue(() => tour.issue())
    const { ok } = tour.issue()!
    expect(ok?.text).toBe('Début du travail.\n\nSuite et fin.')
    expect(tour.texteDuFil()).toBe('Début du travail.\n\nSuite et fin.')
    expect(ok?.usage).toMatchObject({ inputTokens: 7, outputTokens: 3 })
    if (cas.id !== 'grok')
      expect(ok?.executionEvidence?.map((p) => p.command)).toEqual(['node ranger.mjs'])
    expect(lances).toHaveLength(2)
  }, 30_000)

  it('second silence : la main est rendue avec la cause, sans troisième essai', async () => {
    const tour = await demarrer(cas)
    await tour.dire(await tour.lancement(1), [...cas.debut, ...cas.texte('Début.')])
    await tour.seTaire(4 * MIN + 10 * S)
    const second = await tour.lancement(2)
    monde.vivant = true
    await tour.dire(second, [...cas.debut, ...cas.texte('Encore un peu.')])
    await tour.closEn(4 * MIN + 10 * S)
    const { erreur } = tour.issue()!
    expect(erreur).toBeInstanceOf(ModeleMuet)
    expect(erreur!.message).toMatch(/n’écrit plus rien depuis 4 min.*après une relance.*continue/su)
    // Le chat rejoue toute erreur rejouable : celle-ci referait le travail.
    expect(erreur!.retryable).toBe(false)
    expect(erreur!.texte).toBe('Début.\n\nEncore un peu.')
    expect(tour.texteDuFil()).toBe('Début.\n\nEncore un peu.')
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(lances).toHaveLength(2)
  }, 30_000)

  it('geste extérieur sans réponse confirmée : aucune relance', async () => {
    const tour = await demarrer(cas)
    const premier = await tour.lancement(1)
    await tour.dire(premier, [
      ...cas.debut,
      cas.ouvre('4', 'git push origin main'),
      cas.ferme('4', 'git push origin main', false),
      ...cas.texte('J’ai envoyé.')
    ])
    await tour.seTaire(4 * MIN + 10 * S)
    await attendreQue(() => tour.issue())
    const { erreur } = tour.issue()!
    expect(erreur!.message).toContain('« git push origin main »')
    expect(erreur!.message).toContain('pas été relancé, pour ne pas refaire ce geste')
    expect(tour.texteDuFil()).toBe('J’ai envoyé.')
    if (cas.id !== 'grok')
      expect(evidenceDeLErreur(erreur)?.map((p) => p.command)).toEqual(['git push origin main'])
    expect(lances).toHaveLength(1)
  }, 30_000)

  it('le même geste, confirmé ensuite, n’empêche plus la relance', async () => {
    const tour = await demarrer(cas)
    await tour.dire(await tour.lancement(1), [
      ...cas.debut,
      cas.ouvre('4', 'git push origin main'),
      cas.ferme('4', 'git push origin main', false),
      cas.ouvre('5', 'git push origin main'),
      cas.ferme('5', 'git push origin main', true),
      ...cas.texte('Envoyé.')
    ])
    await tour.seTaire(4 * MIN + 10 * S)
    await tour.lancement(2)
    expect(lances).toHaveLength(2)
  }, 30_000)

  it('programme mort sans fin annoncée : clos en 30 s, le geste ouvert est nommé', async () => {
    const tour = await demarrer(cas)
    await tour.dire(await tour.lancement(1), [
      ...cas.debut,
      ...cas.texte('Début.'),
      cas.ouvre('4', 'npm publish')
    ])
    await tour.seTaire(MIN)
    monde.vivant = false
    await tour.closEn(30 * S)
    const { erreur } = tour.issue()!
    expect(erreur!.message).toMatch(/s’est arrêté sans rendre de résultat.*« npm publish »/su)
    expect(erreur!.retryable).toBe(false)
    expect(tour.texteDuFil()).toBe('Début.')
    expect(lances).toHaveLength(1)
  }, 30_000)

  it('réponse déjà écrite, programme qui ne sort pas : clos en 30 s avec la réponse', async () => {
    const tour = await demarrer(cas)
    const cli = await tour.lancement(1)
    await tour.dire(cli, [...cas.debut, ...cas.finSansSortie('Tout est rangé.')])
    await tour.closEn(30 * S)
    expect(tour.issue()!.ok?.text).toBe('Tout est rangé.')
    expect(lances).toHaveLength(1)
  }, 30_000)

  it('outil ouvert, réflexion ou programme invisible : personne n’est coupé', async () => {
    monde.vivant = undefined
    const tour = await demarrer(cas)
    const cli = await tour.lancement(1)
    await tour.dire(cli, [...cas.debut, cas.ouvre('4', 'node long.mjs')])
    await tour.seTaire(4 * MIN + 30 * S)
    await tour.dire(cli, [cas.ferme('4', 'node long.mjs', true)])
    const pensee = {
      claude: { type: 'system', subtype: 'thinking_tokens' },
      codex: { type: 'item.updated', item: { id: 'r', type: 'reasoning' } },
      agy: cas.texte('…')[0],
      grok: { type: 'thought', data: '…' }
    }[cas.id]!
    for (let i = 0; i < 3; i += 1) {
      await tour.seTaire(3 * MIN)
      await tour.dire(cli, [pensee])
    }
    expect(tour.issue()).toBeUndefined()
    expect(cli.kill).not.toHaveBeenCalled()
    expect(lances).toHaveLength(1)
    await tour.dire(cli, cas.fin('ok'))
    cli.finir()
    // Sa clôture arrête encore le programme : en retard, elle le dirait mort au test suivant.
    await attendreQue(() => tour.issue())
  }, 30_000)

  it('éteinte, la règle ne change rien : ni coupure, ni argument de plus', async () => {
    monde.permis = false
    const tour = await demarrer(cas)
    const cli = await tour.lancement(1)
    await tour.dire(cli, [...cas.debut, ...cas.texte('Début.')])
    await tour.seTaire(10 * MIN)
    expect(tour.issue()).toBeUndefined()
    expect(cli.kill).not.toHaveBeenCalled()
    expect(cli.args).not.toContain('--session-id')
    if (cas.id === 'codex') expect(cli.args).toContain('--ephemeral')
    await tour.dire(cli, cas.fin('ok'))
    cli.finir()
    // Sa clôture arrête encore le programme : en retard, elle le dirait mort au test suivant.
    await attendreQue(() => tour.issue())
  }, 30_000)

  it('Stop pendant le silence : le tour s’arrête, rien ne repart', async () => {
    const stop = new AbortController()
    const tour = await demarrer(cas, { signal: stop.signal })
    await tour.dire(await tour.lancement(1), [...cas.debut, ...cas.texte('Début.')])
    await tour.seTaire(3 * MIN)
    stop.abort('user')
    await attendreQue(() => tour.issue())
    await vi.advanceTimersByTimeAsync(10 * MIN)
    expect(tour.issue()!.erreur).not.toBeInstanceOf(ModeleMuet)
    expect(lances).toHaveLength(1)
  }, 30_000)
})

describe('les cas propres à un modèle', () => {
  it('Claude surchargé : le délai annoncé passe avant le seuil', async () => {
    const tour = await demarrer(CAS[0])
    const cli = await tour.lancement(1)
    await tour.dire(cli, [
      ...CAS[0].debut,
      { type: 'system', subtype: 'api_retry', attempt: 2, retry_delay_ms: 3 * MIN }
    ])
    await tour.seTaire(6 * MIN + 40 * S)
    expect(lances).toHaveLength(1)
    await tour.seTaire(20 * S)
    expect(await tour.lancement(2)).toBeDefined()
  }, 30_000)

  it('Claude attend une tâche de fond : ce n’est pas un modèle muet', async () => {
    const tour = await demarrer(CAS[0])
    const cli = await tour.lancement(1)
    await tour.dire(cli, [
      ...CAS[0].debut,
      {
        type: 'system',
        subtype: 'task_started',
        task_id: 'f',
        description: 'serveur',
        is_backgrounded: true
      }
    ])
    await tour.seTaire(15 * MIN)
    expect(cli.kill).not.toHaveBeenCalled()
    expect(lances).toHaveLength(1)
  }, 30_000)

  it('session jamais annoncée : la main est rendue au lieu de tout refaire', async () => {
    const tour = await demarrer(CAS[2])
    await tour.dire(await tour.lancement(1), CAS[2].texte('Début.'))
    await tour.seTaire(4 * MIN + 10 * S)
    await attendreQue(() => tour.issue())
    expect(tour.issue()!.erreur!.message).toContain('ne peut pas être reprise')
    expect(lances).toHaveLength(1)
  }, 30_000)

  it('session refusée à la relance : la main est rendue, rien n’est rejoué', async () => {
    const tour = await demarrer(CAS[3])
    await tour.dire(await tour.lancement(1), CAS[3].texte('Début.'))
    await tour.seTaire(4 * MIN + 10 * S)
    await tour.dire(await tour.lancement(2), [{ type: 'error', message: 'session not found' }])
    await attendreQue(() => tour.issue())
    expect(tour.issue()!.erreur).toMatchObject({ retryable: false, texte: 'Début.' })
    expect(tour.issue()!.erreur!.message).toContain('session not found')
    expect(lances).toHaveLength(2)
  }, 30_000)

  it('l’ancien programme refuse de mourir : pas deux programmes dans la même session', async () => {
    // L'attente de l'arrêt se compte ici en temps simulé, comme le silence.
    vi.useFakeTimers({
      toFake: [...HORLOGE_DU_SUIVI, 'setTimeout', 'clearTimeout', 'performance']
    })
    const tour = await demarrer(CAS[3])
    await tour.dire(await tour.lancement(1), CAS[3].texte('Début.'))
    monde.immortel = true
    await tour.seTaire(4 * MIN)
    expect(lances[0].kill).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    await souffler()
    expect(lances).toHaveLength(1)
    monde.vivant = false
    // Il regarde toutes les 100 ms si l'ancien est parti.
    await vi.advanceTimersByTimeAsync(100)
    expect(await tour.lancement(2)).toBeDefined()
  }, 30_000)

  it('quota épuisé : le refus garde sa forme, il n’est pas pris pour un silence', async () => {
    const tour = await demarrer(CAS[2])
    const refus = {
      event: 'result',
      result: { status: 'ERROR', error: 'You’ve hit your session limit · resets 10:30pm' }
    }
    await tour.dire(await tour.lancement(1), [...CAS[2].debut, refus])
    await attendreQue(() => tour.issue())
    expect(tour.issue()!.erreur).not.toBeInstanceOf(ModeleMuet)
    expect(lances).toHaveLength(1)
  }, 30_000)
})
