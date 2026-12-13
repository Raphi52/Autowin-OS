import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureClaudeActiveAccountId } from '../providers/claude-accounts'
import { EXCLUSIONS_COFFRE } from '../providers/cles-du-coffre'
import { droitFast, releverDroitsFast } from '../providers/fast-mode'
import { configureAutowinAppDataBase } from '../app/app-data'

// Seule l'initialisation du CLI est permise. Le double ne reçoit aucun texte utilisateur.
const initialiser = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: (
    _bin: string,
    args: string[],
    _options: unknown,
    fin: (err: null, sortie: string) => void
  ) => ({
    stdin: {
      on: vi.fn(),
      end: (ligne: string) => {
        const demande = JSON.parse(ligne)
        const response = initialiser(args, demande)
        fin(
          null,
          JSON.stringify({
            type: 'control_response',
            response: { subtype: 'success', request_id: demande.request_id, response }
          })
        )
      }
    }
  })
}))

// Les catalogues et la version du CLI sont simulés, sans requête sur un compte.
vi.mock('../providers/codex-model-source', () => ({ listCodexAppServerModels: async () => [] }))
vi.mock('../providers/claude-cli-update', () => ({ versionInstallee: vi.fn() }))
// agy est installé ou non selon le poste : le catalogue testé n'en dépend pas.
vi.mock('../providers/agy', () => ({ modelesAgy: () => [], enregistrerTransportsAgy: () => undefined }))
vi.mock('../providers/agy-modeles', () => ({ catalogueAgy: async () => [] }))
// Même chose pour grok (CLI d'xAI).
vi.mock('../providers/grok', () => ({ modelesGrok: () => [] }))
vi.mock('../providers/grok-modeles', () => ({ catalogueGrok: async () => [] }))

import {
  DEFAULT_IMPORTED_MODELS,
  discoverImportedModels,
  fastAutorise,
  findModel,
  loadCachedImportedModels
} from './models'
import { appendClaudeSelectionArgs } from '../providers/claude'
import { versionInstallee } from '../providers/claude-cli-update'
import type { CodexAppServerModel } from '../providers/codex-model-source'
import { createDefaultTopology } from '../topologie/topology'

// Clés réelles du poste (setx MISTRAL_API_KEY…) : le catalogue les lit dans process.env et ajouterait
// les modèles des services directs. Les tests restent hermétiques.
const CLES_DU_POSTE = ['GEMINI_API_KEY', 'MISTRAL_API_KEY', 'CEREBRAS_API_KEY', 'GITHUB_MODELS_TOKEN', 'NVIDIA_API_KEY']
beforeEach(() => {
  for (const cle of CLES_DU_POSTE) vi.stubEnv(cle, '')
  for (const cle of [...EXCLUSIONS_COFFRE.claude, ...EXCLUSIONS_COFFRE.codex])
    vi.stubEnv(cle, undefined)
  vi.mocked(versionInstallee).mockReturnValue('2.1.346')
  vi.stubEnv('CLAUDE_CODE_DISABLE_FAST_MODE', '')
  vi.stubEnv('CLAUDE_CODE_SKIP_FAST_MODE_ORG_CHECK', '')
  vi.stubEnv('CLAUDE_CODE_SKIP_FAST_MODE_NETWORK_ERRORS', '')
  vi.stubEnv('CODEX_HOME', join(tmpdir(), 'codex-sans-session'))
  for (const voie of [
    'BEDROCK',
    'FOUNDRY',
    'ANTHROPIC_AWS',
    'ANTHROPIC_GOOGLE_CLOUD',
    'MANTLE',
    'VERTEX'
  ])
    vi.stubEnv(`CLAUDE_CODE_USE_${voie}`, '')
})
afterEach(() => {
  configureClaudeActiveAccountId(() => undefined)
  configureAutowinAppDataBase(undefined)
  releverDroitsFast('claude-print', undefined, [])
  releverDroitsFast('codex-exec', undefined, [])
  initialiser.mockReset()
  vi.unstubAllEnvs()
})

/**
 * Le catalogue Claude lit desormais les ids du BINAIRE du CLI installe. Sans stub, ces tests
 * dependraient de la machine qui les execute (et changeraient a chaque mise a jour du CLI). On injecte
 * donc une liste fixe : `claude-opus-5` y figure parce que c'est LE cas qui a motive le changement.
 */
const cliIds = (): string[] => ['claude-opus-5', 'claude-sonnet-4-6']
/** Un CLI introuvable rend une liste vide — cas d'un poste sans CLI installe (teste plus bas). */
const noCliIds = (): string[] => []

describe('catalogue Agents dynamique', () => {
  it('n’expose plus aucun moteur retiré : Kimi et Gemini ont quitté le catalogue statique', () => {
    // Ces deux voies étaient les SEULES entrées de cette liste. Elles sont retirées du produit.
    expect(DEFAULT_IMPORTED_MODELS).toEqual([])
  })

  it('importe Fable et tous les modèles Claude réellement exposés', async () => {
    const fetchFn = vi.fn(async () =>
      Response.json({
        data: [{ id: 'claude-fable-5' }, { id: 'claude-opus-4-8' }, { id: 'intrus-non-claude' }]
      })
    )

    // Grok (xAI) reste visible sans clé (onglet voulu) : hors du sujet de ces tests.
    const models = (
      await discoverImportedModels(fetchFn as unknown as typeof fetch, undefined, cliIds)
    ).filter((m) => m.provider !== 'api-xai')

    // Un ALIAS de famille dont la version NOMMEE est connue ne figure plus dans la liste : elle ne
    // propose que des modeles precis (demande du 2026-09-09, « enleve ceux avec ecrit (dernier) »).
    // Seul `haiku`, sans aucune version connue ici, subsiste comme filet.
    expect(models.find((model) => model.model === 'opus')).toBeUndefined()
    expect(models.find((model) => model.model === 'sonnet')).toBeUndefined()
    expect(models.find((model) => model.model === 'fable')).toBeUndefined()
    expect(models.find((model) => model.model === 'haiku')?.label).toBe('Claude Haiku · dernier')
    expect(models.every((model) => !model.label.includes('· dernier ('))).toBe(true)
    // AUCUN libelle en double dans la liste rendue : c'est l'invariant de la liste de choix.
    const labels = models.map((model) => model.label)
    expect(new Set(labels).size).toBe(labels.length)

    // Ordre du catalogue : les ALIAS du CLI — le socle portable, present sur toute machine qui a le
    // CLI —, puis les versions EXACTES qu'un service local expose (pour epingler). Plus aucune
    // entree kimi/gemini : ces moteurs sont retires du produit.
    expect(models.map((model) => model.model)).toEqual([
      'haiku',
      // Lus dans le BINAIRE du CLI installe : c'est ce qui permet d'afficher « Claude Opus 5 » par son
      // nom, sans service tiers. Le stub `cliIds` les fournit.
      'claude-opus-5',
      'claude-sonnet-4-6',
      'claude-fable-5',
      'claude-opus-4-8'
    ])
    expect(models.find((model) => model.model === 'claude-fable-5')?.reasoningEfforts).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
    expect(models.find((model) => model.model === 'claude-fable-5')?.label).toBe(
      'Claude Fable 5'
    )
    expect(models.find((model) => model.model === 'claude-opus-4-8')?.label).toBe(
      'Claude Opus 4.8'
    )
  })

  it('service local absent → les ALIAS du CLI restent : le dernier Opus est accessible partout', async () => {
    // LE cas du collegue (2026-07-30) : il ne voyait pas Opus 5. La cause n'etait pas qu'Opus 5 lui
    // etait indisponible — il l'etait parfaitement via son CLI — mais que la liste venait d'un service
    // PERSONNEL (`claude-bridge` de Hermes, dans le %LOCALAPPDATA% d'un seul poste). Sans ce projet
    // perso, l'ancien code retombait sur un seed fige a `opus-4-6`.
    // Les alias du CLI (`--model opus`) resolvent COTE SERVEUR vers le dernier modele : MESURE reelle,
    // `--model opus` a rendu `claude-opus-5`. Aucun service tiers requis.
    const fetchFn = vi.fn(async () => {
      throw new Error('service local absent')
    })

    // Grok (xAI) reste visible sans clé (onglet voulu) : hors du sujet de ces tests.
    const models = (
      await discoverImportedModels(fetchFn as unknown as typeof fetch, undefined, cliIds)
    ).filter((m) => m.provider !== 'api-xai')

    const claude = models.filter((model) => model.provider === 'claude').map((model) => model.model)
    // LE point : Opus 5 est la, NOMME, sans aucun service tiers — lu dans le binaire du CLI.
    expect(claude).toContain('claude-opus-5')
    expect(claude).toEqual(['haiku', 'fable', 'claude-opus-5', 'claude-sonnet-4-6'])
    // CONTRÔLE NÉGATIF : aucun moteur retiré ne reparaît, quelle que soit la panne de source.
    expect(models.some((model) => model.provider === 'codex')).toBe(false)
    expect(models.some((model) => model.provider === 'kimi')).toBe(false)
    expect(models.some((model) => model.provider === 'gemini')).toBe(false)
  })

  it('n’importe AUCUN modèle du compte ChatGPT : Codex est retiré du produit', async () => {
    const fetchFn = vi.fn(async () => Response.json({ data: [{ id: 'claude-fable-5' }] }))

    // Grok (xAI) reste visible sans clé (onglet voulu) : hors du sujet de ces tests.
    const models = (
      await discoverImportedModels(fetchFn as unknown as typeof fetch, undefined, cliIds)
    ).filter((m) => m.provider !== 'api-xai')

    // Codex est RETIRÉ : son listing n'est même plus sondé (la fonction n'a plus de source codex à
    // injecter — cf. le banc `models.moteurs-retires`). Il ne reste que Claude.
    expect(models.map((model) => model.model)).toEqual([
      // Seules subsistent les familles SANS version connue : l'alias y reste comme filet.
      'haiku',
      'claude-opus-5',
      'claude-sonnet-4-6',
      'claude-fable-5'
    ])
    expect(models.some((model) => model.provider === 'codex')).toBe(false)
  })

  it('propose Claude Sonnet 5.5 à partir des ids réels du CLI Claude Code 2.1.284', async () => {
    // Relevé le 2026-09-30 par `claudeCliModelIds(resolveClaudeBin())` sur le binaire installé de
    // Claude Code 2.1.284, la version dont le changelog annonce « Claude Sonnet 5.5 » comme Sonnet
    // par défaut. Aucun id n'est écrit à la main dans le catalogue : il vient du binaire.
    const idsDuCli2_1_284 = (): string[] => [
      'claude-fable-5',
      'claude-fable-5-1',
      'claude-haiku-3-5',
      'claude-haiku-3-55',
      'claude-haiku-4-5',
      'claude-haiku-4-5-20251001',
      'claude-opus-4',
      'claude-opus-4-0',
      'claude-opus-4-1',
      'claude-opus-4-1-20250805',
      'claude-opus-4-20250514',
      'claude-opus-4-5',
      'claude-opus-4-5-20251101',
      'claude-opus-4-6',
      'claude-opus-4-7',
      'claude-opus-4-8',
      'claude-opus-5',
      'claude-opus-5-5',
      'claude-sonnet-3-7',
      'claude-sonnet-4',
      'claude-sonnet-4-0',
      'claude-sonnet-4-20250514',
      'claude-sonnet-4-5',
      'claude-sonnet-4-5-20250929',
      'claude-sonnet-4-6',
      'claude-sonnet-5',
      'claude-sonnet-5-5'
    ]
    const fetchFn = vi.fn(async () => {
      throw new Error('service local absent')
    })

    const models = await discoverImportedModels(
      fetchFn as unknown as typeof fetch,
      undefined,
      idsDuCli2_1_284
    )

    const sonnet55 = models.find((model) => model.id === 'claude/claude-sonnet-5-5')
    expect(sonnet55).toMatchObject({
      provider: 'claude',
      model: 'claude-sonnet-5-5',
      label: 'Claude Sonnet 5.5',
      defaultReasoningEffort: 'high'
    })
    expect(sonnet55?.reasoningEfforts).toEqual(['low', 'medium', 'high', 'xhigh', 'max'])
    // Une version nommée de la famille est connue : l'alias « sonnet » ne double plus l'entrée.
    expect(models.find((model) => model.model === 'sonnet')).toBeUndefined()
    // GPT-6.1 Sol (Codex 0.159.1) n'y figure pas : Codex est retiré (routed-providers.ts).
    expect(models.some((model) => model.provider === 'codex')).toBe(false)
    // Un id daté SANS mineure s'affiche avec sa date entre parenthèses, comme les autres snapshots.
    const libelle = (id: string): string | undefined => models.find((m) => m.model === id)?.label
    expect(libelle('claude-opus-4-20250514')).toBe('Claude Opus 4 (20250514)')
    expect(libelle('claude-sonnet-4-20250514')).toBe('Claude Sonnet 4 (20250514)')
    expect(libelle('claude-haiku-4-5-20251001')).toBe('Claude Haiku 4.5 (20251001)')
  })
})

describe('cache disque du dernier catalogue vu', () => {
  const tempDirs: string[] = []
  const makeCachePath = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'autowin-models-'))
    tempDirs.push(dir)
    return join(dir, 'model-catalog.json')
  }
  afterEach(() => {
    for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const liveClaudeFetch = vi.fn(async () =>
    Response.json({ data: [{ id: 'claude-fable-5' }, { id: 'claude-opus-4-8' }] })
  )
  const deadFetch = vi.fn(async () => {
    throw new Error('API KO')
  })

  const entree = (
    model: string,
    champs: Partial<CodexAppServerModel> = {}
  ): CodexAppServerModel => ({
    id: model,
    model,
    displayName: model,
    hidden: false,
    isDefault: false,
    defaultReasoningEffort: 'xhigh',
    supportedReasoningEfforts: [{ reasoningEffort: 'xhigh' }],
    ...champs
  })
  const serviceTiers = [{ id: 'priority', name: 'Fast', description: '…' }]
  const additionalSpeedTiers = ['fast']
  const astra = entree('gpt-6.3-astra', { additionalSpeedTiers, serviceTiers, isDefault: true })

  it('model/list sans preuve du compte et le cache conservent la compatibilité, jamais le droit Fast', async () => {
    const chemin = makeCachePath()
    const donnees = [
      astra,
      entree('nouveau-a', { additionalSpeedTiers }),
      entree('nouveau-b', { serviceTiers }),
      entree('sans-vitesse'),
      entree('palier-retire', { additionalSpeedTiers, serviceTiers: [] }),
      entree('autre', {
        additionalSpeedTiers: ['ultrafast'],
        serviceTiers: [{ id: 'flex', name: 'Fast' }]
      }),
      entree('masque', { additionalSpeedTiers, hidden: true }),
      entree('malforme', {
        additionalSpeedTiers: 'fast',
        serviceTiers: [null]
      } as unknown as CodexAppServerModel)
    ]
    const decouvrir = (liste: CodexAppServerModel[]) =>
      discoverImportedModels(deadFetch, chemin, noCliIds, async () => liste)
    const direct = await decouvrir(donnees)
    for (const catalogue of [direct, loadCachedImportedModels(chemin), await decouvrir([])]) {
      const codex = catalogue.filter((m) => m.provider === 'codex')
      expect(codex.map((m) => m.model)).toEqual(
        donnees.filter((m) => !m.hidden).map((m) => m.model)
      )
      expect(codex.some((m) => m.supportsFast)).toBe(false)
      expect(codex.filter((m) => m.fastCompatible).map((m) => m.model)).toEqual([
        'gpt-6.3-astra',
        'nouveau-a',
        'nouveau-b'
      ])
      expect(codex[0]).toMatchObject({
        reasoningEfforts: ['xhigh'],
        defaultReasoningEffort: 'xhigh'
      })
    }
    // Un nouveau relevé du même modèle prime sur l'ancien, même s'il retire Fast.
    await decouvrir([entree('gpt-6.3-astra')])
    expect(loadCachedImportedModels(chemin)[0].fastCompatible).toBe(false)
  })

  it('un profil remplacé pendant le relevé ne reçoit aucun droit, même avec le même catalogue', async () => {
    const chemin = makeCachePath()
    const maison = join(chemin, '..')
    configureAutowinAppDataBase(maison)
    vi.stubEnv('CODEX_HOME', maison)
    const profil = join(maison, 'auth.json')
    writeFileSync(profil, '{}')
    const lire = (remplacer: boolean) =>
      discoverImportedModels(deadFetch, chemin, noCliIds, async (options) => {
        if (remplacer) writeFileSync(profil, '{ "autre": true }')
        options?.onCompteVerifie?.()
        return [astra, entree('sans-vitesse')]
      })
    const initial = await lire(false)
    expect(initial.find((m) => m.model === astra.model)?.supportsFast).toBe(true)
    expect(fastAutorise('codex', 'sans-vitesse')).toBe(false)
    const remplace = await lire(true)
    expect(remplace.find((m) => m.model === astra.model)).toMatchObject({
      fastCompatible: true,
      supportsFast: false
    })
    expect(fastAutorise('codex', astra.model)).toBe(false)
  })

  it('Astra perd Fast dès le changement de compte, le refus ou le repli, jusqu’au prochain accord', async () => {
    const chemin = makeCachePath()
    const maison = join(chemin, '..')
    configureAutowinAppDataBase(maison)
    vi.stubEnv('CODEX_HOME', maison)
    writeFileSync(join(maison, 'auth.json'), '{}')
    const lire = async (accord: boolean, liste = [astra]) => {
      const catalogue = await discoverImportedModels(
        deadFetch,
        chemin,
        noCliIds,
        async (options) => {
          if (accord) options?.onCompteVerifie?.()
          return liste
        }
      )
      return catalogue.find((m) => m.provider === 'codex')!
    }
    const modele = await lire(true)
    expect(modele.supportsFast).toBe(true)
    expect(JSON.parse(readFileSync(chemin, 'utf8')).codex[0]).not.toHaveProperty('supportsFast')
    expect(loadCachedImportedModels(chemin)[0].supportsFast).not.toBe(true)
    expect(fastAutorise('codex', 'sans-accord')).toBe(false)
    vi.stubEnv('CODEX_HOME', join(maison, 'inconnu'))
    expect(modele.supportsFast).toBe(false)
    vi.stubEnv('CODEX_HOME', maison)
    expect((await lire(false)).supportsFast).toBe(false)
    expect(modele.supportsFast).toBe(false)
    expect((await lire(true)).supportsFast).toBe(true)
    const { compteFastCodex } = await import('../providers/codex')
    droitFast('codex-exec', compteFastCodex('codex-exec'), astra.model)!.refuser({}, 'refus')
    expect(modele.supportsFast).toBe(false)
    expect((await lire(true)).supportsFast).toBe(true)
    const repli = await lire(false, [])
    expect(repli.fastCompatible).toBe(true)
    expect(repli.supportsFast).not.toBe(true)
    expect(modele.supportsFast).toBe(false)
    expect(repli.reasoningEfforts).toEqual(['xhigh'])
  })

  it('Claude exige l’accord initialize du modèle et du compte courant, y compris pour Fable', async () => {
    const chemin = makeCachePath()
    const opus = 'claude-opus-5-5'
    const fable = 'claude-fable-5-2'
    const service = async () => Response.json({ data: [{ id: opus }, { id: fable }] })
    const lire = () => discoverImportedModels(service, chemin, noCliIds)
    let actif: string | undefined = 'local'
    configureClaudeActiveAccountId(() => actif)
    initialiser.mockImplementation((args: string[]) =>
      args[args.indexOf('--model') + 1] === opus
        ? { fast_mode_state: 'on' }
        : { fast_mode_state: 'off', fast_mode_disabled_reason: 'sdk_opt_in_required' }
    )
    const modeles = await lire()
    expect(initialiser).toHaveBeenCalledTimes(2)
    for (const [args, demande] of initialiser.mock.calls) {
      expect(args).toEqual(
        expect.arrayContaining(['-p', '--no-session-persistence', '--strict-mcp-config'])
      )
      expect(args).not.toContain('/fast')
      expect(JSON.parse(args[args.indexOf('--settings') + 1])).toEqual({ fastMode: true })
      expect(demande).toEqual({
        type: 'control_request',
        request_id: expect.any(String),
        request: { subtype: 'initialize' }
      })
    }
    const visibles = () => modeles.filter((m) => m.supportsFast).map((m) => m.model)
    expect(visibles()).toEqual([opus])
    expect(loadCachedImportedModels(chemin).some((m) => m.supportsFast)).toBe(false)
    actif = undefined
    expect(visibles()).toEqual([])
    actif = 'autre'
    expect(visibles()).toEqual([])
    initialiser.mockReturnValue({ fast_mode_state: 'off', fast_mode_disabled_reason: 'preference' })
    await lire()
    expect(visibles()).toEqual([])
    initialiser.mockReturnValue({ fast_mode_state: 'on' })
    await lire()
    expect(visibles()).toEqual([opus, fable])
    droitFast('claude-print', actif, opus)!.refuser({}, 'model_not_allowed')
    expect(visibles()).toEqual([fable])
    initialiser.mockReturnValue({ fast_mode_state: 'off', fast_mode_disabled_reason: 'pending' })
    await lire()
    expect(visibles()).toEqual([])
    initialiser.mockReturnValue({ fast_mode_state: 'on' })
    await lire()
    expect(visibles()).toEqual([opus, fable])
    // Changer de plateforme ou de région ne transporte jamais l'autorisation précédente.
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '1')
    vi.stubEnv('VERTEX_REGION_CLAUDE_FABLE_5_2', 'global')
    expect(visibles()).toEqual([])
    await lire()
    expect(visibles()).toEqual([fable])
    vi.stubEnv('VERTEX_REGION_CLAUDE_FABLE_5_2', 'eu')
    expect(visibles()).toEqual([])
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '')
    expect(visibles()).toEqual([])
    await lire()
    expect(visibles()).toEqual([opus, fable])
    await discoverImportedModels(deadFetch, chemin, noCliIds)
    expect(visibles()).toEqual([])
  })

  it('Fast reste absent d’un ancien cache et une valeur non booléenne ne vaut pas accord', () => {
    const chemin = makeCachePath()
    const entree = (provider: string, model: string, supportsFast?: unknown) => ({
      provider,
      model,
      supportsFast,
      id: `${provider}/${model}`,
      label: model,
      reasoningEfforts: ['high'],
      defaultReasoningEffort: 'high'
    })
    writeFileSync(
      chemin,
      JSON.stringify({
        version: 1,
        discoveredAt: 1,
        codex: [
          entree('codex', 'gpt-6.3-astra'),
          entree('codex', 'autre', 'true'),
          entree('codex', 'ancien', true)
        ],
        claude: [entree('claude', 'claude-opus-5'), entree('claude', 'claude-sonnet-5', true)],
        agy: [entree('agy', 'gemini', true)]
      })
    )
    const catalogue = loadCachedImportedModels(chemin)
    expect(catalogue).toHaveLength(6)
    expect(catalogue.filter((m) => m.fastCompatible).map((m) => m.model)).toEqual(['ancien'])
    expect(catalogue.some((m) => m.supportsFast)).toBe(false)
  })

  it.each([
    [undefined, []],
    ['illisible', []],
    ['2.1.218', []],
    ['2.1.219', ['claude-opus-5']],
    ['2.1.279', ['claude-opus-5']],
    ['2.1.280', ['claude-opus-5', 'claude-opus-5-5']],
    ['2.1.320', ['claude-opus-5', 'claude-opus-5-5']],
    ['2.1.321', ['claude-opus-5', 'claude-opus-5-5', 'claude-fable-5-2']]
  ] as const)(
    'Fast sur les seuls identifiants compatibles avec Claude Code %s',
    async (version, attendus) => {
      vi.mocked(versionInstallee).mockReturnValue(version)
      const catalogue = await discoverImportedModels(deadFetch, undefined, () => [
        'claude-opus-5',
        'claude-opus-5-5',
        'claude-fable-5-2',
        'claude-fable-5-1',
        'claude-opus-4-8',
        'claude-opus-5-6',
        'claude-sonnet-5-5'
      ])
      expect(catalogue.some((m) => m.supportsFast)).toBe(false)
      expect(catalogue.filter((m) => m.fastCompatible).map((m) => m.model)).toEqual(attendus)
    }
  )

  it('Fast Claude du service local est revérifié au démarrage et au repli sur le cache', async () => {
    const chemin = makeCachePath()
    const service = async () => Response.json({ data: [{ id: 'claude-opus-5-5' }] })
    const direct = await discoverImportedModels(service, chemin, noCliIds)
    expect(direct.some((m) => m.supportsFast)).toBe(false)
    expect(direct.filter((m) => m.fastCompatible).map((m) => m.model)).toEqual(['claude-opus-5-5'])
    expect(loadCachedImportedModels(chemin)[0].supportsFast).not.toBe(true)
    expect(loadCachedImportedModels(chemin)[0].fastCompatible).toBe(true)
    vi.mocked(versionInstallee).mockReturnValue('2.1.279')
    expect(loadCachedImportedModels(chemin)[0].fastCompatible).toBe(false)
    vi.mocked(versionInstallee).mockReturnValue('2.1.346')
    vi.stubEnv('CLAUDE_CODE_DISABLE_FAST_MODE', '1')
    const repli = await discoverImportedModels(deadFetch, chemin, noCliIds)
    expect(repli.find((m) => m.model === 'claude-opus-5-5')?.supportsFast).not.toBe(true)
  })

  it('Fast sur Agent Platform requiert Fable 5.2, la bonne région et Claude Code 2.1.322', async () => {
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '1')
    const modeles = async () =>
      (
        await discoverImportedModels(deadFetch, undefined, () => [
          'claude-opus-5-5',
          'claude-fable-5-2'
        ])
      )
        .filter((m) => m.fastCompatible)
        .map((m) => m.model)
    vi.stubEnv('VERTEX_REGION_CLAUDE_FABLE_5_2', 'global')
    vi.mocked(versionInstallee).mockReturnValue('2.1.321')
    expect(await modeles()).toEqual([])
    vi.mocked(versionInstallee).mockReturnValue('2.1.322')
    expect(await modeles()).toEqual(['claude-fable-5-2'])
    vi.stubEnv('VERTEX_REGION_CLAUDE_FABLE_5_2', 'us-central1')
    expect(await modeles()).toEqual([])
    vi.stubEnv('CLAUDE_CODE_USE_VERTEX', '')
    vi.stubEnv('CLAUDE_CODE_USE_BEDROCK', '1')
    expect(await modeles()).toEqual([])
  })

  it('écrit le cache à chaque listing réussi, puis le relit quand l’API est KO', async () => {
    const cachePath = makeCachePath()

    const live = await discoverImportedModels(
      liveClaudeFetch as unknown as typeof fetch,
      cachePath,
      cliIds
    )
    expect(live.some((m) => m.model === 'claude-opus-4-8')).toBe(true)
    const written = JSON.parse(readFileSync(cachePath, 'utf8'))
    expect(written).toMatchObject({ version: 1, discoveredAt: expect.any(Number) })
    expect(written.claude.map((m: { model: string }) => m.model)).toEqual([
      'claude-fable-5',
      'claude-opus-4-8'
    ])

    // API KO → dernier catalogue vu (cache), PAS le seed figé (qui n'a pas opus-4-8).
    const offline = await discoverImportedModels(
      deadFetch as unknown as typeof fetch,
      cachePath,
      cliIds
    )
    expect(offline.some((m) => m.model === 'claude-opus-4-8')).toBe(true)
    expect(offline.some((m) => m.model === 'claude-opus-4-6')).toBe(false)
    // Le repli n'a pas ré-écrit le cache avec le seed.
    expect(JSON.parse(readFileSync(cachePath, 'utf8')).claude).toHaveLength(2)
  })

  it('un ancien cache qui nommait « Claude Opus 4.8 · CLI » ressort sans « CLI »', async () => {
    // Demande utilisateur du 2026-10-11 : « C'est con que les noms de models contiennent
    // CLI ». Le nom vient de l'id, il est RECALCULÉ à la relecture : un cache écrit avant le
    // changement ne doit pas ramener l'ancien suffixe.
    const cachePath = makeCachePath()
    writeFileSync(
      cachePath,
      JSON.stringify({
        version: 1,
        discoveredAt: Date.now(),
        claude: [
          {
            id: 'claude/claude-opus-4-8',
            provider: 'claude',
            model: 'claude-opus-4-8',
            label: 'Claude Opus 4.8 · CLI',
            reasoningEfforts: ['high'],
            defaultReasoningEffort: 'high'
          }
        ]
      }),
      'utf8'
    )

    const offline = await discoverImportedModels(deadFetch as unknown as typeof fetch, cachePath, noCliIds)
    expect(offline.find((m) => m.model === 'claude-opus-4-8')?.label).toBe('Claude Opus 4.8')
    expect(loadCachedImportedModels(cachePath).map((m) => m.label)).toEqual(['Claude Opus 4.8'])
    expect(offline.some((m) => /\bCLI\b/.test(m.label))).toBe(false)
  })

  it('profil vierge : sans cache, le catalogue de démarrage rend les alias du CLI et la topologie se crée', () => {
    const cachePath = makeCachePath() // jamais écrit : c'est l'état d'une installation neuve
    const models = loadCachedImportedModels(cachePath)
    expect(models.map((m) => m.id)).toEqual(['claude/opus', 'claude/sonnet', 'claude/haiku', 'claude/fable'])
    expect(() => createDefaultTopology(models)).not.toThrow()
    expect(createDefaultTopology(models).orchestrator.modelId).toBe('claude/opus')
  })

  it('étiquette l’alias avec la meilleure version du catalogue final, cache inclus', async () => {
    const cachePath = makeCachePath()
    const oldCliIds = (): string[] => ['claude-opus-4-8']
    const opus5Fetch = vi.fn(async () => Response.json({ data: [{ id: 'claude-opus-5' }] }))

    await discoverImportedModels(opus5Fetch as unknown as typeof fetch, cachePath, oldCliIds)
    const offline = await discoverImportedModels(
      deadFetch as unknown as typeof fetch,
      cachePath,
      oldCliIds
    )
    const alias = offline.find((model) => model.model === 'opus')

    // L'alias `opus` a quitte la liste (une version nommee existe), mais un binding pose dessus
    // continue de resoudre vers la derniere version connue.
    expect(alias).toBeUndefined()
    expect(findModel(offline, 'claude/opus')?.model).toBe('claude-opus-5')
  })

  it('CLI absent ET service absent → seuls les alias, aucun id versionne invente', async () => {
    // Machine vierge, aucun service local, aucun cache : exactement le poste du collegue. Il obtient
    // desormais `opus` — qui resout vers le dernier Opus cote serveur — au lieu d'un `opus-4-6` fige
    // que personne n'avait choisi. Et aucun id VERSIONNE n'est fabrique : on ne pretend pas savoir
    // quelle version le CLI retiendra.
    const offline = await discoverImportedModels(
      deadFetch as unknown as typeof fetch,
      makeCachePath(),
      noCliIds
    )
    const claude = offline.filter((m) => m.provider === 'claude').map((m) => m.model)
    // Poste SANS CLI installe (`noCliIds`) et sans service local : il ne reste que les alias, et
    // AUCUN id versionne n'est fabrique. C'est la seule situation ou l'on ne peut pas nommer le modele
    // — et elle est honnete, contrairement a l'ancien seed qui affirmait `opus-4-6`.
    expect(claude).toEqual(['opus', 'sonnet', 'haiku', 'fable'])
    expect(claude.some((model) => /^claude-/.test(model))).toBe(false)
    expect(offline.find((model) => model.model === 'opus')?.label).toBe('Claude Opus · dernier')
    // Codex n'a pas d'alias equivalent cote CLI : sans listing ni cache, aucun modele codex.
    expect(offline.filter((m) => m.provider === 'codex')).toEqual([])
    expect(offline.some((m) => m.provider === 'gemini')).toBe(false)
    expect(offline.some((m) => m.provider === 'kimi')).toBe(false)
  })
})

describe('résolution des alias par famille via findModel', () => {
  it('id concret prioritaire, alias résolu au runtime, alias insoluble → undefined', () => {
    // Le catalogue ne vient plus d'un seed pour claude/codex : on construit ici un catalogue
    // DECOUVERT, tel que le service en rendrait un. C'est aussi plus fidele — la resolution d'alias
    // doit fonctionner sur ce que la machine expose reellement, pas sur une liste figee.
    const claude = (model: string): (typeof DEFAULT_IMPORTED_MODELS)[number] => ({
      id: `claude/${model}`,
      provider: 'claude',
      model,
      label: `${model}`,
      reasoningEfforts: ['high'],
      defaultReasoningEffort: 'high'
    })
    const catalog = [
      ...DEFAULT_IMPORTED_MODELS,
      claude('claude-opus-4-6'),
      claude('claude-opus-5'),
      claude('claude-fable-5'),
      {
        id: 'codex/gpt-5.6-terra',
        provider: 'codex',
        model: 'gpt-5.6-terra',
        label: 'GPT-5.6 Terra · ChatGPT',
        reasoningEfforts: ['medium' as const],
        defaultReasoningEffort: 'medium' as const,
        priority: 0,
        visibility: 'list'
      }
    ]
    expect(findModel(catalog, 'claude/claude-opus-4-6')?.model).toBe('claude-opus-4-6')
    // `opus-latest` doit suivre le catalogue REEL : opus-5 y est, donc c'est lui — exactement le bug
    // que le seed statique produisait (il figeait `opus-latest` sur opus-4-6).
    expect(findModel(catalog, 'claude/opus-latest')?.model).toBe('claude-opus-5')
    expect(findModel(catalog, 'claude/fable-latest')?.model).toBe('claude-fable-5')
    expect(findModel(catalog, 'codex/flagship')?.model).toBe('gpt-5.6-terra')
    expect(findModel(catalog, 'claude/sonnet-latest')).toBeUndefined()
    expect(findModel(catalog, 'claude/inexistant')).toBeUndefined()
  })
})

describe('sélection Claude depuis Agents', () => {
  it('transmet le modèle Fable et l’effort au CLI', () => {
    const args: string[] = []

    appendClaudeSelectionArgs(args, {
      model: 'claude-fable-5',
      reasoningEffort: 'xhigh'
    })

    // `--autocompact` suit la fenetre declaree, a 85 % : fable porte 1 M dans CONTEXT_WINDOWS
    // (fiche Anthropic fable-5, lue le 2026-11-05), donc le seuil vaut 850 000 et non
    // le `auto` du CLI.
    expect(args).toEqual(['--model', 'claude-fable-5', '--effort', 'xhigh', '--autocompact', '850000'])
  })

  it('n’invente pas de flag effort pour none', () => {
    const args: string[] = []

    appendClaudeSelectionArgs(args, { model: 'claude-haiku-4-5-20251001', reasoningEffort: 'none' })

    expect(args).toEqual(['--model', 'claude-haiku-4-5-20251001', '--autocompact', '170000'])
  })

  it('aucun modèle OpenRouter au catalogue (conv-1520)', async () => {
    const models = await discoverImportedModels(
      (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
      undefined,
      cliIds,
      async () => []
    )
    expect(models.some((m) => m.model.startsWith('openrouter/'))).toBe(false)
  })
})
