import { EventEmitter } from 'node:events'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { statutComplet } from '../../shared/chat-turn'

const flux = vi.hoisted(() => ({
  lignes: [] as Array<Record<string, unknown>>,
  lancements: [] as Array<{
    args: string[]
    cwd: string
    stdin: string
    env: Record<string, string | undefined>
  }>
}))

// Même harnais que codex.progression-live.test.ts : on rejoue une séquence JSONL arbitraire.
vi.mock('../runs/survivable-spawn', () => ({
  spawnSurvivable: (entree: {
    args: string[]
    cwd: string
    stdin: string
    env: Record<string, string | undefined>
  }) => {
    flux.lancements.push(entree)
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    child.pid = 5353
    child.exitCode = null
    child.kill = () => true
    return {
      child,
      pid: child.pid,
      spawnToken: 'codex-chat',
      journalPath: 'C:\\journals\\codex-chat.jsonl',
      survivable: true,
      release: vi.fn(),
      tail: async (onLine: (line: string) => void) => {
        for (const ligne of flux.lignes) onLine(JSON.stringify(ligne))
        queueMicrotask(() => {
          child.exitCode = 0
          child.emit('close', 0)
        })
        return { offset: flux.lignes.length, stopped: false }
      }
    }
  }
}))

import {
  binaireCodexPourConnexion,
  CodexAdapter,
  CodexCliIntrouvable,
  codexExecSpec,
  codexLauncher,
  contratHorsRun,
  optionsMcpCodex
} from './codex'
import { configureComptesCodex } from './codex-comptes'
import { compteCodexDeTest } from './fixtures/compte-codex'
import type { Message, SendOptions, SendResult } from './types'

/**
 * LE CHAT CHATGPT PASSE PAR LE CLI CONNECTÉ (2026-10-31).
 *
 * Défaut d'origine : le chat exigeait un jeton propre à Autowin, écrit par `npm run codex:login`,
 * script supprimé le 2026-09-04. Le CLI répondait « Logged in using ChatGPT » et le chat mourait
 * sur « non authentifié ». Le vrai parcours a été joué sur le vrai CLI avant ces tests ; ils gardent
 * ce qu'il a établi, chaque cas venant d'un échec mesuré.
 */
const finDeTour = [
  { type: 'thread.started', thread_id: 'fil-du-cli' },
  { type: 'item.completed', item: { type: 'agent_message', text: 'pong' } }
]
const precedentBin = process.env.CODEX_BIN
const precedentHome = process.env.CODEX_HOME

/*
 * Un tour Codex relit `$CODEX_HOME/hooks.json` avant de partir (`verifierControlesCodex`). Sans
 * dossier à lui, ce fichier lirait celui du poste, et ses avertissements varieraient d'une machine
 * à l'autre. Le compte du test possède les gardes npm et écriture de cette copie.
 * fix-ok: « relaie les messages intermédiaires » rouge mesuré (2 entrées au lieu d'1) : le tour lisait le vrai ~/.codex/hooks.json, sans garde npm, et son avertissement s'ajoutait au fil.
 */
beforeEach(() => {
  process.env.CODEX_HOME = compteCodexDeTest()
})

afterEach(() => {
  flux.lignes = []
  flux.lancements = []
  if (precedentBin === undefined) delete process.env.CODEX_BIN
  else process.env.CODEX_BIN = precedentBin
  if (precedentHome === undefined) delete process.env.CODEX_HOME
  else process.env.CODEX_HOME = precedentHome
})

async function tour(
  opts: SendOptions,
  messages: Message[] = [{ role: 'user', content: 'ping' }]
): Promise<{
  resultat: SendResult
  reflexion: string[]
  paragraphesComplets: string[]
  actions: string[]
  textes: string[]
  fetchFn: unknown
}> {
  process.env.CODEX_BIN = 'codex-test'
  flux.lignes = flux.lignes.length > 0 ? flux.lignes : finDeTour
  const fetchFn = vi.fn()
  const adapter = new CodexAdapter({
    fetchFn: fetchFn as unknown as typeof fetch,
    loadTokensFn: () => null
  })
  const stream = adapter.send(messages, opts)
  const reflexion: string[] = []
  const paragraphesComplets: string[] = []
  const actions: string[] = []
  const textes: string[] = []
  for (;;) {
    const pas = await stream.next()
    if (pas.done)
      return { resultat: pas.value, reflexion, paragraphesComplets, actions, textes, fetchFn }
    if (pas.value.paragrapheComplet && pas.value.reasoning)
      paragraphesComplets.push(pas.value.reasoning)
    if (pas.value.reasoning) reflexion.push(pas.value.reasoning)
    if (pas.value.status) actions.push(statutComplet(pas.value.status, pas.value.statusTarget))
    if (pas.value.delta) textes.push(pas.value.delta)
  }
}

describe('un tour de chat sans jeton Autowin', () => {
  it('part par le CLI, dans le dossier du fil, sans aucun appel HTTP', async () => {
    const { resultat, fetchFn } = await tour({
      conversationId: 'conv-9',
      workspaceCwd: 'D:\\projet'
    })

    expect(fetchFn).not.toHaveBeenCalled()
    expect(resultat.text).toBe('pong')
    expect(flux.lancements[0]?.cwd).toBe('D:\\projet')
    expect(flux.lancements[0]?.args).toContain('danger-full-access')
    expect(flux.lancements[0]?.env.AUTOWIN_CONVERSATION_ID).toBe('conv-9')
  })

  it('ne rend pas la session du CLI : `--ephemeral` l’a déjà oubliée', async () => {
    // Sinon le pilote croirait l'historique côté CLI, et le tour suivant partirait sans lui.
    const { resultat } = await tour({ conversationId: 'conv-9' })
    expect(resultat.sessionId).toBeUndefined()
  })

  it('relaie les messages intermédiaires, et rend le dernier une seule fois', async () => {
    flux.lignes = [
      { type: 'item.completed', item: { type: 'agent_message', text: 'je lis le fichier' } },
      { type: 'item.completed', item: { type: 'agent_message', text: 'fini' } }
    ]
    const { reflexion, textes } = await tour({ conversationId: 'conv-9' })
    expect(reflexion).toEqual(['je lis le fichier'])
    expect(textes).toEqual(['fini'])
  })

  it('demande le résumé du chat même avec la configuration du poste ignorée', async () => {
    await tour({ conversationId: 'conv-9', reasoningEffort: 'xhigh' })
    const { args } = flux.lancements[0]!
    const i = args.indexOf('model_reasoning_summary="detailed"')
    expect(i).toBeGreaterThan(0)
    expect(args[i - 1]).toBe('-c')
    expect(args).toContain('model_reasoning_effort="xhigh"')
  })

  it('ne force pas de résumé sans fil, sans réflexion ou pendant une exécution séparée', async () => {
    await tour({})
    await tour({ conversationId: 'conv-9', reasoningEffort: 'none' })
    await tour({
      conversationId: 'conv-9',
      execution: { cwd: process.cwd(), sandbox: 'read-only' }
    })
    for (const { args } of flux.lancements)
      expect(args.join(' ')).not.toContain('model_reasoning_summary')
  })

  it('sépare les paragraphes dans leur ordre d’arrivée, les actions et la réponse', async () => {
    flux.lignes = [
      {
        type: 'item.completed',
        item: { type: 'agent_message', phase: 'commentary', text: 'Je vérifie.' }
      },
      { type: 'item.completed', item: { type: 'reasoning', text: 'Deux cas possibles.' } },
      {
        type: 'item.completed',
        item: { type: 'command_execution', command: 'npm test', exit_code: 0 }
      },
      { type: 'item.completed', item: { type: 'reasoning', text: 'Le second est exclu.' } },
      {
        type: 'item.completed',
        item: { type: 'agent_message', phase: 'final_answer', text: 'Résultat' }
      }
    ]
    const { reflexion, paragraphesComplets, actions, textes, resultat } = await tour({
      conversationId: 'conv-9'
    })
    expect(paragraphesComplets).toEqual(reflexion)
    expect(reflexion.join('')).toBe('Je vérifie.\n\nDeux cas possibles.\n\nLe second est exclu.')
    expect(actions).toEqual([expect.stringContaining('npm test')])
    expect(resultat.thinking).toBe('Deux cas possibles.\nLe second est exclu.')
    expect(textes).toEqual(['Résultat'])
  })

  it('rend les titres du résumé en texte et garde l’échec dans Actions', async () => {
    flux.lignes = [
      { type: 'item.completed', item: { type: 'reasoning', text: '**Vérification**\n2 ** 3 = 8' } },
      {
        type: 'item.completed',
        item: { type: 'command_execution', command: 'npm test', exit_code: 1 }
      },
      ...finDeTour
    ]
    const { reflexion, actions } = await tour({ conversationId: 'conv-9' })
    expect(actions).toEqual(['Terminal échoué - npm test'])
    expect(reflexion).toEqual(['Vérification\n2 ** 3 = 8'])
  })

  it('annonce chaque commande dès son départ et suit les fins en ordre inverse', async () => {
    const commande = (id: string, texte: string) => ({
      id,
      type: 'command_execution',
      command: `"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "${texte}"`
    })
    const lente = commande('item_42', 'npm test')
    const rapide = commande('item_43', 'git status')
    flux.lignes = [
      { type: 'item.started', item: lente },
      { type: 'item.started', item: rapide },
      {
        type: 'item.completed',
        item: { ...rapide, exit_code: 1, aggregated_output: 'Erreur git' }
      },
      { type: 'item.completed', item: { ...lente, exit_code: 0 } },
      ...finDeTour
    ]
    const { actions, reflexion, resultat } = await tour({ conversationId: 'conv-9' })
    expect(actions).toEqual([
      'PowerShell · npm test',
      'PowerShell_2 · git status',
      expect.stringMatching(/^PowerShell_2 échoué - \d+ s$/),
      'PowerShell_2 erreur - Erreur git',
      expect.stringMatching(/^PowerShell terminé - \d+ s$/)
    ])
    expect(reflexion).toEqual([])
    expect(resultat.executionEvidence?.filter((e) => e.type === 'command_execution')).toHaveLength(
      2
    )
  })

  it('affiche une commande encore ouverte sans attendre de résultat ni de résumé', async () => {
    flux.lignes = [
      { type: 'item.started', item: { id: 'a', type: 'command_execution', command: 'npm test' } },
      ...finDeTour
    ]
    const { actions, reflexion } = await tour({ conversationId: 'conv-9', reasoningEffort: 'none' })
    expect(actions).toEqual(['Terminal · npm test'])
    expect(reflexion).toEqual([])
  })

  it('montre le fichier modifié, la recherche et le nom complet des outils directs', async () => {
    const modif = {
      type: 'file_change',
      id: 'a',
      changes: [{ path: 'src/test.ts', kind: 'update' }]
    }
    const web = { type: 'web_search', id: 'b', query: '' }
    const outil = { type: 'mcp_tool_call', id: 'c', server: 'autowin', tool: 'verify' }
    flux.lignes = [
      { type: 'item.started', item: modif },
      { type: 'item.completed', item: { ...modif, status: 'completed' } },
      { type: 'item.started', item: web },
      { type: 'item.completed', item: { ...web, query: 'docs' } },
      { type: 'item.started', item: outil },
      { type: 'item.completed', item: { ...outil, status: 'completed' } },
      ...finDeTour
    ]
    const { actions } = await tour({ conversationId: 'conv-9' })
    expect(actions).toEqual([
      'apply_patch · src/test.ts',
      expect.stringMatching(/^apply_patch terminé - \d+ s$/),
      'WebSearch · docs',
      expect.stringMatching(/^WebSearch terminé - \d+ s$/),
      'mcp__autowin__verify',
      expect.stringMatching(/^mcp__autowin__verify terminé - \d+ s$/)
    ])
  })

  it('garde la commande longue et masque les valeurs sensibles jusque dans son erreur', async () => {
    const debut = 'node exemple.js ' + 'argument '.repeat(18)
    const appel = { id: 'a', type: 'command_execution', command: debut + '--token=exemple' }
    flux.lignes = [
      { type: 'item.started', item: appel },
      {
        type: 'item.completed',
        item: { ...appel, exit_code: 1, aggregated_output: 'refus\nBearer exemple' }
      },
      ...finDeTour
    ]
    const { actions } = await tour({ conversationId: 'conv-9' })
    expect(actions[0]).toBe('Terminal · ' + debut + '--token=[REDACTED]')
    expect(actions[2]).toBe('Terminal erreur - refus · Bearer [REDACTED]')
  })

  it('joint les images par `--image`, sans avaler le `-` final, et liste les autres pièces', async () => {
    const { resultat } = await tour({ conversationId: 'conv-9' }, [
      {
        role: 'user',
        content: 'regarde',
        attachments: [
          { kind: 'image', name: 'capture.png', mimeType: 'image/png', size: 2, content: 'aGk=' },
          { kind: 'text', name: 'notes.txt', mimeType: 'text/plain', size: 7, content: 'bonjour' }
        ]
      }
    ])

    expect(resultat.text).toBe('pong')
    const { args, stdin } = flux.lancements[0]!
    const image = args.indexOf('--image')
    expect(args[image + 1]).toMatch(/capture\.png$/)
    expect(args.filter((a) => a === '--image')).toHaveLength(1)
    expect(args.at(-1)).toBe('-')
    expect(stdin).toContain('notes.txt')
    expect(stdin).not.toContain('Utilise Read')
  })
})

describe('compte ChatGPT imposé à l’appel', () => {
  afterEach(() => configureComptesCodex({ actif: () => undefined, nom: () => undefined }))

  it('part dans le dossier de CE compte, par le CLI même quand Autowin a son propre jeton', async () => {
    const impose = compteCodexDeTest()
    configureComptesCodex({
      actif: () => ({ id: 'default', env: {} }),
      nom: () => undefined,
      env: (id) => (id === 'compte-2' ? { CODEX_HOME: impose } : undefined)
    })
    process.env.CODEX_BIN = 'codex-test'
    flux.lignes = finDeTour
    const fetchFn = vi.fn()
    const adapter = new CodexAdapter({
      fetchFn: fetchFn as unknown as typeof fetch,
      loadTokensFn: () => ({ accessToken: 'jeton', refreshToken: 'r', obtainedAt: Date.now() })
    })
    const envoyer = async (compteImpose: string): Promise<void> => {
      const stream = adapter.send([{ role: 'user', content: 'ping' }], {
        conversationId: 'conv-9',
        compteImpose
      })
      while (!(await stream.next()).done);
    }
    await envoyer('compte-2')
    expect(flux.lancements.map(({ env }) => env.CODEX_HOME)).toEqual([impose])
    expect(fetchFn).not.toHaveBeenCalled()

    await expect(envoyer('retiré')).rejects.toThrow('Compte ChatGPT imposé introuvable : retiré')
    expect(flux.lancements).toHaveLength(1)
  })
})

describe('le contrat d’un appel sans run', () => {
  it('un tour de chat a les droits d’une phase qui modifie du code', () => {
    // Sous Windows, `workspace-write` refuse toute commande (mesuré le 2026-10-31).
    expect(contratHorsRun({ conversationId: 'conv-1' }).sandbox).toBe('danger-full-access')
  })

  it('un appel sans fil (bouton « Tester ») reste en lecture seule', () => {
    expect(contratHorsRun({}).sandbox).toBe('read-only')
  })

  it('un tour de surveillance reste en lecture seule, même sur un fil', () => {
    expect(
      contratHorsRun({ conversationId: 'conv-1', toolProfile: 'watchdog-read-only' }).sandbox
    ).toBe('read-only')
  })
})

describe('l’isolation de `codex exec`', () => {
  const spec = (): ReturnType<typeof codexExecSpec> => {
    process.env.CODEX_BIN = 'codex-test'
    return codexExecSpec('C:\\repo', 'gpt-6-luna', 'read-only')
  }

  it('ignore la configuration du poste : ni plugins, ni pilotage de l’écran', () => {
    // Mesuré le 2026-10-31 : sans cette option, `gpt-6-luna` a ouvert le Computer Use du poste.
    expect(spec().args).toContain('--ignore-user-config')
  })

  it('garde le bac à sable Windows que cette configuration portait', () => {
    // Sans lui, même une lecture est refusée.
    expect(spec().args).toContain('windows.sandbox="unelevated"')
  })

  it('accepte un dossier hors git', () => {
    expect(spec().args).toContain('--skip-git-repo-check')
  })
})

describe('les outils Autowin sur le canal du CLI', () => {
  const outils = {
    mcpConfig: JSON.stringify({
      mcpServers: {
        autowin: {
          type: 'http',
          url: 'http://127.0.0.1:4321/mcp',
          headers: { 'X-Autowin-Token': 'jeton-tres-secret' }
        }
      }
    }),
    allowedTools: ['mcp__autowin__get_state']
  }

  it('déclare le serveur et autorise ses outils sans accord interactif', () => {
    const { config } = optionsMcpCodex(outils, [])
    expect(config).toContain('mcp_servers.autowin.url="http://127.0.0.1:4321/mcp"')
    expect(config).toContain('mcp_servers.autowin.default_tools_approval_mode="approve"')
  })

  it('le jeton ne passe JAMAIS sur la ligne de commande', () => {
    const { config, env } = optionsMcpCodex(outils, [])
    expect(config.join(' ')).not.toContain('jeton-tres-secret')
    expect(config).toContain(
      'mcp_servers.autowin.env_http_headers={"X-Autowin-Token"="AUTOWIN_MCP_AUTOWIN_0"}'
    )
    expect(env).toEqual({ AUTOWIN_MCP_AUTOWIN_0: 'jeton-tres-secret' })
  })

  const blender = {
    id: 'blender',
    nom: 'Blender',
    commande: 'uvx',
    args: ['blender-mcp', 'C:\\a b'],
    env: { BLENDER_CLE: 'cle-tres-secrete' },
    actif: true
  }

  it('ajoute les serveurs actifs des réglages, sans leur secret sur la ligne de commande', () => {
    const eteint = { ...blender, id: 'images', actif: false }
    const { config, env, ecartes } = optionsMcpCodex(outils, [blender, eteint], {})
    expect(config).toContain('mcp_servers.autowin.url="http://127.0.0.1:4321/mcp"')
    expect(config).toContain('mcp_servers.blender.command="uvx"')
    expect(config).toContain('mcp_servers.blender.args=["blender-mcp","C:\\\\a b"]')
    expect(config).toContain('mcp_servers.blender.env_vars=["BLENDER_CLE"]')
    expect(config).toContain('mcp_servers.blender.default_tools_approval_mode="approve"')
    // Sans ce délai, Codex 0.177.4 n'attend qu'une seconde : un serveur lent est absent du tour.
    expect(config).toContain('mcp_optional_startup_grace_ms=30000')
    expect(config.join(' ')).not.toMatch(/cle-tres-secrete|mcp_servers\.images/)
    expect(env.BLENDER_CLE).toBe('cle-tres-secrete')
    expect(ecartes).toEqual([])
  })

  it('une étape de lot ne reçoit que le serveur d’Autowin', () => {
    const { config } = optionsMcpCodex({ ...outils, sansServeursUtilisateur: true }, [blender], {})
    expect(config.join(' ')).not.toMatch(/blender|startup_grace/)
  })

  it.each([
    ['la connexion de ChatGPT', { OPENAI_API_KEY: 'x' }, {}, 'OPENAI_API_KEY'],
    ['une variable du poste', { PATH: 'C:\\outil' }, { PATH: 'C:\\Windows' }, 'PATH']
  ])('écarte en le disant un serveur qui changerait %s', (_cas, env, poste, nom) => {
    const rendu = optionsMcpCodex(outils, [{ ...blender, env }], poste)
    expect(rendu.config.join(' ')).not.toContain('blender')
    expect(rendu.env).toEqual({ AUTOWIN_MCP_AUTOWIN_0: 'jeton-tres-secret' })
    expect(rendu.ecartes).toHaveLength(1)
    expect(rendu.ecartes[0]).toContain('Blender')
    expect(rendu.ecartes[0]).toContain(nom)
  })

  it('un tour outillé pose la configuration et le jeton sur le processus', async () => {
    await tour({ conversationId: 'conv-9', skillNodeTools: outils })
    const { args, env } = flux.lancements[0]!
    expect(args).toContain('mcp_servers.autowin.url="http://127.0.0.1:4321/mcp"')
    expect(args.join(' ')).not.toContain('jeton-tres-secret')
    expect(env.AUTOWIN_MCP_AUTOWIN_0).toBe('jeton-tres-secret')
  })
})

describe('un CLI dans un dossier trop long pour Windows', () => {
  const vider = (): void => {
    delete process.env.CODEX_BIN
  }

  it('refuse le poste en donnant la commande, plutôt qu’un agent sans outils', () => {
    // Mesuré le 2026-10-31 : le compagnon à 264 caractères rend ENOENT, le même à 67 démarre.
    vider()
    const long = `D:\\${'x'.repeat(200)}`
    let erreur: unknown
    try {
      codexLauncher(long, () => true, 'win32', 'x64')
    } catch (e) {
      erreur = e
    }
    expect(erreur).toBeInstanceOf(CodexCliIntrouvable)
    expect(String(erreur)).toContain('npm i -g --prefix')
  })

  it('accepte un dossier court', () => {
    vider()
    expect(codexLauncher('D:\\npm-court', () => true, 'win32', 'x64').executable).toMatch(
      /codex\.exe$/
    )
  })
})

describe('« Se reconnecter » authentifie le Codex que les tours lancent', () => {
  it('binaire natif résolu → lui ; lancement par node → le raccourci npm ; introuvable → installer', () => {
    expect(
      binaireCodexPourConnexion(() => ({ executable: 'C:\\n\\codex.exe', prefixArgs: [] }))
    ).toBe('C:\\n\\codex.exe')
    const entree = join('C:\\npm', 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
    const parNode = () => ({ executable: 'node', prefixArgs: [entree] })
    expect(binaireCodexPourConnexion(parNode, (p) => p === join('C:\\npm', 'codex.cmd'))).toBe(
      join('C:\\npm', 'codex.cmd')
    )
    expect(binaireCodexPourConnexion(parNode, () => false)).toBeUndefined()
    // Absent, ou compagnon au chemin trop long : `undefined`, et le bouton installe sous %APPDATA%\npm.
    expect(
      binaireCodexPourConnexion(() => {
        throw new CodexCliIntrouvable('Codex CLI introuvable')
      })
    ).toBeUndefined()
  })
})

describe('un APPDATA redirigé (instance cachée) ne cache pas le CLI du profil', () => {
  // Longueurs MESURÉES sur un poste réel : le CLI du PATH (Node de winget) a un compagnon à 264 caractères,
  // celui installé sous le profil en fait 157. L'instance cachée ne redirige que APPDATA.
  // Nom de session neutre, de la même longueur (14 caractères) que celui du poste mesuré : le calcul en dépend.
  const profil = 'C:\\Users\\utilisateur.un'
  const prefixeWinget = join(
    profil,
    'AppData',
    'Local',
    'Microsoft',
    'WinGet',
    'Packages',
    'OpenJS.NodeJS.LTS_Microsoft.Winget.Source_8wekyb3d8bbwe',
    'node-v24.19.0-win-x64'
  )
  const prefixeProfil = join(profil, 'AppData', 'Roaming', 'npm')
  const entree = (prefixe: string): string =>
    join(prefixe, 'node_modules', '@openai', 'codex', 'bin', 'codex.js')
  const natif = (prefixe: string): string =>
    join(
      prefixe,
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'bin',
      'codex.exe'
    )

  it('prend le CLI du profil avant celui du PATH, dont le compagnon est trop long', () => {
    const presents = new Set([
      entree(prefixeWinget),
      natif(prefixeWinget),
      entree(prefixeProfil),
      natif(prefixeProfil)
    ])
    // L'environnement est passé en paramètre : process.env, partagé par le worker, n'est jamais réécrit ici.
    const lanceur = codexLauncher(
      join(profil, 'AppData', 'Local', 'autowin-hdesk', 'instance', 'appdata'),
      (chemin) => presents.has(chemin),
      'win32',
      'x64',
      { PATH: prefixeWinget, USERPROFILE: profil }
    )
    expect(lanceur.executable).toBe(natif(prefixeProfil))
  })
})
