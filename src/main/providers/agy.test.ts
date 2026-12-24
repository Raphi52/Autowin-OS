import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import {
  AGY_CONNEXION_REQUISE,
  AGY_VERIFICATION_REQUISE,
  AgyAdapter,
  agyConnecte,
  configureCompteAgyActif,
  enregistrerTransportsAgy,
  lireLigneAgy,
  modelesAgy,
  optionsMcpAgy,
  resolveAgyBin
} from './agy'
import { evidenceDeLErreur } from './evidence-portee-par-erreur'
import { fauxSpawn, SORTIE_QUOTA_EPUISE } from './fixtures/faux-agy'
import { planProviderLogin } from './provider-login'
import type { SendOptions } from './types'
import { recoverDetachedProviderResult } from '../runs/run-reattach'
import { survivableExitCode } from '../runs/stdout-journal'
import type { SurvivableRun, SurvivableSpawnInput } from '../runs/survivable-spawn'

// Sortie RÉELLE d'agy 1.5.0 sans connexion (mesurée le 2026-11-04).
const ERREUR_CONNEXION =
  '{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"authentication failed or timed out","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"finished_reason":"error"}}'

async function jouer(sortie: string) {
  const a = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(sortie) })
  const g = a.send([{ role: 'user', content: 'salut' }])
  const deltas: string[] = []
  for (;;) {
    const r = await g.next()
    if (r.done) return { deltas, resultat: r.value }
    deltas.push(r.value.delta)
  }
}

describe('agy', () => {
  it('cas nominal : texte en flux puis résultat → un seul message', async () => {
    const { deltas, resultat } = await jouer(
      '{"event":"message","text":"Bon"}\n{"event":"message","text":"jour"}\n' +
        '{"event":"result","result":{"conversation_id":"c1","status":"SUCCESS","response":"Bonjour","usage":{"input_tokens":3,"output_tokens":2}}}\n'
    )
    expect(deltas.join('')).toBe('Bonjour')
    expect(resultat.text).toBe('Bonjour')
    expect(resultat.sessionId).toBe('c1')
    expect(resultat.usage).toEqual({ inputTokens: 3, outputTokens: 2 })
  })

  it('résultat sans flux préalable : le texte final est rendu', async () => {
    const { deltas, resultat } = await jouer(
      '{"event":"result","result":{"status":"SUCCESS","response":"OK"}}'
    )
    expect(deltas.join('')).toBe('OK')
    expect(resultat.text).toBe('OK')
  })

  it('non connecté (sortie réelle) : échec immédiat avec le message de connexion', async () => {
    await expect(jouer(ERREUR_CONNEXION + '\n')).rejects.toThrow(AGY_CONNEXION_REQUISE)
  })

  it('« Authentication required » : échec sans attendre la fin du délai de 60 s', async () => {
    await expect(
      jouer('Authentication required. Please visit the URL to log in:\n')
    ).rejects.toThrow(AGY_CONNEXION_REQUISE)
  })

  it('compte Google à vérifier (sortie réelle) : échec clair, aucun texte rendu comme réponse', async () => {
    // Sortie RÉELLE de gemini-4-neon-xhigh par le relais ACP, mesurée le 2026-12-13 : le CLI
    // remplace la réponse par sa bannière et déclare pourtant SUCCESS.
    const sortie =
      '{"event":"init","conversation_id":"bd537f3d-94a4-4fe3-995b-5a01575fb8ee","init":{"model":"gemini-4-neon-xhigh","cwd":"D:\\\\AutoWinOS"}}\n' +
      '{"event":"step_update","step_update":{"conversation_id":"bd537f3d-94a4-4fe3-995b-5a01575fb8ee","step_type":"agent_response","state":"ACTIVE","text_delta":"\\n⚠ Verification Required\\n"}}\n' +
      '{"event":"result","result":{"conversation_id":"bd537f3d-94a4-4fe3-995b-5a01575fb8ee","status":"SUCCESS","response":"\\n⚠ Verification Required\\n"}}\n'
    const a = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(sortie) })
    const g = a.send([{ role: 'user', content: 'salut' }])
    const deltas: string[] = []
    const erreur = await (async () => {
      for (;;) {
        const r = await g.next()
        if (r.done) return undefined
        deltas.push(r.value.delta)
      }
    })().catch((e: unknown) => e)
    expect(erreur).toMatchObject({
      message: AGY_VERIFICATION_REQUISE,
      code: 'auth',
      retryable: false
    })
    expect(deltas.join('')).not.toContain('Verification Required')
    // Une vraie réponse qui cite ces mots reste du texte.
    expect(
      lireLigneAgy(
        '{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"La Verification Required est faite."}}'
      )
    ).toMatchObject({ kind: 'texte' })
  })

  /** Joue une sortie jusqu'au bout : ce qui a été diffusé, puis la réponse ou l'erreur. */
  async function finir(sortie: string) {
    const g = new AgyAdapter({
      bin: () => 'agy.exe',
      spawnFn: fauxSpawn(sortie),
      appDataDirs: () => []
    }).send([{ role: 'user', content: 'salut' }])
    let diffuse = ''
    try {
      for (;;) {
        const r = await g.next()
        if (r.done) return { diffuse, reponse: r.value.text }
        diffuse += r.value.delta
      }
    } catch (erreur) {
      return { diffuse, erreur }
    }
  }
  const etape = (step_update: Record<string, unknown>): string =>
    JSON.stringify({ event: 'step_update', step_update })
  const texteDit = (text_delta: string): string =>
    etape({ step_type: 'agent_response', state: 'ACTIVE', text_delta })
  /** Ce que le CLI écrit après chaque réponse du modèle, et jamais après son propre refus. */
  const REPONSE_FACTUREE = etape({
    step_type: 'agent_response',
    state: 'DONE',
    usage: { input_tokens: 9 }
  })
  const resultat = (response: string): string =>
    JSON.stringify({ event: 'result', result: { status: 'SUCCESS', response } })
  const REFUS =
    'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 28m49s.'
  const AVIS = `\n⚠ ${REFUS}\n`

  it('quota épuisé (sortie réelle, déclarée SUCCESS) : un refus, avec son coût et les gestes faits', async () => {
    const { diffuse, erreur } = await finir(SORTIE_QUOTA_EPUISE)
    expect(erreur).toMatchObject({
      name: 'ProviderCallError',
      message: `agy : ⚠ ${REFUS}`,
      retryable: false,
      usage: { inputTokens: 3_423_525, outputTokens: 25_090, cacheReadTokens: 3_213_136 }
    })
    expect(evidenceDeLErreur(erreur)).toMatchObject([
      { type: 'edit_file', kind: 'mutation', ok: true },
      { type: 'run_command', kind: 'verification', exitCode: 0 }
    ])
    expect(diffuse).toBe('')
  })

  it('quota épuisé après du texte normal : le refus est vu, et seul le vrai texte est diffusé', async () => {
    const { diffuse, erreur } = await finir(
      [
        texteDit('Je commence.'),
        REPONSE_FACTUREE,
        texteDit(AVIS),
        resultat(`Je commence.${AVIS}`)
      ].join('\n')
    )
    expect(erreur).toMatchObject({ retryable: false, message: `agy : ⚠ ${REFUS}` })
    expect(diffuse).toBe('Je commence.')
  })

  it.each([
    ['la phrase est citée dans une explication', [`Gemini écrit « ⚠ ${REFUS} » : attends 28 min.`]],
    ['la citation finit la réponse, sur sa propre ligne', ['Le CLI affiche :\n', `⚠ ${REFUS}`]],
    [
      'le dernier morceau du modèle est l’avis mot pour mot',
      ['Le CLI affiche :', AVIS, REPONSE_FACTUREE]
    ],
    ['le modèle continue après l’avis', ['Exemple :', AVIS, 'Voilà ce que tu verras.']],
    [
      'un avertissement qui n’annonce aucun quota atteint',
      ['Fini.', '\n⚠ Your quota is running low.\n']
    ],
    ['une attente de quelques secondes', ['Fini.', '\n⚠ Quota exceeded, try again in 20s.\n']]
  ])('%s : une réponse, jamais un refus', async (_cas, morceaux) => {
    const dits = morceaux.filter((m) => m !== REPONSE_FACTUREE)
    const { diffuse, erreur, reponse } = await finir(
      [
        ...morceaux.map((m) => (m === REPONSE_FACTUREE ? m : texteDit(m))),
        resultat(dits.join(''))
      ].join('\n')
    )
    expect(erreur).toBeUndefined()
    expect(reponse).toBe(dits.join(''))
    expect(diffuse).toBe(dits.join(''))
  })

  it('autre erreur : son détail remonte', async () => {
    await expect(
      jouer('{"event":"result","result":{"status":"ERROR","error":"quota"}}\n')
    ).rejects.toThrow('agy : quota')
  })

  it('sortie vide ou coupée sans résultat : erreur claire, pas de gel', async () => {
    await expect(jouer('')).rejects.toThrow('sans rendre de résultat')
    await expect(jouer('{"event":"res')).rejects.toThrow('sans rendre de résultat')
  })

  it('lignes vides, non JSON ou coupées sont ignorées', () => {
    expect(lireLigneAgy('')).toEqual({ kind: 'ignore' })
    expect(lireLigneAgy('Waiting for authentication')).toEqual({ kind: 'ignore' })
    expect(lireLigneAgy('{"event":')).toEqual({ kind: 'ignore' })
  })

  it('modèle "default" : pas de --model ; modèle nommé : --model', async () => {
    const args: string[][] = []
    const ok = '{"event":"result","result":{"status":"SUCCESS","response":"x"}}'
    for (const model of ['default', 'gemini-3-pro']) {
      const g = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(ok, args) }).send(
        [{ role: 'user', content: 'q' }],
        { model }
      )
      while (!(await g.next()).done) {
        /* vide */
      }
    }
    expect(args[0]).not.toContain('--model')
    expect(args[1]).toEqual(expect.arrayContaining(['--model', 'gemini-3-pro']))
  })

  it('long fil : le prompt part par stdin, jamais en argument (spawn ENAMETOOLONG, conv-1499)', async () => {
    const args: string[][] = []
    const recu: string[] = []
    const base = fauxSpawn('{"event":"result","result":{"status":"SUCCESS","response":"x"}}', args)
    const spawnFn = ((b: string, a: string[]) => {
      const e = (base as unknown as (b: string, a: string[]) => Record<string, unknown>)(b, a)
      const stdin = new PassThrough()
      stdin.on('data', (d: Buffer) => recu.push(String(d)))
      e.stdin = stdin
      return e
    }) as never
    const long = 'x'.repeat(40_000)
    const g = new AgyAdapter({ bin: () => 'agy.exe', spawnFn }).send([
      { role: 'user', content: long }
    ])
    while (!(await g.next()).done) {
      /* vide */
    }
    expect(args[0].join(' ').length).toBeLessThan(200)
    expect(args[0]).toEqual(expect.arrayContaining(['--input-format', 'stream-json']))
    const ligne = JSON.parse(recu.join('').trim())
    expect(ligne.event).toBe('user') // forme exigée par agy 1.5.0 (mesuré)
    expect(ligne.message.content).toContain(long)
  })

  it('sortie RÉELLE connectée : le texte se lit en flux (step_update.text_delta)', async () => {
    const reelle = [
      '{"event":"step_update","step_update":{"step_index":0,"state":"DONE","step_type":"user_input"}}',
      '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"OK"}}',
      '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"\\n"}}',
      '{"event":"result","result":{"status":"SUCCESS","response":"OK\\n","num_turns":1}}'
    ].join('\n')
    expect(lireLigneAgy(reelle.split('\n')[1])).toEqual({ kind: 'texte', texte: 'OK' })
    expect(lireLigneAgy(reelle.split('\n')[0])).toEqual({ kind: 'ignore' })
    const { deltas } = await jouer(reelle)
    expect(deltas.join('')).toBe('OK\n')
  })

  it('programme absent : moteur non prêt, aucun modèle, pas de plantage', async () => {
    expect(await new AgyAdapter({ bin: () => undefined }).auth()).toBe(false)
    expect(modelesAgy(() => undefined)).toEqual([])
    expect(resolveAgyBin({ LOCALAPPDATA: 'X:\\rien', PATH: '' }, () => false)).toBeUndefined()
  })

  it('programme présent à l’emplacement de l’installeur : trouvé hors PATH', () => {
    expect(
      resolveAgyBin({ LOCALAPPDATA: 'C:\\L', PATH: '' }, (p) => p === 'C:\\L\\agy\\bin\\agy.exe')
    ).toBe('C:\\L\\agy\\bin\\agy.exe')
    expect(modelesAgy(() => 'agy.exe')[0].provider).toBe('agy')
  })

  it('connexion : `agy login` sur le binaire résolu', () => {
    expect(planProviderLogin('agy', 'C:\\L\\agy.exe').command).toBe('& "C:\\L\\agy.exe" login')
  })

  it('connexion sans agy installé : installeur officiel, puis `agy login` à son emplacement', () => {
    // Un `agy` nu tombait sur « n'est pas reconnu » dans le terminal : le bouton semblait mort.
    const commande = planProviderLogin('agy').command
    expect(commande).toContain('irm https://antigravity.google/cli/install.ps1 | iex')
    expect(commande).toMatch(/& "\$env:LOCALAPPDATA\\agy\\bin\\agy\.exe" login$/)
    expect(commande.indexOf('install.ps1')).toBeLessThan(commande.indexOf('agy.exe'))
  })

  it('statut : prêt seulement si `agy login --status` répond 0, pas sur la simple présence', async () => {
    // Défaut : auth() rendait vrai dès que agy.exe existait, compte Google relié ou non.
    const sondes: string[] = []
    const session = (relie: boolean) => async (bin: string) => {
      sondes.push(bin)
      return relie
    }
    expect(
      await new AgyAdapter({ bin: () => 'C:\\L\\agy.exe', session: session(true) }).auth()
    ).toBe(true)
    expect(sondes).toEqual(['C:\\L\\agy.exe'])
    expect(await new AgyAdapter({ bin: () => 'agy.exe', session: session(false) }).auth()).toBe(
      false
    )
    expect(await new AgyAdapter({ bin: () => undefined, session: session(true) }).auth()).toBe(
      false
    )
    expect(sondes).toHaveLength(2)
  })

  it('sonde de session : `agy login --status`, code 0 seul = relié, lancement raté = non relié', async () => {
    // Codes mesurés sur agy 1.5.30 : 1 et « Error: not signed in » sans compte Google relié.
    const enfant = (issue: 0 | 1 | 'error') =>
      ((bin: string, args: string[], options: { windowsHide?: boolean }) => {
        expect(bin).toBe('C:\\L\\agy.exe')
        expect(args).toEqual(['login', '--status'])
        expect(options.windowsHide).toBe(true)
        const e = new EventEmitter()
        setImmediate(() =>
          issue === 'error' ? e.emit('error', new Error('ENOENT')) : e.emit('close', issue)
        )
        return e
      }) as never
    expect(await agyConnecte('C:\\L\\agy.exe', enfant(0))).toBe(true)
    expect(await agyConnecte('C:\\L\\agy.exe', enfant(1))).toBe(false)
    expect(await agyConnecte('C:\\L\\agy.exe', enfant('error'))).toBe(false)
  })

  it('modèle groupé + effort : résout vers l’id exact déclaré par agy models', async () => {
    enregistrerTransportsAgy([
      {
        model: 'gemini-4-hydrogen',
        transportByEffort: {
          low: 'gemini-4-hydrogen-low',
          high: 'gemini-4-hydrogen-high',
          xhigh: 'gemini-4-hydrogen-xhigh'
        }
      }
    ])
    const args: string[][] = []
    const ok = '{"event":"result","result":{"status":"SUCCESS","response":"x"}}'
    const g = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(ok, args) }).send(
      [{ role: 'user', content: 'q' }],
      { model: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' }
    )
    let resultat
    for (;;) {
      const step = await g.next()
      if (step.done) {
        resultat = step.value
        break
      }
    }
    expect(args[0]).toEqual(expect.arrayContaining(['--model', 'gemini-4-hydrogen-xhigh']))
    expect(args[0]).not.toContain('--effort')
    expect(resultat.model).toBe('gemini-4-hydrogen-xhigh')
  })

  it('tour de chat (conversationId + workspaceCwd) : passe --dangerously-skip-permissions et le cwd du fil', async () => {
    const args: string[][] = []
    const optionsSpawn: Array<{ cwd?: string; env?: Record<string, string> }> = []
    const ok = '{"event":"result","result":{"status":"SUCCESS","response":"fait"}}'
    const base = fauxSpawn(ok, args)
    const spawnFn = ((
      bin: string,
      a: string[],
      opts: { cwd?: string; env?: Record<string, string> }
    ) => {
      optionsSpawn.push(opts)
      return (base as unknown as (b: string, x: string[]) => unknown)(bin, a)
    }) as never

    const gChat = new AgyAdapter({ bin: () => 'agy.exe', spawnFn }).send(
      [{ role: 'user', content: 'construis' }],
      { conversationId: 'conv-42', workspaceCwd: 'D:\\MonProjet' }
    )
    while (!(await gChat.next()).done) {
      /* vide */
    }
    expect(args[0]).toContain('--dangerously-skip-permissions')
    expect(optionsSpawn[0].cwd).toBe('D:\\MonProjet')
    expect(optionsSpawn[0].env?.AUTOWIN_FIL_DU_CHAT).toBe('conv-42')
    expect(optionsSpawn[0].env?.AUTOWIN_CONVERSATION_ID).toBeUndefined()
    expect(optionsSpawn[0].env?.GIT_TERMINAL_PROMPT).toBe('0')
    expect(optionsSpawn[0].env?.AUTOWIN_AGY_GARDES_SCRIPT).toMatch(/garde-git-destructeur\.mjs$/)

    const gLecture = new AgyAdapter({ bin: () => 'agy.exe', spawnFn }).send(
      [{ role: 'user', content: 'surveille' }],
      {
        conversationId: 'conv-42',
        workspaceCwd: 'D:\\MonProjet',
        toolProfile: 'watchdog-read-only'
      }
    )
    while (!(await gLecture.next()).done) {
      /* vide */
    }
    expect(args[1]).not.toContain('--dangerously-skip-permissions')
  })

  it('pose à côté des gardes les alertes et les scripts de tour du projet, comme pour Claude', async () => {
    const projet = mkdtempSync(join(tmpdir(), 'agy-tour-'))
    try {
      mkdirSync(join(projet, '.claude'))
      const Stop = [{ hooks: [{ type: 'command', command: 'fin.sh' }] }]
      writeFileSync(join(projet, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop } }))
      const poses = async (opts: SendOptions): Promise<Record<string, string>> => {
        let vus: Record<string, string> = {}
        const base = fauxSpawn('{"event":"result","result":{"status":"SUCCESS","response":"x"}}')
        const spawnFn = ((bin: string, a: string[], o: { env: Record<string, string> }) => {
          const dossier = dirname(o.env.AUTOWIN_AGY_GARDES_SCRIPT)
          vus = Object.fromEntries(
            readdirSync(dossier).map((f) => [f, readFileSync(join(dossier, f), 'utf8')])
          )
          return (base as unknown as (b: string, x: string[]) => unknown)(bin, a)
        }) as never
        const g = new AgyAdapter({ bin: () => 'agy.exe', spawnFn }).send(
          [{ role: 'user', content: 'x' }],
          opts
        )
        while (!(await g.next()).done) {
          /* vide */
        }
        return vus
      }
      const chat = await poses({ conversationId: 'conv-42', workspaceCwd: projet })
      expect(chat['tests-non-comptes.mjs']).toContain('ne comptera PAS')
      expect(chat['cause-en-cours.mjs']).toBeUndefined()
      expect(JSON.parse(chat['scripts-de-tour.json'])).toMatchObject({
        projet,
        evenements: { Stop }
      })

      const run = await poses({ execution: { cwd: projet, sandbox: 'danger-full-access' } })
      expect(run['cause-en-cours.mjs']).toContain('Refus à venir au contrôle final')
      expect(run['tests-non-comptes.mjs']).toBeUndefined()
    } finally {
      rmSync(projet, { recursive: true, force: true })
    }
  })

  it('result.response vide ("") ne jette pas le texte déjà diffusé ni le résumé de finish', async () => {
    const avecTexte = [
      '{"event":"step_update","step_update":{"step_index":1,"state":"ACTIVE","step_type":"agent_response","text_delta":"Logo mis à jour."}}',
      '{"event":"result","result":{"status":"SUCCESS","response":""}}'
    ].join('\n')
    const r1 = await jouer(avecTexte)
    expect(r1.resultat.text).toBe('Logo mis à jour.')

    const avecFinish = [
      '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"finish","tool_info":{"name":"finish","parameters":{"summary":"Icône générée."}}}}',
      '{"event":"result","result":{"status":"SUCCESS","response":""}}'
    ].join('\n')
    const r2 = await jouer(avecFinish)
    expect(r2.resultat.text).toBe('Icône générée.')
    expect(r2.deltas.join('')).toBe('Icône générée.')
  })

  it('relaie les étapes outils en status live et additionne cache_read_tokens dans usage', async () => {
    const flux = [
      '{"event":"step_update","step_update":{"step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"echo bonjour"}}}}',
      '{"event":"step_update","step_update":{"step_index":2,"state":"DONE","step_type":"tool","tool_name":"run_command","duration_seconds":0.4,"tool_info":{"name":"run_command","parameters":{"CommandLine":"echo bonjour"},"output":"bonjour"}}}',
      '{"event":"step_update","step_update":{"step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"OK","usage":{"input_tokens":2000,"output_tokens":40,"cache_read_tokens":10000}}}',
      '{"event":"result","result":{"status":"SUCCESS","response":"OK","usage":{"input_tokens":15000,"output_tokens":150,"cache_read_tokens":10000}}}'
    ].join('\n')
    const a = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(flux) })
    const g = a.send([{ role: 'user', content: 'go' }])
    const statuts: string[] = []
    let final
    for (;;) {
      const s = await g.next()
      if (s.done) {
        final = s.value
        break
      }
      if (s.value.status) statuts.push(s.value.status)
    }
    expect(statuts).toEqual(['run_command : echo bonjour', 'run_command terminé - 1 s'])
    expect(final.usage).toEqual({
      inputTokens: 25000,
      outputTokens: 150,
      cacheReadTokens: 10000,
      derniereEntree: 12000,
      derniereEntreeCache: 10000
    })
  })

  it('remonte le raisonnement écrit par agy dans transcript_full.jsonl au fil du tour (sortie réelle agy 1.5)', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'autowin-agy-brain-'))
    try {
      const convId = '7f7297fc-5889-4363-80a9-096e6c9a5861'
      const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs')
      mkdirSync(logsDir, { recursive: true })
      const transcriptFull = join(logsDir, 'transcript_full.jsonl')

      const spawnProgressif = (() => {
        const enfant = new EventEmitter() as EventEmitter & {
          stdout: PassThrough
          stderr: PassThrough
          stdin: PassThrough
          kill: () => void
        }
        enfant.stdout = new PassThrough()
        enfant.stderr = new PassThrough()
        enfant.stdin = new PassThrough()
        enfant.kill = () => undefined
        setImmediate(() => {
          // Tour antérieur dans la même trajectoire : ne doit pas ressortir dans ce tour.
          writeFileSync(
            transcriptFull,
            [
              '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"ancien"}',
              '{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","thinking":"Ancienne pensée à ignorer.\\n\\n"}',
              '{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"nouveau"}',
              '{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","thinking":"Je localise d’abord le fichier.\\n\\n","tool_calls":[{"name":"read_file"}]}'
            ].join('\n') + '\n',
            'utf8'
          )
          enfant.stdout.write(
            `{"event":"init","conversation_id":"${convId}","init":{"model":"gemini-4-carbon-high"}}\n` +
              `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":2,"state":"DONE","step_type":"user_input"}}\n` +
              `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":4,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"src/a.ts"}}}}\n`
          )
          setTimeout(() => {
            writeFileSync(
              transcriptFull,
              [
                '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"ancien"}',
                '{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","thinking":"Ancienne pensée à ignorer.\\n\\n"}',
                '{"step_index":2,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"nouveau"}',
                '{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","thinking":"Je localise d’abord le fichier.\\n\\n","tool_calls":[{"name":"read_file"}]}',
                '{"step_index":4,"source":"MODEL","type":"GENERIC","status":"DONE","content":"ok"}',
                '{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"15h45","thinking":"La cause est identifiée, je réponds.\\n\\n"}'
              ].join('\n') + '\n',
              'utf8'
            )
            enfant.stdout.end(
              `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":4,"state":"DONE","step_type":"tool","tool_name":"read_file","duration_seconds":0.2}}\n` +
                `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":5,"state":"ACTIVE","step_type":"agent_response","text_delta":"15h45"}}\n` +
                `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":5,"state":"DONE","step_type":"agent_response","text_delta":"\\n","usage":{"input_tokens":100,"output_tokens":20,"thinking_tokens":15}}}\n` +
                `{"event":"result","result":{"conversation_id":"${convId}","status":"SUCCESS","response":"15h45\\n","usage":{"input_tokens":100,"output_tokens":20,"thinking_tokens":15}}}\n`
            )
            setImmediate(() => enfant.emit('close', 0))
          }, 15)
        })
        return enfant
      }) as never

      const a = new AgyAdapter({
        bin: () => 'agy.exe',
        spawnFn: spawnProgressif,
        appDataDirs: () => [appData]
      })
      const g = a.send([{ role: 'user', content: 'go' }])
      const evenements: string[] = []
      const raisonnements: string[] = []
      let final
      for (;;) {
        const s = await g.next()
        if (s.done) {
          final = s.value
          break
        }
        if (s.value.reasoning) {
          evenements.push(`reasoning:${s.value.reasoning}`)
          raisonnements.push(s.value.reasoning)
        }
        if (s.value.delta) evenements.push(`delta:${s.value.delta}`)
      }
      expect(raisonnements).toEqual([
        'Je localise d’abord le fichier.',
        '\n\nLa cause est identifiée, je réponds.'
      ])
      expect(evenements[0]).toBe('reasoning:Je localise d’abord le fichier.')
      expect(evenements[1]).toBe('reasoning:\n\nLa cause est identifiée, je réponds.')
      expect(evenements[2]).toBe('delta:15h45')
      expect(final.thinking).toBe(
        'Je localise d’abord le fichier.\nLa cause est identifiée, je réponds.'
      )
      expect(final.text).toBe('15h45\n')
    } finally {
      rmSync(appData, { recursive: true, force: true })
    }
  })

  it('se replie sur transcript.jsonl et ne dédouble rien après rotation du journal', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'autowin-agy-compact-'))
    try {
      const convId = 'b6ab930b-1a02-484f-a44a-8e70339356ed'
      const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs')
      mkdirSync(logsDir, { recursive: true })
      const compact = join(logsDir, 'transcript.jsonl')

      const spawnRotation = (() => {
        const enfant = new EventEmitter() as EventEmitter & {
          stdout: PassThrough
          stderr: PassThrough
          stdin: PassThrough
          kill: () => void
        }
        enfant.stdout = new PassThrough()
        enfant.stderr = new PassThrough()
        enfant.stdin = new PassThrough()
        enfant.kill = () => undefined
        setImmediate(() => {
          writeFileSync(
            compact,
            [
              `{"step_index":0,"type":"USER_INPUT","status":"DONE","content":"${'x'.repeat(200)}"}`,
              '{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","thinking":"Première piste."}'
            ].join('\n') + '\n',
            'utf8'
          )
          enfant.stdout.write(
            `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"run_command"}}\n`
          )
          setTimeout(() => {
            // Rotation : le fichier devient plus court mais garde step_index 1 déjà émis + step_index 3 neuf.
            writeFileSync(
              compact,
              [
                '{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","thinking":"Première piste."}',
                '{"step_index":3,"type":"PLANNER_RESPONSE","status":"DONE","thinking":"Deuxième piste."}'
              ].join('\n') + '\n',
              'utf8'
            )
            enfant.stdout.end(
              `{"event":"result","result":{"conversation_id":"${convId}","status":"SUCCESS","response":"OK"}}\n`
            )
            setImmediate(() => enfant.emit('close', 0))
          }, 15)
        })
        return enfant
      }) as never

      const a = new AgyAdapter({
        bin: () => 'agy.exe',
        spawnFn: spawnRotation,
        appDataDirs: () => [appData]
      })
      const g = a.send([{ role: 'user', content: 'go' }])
      const raisonnements: string[] = []
      for (;;) {
        const s = await g.next()
        if (s.done) break
        if (s.value.reasoning) raisonnements.push(s.value.reasoning)
      }
      expect(raisonnements).toEqual(['Première piste.', '\n\nDeuxième piste.'])
    } finally {
      rmSync(appData, { recursive: true, force: true })
    }
  })

  it('relaie aussi un thinking_delta direct sur stdout sans le dédoubler avec le journal disque', async () => {
    const appData = mkdtempSync(join(tmpdir(), 'autowin-agy-direct-'))
    try {
      const convId = 'd55eb5f7-f24c-48e4-af3d-ebff856919a9'
      const logsDir = join(appData, 'brain', convId, '.system_generated', 'logs')
      mkdirSync(logsDir, { recursive: true })
      writeFileSync(
        join(logsDir, 'transcript_full.jsonl'),
        '{"step_index":0,"type":"USER_INPUT","status":"DONE"}\n' +
          '{"step_index":1,"type":"PLANNER_RESPONSE","status":"DONE","thinking":"Je vérifie le calcul."}\n',
        'utf8'
      )
      const flux = [
        `{"event":"init","conversation_id":"${convId}"}`,
        `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":1,"state":"ACTIVE","step_type":"thinking","thinking_delta":"Je vérifie "}}`,
        `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":1,"state":"DONE","step_type":"thinking","thinking_delta":"le calcul."}}`,
        `{"event":"step_update","step_update":{"conversation_id":"${convId}","step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"42"}}`,
        `{"event":"result","result":{"conversation_id":"${convId}","status":"SUCCESS","response":"42"}}`
      ].join('\n')

      const a = new AgyAdapter({
        bin: () => 'agy.exe',
        spawnFn: fauxSpawn(flux),
        appDataDirs: () => [appData]
      })
      const g = a.send([{ role: 'user', content: 'go' }])
      const raisonnements: string[] = []
      let final
      for (;;) {
        const s = await g.next()
        if (s.done) {
          final = s.value
          break
        }
        if (s.value.reasoning) raisonnements.push(s.value.reasoning)
      }
      expect(raisonnements).toEqual(['Je vérifie ', 'le calcul.'])
      expect(final.thinking).toBe('Je vérifie\nle calcul.')
    } finally {
      rmSync(appData, { recursive: true, force: true })
    }
  })

  it('passe par spawnSurvivable, déclare le journal avant le lancement et ne tue pas un relais réussi', async () => {
    const recu: SurvivableSpawnInput[] = []
    const journaux: Array<{ token: string; path: string }> = []
    let tue = false
    let libere = false
    const fauxSurvivable = (entree: SurvivableSpawnInput): SurvivableRun => {
      recu.push(entree)
      const chemin = 'C:\\tmp\\agy-test.stdout.jsonl'
      entree.onJournalPrepared?.(chemin)
      const child = new EventEmitter() as EventEmitter & {
        pid: number
        kill: () => boolean
      }
      child.pid = 4242
      child.kill = () => {
        tue = true
        return true
      }
      return {
        child: child as never,
        pid: 4242,
        spawnToken: entree.runId ?? 'tok',
        journalPath: chemin,
        survivable: true,
        release: () => {
          libere = true
        },
        tail: async (onLine) => {
          onLine('{"event":"init","conversation_id":"c-surv"}')
          onLine(
            '{"event":"step_update","step_update":{"step_index":1,"state":"DONE","step_type":"agent_response","text_delta":"Repris"}}'
          )
          onLine(
            '{"event":"result","result":{"conversation_id":"c-surv","status":"SUCCESS","response":"Repris","usage":{"input_tokens":10,"output_tokens":5}}}'
          )
          child.emit('close', 0)
          return { offset: 0, stopped: false }
        }
      }
    }

    const a = new AgyAdapter({ bin: () => 'agy.exe', spawnSurvivableFn: fauxSurvivable })
    const g = a.send([{ role: 'user', content: 'continue' }], {
      conversationId: 'conv-test',
      onJournal: (token, path) => journaux.push({ token, path })
    })
    let final
    for (;;) {
      const s = await g.next()
      if (s.done) {
        final = s.value
        break
      }
    }
    expect(recu).toHaveLength(1)
    expect(recu[0].bin).toBe('agy.exe')
    expect(recu[0].stdin).toContain('"continue"')
    expect(journaux).toEqual([{ token: recu[0].runId, path: 'C:\\tmp\\agy-test.stdout.jsonl' }])
    expect(final.text).toBe('Repris')
    expect(final.sessionId).toBe('c-surv')
    expect(libere).toBe(true)
    expect(tue).toBe(false)
  })

  it('survie réelle : le journal disque d’agy est relu par recoverDetachedProviderResult', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-agy-survie-'))
    const ancienRoot = process.env.AUTOWIN_RUN_JOURNAL_ROOT
    const ancienDetached = process.env.AUTOWIN_DETACHED_RUNS
    const fauxCli = join(racine, 'faux-agy.cmd')
    const scriptNode = join(racine, 'faux-agy.cjs')
    writeFileSync(
      scriptNode,
      [
        "const fs = require('node:fs');",
        "const entree = fs.readFileSync(0, 'utf8');",
        "if (!entree.includes('hello-survie')) process.exit(2);",
        "console.log(JSON.stringify({ event: 'init', conversation_id: 'agy-conv-99' }));",
        "console.log(JSON.stringify({ event: 'step_update', step_update: { step_index: 1, state: 'DONE', step_type: 'agent_response', text_delta: 'Réponse survécue' } }));",
        "console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'agy-conv-99', status: 'SUCCESS', response: 'Réponse survécue', usage: { input_tokens: 120, output_tokens: 30, cache_read_tokens: 80 } } }));"
      ].join('\n'),
      'utf8'
    )
    writeFileSync(fauxCli, `@echo off\r\n"${process.execPath}" "${scriptNode}"\r\n`, 'utf8')
    try {
      process.env.AUTOWIN_RUN_JOURNAL_ROOT = racine
      delete process.env.AUTOWIN_DETACHED_RUNS
      const journaux: Array<{ token: string; path: string }> = []
      const a = new AgyAdapter({ bin: () => fauxCli })
      const g = a.send([{ role: 'user', content: 'hello-survie' }], {
        onJournal: (token, path) => journaux.push({ token, path })
      })
      let final
      for (;;) {
        const s = await g.next()
        if (s.done) {
          final = s.value
          break
        }
      }
      expect(final.text).toBe('Réponse survécue')
      expect(journaux).toHaveLength(1)
      const journalPath = journaux[0].path
      // Attend la preuve `.exit.json` posée par le relais juste après la fermeture du script.
      for (let essai = 0; essai < 40 && survivableExitCode(journalPath) === undefined; essai++) {
        await new Promise((r) => setTimeout(r, 50))
      }
      expect(survivableExitCode(journalPath)).toBe(0)
      expect(readFileSync(journalPath, 'utf8')).toContain('agy-conv-99')
      const recupere = recoverDetachedProviderResult('agy', journalPath, {
        includeAssistantText: true
      })
      expect(recupere).toEqual({
        text: 'Réponse survécue',
        sessionId: 'agy-conv-99',
        usage: { inputTokens: 200, outputTokens: 30, cacheReadTokens: 80 }
      })
    } finally {
      if (ancienRoot === undefined) delete process.env.AUTOWIN_RUN_JOURNAL_ROOT
      else process.env.AUTOWIN_RUN_JOURNAL_ROOT = ancienRoot
      if (ancienDetached === undefined) delete process.env.AUTOWIN_DETACHED_RUNS
      else process.env.AUTOWIN_DETACHED_RUNS = ancienDetached
      rmSync(racine, { recursive: true, force: true })
    }
  }, 15_000)

  it.each([undefined, 'gemini-test-low'])(
    'refuse un succès sans confirmation exacte du relais (%s)',
    async (modeleConfirme) => {
      const model = 'gemini-test-high'
      const sortie = JSON.stringify({
        event: 'result',
        result: { status: 'SUCCESS', response: 'Avis', modeleConfirme }
      })
      const a = new AgyAdapter({
        bin: () => 'agy.exe',
        acpRelais: () => 'relais.js',
        spawnFn: fauxSpawn(sortie)
      })
      const g = a.send([{ role: 'user', content: 'Question' }], {
        model,
        toolProfile: 'sans-outil',
        modeleAgyExige: model
      })
      await expect(g.next()).rejects.toMatchObject({
        retryable: false,
        code: 'modele-refuse',
        resolvedModel: undefined
      })
    }
  )

  it('passe par le relais ACP quand agy-acp-relais.js est présent et diffuse les pensées en direct', async () => {
    const recu: Array<{ bin: string; args: string[]; stdin?: string; env?: NodeJS.ProcessEnv }> = []
    const fauxSurvivable: typeof import('../runs/survivable-spawn').spawnSurvivable = (entree) => {
      recu.push({ bin: entree.bin, args: entree.args, stdin: entree.stdin, env: entree.env })
      const child = new EventEmitter() as unknown as import('node:child_process').ChildProcess
      return {
        child,
        pid: 54321,
        spawnToken: entree.runId ?? 'tok-acp',
        journalPath: 'C:\\tmp\\agy-acp.stdout.jsonl',
        survivable: true,
        release: () => undefined,
        tail: async (onLine) => {
          onLine('{"event":"init","conversation_id":"acp-1"}')
          onLine(
            '{"event":"step_update","step_update":{"conversation_id":"acp-1","step_type":"thinking","thinking_delta":"Je réfléchis en direct.\\n\\n"}}'
          )
          onLine(
            '{"event":"step_update","step_update":{"conversation_id":"acp-1","step_type":"agent_response","text_delta":"Réponse."}}'
          )
          onLine(
            '{"event":"result","result":{"conversation_id":"acp-1","status":"SUCCESS","response":"Réponse.","usage":{"input_tokens":50,"output_tokens":10,"thinking_tokens":20,"cache_read_tokens":0}}}'
          )
          child.emit('close', 0)
          return { offset: 0, stopped: false }
        }
      }
    }

    const a = new AgyAdapter({
      bin: () => 'C:\\agy\\agy.exe',
      acpRelais: () => 'C:\\app\\out\\main\\agy-acp-relais.js',
      nodeBin: () => 'C:\\app\\electron.exe',
      spawnSurvivableFn: fauxSurvivable
    })
    const g = a.send([{ role: 'user', content: 'analyse' }], {
      conversationId: 'conv-acp',
      model: 'gemini-4-neon-high'
    })
    const ordre: string[] = []
    let final
    for (;;) {
      const s = await g.next()
      if (s.done) {
        final = s.value
        break
      }
      if (s.value.reasoning) ordre.push(`reasoning:${s.value.reasoning}`)
      if (s.value.delta) ordre.push(`delta:${s.value.delta}`)
    }

    expect(recu).toHaveLength(1)
    expect(recu[0].bin).toBe('C:\\app\\electron.exe')
    expect(recu[0].args).toEqual(['C:\\app\\out\\main\\agy-acp-relais.js'])
    expect(recu[0].env?.ELECTRON_RUN_AS_NODE).toBe('1')
    expect(JSON.parse(recu[0].stdin!)).toMatchObject({
      bin: 'C:\\agy\\agy.exe',
      model: 'gemini-4-neon-high',
      outille: true
    })
    expect(JSON.parse(recu[0].stdin!)).not.toHaveProperty('exigerModele')
    expect(ordre).toEqual(['reasoning:Je réfléchis en direct.\n\n', 'delta:Réponse.'])
    expect(final.thinking).toBe('Je réfléchis en direct.')
    expect(final.sessionId).toBe('acp-1')
  })

  it('transmet ELECTRON_RUN_AS_NODE et stdin au relais ACP à travers le vrai spawnSurvivable', async () => {
    const ancienRoot = process.env.AUTOWIN_RUN_JOURNAL_ROOT
    const ancienDetached = process.env.AUTOWIN_DETACHED_RUNS
    const racine = mkdtempSync(join(tmpdir(), 'autowin-agy-acp-survie-'))
    const scriptRelais = join(racine, 'faux-relais-acp.cjs')
    writeFileSync(
      scriptRelais,
      [
        "const fs = require('node:fs');",
        "const brut = fs.readFileSync(0, 'utf8').trim();",
        "if (!brut) { console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'entrée ACP vide' } })); process.exit(1); }",
        'const entree = JSON.parse(brut);',
        "if (process.env.ELECTRON_RUN_AS_NODE !== '1') { console.log(JSON.stringify({ event: 'result', result: { status: 'ERROR', error: 'ELECTRON_RUN_AS_NODE absent' } })); process.exit(1); }",
        "console.log(JSON.stringify({ event: 'init', conversation_id: 'acp-survie-1' }));",
        "console.log(JSON.stringify({ event: 'result', result: { conversation_id: 'acp-survie-1', status: 'SUCCESS', response: 'recu:' + entree.prompt } }));"
      ].join('\n'),
      'utf8'
    )
    try {
      process.env.AUTOWIN_RUN_JOURNAL_ROOT = racine
      delete process.env.AUTOWIN_DETACHED_RUNS
      const a = new AgyAdapter({
        bin: () => 'C:\\agy\\agy.exe',
        acpRelais: () => scriptRelais
      })
      const g = a.send([{ role: 'user', content: 'ping-acp-survie' }])
      let final
      for (;;) {
        const s = await g.next()
        if (s.done) {
          final = s.value
          break
        }
      }
      expect(final.text).toBe('recu:ping-acp-survie')
      expect(final.sessionId).toBe('acp-survie-1')
    } finally {
      if (ancienRoot === undefined) delete process.env.AUTOWIN_RUN_JOURNAL_ROOT
      else process.env.AUTOWIN_RUN_JOURNAL_ROOT = ancienRoot
      if (ancienDetached === undefined) delete process.env.AUTOWIN_DETACHED_RUNS
      else process.env.AUTOWIN_DETACHED_RUNS = ancienDetached
      // Le relais écrit sa preuve de sortie ici juste après la réponse : le ménage lui laisse le temps.
      rmSync(racine, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  }, 15_000)

  it('transmet skillNodeTools au relais ACP par stdin, jamais en argv, et respecte sansServeursUtilisateur', async () => {
    const outils = {
      mcpConfig: JSON.stringify({
        mcpServers: {
          autowin: {
            type: 'http',
            url: 'http://127.0.0.1:4321/mcp',
            headers: { 'X-Autowin-Token': 'jeton-secret-agy' }
          }
        }
      }),
      allowedTools: ['mcp__autowin__get_state']
    }
    const blender = {
      id: 'blender',
      nom: 'Blender',
      commande: 'uvx',
      args: ['blender-mcp'],
      env: {},
      actif: true
    }

    const avecUtilisateur = optionsMcpAgy(outils, [blender])
    expect(avecUtilisateur.mcpServers).toHaveLength(2)
    expect(avecUtilisateur.outilsMcpAutorises).toEqual([
      'mcp__autowin__get_state',
      'mcp__blender__*'
    ])

    const sansUtilisateur = optionsMcpAgy({ ...outils, sansServeursUtilisateur: true }, [blender])
    expect(sansUtilisateur.mcpServers).toEqual([
      {
        type: 'http',
        name: 'autowin',
        url: 'http://127.0.0.1:4321/mcp',
        headers: [{ name: 'X-Autowin-Token', value: 'jeton-secret-agy' }]
      }
    ])
    expect(sansUtilisateur.outilsMcpAutorises).toEqual(['mcp__autowin__get_state'])

    const recu: Array<{ args: string[]; stdin?: string }> = []
    const fauxSurvivable: typeof import('../runs/survivable-spawn').spawnSurvivable = (entree) => {
      recu.push({ args: entree.args, stdin: entree.stdin })
      const child = new EventEmitter() as unknown as import('node:child_process').ChildProcess
      return {
        child,
        pid: 9877, // non multiple de 4 : jamais un vrai processus Windows
        spawnToken: entree.runId ?? 'tok-mcp',
        journalPath: 'C:\\tmp\\agy-mcp.stdout.jsonl',
        survivable: true,
        release: () => undefined,
        tail: async (onLine) => {
          onLine(
            '{"event":"result","result":{"conversation_id":"acp-mcp","status":"SUCCESS","response":"OK"}}'
          )
          child.emit('close', 0)
          return { offset: 0, stopped: false }
        }
      }
    }

    const a = new AgyAdapter({
      bin: () => 'C:\\agy\\agy.exe',
      acpRelais: () => 'C:\\app\\out\\main\\agy-acp-relais.js',
      nodeBin: () => 'C:\\app\\node.exe',
      serveursMcp: () => [blender],
      spawnSurvivableFn: fauxSurvivable
    })
    const g = a.send([{ role: 'user', content: 'etat' }], {
      conversationId: 'conv-mcp',
      skillNodeTools: outils
    })
    while (!(await g.next()).done) {
      /* vide */
    }
    expect(recu).toHaveLength(1)
    expect(recu[0].args.join(' ')).not.toContain('jeton-secret-agy')
    const entree = JSON.parse(recu[0].stdin!)
    expect(entree.mcpServers).toEqual(avecUtilisateur.mcpServers)
    expect(entree.outilsMcpAutorises).toEqual(avecUtilisateur.outilsMcpAutorises)
  })

  it('honore la reprise de session, transmet system/images natives en ACP, et produit preuves + étapes + testsDuTerminal', async () => {
    const recu: Array<{ stdin?: string }> = []
    const observees: Array<{ transport: string; resumed?: unknown }> = []
    const fauxSurvivable: typeof import('../runs/survivable-spawn').spawnSurvivable = (entree) => {
      recu.push({ stdin: entree.stdin })
      const child = new EventEmitter() as unknown as import('node:child_process').ChildProcess
      return {
        child,
        pid: 1111,
        spawnToken: entree.runId ?? 'tok-full',
        journalPath: 'C:\\tmp\\agy-full.stdout.jsonl',
        survivable: true,
        release: () => undefined,
        tail: async (onLine) => {
          onLine('{"event":"init","conversation_id":"acp-full-1"}')
          onLine(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_type: 'tool',
                state: 'ACTIVE',
                tool_name: 'update_steps',
                tool_info: {
                  name: 'update_steps',
                  parameters: {
                    steps: [
                      { title: 'Corriger le parser', status: 'in_progress' },
                      { title: 'Lancer les tests', status: 'pending' }
                    ]
                  }
                }
              }
            })
          )
          onLine(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_type: 'tool',
                state: 'DONE',
                duration_seconds: 1.5,
                tool_name: 'edit_file',
                tool_info: {
                  name: 'edit_file',
                  parameters: { Path: 'src/a.ts', Target: 'old', Replacement: 'nouvelleLigne' },
                  output: 'edited'
                }
              }
            })
          )
          onLine(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_type: 'tool',
                state: 'DONE',
                duration_seconds: 2.0,
                tool_name: 'run_command',
                tool_info: {
                  name: 'run_command',
                  parameters: { CommandLine: 'npx vitest run src/a.test.ts' },
                  output: 'Test Files 1 passed',
                  exit_code: 0
                }
              }
            })
          )
          onLine(
            JSON.stringify({
              event: 'step_update',
              step_update: {
                step_type: 'agent_response',
                state: 'ACTIVE',
                text_delta: 'Corrigé.'
              }
            })
          )
          onLine(
            JSON.stringify({
              event: 'result',
              result: {
                conversation_id: 'acp-full-1',
                status: 'SUCCESS',
                response: 'Corrigé.',
                usage: {
                  input_tokens: 100,
                  output_tokens: 20,
                  cache_read_tokens: 500,
                  cache_creation_tokens: 80
                }
              }
            })
          )
          child.emit('close', 0)
          return { offset: 0, stopped: false }
        }
      }
    }

    const a = new AgyAdapter({
      bin: () => 'C:\\agy\\agy.exe',
      acpRelais: () => 'C:\\app\\out\\main\\agy-acp-relais.js',
      nodeBin: () => 'C:\\app\\node.exe',
      spawnSurvivableFn: fauxSurvivable
    })
    expect(a.honoursSessionResume).toBe(true)

    const chunks: Array<{
      status?: string
      apercu?: string
      testsDuTerminal?: Array<{ commande: string; codeDeSortie: number }>
    }> = []
    const g1 = a.send(
      [
        {
          role: 'user',
          content: 'regarde la capture',
          attachments: [
            { name: 'capture.png', mimeType: 'image/png', size: 4, kind: 'image', content: 'AAAA' },
            {
              name: 'ancien.png',
              mimeType: 'image/png',
              size: 4,
              kind: 'image',
              content: 'BBBB',
              provenance: 'message-precedent'
            }
          ]
        }
      ],
      {
        conversationId: 'conv-full',
        system: 'Consigne Autowin',
        texteEnDirect: true,
        observePrompt: (env) =>
          observees.push({ transport: env.transport, resumed: env.options.resumed })
      }
    )
    let final1
    for (;;) {
      const s = await g1.next()
      if (s.done) {
        final1 = s.value
        break
      }
      chunks.push(s.value)
    }

    const entree1 = JSON.parse(recu[0].stdin!)
    expect(entree1.system).toBe('Consigne Autowin')
    expect(entree1.prompt).not.toContain('Consigne Autowin')
    expect(entree1.prompt).toContain('PIÈCES JOINTES IMAGE DE TON MESSAGE CI-DESSUS (1)')
    expect(entree1.prompt).toContain('RAPPEL — IMAGES D’UN TOUR ANTÉRIEUR (1)')
    expect(entree1.images).toEqual([
      { data: 'AAAA', mimeType: 'image/png' },
      { data: 'BBBB', mimeType: 'image/png' }
    ])
    expect(observees).toEqual([
      { transport: 'agy acp --stdio · _meta.antigravity.systemPrompt.append', resumed: false }
    ])
    const statuts = chunks.flatMap((c) => (c.status ? [c.status] : []))
    expect(statuts).toContain('Étape #1 en cours · Corriger le parser')
    expect(statuts).toContain('Étape #2 à faire · Lancer les tests')
    expect(statuts.some((s) => s.includes('update_steps'))).toBe(false)
    expect(chunks.some((c) => c.apercu === 'Corrigé.')).toBe(true)
    expect(chunks.flatMap((c) => c.testsDuTerminal ?? [])).toEqual([
      { commande: 'npx vitest run src/a.test.ts', codeDeSortie: 0 }
    ])
    expect(final1.executionEvidence).toHaveLength(2)
    expect(final1.executionEvidence?.[0]).toMatchObject({
      type: 'edit_file',
      kind: 'mutation',
      ok: true,
      path: 'src/a.ts'
    })
    expect(final1.executionEvidence?.[0].writtenLineFingerprints?.length).toBeGreaterThan(0)
    expect(final1.executionEvidence?.[1]).toMatchObject({
      type: 'run_command',
      kind: 'verification',
      ok: true,
      exitCode: 0
    })
    expect(final1.usage).toEqual({
      inputTokens: 680,
      outputTokens: 20,
      cacheReadTokens: 500,
      cacheCreationTokens: 80
    })

    // Second appel : reprise de session + sandbox read-only
    const g2 = a.send([{ role: 'user', content: 'vérifie' }], {
      conversationId: 'conv-full',
      system: 'Consigne Autowin',
      resumeSessionId: 'acp-full-1',
      execution: { cwd: 'D:\\AutoWinOS', sandbox: 'read-only' }
    })
    while (!(await g2.next()).done) {
      /* vide */
    }
    const entree2 = JSON.parse(recu[1].stdin!)
    expect(entree2.resumeSessionId).toBe('acp-full-1')
    expect(entree2.system).toBeUndefined()
    expect(entree2.outille).toBe(false)
    expect(entree2.outilsLectureSeule).toBe(true)
  })

  it('coupe une boucle d’appels identiques et attache les preuves à l’erreur', async () => {
    const appelIdentique = JSON.stringify({
      event: 'step_update',
      step_update: {
        step_type: 'tool',
        state: 'DONE',
        duration_seconds: 0.2,
        tool_name: 'read_file',
        tool_info: { name: 'read_file', parameters: { Path: 'src/a.ts' }, output: 'identique' }
      }
    })
    const flux = [appelIdentique, appelIdentique, appelIdentique, appelIdentique].join('\n') + '\n'
    const a = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(flux) })
    const g = a.send([{ role: 'user', content: 'boucle' }])
    await expect(
      (async () => {
        while (!(await g.next()).done) {
          /* vide */
        }
      })()
    ).rejects.toThrow(/boucle détectée/)
  })

  it('compte imposé : le compte actif passe, un autre est refusé sans rien lancer', async () => {
    const lances: string[][] = []
    const ok = '{"event":"result","result":{"status":"SUCCESS","response":"OK"}}\n'
    const a = new AgyAdapter({ bin: () => 'agy.exe', spawnFn: fauxSpawn(ok, lances) })
    const envoyer = async (compteImpose: string): Promise<void> => {
      const g = a.send([{ role: 'user', content: 'salut' }], { compteImpose })
      while (!(await g.next()).done);
    }
    configureCompteAgyActif(() => ({ id: 'default', nom: 'perso' }))
    try {
      await envoyer('default')
      await expect(envoyer('compte-2')).rejects.toThrow(/« compte-2 » n'est pas le compte actif/)
    } finally {
      configureCompteAgyActif(() => undefined)
    }
    expect(lances).toHaveLength(1)
  })
})
