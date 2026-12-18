import { ChildProcess } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { lancerSondeCodex } from './codex-sonde-hors-fil'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  listCodexAppServerModels,
  readCodexAccount,
  readCodexRateLimits,
  type CodexAppServerModel
} from './codex-model-source'

function fakeAppServer(
  pages: Record<string, { data: CodexAppServerModel[]; nextCursor?: string }>,
  reponses: Record<string, unknown> = {},
  annoncesAvantReponse: Record<string, readonly unknown[]> = {}
) {
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const stdin = new PassThrough()
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin,
    // Sans numéro : l'arrêt vise ce double, jamais un processus du poste.
    kill: vi.fn(() => true)
  })
  const requests: Array<Record<string, unknown>> = []
  let input = ''
  stdin.on('data', (chunk: Buffer) => {
    input += chunk.toString('utf8')
    const lines = input.split(/\r?\n/)
    input = lines.pop() ?? ''
    for (const line of lines) {
      if (!line) continue
      const request = JSON.parse(line) as {
        id?: number
        method: string
        params?: { cursor?: string }
      }
      requests.push(request)
      for (const params of annoncesAvantReponse[request.method] ?? []) {
        stdout.write(JSON.stringify({ method: 'account/updated', params }) + '\n')
      }
      if (request.method in reponses) {
        stdout.write(JSON.stringify({ id: request.id, result: reponses[request.method] }) + '\n')
      }
      if (request.method === 'initialize') {
        stdout.write(`${JSON.stringify({ id: request.id, result: { userAgent: 'fixture' } })}\n`)
      }
      if (request.method === 'model/list') {
        const page = pages[request.params?.cursor ?? 'first']
        if (page) stdout.write(`${JSON.stringify({ id: request.id, result: page })}\n`)
      }
    }
  })
  // Les tests du protocole ne dépendent ni d'APPDATA ni d'un vrai binaire sur le poste.
  const options = { codexBin: 'codex-factice', spawnFn: () => child as never, timeoutMs: 1_000 }
  return { child, requests, options }
}

describe('Codex app-server model source', () => {
  it('transporte plusieurs échanges, le diagnostic et la fin du processus dans l’ordre', async () => {
    const sonde = lancerSondeCodex(
      process.execPath,
      ['-e', "process.stderr.write('prêt'); process.stdin.pipe(process.stdout)"],
      { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    )
    const fin = once(sonde, 'close')
    let reponse = ''
    let diagnostic = ''
    sonde.stdout.setEncoding('utf8').on('data', (texte) => {
      reponse += texte
    })
    sonde.stderr.setEncoding('utf8').on('data', (texte) => {
      diagnostic += texte
    })
    sonde.stdin.write('été\n')
    sonde.stdin.end('suite\n')
    expect(await fin).toEqual([0])
    expect(reponse).toBe('été\nsuite\n')
    expect(diagnostic).toContain('prêt')
    expect(sonde.exitCode).toBe(0)
  })

  it('ferme aussi la sonde qui reçoit son arrêt avant la fin du lancement', async () => {
    const sonde = lancerSondeCodex(process.execPath, ['-e', 'process.stdin.resume()'], {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1'
    })
    const fin = once(sonde, 'close')
    expect(sonde.kill()).toBe(true)
    await fin
    expect(sonde.kill()).toBe(false)
  })

  it('ne lance pas la sonde de quota sur le fil de la fenêtre et remonte une erreur de lancement', async () => {
    const creations = vi.spyOn(
      ChildProcess.prototype as unknown as { spawn: () => unknown },
      'spawn'
    )
    try {
      await expect(
        readCodexRateLimits({
          codexBin: join(tmpdir(), 'autowin-absent', 'codex-introuvable'),
          env: {}
        })
      ).rejects.toThrow(/ENOENT/)
      expect(creations).not.toHaveBeenCalled()
    } finally {
      creations.mockRestore()
    }
  })

  it('lit le compte connecté (email, forfait) dans le dossier du compte visé', async () => {
    const compte = { type: 'chatgpt', email: 'perso@example.com', planType: 'plus' }
    const fixture = fakeAppServer({}, { 'account/read': { account: compte } })
    let envVu: NodeJS.ProcessEnv | undefined
    const spawnFn = (...appel: [string, string[], { env?: NodeJS.ProcessEnv }]): never => {
      envVu = appel[2].env
      return fixture.options.spawnFn()
    }
    const env = { PATH: 'p', CODEX_HOME: 'C:/comptes/compte-2' }
    await expect(readCodexAccount({ ...fixture.options, spawnFn, env })).resolves.toEqual(compte)
    expect(fixture.requests.at(-1)).toMatchObject({
      method: 'account/read',
      params: { refreshToken: false }
    })
    // Le CLI tourne dans le dossier du compte visé, sinon il lirait la session d'un autre.
    expect(envVu).toEqual(env)
  })

  it('sans session, account/read rend null', async () => {
    const fixture = fakeAppServer({}, { 'account/read': { account: null } })
    await expect(readCodexAccount(fixture.options)).resolves.toBeNull()
  })

  it('une réponse sans champ account ne confirme pas une déconnexion', async () => {
    const fixture = fakeAppServer({}, { 'account/read': {} })
    await expect(readCodexAccount(fixture.options)).rejects.toThrow(
      'Réponse de compte Codex invalide'
    )
  })

  it('lit le quota du compte sans lancer de tour ni interroger le catalogue', async () => {
    const limits = { rateLimits: { primary: { usedPercent: 0, windowDurationMins: 10080 } } }
    const fixture = fakeAppServer({}, { 'account/rateLimits/read': limits })
    const result = await readCodexRateLimits(fixture.options)
    expect(result).toEqual(limits)
    expect(fixture.requests.map((request) => request.method)).toEqual([
      'initialize',
      'initialized',
      'account/rateLimits/read'
    ])
    expect(fixture.child.kill).toHaveBeenCalled()
  })

  const astra = {
    id: 'gpt-6.3-astra',
    model: 'gpt-6.3-astra',
    displayName: 'Astra',
    hidden: false,
    isDefault: true,
    additionalSpeedTiers: ['fast'],
    serviceTiers: [{ id: 'priority', name: 'Fast' }],
    defaultReasoningEffort: 'xhigh',
    supportedReasoningEfforts: [{ reasoningEffort: 'xhigh' }]
  }
  const compte = { authMode: 'chatgpt', planType: 'pro' }
  const initialisation = { ...compte, reason: 'workspaceRoutingReady' }
  const changement = { ...compte, reason: null }

  async function verifierReleve(
    fixture: ReturnType<typeof fakeAppServer>,
    autorise: boolean,
    avecLimites = true
  ): Promise<void> {
    const onCompteVerifie = vi.fn()
    const liste = await listCodexAppServerModels({ ...fixture.options, onCompteVerifie })
    expect(liste).toEqual([astra])
    expect(onCompteVerifie).toHaveBeenCalledTimes(autorise ? 1 : 0)
    expect(fixture.requests[3]).toMatchObject({
      method: 'account/read',
      params: { refreshToken: false }
    })
    expect(fixture.requests.map((req) => req.method)).toEqual([
      'initialize',
      'initialized',
      'model/list',
      'account/read',
      ...(avecLimites ? ['account/rateLimits/read'] : [])
    ])
  }

  it.each([
    ['annonce initiale du même compte', [initialisation], [], true],
    ['changement au même forfait pendant account/read', [changement], [], false],
    ['changement au même forfait après l’annonce', [initialisation], [changement], false],
    ['changement avant l’annonce', [changement, initialisation], [], false],
    ['seconde annonce pendant la lecture des limites', [initialisation], [initialisation], false],
    ['raison absente', [compte], [], false],
    ['raison inconnue', [{ ...compte, reason: 'unknown' }], [], false],
    ['autre forfait annoncé', [{ ...initialisation, planType: 'plus' }], [], false],
    ['autre connexion annoncée', [{ ...initialisation, authMode: 'apikey' }], [], false],
    ['déconnexion', [initialisation], [{ authMode: null, planType: null }], false]
  ] as const)('Astra et account/updated — %s', async (_, avantCompte, avantLimites, autorise) => {
    const fixture = fakeAppServer(
      { first: { data: [astra] } },
      {
        'account/read': { account: { type: 'chatgpt', planType: 'pro' } },
        'account/rateLimits/read': { rateLimits: { planType: 'pro' }, ordinaryUsageAllowed: true }
      },
      { 'account/read': avantCompte, 'account/rateLimits/read': avantLimites }
    )
    await verifierReleve(fixture, autorise)
  })

  it.each([
    ['session vérifiée', 'pro', { planType: 'pro' }, '', true, true],
    ['usage refusé', 'pro', { planType: 'pro' }, '', false, false],
    ['usage inconnu', 'pro', { planType: 'pro' }, '', null, false],
    ['ancien CLI sans accord', 'pro', { planType: 'pro' }, '', undefined, false],
    ['compte absent', undefined, { planType: 'pro' }, '', true, false],
    [
      'session expirée et catalogue embarqué',
      'pro',
      { planType: 'pro' },
      '401 token_expired',
      true,
      false
    ],
    ['limites inconnues', 'pro', null, '', true, false],
    ['forfait différent', 'pro', { planType: 'plus' }, '', true, false],
    [
      'limite atteinte malgré la permission ordinaire',
      'pro',
      { planType: 'pro', rateLimitReachedType: 'rate_limit_reached' },
      '',
      true,
      false
    ],
    ['dépenses bloquées', 'pro', { planType: 'pro', spendControlReached: true }, '', true, false]
  ] as const)(
    'conserve Astra et distingue les droits du compte — %s',
    async (_, planType, rateLimits, erreur, ordinaryUsageAllowed, autorise) => {
      // L'annonce de démarrage ne remplace aucun des contrôles de session ni de repli.
      for (const annonces of [[], [initialisation]]) {
        const fixture = fakeAppServer(
          { first: { data: [astra] } },
          {
            'account/read': { account: planType ? { type: 'chatgpt', planType } : null },
            'account/rateLimits/read': { rateLimits, ordinaryUsageAllowed }
          },
          { 'account/read': annonces }
        )
        // Le CLI émet le diagnostic en traitant la requête, après le branchement des flux.
        if (erreur)
          fixture.child.stdin.prependOnceListener('data', () => {
            fixture.child.stderr.write('x'.repeat(4096))
            fixture.child.stderr.write('\n' + erreur)
          })
        await verifierReleve(fixture, autorise, Boolean(planType))
      }
    }
  )

  it('un quota silencieux préserve le catalogue complet mais échoue en lecture directe', async () => {
    const catalogue = fakeAppServer(
      { first: { data: [], nextCursor: 'suite' }, suite: { data: [astra] } },
      { 'account/read': { account: { type: 'chatgpt', planType: 'pro' } } }
    )
    const onCompteVerifie = vi.fn()
    await expect(
      listCodexAppServerModels({ ...catalogue.options, timeoutMs: 10, onCompteVerifie })
    ).resolves.toEqual([astra])
    expect(catalogue.requests.map((req) => req.method)).toEqual([
      'initialize',
      'initialized',
      'model/list',
      'model/list',
      'account/read',
      'account/rateLimits/read'
    ])
    expect(onCompteVerifie).not.toHaveBeenCalled()
    expect(catalogue.child.kill).toHaveBeenCalled()

    const quota = fakeAppServer({})
    await expect(readCodexRateLimits({ ...quota.options, timeoutMs: 10 })).rejects.toThrow(
      /silencieux/i
    )
    expect(quota.child.kill).toHaveBeenCalled()
  })

  it('initializes the CLI, follows pagination and includes hidden account models', async () => {
    const fixture = fakeAppServer({
      first: {
        data: [
          {
            id: 'gpt-5.6-sol',
            model: 'gpt-5.6-sol',
            displayName: 'GPT-5.6-Sol',
            hidden: false,
            isDefault: true,
            additionalSpeedTiers: ['fast'],
            serviceTiers: [{ id: 'priority', name: 'Fast', description: '…' }],
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }]
          }
        ],
        nextCursor: 'page-2'
      },
      'page-2': {
        data: [
          {
            id: 'codex-auto-review',
            model: 'codex-auto-review',
            displayName: 'Codex Auto Review',
            hidden: true,
            isDefault: false,
            defaultReasoningEffort: 'high',
            supportedReasoningEfforts: [{ reasoningEffort: 'high' }]
          }
        ]
      }
    })

    const models = await listCodexAppServerModels(fixture.options)

    expect(models.map((model) => model.model)).toEqual(['gpt-5.6-sol', 'codex-auto-review'])
    expect(models[0]).toMatchObject({
      additionalSpeedTiers: ['fast'],
      serviceTiers: [{ id: 'priority', name: 'Fast', description: '…' }]
    })
    expect(models[1].serviceTiers).toBeUndefined()
    expect(fixture.requests.map((request) => request.method)).toEqual([
      'initialize',
      'initialized',
      'model/list',
      'model/list'
    ])
    expect(fixture.requests[2]).toMatchObject({
      params: { includeHidden: true, limit: 100, cursor: null }
    })
    expect(fixture.requests[3]).toMatchObject({
      params: { includeHidden: true, limit: 100, cursor: 'page-2' }
    })
    expect(fixture.child.kill).toHaveBeenCalled()
  })

  it('fails closed and terminates a silent app-server after the deadline', async () => {
    const fixture = fakeAppServer({})

    await expect(listCodexAppServerModels({ ...fixture.options, timeoutMs: 10 })).rejects.toThrow(
      /silencieux/i
    )
    expect(fixture.child.kill).toHaveBeenCalled()
  })

  it('refuses to publish a partial catalog when the pagination safety bound is reached', async () => {
    const pages = Object.fromEntries(
      Array.from({ length: 50 }, (_, index) => {
        const cursor = index === 0 ? 'first' : `page-${index + 1}`
        return [
          cursor,
          {
            data: [],
            nextCursor: `page-${index + 2}`
          }
        ]
      })
    )
    const fixture = fakeAppServer(pages)

    await expect(listCodexAppServerModels(fixture.options)).rejects.toThrow(/pagination/i)
    expect(fixture.requests.filter((request) => request.method === 'model/list')).toHaveLength(50)
  })

  it('rejects a cyclic pagination cursor instead of looping or publishing duplicates', async () => {
    const fixture = fakeAppServer({
      first: { data: [], nextCursor: 'first' }
    })

    await expect(listCodexAppServerModels(fixture.options)).rejects.toThrow(/curseur/i)
    expect(fixture.requests.filter((request) => request.method === 'model/list')).toHaveLength(2)
  })
})

/**
 * LE WRAPPER `codex.js` OUVRE UNE CONSOLE VISIBLE — il faut viser le binaire natif.
 *
 * Mesuré le 2026-08-05 : ~14 s après le démarrage de l'app, une fenêtre Windows Terminal titrée
 * `…\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe` apparaissait à côté de l'app. La
 * filiation relevée était `codex.exe ← electron.exe (exécutant codex.js) ← electron ← electron-vite`.
 *
 * Notre `spawn` pose bien `windowsHide: true`, mais il lance le WRAPPER npm, et c'est le wrapper qui
 * relance le binaire natif — sans ce drapeau. Le masquage ne se transmet pas à un petit-enfant.
 * `providers/codex.ts` résolvait déjà le binaire natif pour cette raison exacte ; ce chemin-ci, lui,
 * passait encore par le wrapper.
 */
describe('Codex app-server — aucune console visible sous Windows', () => {
  const tripleParArch: Record<string, { paquet: string; triple: string }> = {
    x64: { paquet: '@openai/codex-win32-x64', triple: 'x86_64-pc-windows-msvc' },
    arm64: { paquet: '@openai/codex-win32-arm64', triple: 'aarch64-pc-windows-msvc' }
  }

  it('lance le binaire NATIF, pas le wrapper codex.js qui rouvre une console', async () => {
    const cible = tripleParArch[process.arch]
    if (!cible) return // architecture sans binaire natif publié : le wrapper reste le seul chemin

    // Un poste simulé : la recherche écarte par sécurité tout préfixe sous %TEMP%.
    const racine = 'D:\\poste-simule'
    const paquet = join(racine, 'npm', 'node_modules', '@openai', 'codex')
    const natif = join(
      paquet,
      'node_modules',
      ...cible.paquet.split('/'),
      'vendor',
      cible.triple,
      'bin'
    )

    const fixture = fakeAppServer({ first: { data: [] } })
    let commande = ''
    let args: string[] = []
    await listCodexAppServerModels({
      platform: 'win32',
      appData: racine,
      exists: (chemin) => chemin.startsWith(racine),
      timeoutMs: 1_000,
      spawnFn: (c, a) => {
        commande = c
        args = a
        return fixture.child as never
      }
    })

    expect(commande).toBe(join(natif, 'codex.exe'))
    expect(args).toEqual(['app-server'])
    // Le discriminant : ni Electron-comme-node, ni le wrapper, ne doivent apparaître.
    expect(commande).not.toContain('electron')
    expect(args.join(' ')).not.toContain('codex.js')
  })
})

describe('resolution du CLI Codex — le garde qui manquait de couverture', () => {
  /**
   * Ce garde n'etait couvert PAR RIEN. Il etait seulement HEURTE par accident : quatre tests de
   * protocole ne l'injectaient pas et echouaient dessus (« Codex CLI npm introuvable ») parce que la
   * suite redirige `APPDATA` vers un dossier isole. Ce n'etait pas de la couverture, c'etait du
   * bruit — et un bruit qui masquait l'absence de test reel. Verifie par sabotage : neutraliser le
   * `throw` laissait les cinq tests du fichier VERTS.
   */
  it('entrypoint npm absent → refuse au lieu de lancer n’importe quoi', async () => {
    const vide = mkdtempSync(join(tmpdir(), 'autowin-codex-vide-'))
    await expect(
      listCodexAppServerModels({
        platform: 'win32',
        appData: vide,
        exists: () => false,
        spawnFn: vi.fn(() => {
          throw new Error('le spawn ne doit JAMAIS etre atteint')
        }),
        timeoutMs: 1_000
      })
    ).rejects.toThrow(/introuvable/i)
    rmSync(vide, { recursive: true, force: true })
  })

  it('`codexBin` explicite court-circuite la resolution — c’est l’echappatoire des tests', async () => {
    const vide = mkdtempSync(join(tmpdir(), 'autowin-codex-vide2-'))
    const fixture = fakeAppServer({ first: { data: [] } })
    // Meme `appData` vide que ci-dessus : sans `codexBin` ce cas jette. Avec, il passe.
    await expect(
      listCodexAppServerModels({
        platform: 'win32',
        appData: vide,
        codexBin: 'codex-factice',
        spawnFn: vi.fn(() => fixture.child as never),
        timeoutMs: 1_000
      })
    ).resolves.toEqual([])
    rmSync(vide, { recursive: true, force: true })
  })
})
