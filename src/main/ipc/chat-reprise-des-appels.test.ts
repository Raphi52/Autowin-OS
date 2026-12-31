import '../fichiers/disque-en-memoire.test-helpers'
import { spawn, type ChildProcess } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { AgentPilot } from '../agent-pilot/agent-pilot'
import { configureAutowinAppDataBase, ensureAutowinAppData } from '../app/app-data'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { ModeleMuet, type SilenceDuModele } from '../attentes/relancer-modele'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { buildContinuationProviderHistory } from '../chat/chat-continuation'
import { composerMessageDeReprise, etatDeRepriseDuFil } from '../chat/reprise-fil-apres-quota'
import { enregistrerDirectiveDansLeFil } from '../chat/directive-dans-le-fil'
import { createRunPilotChat, type RunPilotChatDeps } from '../chat/run-pilot-chat'
import type { ContexteIpcChat } from '../index'
import type { CompteMesure } from '../providers/bascule-auto'
import { configureClaudeActiveAccountId } from '../providers/claude-accounts'
import { compte, refusClaude } from '../providers/fixtures/banc-de-relais'
import { ProviderRegistry } from '../providers/registry'
import type { Message, SendOptions, StreamChunk } from '../providers/types'
import { recoverableChatProviderCallForTurn } from '../runs/chat-provider-recovery'
import { writeSurvivableExit } from '../runs/stdout-journal'
import * as journal from '../runs/turn-journal'
import {
  demarrerServeurOutilsNoeudSkill,
  type ServeurOutilsNoeudSkill
} from '../skills/skill-node-mcp'
import type { LanceurCommandeSkill } from '../skills/skill-node-tools'
import { chatArtifactRoot } from '../store/chat-artifact-store'
import { ConversationStore, type Msg } from '../store/conversations'
import { estMurDeQuota, estTourCoupeParQuota } from '../../shared/reprise-quota'
import type { IssueDuTour } from '../../shared/plan-de-lots'
import {
  NOM_CONF_COPIE_A_LA_DEMANDE,
  NOM_DEMANDE_DE_COPIE,
  NOM_REPONSE_DE_COPIE
} from '../../shared/copie-a-la-demande'
import {
  reprendreLesAppelsDuChat,
  type DependancesRepriseDesAppels
} from './chat-reprise-des-appels'

/**
 * UN REDÉMARRAGE NE FAIT PLUS PERDRE LE RELAIS D'UN COMPTE VIDE.
 *
 * Le CLI d'un tour de chat survit au redémarrage de l'app et finit sans elle. Quand il finissait sur un
 * quota épuisé, la reprise ne lisait que son code de sortie : le tour s'arrêtait, un autre compte libre.
 *
 * Deux vies de l'app sont jouées ici. La première lance un vrai tour et meurt pendant l'appel ; le CLI
 * écrit sa fin sur le disque ; la seconde appelle la vraie reprise du démarrage. Seuls les moteurs et
 * les écrans sont faux : registre, pilote, journal du tour et fil sont ceux de l'application.
 */
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
/** Ce que le suivi des attentes conclura de l'appel repris ; absent : le vrai suivi. */
const suivi = vi.hoisted(() => ({ constat: undefined as SilenceDuModele | undefined }))
vi.mock('../attentes/reprise-des-attentes', async (charger) => {
  const reel = await charger<typeof import('../attentes/reprise-des-attentes')>()
  return {
    suivreLAppelRepris: (appel: Parameters<typeof reel.suivreLAppelRepris>[0]) => {
      const { constat } = suivi
      if (!constat) return reel.suivreLAppelRepris(appel)
      appel.agir?.(constat)
      return { arreter: () => undefined }
    }
  }
})
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: vi.fn() }))
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: vi.fn()
}))
// Sans double, chaque tour photographiait avec de vrais git le dépôt où la suite tourne.
vi.mock('../git/git-read-main', async (charger) => ({
  ...(await charger<typeof import('../git/git-read-main')>()),
  readGitState: async () => ({ available: false, error: 'hors sujet ici' })
}))
vi.mock('../store/journal-saisie', () => ({ rattacherSaisieAuTour: vi.fn() }))
vi.mock('../scout/scout-memoire', () => ({ noterChoixScout: vi.fn() }))

/**
 * La sortie d'un appel coupé après une phrase et une édition. La sortie brute des coupures relevées a été
 * purgée ; restent leur code (1) et la session du CLI, d'où viennent la phrase et le statut du refus.
 */
const REFUS_CLAUDE = readFileSync(
  join(__dirname, '../providers/fixtures/claude-refus-quota.jsonl'),
  'utf8'
)
const REFUS_CODEX = [
  { type: 'thread.started', thread_id: 'fil-codex' },
  {
    type: 'item.completed',
    item: { id: 'i1', type: 'agent_message', text: 'Je commence par lire.' }
  },
  {
    type: 'turn.failed',
    error: {
      message:
        "You've hit your usage limit. Visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at Dec 28th, 2026 7:20 AM."
    }
  }
]
  .map((ligne) => JSON.stringify(ligne))
  .join('\n')

const reponseClaude = (texte: string): string =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: texte,
    session_id: 'sess-finie',
    total_cost_usd: 0.1,
    usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 3 }
  })

type Piece = NonNullable<Message['attachments']>[number] & { thumbnail?: string }
interface Appel {
  fournisseur: string
  compte: string
  contenu: string
  pieces: Piece[]
  options: SendOptions
}
type Moteur = (
  appel: Appel,
  outils: LanceurCommandeSkill | undefined
) => Promise<string | Error> | string | Error
type Politique = { readOnly: boolean; maxIterations: number }

/** L'appel coupé a écrit un fichier : sans son bloc de fin, la réponse serait redemandée une fois. */
const CLOTURE = [
  '✅ Fait',
  '1. Module rangé, fichier a.ts modifié.',
  '',
  '📍 Maintenant',
  'Le module est rangé.',
  '',
  '⏳ Reste à faire',
  'aucune limite connue',
  '',
  '👉 Recommandé',
  'relire le module.'
].join('\n')
const finir = (texte: string): string => `${texte}\n\n${CLOTURE}`

const RETENIR = { texte: 'la règle à garder' }
const dossiers: string[] = []
const vies: ActiveChatTurns[] = []
/** Inventaires des journaux lancés par la reprise : à finir avant d'effacer ce qu'ils lisent. */
const inventaires: Promise<void>[] = []

beforeEach(() => {
  const donnees = mkdtempSync(join(tmpdir(), 'aos-reprise-'))
  dossiers.push(donnees)
  configureAutowinAppDataBase(donnees)
  // fix-ok: cause mesurée — chaque tour relisait les skills du dépôt et du poste, une quarantaine de
  // fichiers : disque saturé, chaque lecture attend 10 s et le cas dépassait ses 20 s.
  const skills = join(donnees, 'skills')
  mkdirSync(join(skills, 'build'), { recursive: true })
  writeFileSync(join(skills, 'build', 'SKILL.md'), '---\nname: build\n---\n')
  vi.stubEnv('AUTOWIN_SKILLS_ROOT', skills)
  vi.stubEnv('LOCALAPPDATA', donnees)
  configureClaudeActiveAccountId(() => 'A')
  vi.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(async () => {
  suivi.constat = undefined
  await journal.attendreEcrituresJournal()
  journal.flushAllTurnJournals()
  // Les états du fil (`chat-sessions.json`, `etat-pousse/`) se posent hors du fil : effacer le dossier
  // avant eux faisait échouer un test au hasard (ENOTEMPTY), d'autant plus que la machine est chargée.
  await attendreFichier()
  await Promise.all(inventaires.splice(0))
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  configureClaudeActiveAccountId(() => undefined)
  configureAutowinAppDataBase(undefined)
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
  vies.splice(0)
})

function monterLApp(
  entree: {
    comptes?: CompteMesure[]
    /** Le compte choisi pour le fil ; absent : l'actif, « A ». */
    choisi?: string
    fournisseur?: 'claude' | 'codex'
    /** Ce que chaque commande de l'app rend comme captures. */
    captures?: Piece[]
    /** Vrai serveur d'outils, rangé ici pour que l'essai le coupe comme le fait un redémarrage. */
    serveurs?: ServeurOutilsNoeudSkill[]
  } = {}
) {
  const racine = mkdtempSync(join(tmpdir(), 'aos-reprise-tours-'))
  dossiers.push(racine)
  const conversations = new ConversationStore()
  const fournisseur = entree.fournisseur ?? 'claude'
  const { id } = conversations.create({ title: 'Redémarrage', provider: fournisseur })
  const etat = {
    comptes: entree.comptes ?? [compte('claude', 'A', 10), compte('claude', 'B', 20)]
  }
  const exec = vi.fn(async (nom: string) => ({
    ok: true as const,
    data: `${nom} : fait`,
    ...(entree.captures ? { attachments: entree.captures } : {})
  }))
  const cout = vi.fn()

  /** Une vie de l'app : ses tours, son registre et son pilote naissent et meurent avec elle. */
  function demarrer(moteur: Moteur) {
    const appels: Appel[] = []
    const activeChatTurns = new ActiveChatTurns()
    vies.push(activeChatTurns)
    const actifs: Record<string, string> = { claude: 'A', codex: 'X' }
    const registry = new ProviderRegistry(
      undefined,
      undefined,
      (service) => actifs[service],
      (service) =>
        entree.choisi && service === fournisseur
          ? { id: entree.choisi, nom: `${entree.choisi}@exemple.fr` }
          : undefined,
      (_service, nom) => `${nom}@exemple.fr`,
      { relever: async () => etat.comptes, amenerLaSession: async () => 'suivie' }
    )
    let outils: LanceurCommandeSkill | undefined
    for (const service of ['claude', 'codex']) {
      registry.register({
        id: service,
        honoursSessionResume: service === 'claude',
        auth: async () => true,
        async *send(messages: Message[], options: SendOptions = {}) {
          const appel: Appel = {
            fournisseur: service,
            compte:
              options.compteImpose ??
              (service === fournisseur ? entree.choisi : undefined) ??
              actifs[service],
            contenu: messages[0]?.content ?? '',
            pieces: [...(messages[0]?.attachments ?? [])],
            options
          }
          appels.push(appel)
          const jeton = `jeton-${vies.length}-${appels.length}`
          options.onJournal?.(jeton, join(racine, `${jeton}.stdout.jsonl`))
          const issue = await moteur(appel, outils)
          if (issue instanceof Error) throw issue
          if (issue) yield { delta: issue } as StreamChunk
          if (issue.startsWith('Je commence')) await new Promise<never>(() => undefined)
          return { text: issue, provider: service, systemInjected: true, sessionId: `s-${service}` }
        }
      })
    }
    const roles = {
      getBinding: () => ({
        provider: fournisseur,
        model: fournisseur === 'claude' ? 'claude-opus-5-5' : undefined,
        reasoningEffort: 'high'
      }),
      getCatalog: () => []
    }
    const bus = {
      catalog: () => [
        { name: 'remember', description: 'retenir', args: {} },
        {
          name: 'get_state',
          description: 'état',
          args: {},
          annotations: { readOnlyHint: true }
        }
      ],
      snapshot: () => ({}),
      snapshotForPrompt: async () => ({ tab: 'chat' }),
      exec
    }
    const ouvrirLesOutils = (async (
      ...args: Parameters<typeof demarrerServeurOutilsNoeudSkill>
    ) => {
      const [lanceur] = args
      outils = lanceur
      if (entree.serveurs) {
        const serveur = await demarrerServeurOutilsNoeudSkill(...args)
        entree.serveurs.push(serveur)
        return serveur
      }
      return {
        configMcp: () => '{}',
        nomsExposes: () => [],
        arreter: async () => undefined
      }
    }) as unknown as typeof demarrerServeurOutilsNoeudSkill
    const os = {
      waitUntilReady: async () => undefined,
      roles,
      registry,
      conversations,
      cost: { add: cout },
      executionWorkspace: '',
      executionSupervisor: { currentSignal: () => undefined, currentSnapshot: () => undefined },
      runChatTurn: (_texte: string, _signal: AbortSignal, faire: () => unknown) => faire()
    }
    const lancer = createRunPilotChat({
      os,
      pilot: new AgentPilot(
        registry,
        roles as never,
        bus as never,
        undefined,
        undefined,
        undefined,
        { demarrer: ouvrirLesOutils }
      ),
      bus,
      activeChatTurns,
      scheduledTasks: { reconcileUsageForTurn: () => undefined },
      causalTrace: {
        preparerEcriture: vi.fn(),
        nextSequence: () => 0,
        readConversationBestEffort: () => [],
        append: vi.fn()
      },
      pendingDirectives: new Map(),
      turnJournalRoot: racine,
      isolatedTestInstance: false,
      broadcast: vi.fn(),
      drainPendingDirectives: () => [],
      notifyWatchdogWorkflowIncident: vi.fn(),
      watchdogEngine: () => undefined
    } as unknown as RunPilotChatDeps)
    return { appels, activeChatTurns, registry, os, bus, lancer }
  }

  const reponse = (): Msg =>
    conversations.messagesOf(id).filter((message) => message.role === 'assistant')[0]
  const lignes = (): journal.TurnJournalEvent[] =>
    journal.readTurnJournal(racine, id, reponse().turnId!)
  const dernierAppel = (): string =>
    String(lignes().findLast((ligne) => ligne.kind === 'provider-journal')!.journalPath)

  /** Première vie : le tour part, son CLI répond encore quand l'app meurt. */
  async function mourirPendantLAppel(
    entreeDuTour: {
      avant?: Moteur
      politique?: Politique
      demande?: string
      pieces?: Piece[]
    } = {}
  ) {
    const vie = demarrer(
      async (appel, outils) =>
        (await entreeDuTour.avant?.(appel, outils)) ||
        'Je commence le travail, je lis les fichiers…'
    )
    void vie.lancer(
      undefined,
      [
        {
          role: 'user',
          content: entreeDuTour.demande ?? 'Range le module',
          ...(entreeDuTour.pieces ? { attachments: entreeDuTour.pieces } : {})
        }
      ],
      id,
      undefined,
      undefined,
      entreeDuTour.politique
    )
    await attendreQue(async () => {
      await journal.attendreEcrituresJournal()
      journal.flushAllTurnJournals()
      if (!reponse()?.turnId) return false
      const derniere = lignes().at(-1)
      return derniere?.kind === 'delta' && String(derniere.text).startsWith('Je commence')
    })
    return vie
  }

  /** Le CLI finit seul, sous le relais qui certifie son code. */
  function finirSansLApp(sortie: string, code: number): void {
    writeFileSync(dernierAppel(), `${sortie}\n`, 'utf8')
    writeSurvivableExit(dernierAppel(), code)
  }

  /**
   * Seconde vie : la reprise du démarrage, jusqu'à l'annonce de fin qu'écoutent les plans de lots.
   * `aussitot` agit dès la réservation du fil, comme l'utilisateur qui clique Stop.
   */
  async function redemarrer(
    moteur: Moteur,
    aussitot?: (vie: ReturnType<typeof demarrer>) => void,
    ouvrirLaCopie: DependancesRepriseDesAppels['ouvrirLaCopieEnPleinTour'] = async () => {
      throw new Error('aucune copie attendue')
    }
  ) {
    const vie = demarrer(moteur)
    const appel = recoverableChatProviderCallForTurn(racine, id, reponse().turnId!)
    if (!appel) throw new Error('appel survivant introuvable')
    const issue = await new Promise<IssueDuTour>((annoncer) => {
      const inventaire = reprendreLesAppelsDuChat(
        {
          activeChatTurns: vie.activeChatTurns,
          appelsChatReconnusAuChargement: new Map([[appel.turnId, appel]]),
          broadcast: vi.fn(),
          bus: vie.bus,
          debutInventaireAppelsChat: 0,
          drainPendingDirectives: () => [],
          os: vie.os,
          turnJournalRoot: racine
        } as unknown as ContexteIpcChat,
        {
          suiviDesPlans: {},
          tourCompteDesReception: vie.lancer,
          ouvrirLaCopieEnPleinTour: ouvrirLaCopie,
          observateurDesPlans: (_fil, fin) => annoncer(fin)
        }
      )
      inventaires.push(inventaire)
      aussitot?.(vie)
    })
    await journal.attendreEcrituresJournal()
    journal.flushAllTurnJournals()
    return { ...vie, issue, message: reponse(), appel }
  }

  return {
    id,
    etat,
    exec,
    cout,
    conversations,
    reponse,
    lignes,
    dernierAppel,
    demarrer,
    mourirPendantLAppel,
    finirSansLApp,
    redemarrer
  }
}

const parcours = (appels: Appel[]): string[] =>
  appels.map(({ fournisseur, compte: id }) => `${fournisseur}/${id}`)
const bascules = (message: Msg): string[] =>
  (message.actionsLog ?? []).filter((ligne) => ligne.includes('→ suite'))

describe('reprise d’un tour de chat dont le compte s’est vidé pendant le redémarrage', () => {
  it.each([1, 0])('refus avec le code %i : le même tour finit sur le 2e compte', async (code) => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    const { turnId } = app.reponse()
    app.finirSansLApp(REFUS_CLAUDE, code)

    const { appels, issue, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(parcours(appels)).toEqual(['claude/B'])
    expect(appels[0].options.model).toBe('claude-opus-5-5')
    expect(appels[0].options.reasoningEffort).toBe('high')
    expect(appels[0].contenu).toContain('Range le module')
    expect(app.conversations.messagesOf(app.id)).toHaveLength(2)
    expect(message).toMatchObject({ turnId, status: 'completed' })
    expect(message.content).toContain('Voilà la réponse.')
    expect(JSON.stringify(message.parts)).not.toContain('Je commence')
    expect(bascules(message)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « B@exemple.fr »'
    ])
    expect(issue).toMatchObject({ ok: true, repris: true, tour: turnId })
    // Même tour, même itération : seul l'essai avance.
    expect(
      app
        .lignes()
        .flatMap((ligne) =>
          ligne.kind === 'provider-journal' ? [[ligne.iteration, ligne.attempt, ligne.compte]] : []
        )
    ).toEqual([
      [0, 0, 'A'],
      [0, 1, 'B']
    ])
  })

  it('le coût et les gestes de l’appel coupé restent au tour, et la suite les connaît', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels } = await app.redemarrer(() => finir('Voilà la réponse.'))

    const echec = app.lignes().find((l) => l.kind === 'prompt-call' && l.status === 'failed')
    expect(JSON.stringify(echec)).toContain('"costUsd":0.42')
    expect(app.cout.mock.calls.map(([ligne]) => ligne.costUsd)).toContain(0.42)
    expect(appels[0].contenu).toContain('Gestes déjà faits')
    expect(appels[0].contenu).toContain('a.ts')
    expect(appels[0].contenu).toContain('Je commence le travail')
  })

  it('tous les comptes Claude vides : le tour finit sur ChatGPT, à son modèle par défaut', async () => {
    const app = monterLApp({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 100), compte('codex', 'X', 10)]
    })
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(() => finir('Fini par ChatGPT.'))

    expect(parcours(appels)).toEqual(['codex/X'])
    expect(appels[0].options.model).toBeUndefined()
    expect(appels[0].options.reasoningEffort).toBeUndefined()
    expect(message.status).toBe('completed')
    expect(bascules(message)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « X@exemple.fr »'
    ])
  })

  it('un appel Codex coupé, refus lu dans `turn.failed`, finit sur Claude', async () => {
    const app = monterLApp({
      fournisseur: 'codex',
      comptes: [compte('codex', 'X', 10), compte('claude', 'A', 10)]
    })
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CODEX, 1)
    const { appels, message } = await app.redemarrer(() => finir('Fini par Claude.'))

    expect(parcours(appels)).toEqual(['claude/A'])
    expect(message.status).toBe('completed')
    expect(message.content).toContain('Fini par Claude.')
  })

  it('le mur tombe sur le compte réellement appelé, pas sur celui du fil', async () => {
    const app = monterLApp({
      comptes: [compte('claude', 'A', 97), compte('claude', 'B', 20)],
      choisi: 'A'
    })
    const premiere = await app.mourirPendantLAppel()
    expect(parcours(premiere.appels)).toEqual(['claude/B'])
    // « A » a récupéré entre-temps : il peut reprendre la main, sauf si on lui impute le refus de « B ».
    app.etat.comptes = [compte('claude', 'A', 10), compte('claude', 'B', 20)]
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, registry, message } = await app.redemarrer(() => finir('Fini sur A.'))

    expect(parcours(appels)).toEqual(['claude/A'])
    const { refus } = await registry.etatDesComptes(app.id)
    expect(refus.map((mur) => mur.compte)).toEqual(['B'])
    expect(bascules(message).at(-1)).toBe(
      'Compte « B@exemple.fr » vide (quota épuisé) → suite sur « A@exemple.fr »'
    )
  })

  it.each([
    ['le compte choisi du fil', 'C', 'C'],
    ['le compte actif', undefined, 'A']
  ])('un ancien enregistrement sans compte : le mur va sur %s', async (_cas, choisi, attendu) => {
    const app = monterLApp({
      comptes: ['A', 'B', 'C'].map((id) => compte('claude', id, id === 'B' ? 5 : 20)),
      choisi
    })
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const lire = journal.readTurnJournal
    vi.spyOn(journal, 'readTurnJournal').mockImplementation((...args) =>
      lire(...args).map(({ compte: _compte, modele: _modele, ...ligne }) => ligne as never)
    )
    const { appels, registry, appel } = await app.redemarrer(() => finir('Fini.'))

    expect(appel).not.toHaveProperty('compte')
    expect(parcours(appels)).toEqual(['claude/B'])
    expect((await registry.etatDesComptes()).refus.map((mur) => mur.compte)).toEqual([attendu])
  })

  it('une commande déjà acquittée n’est pas rejouée, en outil direct comme en texte', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({
      avant: async (_appel, outils) => {
        await outils!.exec('remember', RETENIR)
        return ''
      }
    })
    expect(app.exec).toHaveBeenCalledTimes(1)
    app.finirSansLApp(REFUS_CLAUDE, 1)

    const retours: unknown[] = []
    const { appels, message } = await app.redemarrer(async (_appel, outils) => {
      if (retours.length) return finir('Tout est fait.')
      retours.push(await outils!.exec('remember', RETENIR))
      return `<cmd>${JSON.stringify({ name: 'remember', args: RETENIR })}</cmd>`
    })

    expect(app.exec).toHaveBeenCalledTimes(1)
    expect(retours[0]).toMatchObject({ ok: true })
    expect(JSON.stringify(retours[0])).toContain('remember : fait')
    expect(appels[0].contenu).toContain('la règle à garder')
    expect(message.status).toBe('completed')
    // La carte de la commande faite avant la coupure reste seule dans le fil.
    expect(message.parts?.filter((part) => part.kind === 'action')).toHaveLength(1)
  })

  it('une commande neuve, ou redemandée après avis, part bien, sous son propre numéro', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({
      avant: async (_appel, outils) => {
        await outils!.exec('remember', RETENIR)
        return ''
      }
    })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { message } = await app.redemarrer(async (_appel, outils) => {
      await outils!.exec('remember', { texte: 'autre chose' })
      await outils!.exec('remember', RETENIR)
      await outils!.exec('remember', RETENIR)
      return finir('Tout est fait.')
    })

    expect(app.exec.mock.calls.map((appel) => (appel as unknown[])[1])).toEqual([
      RETENIR,
      { texte: 'autre chose' },
      RETENIR
    ])
    const actions = message.parts?.filter((part) => part.kind === 'action') ?? []
    expect(new Set(actions.map((part) => part.actionId)).size).toBe(3)
  })

  it('coupé à sa 2e réponse : la suite connaît les commandes faites avant elle', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({
      avant: ({ contenu }) =>
        contenu.includes('remember →')
          ? ''
          : `Je note. <cmd>${JSON.stringify({ name: 'remember', args: RETENIR })}</cmd>`
    })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(parcours(appels)).toEqual(['claude/B'])
    expect(appels[0].contenu).toContain('la règle à garder')
    expect(appels[0].contenu).toContain('remember : fait')
    expect(app.exec).toHaveBeenCalledTimes(1)
    const textes = message.parts?.flatMap((part) => (part.kind === 'text' ? [part.text] : []))
    // Un tour repris se ferme comme un autre : l'app ajoute à « ✅ Fait » la ligne de rendement
    // (`lignes-de-fin-de-tache.ts`).
    const fait = '1. Module rangé, fichier a.ts modifié.'
    expect(textes).toEqual([
      finir('Voilà la réponse.').replace(fait, `${fait}\n2. Rendement — moins d’une minute`)
    ])
  })

  it('une consigne ajoutée pendant le tour coupé suit sur le relais', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    app.conversations.append(app.id, {
      role: 'user',
      content: 'Ne touche pas aux tests.',
      orientation: true
    })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(appels[0].contenu).toContain(
      'PRIORITAIRE): <message_utilisateur>Ne touche pas aux tests.'
    )
    expect(message.status).toBe('completed')
  })

  it('un second compte vide pendant la reprise passe la main au troisième', async () => {
    const app = monterLApp({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 20), compte('codex', 'X', 10)]
    })
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(({ compte: id }) =>
      id === 'B'
        ? refusClaude("You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)")
        : finir('Fini au troisième.')
    )

    expect(parcours(appels)).toEqual(['claude/B', 'codex/X'])
    expect(message.status).toBe('completed')
    expect(bascules(message)).toHaveLength(2)
  })

  it('la lecture seule et le plafond du tour d’origine tiennent sur le relais', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({ politique: { readOnly: true, maxIterations: 1 } })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels } = await app.redemarrer(
      () => `<cmd>${JSON.stringify({ name: 'remember', args: RETENIR })}</cmd>`
    )

    // Un seul appel : sans le plafond d'origine, la commande refusée en ouvrirait un second.
    expect(parcours(appels)).toEqual(['claude/B'])
    expect(app.exec).not.toHaveBeenCalled()
  })

  it('plus aucun compte : le tour nomme le vide et son heure, et le fil repartira seul', async () => {
    const app = monterLApp({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 100), compte('codex', 'X', 100)]
    })
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, issue, message } = await app.redemarrer(() => 'ne doit pas partir')

    expect(appels).toEqual([])
    expect(message.error).toContain('« A@exemple.fr » a son quota épuisé jusqu')
    expect(message.error).toContain('resets 2:50pm')
    expect(estTourCoupeParQuota(message)).toBe(true)
    expect(
      etatDeRepriseDuFil({
        fil: {
          id: app.id,
          messages: app.conversations.messagesOf(app.id).map((m) => ({
            ...m,
            ...(m.role === 'assistant'
              ? { runtime: { ...m.runtime, ouvertDepuisLeChat: true } as never }
              : {})
          }))
        },
        maintenant: Date.now(),
        planDeLots: () => false,
        runAReprendre: () => false
      })
    ).toMatchObject({ etat: 'attente', reprendA: expect.any(Number) })
    // Le plan de lots se suspend sur un quota ; un échec ordinaire relancerait le lot.
    expect(issue).toMatchObject({ ok: false, repris: true })
    expect(issue.perdu).toBeUndefined()
    expect(estMurDeQuota(issue.erreur)).toBe(true)
  })

  it('refus de la veille, heure de retour passée : le compte choisi reprend lui-même', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const hier = new Date(Date.now() - 24 * 3_600_000)
    utimesSync(`${app.dernierAppel()}.exit.json`, hier, hier)
    const { appels, registry, message } = await app.redemarrer(() => finir('Repris sur A.'))

    expect(parcours(appels)).toEqual(['claude/A'])
    expect(message.status).toBe('completed')
    expect(bascules(message)).toEqual([])
    expect((await registry.etatDesComptes()).refus).toEqual([])
  })

  it('une réponse normale qui cite un refus de quota ne change pas de compte', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    app.finirSansLApp(reponseClaude("Le message exact est « You've hit your 5-hour limit »."), 0)
    const { appels, registry, message } = await app.redemarrer(() => 'ne doit pas partir')

    expect(appels).toEqual([])
    expect(message.status).toBe('completed')
    expect((await registry.etatDesComptes()).refus).toEqual([])
  })

  it.each([
    [
      'panne du CLI, code 1',
      REFUS_CLAUDE.replaceAll(/You've hit your[^"]*/g, 'API Error: 500 Internal server error'),
      1,
      'Appel provider détaché terminé avec le code 1'
    ],
    [
      'limite passagère, code 1',
      REFUS_CLAUDE.replaceAll(/You've hit your[^"]*/g, 'Rate limit exceeded, retry after 20 s'),
      1,
      'Appel provider détaché terminé avec le code 1'
    ],
    [
      'limite de contexte, code 1',
      REFUS_CLAUDE.replaceAll(/You've hit your[^"]*/g, "You've hit your context limit"),
      1,
      'Appel provider détaché terminé avec le code 1'
    ],
    [
      'réponse normale qui cite un quota, puis arrêt avec le code 1',
      reponseClaude("You've hit your 5-hour limit : c'est le texte du refus."),
      1,
      'Appel provider détaché terminé avec le code 1'
    ],
    [
      'arrêt du processus, code 143',
      REFUS_CLAUDE,
      143,
      'Appel provider détaché terminé avec le code 143'
    ],
    [
      'sortie illisible, code 0',
      '{"type":"assistant"}',
      0,
      'Sortie provider certifiée mais résultat terminal illisible ou incomplet'
    ]
  ])('%s : message inchangé, aucun relais', async (_cas, sortie, code, attendu) => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    app.finirSansLApp(sortie, code)
    const { appels, registry, message, issue } = await app.redemarrer(() => 'ne doit pas partir')

    expect(appels).toEqual([])
    expect(message).toMatchObject({ status: 'failed', error: attendu })
    expect(issue).toEqual({ ok: false, erreur: attendu, repris: true })
    expect((await registry.etatDesComptes()).refus).toEqual([])
  })
})

/**
 * LES PIÈCES JOINTES SURVIVENT AU REDÉMARRAGE. La reprise relit le fil, qui n'en garde que le nom et la
 * vignette : la suite recevait « range le module d'après la maquette » sans maquette. L'original, écrit à
 * l'envoi, se relit sur le disque.
 */
describe('reprise d’un tour de chat : ses pièces jointes arrivent à la suite', () => {
  const MINIATURE = 'bWluaWF0dXJl'
  const image = (name: string, texte: string, avecMiniature = true): Piece => ({
    name,
    mimeType: 'image/png',
    kind: 'image',
    size: texte.length,
    content: Buffer.from(texte).toString('base64'),
    ...(avecMiniature ? { thumbnail: `data:image/png;base64,${MINIATURE}` } : {})
  })
  const MAQUETTE = image('maquette.png', 'image-originale')
  const JOURNAL: Piece = {
    name: 'journal.log',
    mimeType: 'text/plain',
    kind: 'text',
    size: 24,
    content: 'ERREUR 42 — le tri plante'
  }
  const PDF: Piece = {
    name: 'spec.pdf',
    mimeType: 'application/pdf',
    kind: 'file',
    size: 16,
    content: Buffer.from('%PDF-1.7 contenu').toString('base64')
  }
  const recues = ({ pieces }: Appel): string[][] =>
    pieces.map(({ name, kind, content }) => [name, kind, content])
  const remises = (...pieces: Piece[]): string[][] =>
    pieces.map(({ name, kind, content }) => [name, kind, content])
  const perdreLesOriginaux = (): void =>
    rmSync(chatArtifactRoot(), { recursive: true, force: true })

  it.each([
    ['le 2e compte Claude', [compte('claude', 'A', 10), compte('claude', 'B', 20)], 'claude/B'],
    ['ChatGPT', [compte('claude', 'A', 10), compte('codex', 'X', 10)], 'codex/X']
  ])('%s reçoit l’image, le fichier texte et le PDF, en entier', async (_cas, comptes, relais) => {
    const app = monterLApp({ comptes })
    await app.mourirPendantLAppel({ pieces: [MAQUETTE, JOURNAL, PDF] })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(parcours(appels)).toEqual([relais])
    expect(recues(appels[0])).toEqual(remises(MAQUETTE, JOURNAL, PDF))
    expect(message.status).toBe('completed')
  })

  it('deux captures collées sous le même nom arrivent toutes les deux', async () => {
    const colles = [image('image.png', 'premiere'), image('image.png', 'seconde')]
    const app = monterLApp()
    await app.mourirPendantLAppel({ pieces: colles })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels } = await app.redemarrer(() => finir('Voilà la réponse.'))
    expect(recues(appels[0])).toEqual(remises(...colles))
  })

  it('originaux illisibles : la miniature se dit miniature, le reste est omis, le tour finit', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({
      pieces: [MAQUETTE, image('sans-miniature.png', 'autre', false), JOURNAL, PDF]
    })
    perdreLesOriginaux()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, issue, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(recues(appels[0])).toEqual([
      ['maquette.png (miniature — original non conserve)', 'image', MINIATURE]
    ])
    expect(message.status).toBe('completed')
    expect(issue).toMatchObject({ ok: true })
  })

  it('un nom de fichier très long ne fait pas échouer le tour quand il reçoit la mention', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({ pieces: [image(`${'x'.repeat(250)}.png`, 'autre')] })
    perdreLesOriginaux()
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(appels[0].pieces[0].name).toContain('miniature')
    expect(message.status).toBe('completed')
  })

  it('une capture rendue avant la coupure, gardée par le journal du tour, suit aussi', async () => {
    const ecran = image('ecran.png', 'capture', false)
    const app = monterLApp({ captures: [ecran] })
    await app.mourirPendantLAppel({
      pieces: [MAQUETTE],
      avant: ({ contenu }) =>
        contenu.includes('get_state →')
          ? ''
          : `Je regarde. <cmd>${JSON.stringify({ name: 'get_state', args: {} })}</cmd>`
    })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels } = await app.redemarrer(() => finir('Voilà la réponse.'))
    expect(recues(appels[0])).toEqual(remises(MAQUETTE, ecran))
  })

  it('un fichier ajouté pendant le tour coupé arrive en entier, après la pièce du message', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel({ pieces: [MAQUETTE] })
    enregistrerDirectiveDansLeFil({
      conversations: app.conversations,
      conversationId: app.id,
      texte: 'Voici le journal.',
      attachments: [JOURNAL],
      broadcast: vi.fn()
    })
    app.finirSansLApp(REFUS_CLAUDE, 1)
    const { appels } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(appels[0].contenu).toContain('Voici le journal.')
    expect(appels[0].contenu).toContain('journal.log')
    expect(recues(appels[0])).toEqual(remises(MAQUETTE, JOURNAL))
  })

  it.each([
    ['le bouton « Reprendre »', true],
    ['le réveil du fil à l’heure du quota', false]
  ])('%s refait le fil en texte seul : ses pièces le rejoignent', async (_cas, continuation) => {
    const app = monterLApp({ comptes: [compte('codex', 'X', 10)], fournisseur: 'codex' })
    await app
      .demarrer(() => finir('Compris.'))
      .lancer(
        undefined,
        [{ role: 'user', content: 'Range le module', attachments: [MAQUETTE, JOURNAL] }],
        app.id
      )
    const enTexteSeul = app.conversations
      .messagesOf(app.id)
      .map(({ role, content }) => ({ role, content }))
    const suite = app.demarrer(() => finir('Voilà la suite.'))
    await suite.lancer(
      undefined,
      continuation
        ? buildContinuationProviderHistory(enTexteSeul)
        : [...enTexteSeul, { role: 'user', content: composerMessageDeReprise() }],
      app.id,
      undefined,
      undefined,
      undefined,
      undefined,
      continuation
    )

    expect(recues(suite.appels[0])).toEqual(
      remises(MAQUETTE, JOURNAL).map(([nom, ...reste]) => [
        `${nom} (jointe a un message precedent)`,
        ...reste
      ])
    )
  })

  it.each([
    ['ChatGPT, sans session, les reçoit avec le fil', 'codex' as const, [MAQUETTE, JOURNAL]],
    ['Claude, dont la session les porte, ne les repaie pas', 'claude' as const, []]
  ])('réponse récupérée entière, tour à poursuivre : %s', async (_cas, fournisseur, attendues) => {
    const app = monterLApp({
      fournisseur,
      comptes: [compte(fournisseur, fournisseur === 'codex' ? 'X' : 'A', 10)]
    })
    await app.mourirPendantLAppel({ pieces: [MAQUETTE, JOURNAL] })
    const suite = `Je regarde. <cmd>${JSON.stringify({ name: 'get_state', args: {} })}</cmd>`
    const sortieCodex = [
      { type: 'thread.started', thread_id: 'fil-codex' },
      { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: suite } },
      { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 2 } }
    ]
      .map((ligne) => JSON.stringify(ligne))
      .join('\n')
    app.finirSansLApp(fournisseur === 'codex' ? sortieCodex : reponseClaude(suite), 0)
    const { appels, message } = await app.redemarrer(() => finir('Voilà la réponse.'))

    expect(message.status).toBe('completed')
    expect(appels[0].options.resumeSessionId).toBe(
      fournisseur === 'codex' ? undefined : 'sess-finie'
    )
    expect(recues(appels[0])).toEqual(remises(...attendues))
  })
})

/**
 * Le CLI d'un tour survit au redémarrage, pas son serveur d'outils : 11 tours du 24/12/2026 ont fini en
 * « ECONNREFUSED ». Le vrai serveur est coupé ici, puis la vraie reprise le rouvre.
 */
describe('la copie de travail d’un tour repris', () => {
  it('la demande du CLI survivant est servie pendant qu’il travaille encore', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    // Ce que la première vie a laissé : la fiche du lancement armé, et le contrôle qui attend.
    const lancement = mkdtempSync(join(tmpdir(), 'aos-reprise-reglages-'))
    dossiers.push(lancement)
    const fiches = join(ensureAutowinAppData(), 'copies-a-la-demande')
    mkdirSync(fiches, { recursive: true })
    writeFileSync(
      join(fiches, `${app.id}.json`),
      JSON.stringify({ depot: 'D:/depot', dossier: lancement, salesAuDebut: ['deja.ts'] })
    )
    writeFileSync(join(lancement, NOM_CONF_COPIE_A_LA_DEMANDE), '{}')
    writeFileSync(join(lancement, NOM_DEMANDE_DE_COPIE), '{}')
    const ouvrir = vi.fn<DependancesRepriseDesAppels['ouvrirLaCopieEnPleinTour']>(async () => ({
      ok: true,
      chemin: 'D:/copie'
    }))

    const reprise = app.redemarrer(() => finir('Voilà la réponse.'), undefined, ouvrir)
    const reponse = join(lancement, NOM_REPONSE_DE_COPIE)
    await attendreQue(() => existsSync(reponse))
    expect(JSON.parse(readFileSync(reponse, 'utf8'))).toEqual({ ok: true, chemin: 'D:/copie' })
    app.finirSansLApp(reponseClaude(finir('Fini dans la copie.')), 0)
    expect((await reprise).issue).toMatchObject({ ok: true })

    expect(ouvrir).toHaveBeenCalledOnce()
    const [fil, depot, debut] = ouvrir.mock.calls[0]
    expect([fil, depot, debut?.salesAuDebut]).toEqual([app.id, 'D:/depot', ['deja.ts']])
    // L'auteur d'un changement d'avant la coupure est inconnu : nommé à l'agent, jamais repris d'office.
    expect(await debut?.attribuer(['x.ts'])).toEqual({ duFil: [], douteux: ['x.ts'] })
  })
})

describe('les outils directs d’un tour repris', () => {
  const appeler = async (config: string, nom: string, texte: string): Promise<unknown> => {
    const { url, headers } = JSON.parse(config).mcpServers.autowin
    const reponse = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: nom, arguments: { texte } }
      })
    })
    return (await reponse.json()).result.content[0].text
  }

  it('rouvrent à la même adresse, s’affichent dans le fil, puis ferment avec le tour', async () => {
    const serveurs: ServeurOutilsNoeudSkill[] = []
    const app = monterLApp({ serveurs })
    let config = ''
    await app.mourirPendantLAppel({
      avant: async ({ options }) => {
        config = options.skillNodeTools!.mcpConfig
        expect(await appeler(config, 'remember', 'avant')).toBe('remember : fait')
        return ''
      }
    })
    await attendreQue(() => existsSync(`${app.dernierAppel()}.outils.json`))
    await serveurs[0].arreter()
    await expect(appeler(config, 'remember', 'coupé')).rejects.toThrow()

    const reprise = app.redemarrer(() => finir('inutile'))
    await attendreQue(
      async () => (await appeler(config, 'remember', 'après').catch(() => '')) === 'remember : fait'
    )
    expect(app.exec.mock.calls.map((appel) => (appel as unknown[])[1])).toEqual([
      { texte: 'avant' },
      { texte: 'après' }
    ])
    app.finirSansLApp(reponseClaude(finir('Voilà la réponse.')), 0)
    const { issue, message, appels } = await reprise

    expect(issue).toMatchObject({ ok: true })
    expect(appels).toEqual([])
    expect(message.content).toContain('Voilà la réponse.')
    // Deux cartes distinctes : la seconde n'écrase pas celle d'avant le redémarrage.
    expect(
      app.lignes().flatMap((l) => (l.kind === 'result' ? [[l.actionId, l.name, l.ok]] : []))
    ).toEqual([
      ['natif:0:0', 'remember', true],
      ['natif:0:1', 'remember', true]
    ])
    expect(message.parts?.filter((part) => part.kind === 'action')).toHaveLength(2)
    await expect(appeler(config, 'remember', 'fini')).rejects.toThrow()
  })
})

/**
 * « STOP » SUR UN TOUR REPRIS ARRÊTE LE CLI QUI A SURVÉCU.
 *
 * Après un redémarrage, l'app n'a plus le processus du CLI : seulement son journal. Le relais Windows
 * porte le chemin de ce journal en base64 dans sa ligne de commande (`invocationRelais`). Le faux relais
 * ci-dessous en fait autant : un vrai processus, retrouvé par la vraie recherche du système. ENTRÉE QUI
 * FAIT ÉCHOUER UN MAUVAIS CORRECTIF : Stop pendant l'attente — sans arrêt, le faux relais vit encore
 * après l'annonce de fin du tour.
 */
describe('Stop sur un tour repris après un redémarrage', () => {
  const fauxRelais = (journalPath: string): ChildProcess =>
    spawn(
      process.execPath,
      ['-e', 'setInterval(() => {}, 1000)', Buffer.from(journalPath, 'utf8').toString('base64')],
      { stdio: 'ignore', windowsHide: true }
    )
  const vivants: ChildProcess[] = []
  afterEach(() => {
    for (const processus of vivants.splice(0)) processus.kill()
  })

  it.runIf(process.platform === 'win32')(
    'tue le relais de CE journal avant de libérer le fil, et lui seul',
    async () => {
      const app = monterLApp()
      await app.mourirPendantLAppel()
      const journalDuCli = app.dernierAppel()
      const survivant = fauxRelais(journalDuCli)
      // Jumeau : le relais d'un AUTRE appel, vivant lui aussi, reste en vie.
      const voisin = fauxRelais(join(dirname(journalDuCli), 'autre-appel.stdout.jsonl'))
      vivants.push(survivant, voisin)
      await attendreQue(() => survivant.pid && voisin.pid)

      const { appels, issue, message, activeChatTurns } = await app.redemarrer(
        () => 'jamais rejoué',
        (vie) => vie.activeChatTurns.abort(app.id, 'user')
      )

      expect(appels).toEqual([])
      expect(message.status).toBe('cancelled')
      expect(issue).toMatchObject({ repris: true })
      expect(activeChatTurns.get(app.id)).toBeUndefined()
      await attendreQue(() => survivant.exitCode !== null || survivant.signalCode !== null)
      expect(voisin.exitCode ?? voisin.signalCode).toBeNull()
    },
    90_000
  )
})

describe('reprise d’un tour de chat dont le modèle ne répond plus', () => {
  const DEBUT = 'Je commence le travail, je lis les fichiers…'
  const MUET: SilenceDuModele = { cause: 'modele-muet', silenceMs: 245_000, gestes: [] }
  const sortie = [
    { type: 'system', subtype: 'init', session_id: 'sess-muette', model: 'claude-opus-5-5' },
    // Sans la preuve de ce geste, le tour serait redemandé pour avoir annoncé sans agir.
    {
      type: 'assistant',
      message: {
        id: 'm0',
        content: [
          { type: 'tool_use', id: 't0', name: 'Bash', input: { command: 'node ranger.mjs' } }
        ]
      }
    },
    {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 't0', content: 'rangé' }] }
    },
    { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: DEBUT }] } }
  ]
    .map((ligne) => JSON.stringify(ligne))
    .join('\n')

  async function seTaire(constat: SilenceDuModele) {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    // Aucun reçu de sortie : le programme vit toujours, il n'écrit plus.
    writeFileSync(app.dernierAppel(), `${sortie}\n`, 'utf8')
    suivi.constat = constat
    return app
  }

  it('une relance dans la même session, sur le même compte, à la suite du texte déjà montré', async () => {
    const app = await seTaire(MUET)
    const { appels, issue, message } = await app.redemarrer(() => finir('Voilà la suite.'))

    expect(parcours(appels)).toEqual(['claude/A'])
    expect(appels[0].options).toMatchObject({ resumeSessionId: 'sess-muette', relanceDuMuet: true })
    expect(appels[0].contenu).toContain('Ne refais aucun geste déjà fait')
    expect(appels[0].contenu).not.toContain('Range le module')
    expect(message.status).toBe('completed')
    expect(message.content.match(/Je commence le travail/gu)).toHaveLength(1)
    expect(message.content).toMatch(/Je commence le travail[^]*Voilà la suite\./u)
    expect(issue).toMatchObject({ ok: true })
  }, 30_000)

  it('second silence : le tour finit avec la cause, et « continue » retrouve la session', async () => {
    const app = await seTaire(MUET)
    const { appels, message, lancer } = await app.redemarrer(({ options }) =>
      options.relanceDuMuet
        ? new ModeleMuet({
            provider: 'claude',
            silence: { ...MUET, dejaRelance: true },
            session: 'sess-muette'
          })
        : finir('Repris.')
    )
    expect(appels).toHaveLength(1)
    expect(message.status).toBe('failed')
    expect(message.content).toContain('Je commence le travail')
    expect(JSON.stringify(message)).toContain('après une relance dans la même session')

    await lancer(undefined, [{ role: 'user', content: 'continue' }], app.id)
    expect(appels[1].options.resumeSessionId).toBe('sess-muette')
  }, 30_000)

  it('un envoi sans réponse confirmée : aucun appel, la main est rendue en le disant', async () => {
    const app = await seTaire({ ...MUET, gestes: ['git push origin main'] })
    const { appels, message } = await app.redemarrer(() => finir('Jamais.'))
    expect(appels).toEqual([])
    expect(message.status).toBe('failed')
    expect(JSON.stringify(message)).toContain('git push origin main')
  }, 30_000)

  it('programme mort : aucun appel, le tour se clôt', async () => {
    const app = await seTaire({ cause: 'processus-mort', silenceMs: 30_000, gestes: [] })
    const { appels, message } = await app.redemarrer(() => finir('Jamais.'))
    expect(appels).toEqual([])
    expect(message.status).toBe('failed')
    expect(JSON.stringify(message)).toContain('sans rendre de résultat')
  }, 30_000)

  it('réponse déjà écrite, programme qui ne sort pas : elle est rendue telle quelle', async () => {
    const app = await seTaire({ cause: 'resultat-ecrit', silenceMs: 25_000, gestes: [] })
    const fin = finir('Voilà la réponse.')
    const dit = { type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: fin }] } }
    writeFileSync(
      app.dernierAppel(),
      `${sortie}\n${JSON.stringify(dit)}\n${reponseClaude(fin)}\n`,
      'utf8'
    )
    const { appels, message } = await app.redemarrer(() => finir('Jamais.'))
    expect(appels).toEqual([])
    expect(message.status).toBe('completed')
    expect(message.content).toContain('Module rangé')
  }, 30_000)

  it('l’app fermée une 2e fois pendant la relance : la fin est recollée au début', async () => {
    const app = monterLApp()
    await app.mourirPendantLAppel()
    writeFileSync(app.dernierAppel(), `${sortie}\n`, 'utf8')
    const { turnId } = app.reponse()
    const premier = app.lignes().find((l) => l.kind === 'provider-journal')!
    const racine = dirname(String(premier.journalPath))
    const relance = join(racine, 'relance.stdout.jsonl')
    journal.appendTurnEvent(racine, app.id, turnId!, {
      ...premier,
      token: 'relance',
      journalPath: relance
    })
    await journal.attendreEcrituresJournal()
    journal.flushAllTurnJournals()
    writeFileSync(relance, `${reponseClaude(finir('Voilà la suite.'))}\n`, 'utf8')
    writeSurvivableExit(relance, 0)

    const { appels, message } = await app.redemarrer(() => finir('Jamais.'))
    expect(appels).toEqual([])
    expect(message.status).toBe('completed')
    expect(message.content).toMatch(/Je commence le travail[^]*Voilà la suite\./u)
  }, 30_000)
})
