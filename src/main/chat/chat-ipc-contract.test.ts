import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it, vi } from 'vitest'
import { fenetre, intrus, pontDeLaFenetre } from './electron-simule.test-helpers'
import { canauxDuTourEnCours, donneesJetables } from './banc-des-canaux.test-helpers'
import { bancDuTour } from './banc-du-tour-de-chat.test-helpers'
import { AgentPilot, type PilotEvent } from '../agent-pilot/agent-pilot'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'
import {
  affectations,
  appelUnique,
  auChargement,
  chercher,
  evaluer,
  lireLeCode,
  nomDe,
  nomDonneA,
  option
} from '../app/structure-du-code.test-helpers'
import type { ContexteIpcChat } from '../index'
import { registerModelesEtTopologieIpc } from '../ipc/chat-modeles-et-topologie'
import { registerOrchestrateIpc } from '../ipc/chat-orchestrate'
import { registerConversationsIpc } from '../ipc/conversations'
import { registerModelsIpc } from '../ipc/models'
import type { ExecutionUsageSnapshot } from '../orchestration/execution-supervisor'
import type { Attachment } from '../providers/types'
import { ConversationStore } from '../store/conversations'
import type { WorkflowProfilesFile } from '../workflow/workflow-profiles'

const demarrage = vi.hoisted(() => ({ workflows: undefined as unknown }))
vi.mock('../workflow/workflow-profiles', async (importer) => {
  const vrai = await importer<typeof import('../workflow/workflow-profiles')>()
  return { ...vrai, seedDefaultWorkflows: () => demarrage.workflows ?? vrai.seedDefaultWorkflows() }
})

const ecran = fenetre()
const rafraichis = (broadcast: ReturnType<typeof vi.fn>): string[] =>
  broadcast.mock.calls.filter(([e]) => e.type === 'refresh').map(([e]) => e.scope)
const depense = (usage: Partial<ExecutionUsageSnapshot>): ExecutionUsageSnapshot => ({
  quoteId: 'devis',
  startedCalls: 1,
  completedCalls: 1,
  failedCalls: 0,
  activeCalls: 0,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 0,
  totalTokens: 120,
  freshTokens: 120,
  knownCostUsd: 1,
  unpricedCalls: 0,
  unmeteredCalls: 0,
  tokenCoverage: 'complete',
  ...usage
})

/** `index.ts` démarre l'app dès l'import : ses fonctions se jouent une par une, avec les voisins donnés. */
const index = lireLeCode('src/main/index.ts')
function jouable<F>(noeud: ts.Node | undefined, voisins: Record<string, unknown>): F {
  if (!noeud) throw new Error('fonction absente de index.ts')
  return evaluer(noeud as ts.Expression, voisins) as F
}

/*
 * CE QUI NE DOIT PAS REVENIR : ces assertions lisent le code, parce qu'elles l'interdisent. Une surface
 * retirée ne s'exécute pas ; seul son nom, s'il reparaît, dit qu'elle est de retour.
 */
describe('surfaces retirées', () => {
  const LEGACY_CHAT_MARKERS = [
    "ipcMain.handle('chat:send'",
    "ipcRenderer.invoke('chat:send'",
    "ipcRenderer.on('chat:delta'",
    'guardMessages',
    'listProviders',
    'chat:providers',
    'router:delete-credential'
  ]
  const lire = (chemin: string): string => readFileSync(join(process.cwd(), chemin), 'utf8')
  const pont = lire('src/preload/index.ts') + lire('src/preload/index.d.ts')
  const main = sourceProcessPrincipal()
  const presents = (source: string): string[] =>
    LEGACY_CHAT_MARKERS.filter((marque) => source.includes(marque))

  it('l’ancien chat direct ne revient ni dans l’app ni dans le pont', () => {
    expect(presents("ipcMain.handle('chat:send', () => undefined)")).toHaveLength(1)
    expect(presents(main + pont)).toEqual([])
  })

  /*
   * PLUS AUCUN TRI DE SUJET AVANT L'ENVOI (retire le 2026-10-17, « enleve le mecanisme
   * qui redirige vers une autre conv quand on change de sujet c invasif je sais gerer »).
   * Un modele decidait a chaque envoi si le message ouvrait un autre sujet, creait un fil neuf et y
   * emmenait l'utilisateur. Ce temoin garde le canal ferme : le message reste dans le fil ecrit.
   */
  it('aucun tri de sujet, aucun mode d’autorité', () => {
    expect(pont).not.toContain('routeConversationMessage')
    expect(main).not.toContain("'os:conversations:routeMessage'")
    expect(pont).not.toContain('authorityMode')
  })
})

it('le pont envoie chaque geste du chat sur son canal', async () => {
  const { api, envois } = await pontDeLaFenetre()
  const messages = [{ role: 'user', content: 'Corrige' }]
  await api.conversation('fil')
  await api.pilotChat(messages, 'fil')
  await api.models(true)
  await api.workflowProfileNotice()
  await api.workflowProfileAcknowledgeNotice(3)
  expect(envois).toEqual([
    ['os:conversation', 'fil'],
    ['os:pilotChat', messages, 'fil'],
    ['os:models:list', true],
    ['os:workflowProfiles:notice'],
    ['os:workflowProfiles:acknowledgeNotice', 3]
  ])
})

describe('la liste des fils', () => {
  function monter() {
    const conversations = new ConversationStore(() => 1)
    const broadcast = vi.fn()
    registerConversationsIpc({
      os: { conversations },
      broadcast,
      corbeille: { jeter: async () => true },
      etatDeReprise: () => undefined
    } as never)
    return { conversations, broadcast }
  }

  it('la liste part sans les messages, un fil s’ouvre entier', async () => {
    const { conversations } = monter()
    const { id } = conversations.create({ title: 'Fil', provider: 'claude' })
    conversations.append(id, { role: 'user', content: 'un long message' })
    const liste = await ecran('os:conversations')
    expect(liste).toMatchObject([{ id, title: 'Fil' }])
    expect(liste).not.toHaveProperty('0.messages')
    expect(await ecran('os:conversation', id)).toMatchObject({
      messages: [{ content: 'un long message' }]
    })
  })

  /*
   * VÉCU le 2026-08-24 : un appel mal forme a persiste une conversation sans `title` ni `provider`, que le
   * chargeur refuse ensuite : l'app est devenue inbootable, 1175 conversations inaccessibles.
   */
  it('un fil mal formé est refusé avant toute écriture', async () => {
    const { conversations, broadcast } = monter()
    for (const demande of ['Fil', { title: 'Fil' }, { title: 3, provider: 'claude' }, undefined])
      await expect(ecran('os:conversations:create', demande)).rejects.toThrow('string attendue')
    expect(conversations.list()).toEqual([])
    expect(broadcast).not.toHaveBeenCalled()
    await ecran('os:conversations:create', { title: 'Fil', provider: 'claude' })
    expect(conversations.list()).toMatchObject([{ title: 'Fil', provider: 'claude' }])
    expect(rafraichis(broadcast)).toEqual(['conversations'])
  })

  it('un seul effaceur, pour l’écran et pour l’agent : rien d’un fil ne survit aux 30 jours', async () => {
    const pose = appelUnique(index, 'CorbeilleDesConversations')
    const corbeille = nomDonneA(pose)
    const partis: unknown[][] = []
    const note =
      (quoi: string) =>
      (...args: unknown[]): void =>
        void partis.push([quoi, ...args])
    const effacer = jouable<(id: string) => Promise<void>>(option(pose, 'effacerFichiers'), {
      turnJournalRoot: 'journaux',
      removeConversationArtifacts: note('artefacts'),
      causalTrace: { deleteConversation: note('trace') },
      deletePromptCalls: note('appels'),
      removeConversationTurnJournals: note('journaux'),
      removeConvActivity: note('activité'),
      oublierGenes: note('gênes'),
      fichesDeDemande: { retirerLeFil: note('fiches') }
    })
    await effacer('fil')
    expect(partis.sort()).toEqual([
      ['activité', 'fil'],
      ['appels', 'fil'],
      ['artefacts', 'fil'],
      ['fiches', 'fil'],
      ['gênes', 'fil'],
      ['journaux', 'journaux', 'fil'],
      ['trace', 'fil']
    ])
    const [pourLAgent, ...autres] = affectations(index, 'bus.corbeille')
    expect(autres).toEqual([])
    expect([nomDe(pourLAgent!.right), auChargement(pourLAgent!)]).toEqual([corbeille, true])
    const canaux = appelUnique(
      lireLeCode('src/main/ipc/chat-conversations-et-board.ts'),
      'registerConversationsIpc'
    )
    expect(nomDe(option(canaux, 'corbeille') as ts.Expression)).toBe(corbeille)
    expect(auChargement(appelUnique(index, `${corbeille}.programmerPurge`))).toBe(true)
  })
})

describe('le tour de chat', () => {
  it('enregistre une dépense réglée après la réponse, et prévient l’écran des travaux', async () => {
    const { jouer, reglerApresCoup, broadcast, cost, traces } = bancDuTour()
    await jouer('Relis')
    broadcast.mockClear()
    const avant = traces.length
    reglerApresCoup(depense({ knownCostUsd: 2.5 }))
    expect(cost.budgetStatus()).toMatchObject({ turns: 1, pricedSpendUsd: 2.5 })
    expect(traces.length).toBeGreaterThan(avant)
    expect(rafraichis(broadcast)).toEqual(['workflows'])
    // Le même règlement répété n'est pas une dépense de plus.
    reglerApresCoup(depense({ knownCostUsd: 2.5 }))
    expect(cost.budgetStatus()).toMatchObject({ pricedSpendUsd: 2.5 })
  })

  it('une veille en lecture seule part avec son profil et sans commande', async () => {
    const { lancer, fil, exec } = bancDuTour()
    const chat = vi.spyOn(AgentPilot.prototype, 'chat').mockResolvedValue(undefined)
    try {
      const demande = [{ role: 'user' as const, content: 'Trie' }]
      const veille = { background: true, readOnly: true, maxIterations: 1 }
      await lancer(undefined, demande, fil, undefined, undefined, veille)
      expect(chat.mock.calls[0]![12]).toMatchObject({ systemProfile: 'watchdog-read-only' })
      const pilote = chat.mock.contexts[0] as unknown as { bus: { catalog(): unknown[] } }
      expect(pilote.bus.catalog()).toEqual([])
      expect(exec).not.toHaveBeenCalled()
    } finally {
      chat.mockRestore()
    }
  })

  it('les pièces d’une commande restent hors de l’écran et du fil', async () => {
    const { jouer, diffuses, conversations, fil } = bancDuTour()
    const piece: Attachment = {
      name: 'capture.png',
      mimeType: 'image/png',
      size: 6,
      kind: 'image',
      content: 'U0VDUkVU'
    }
    const resultat = {
      kind: 'result',
      name: 'capture',
      ok: true,
      iteration: 0,
      callId: 'c1',
      attachments: [piece]
    } as unknown as PilotEvent
    await jouer('Regarde', [resultat, { kind: 'done', text: 'Vu.' }])
    expect(diffuses().map((e) => e.kind)).toContain('result')
    expect(JSON.stringify(diffuses())).not.toContain(piece.content)
    expect(JSON.stringify(conversations.get(fil))).not.toContain(piece.content)
  })

  /*
   * Defaut constate le 2026-08-30 : « j'ecris dans cette conversation, ca ne la met pas tout en
   * haut ». Seul le fil etait rafraichi au debut du tour ; la barre laterale gardait donc un
   * `lastUserMessageAt` perime jusqu'a la FIN du tour.
   */
  it('l’envoi d’un message rafraîchit le fil puis la LISTE, et la fin rafraîchit la liste', async () => {
    const { lancer, chat, fil, broadcast } = bancDuTour()
    let auDepart: string[] = []
    chat.mockImplementationOnce(async (...appel) => {
      auDepart = rafraichis(broadcast)
      broadcast.mockClear()
      ;(appel[1] as (e: PilotEvent) => void)({ kind: 'done', text: 'Fini.' })
    })
    await lancer(undefined, [{ role: 'user', content: 'Corrige' }], fil)
    expect(auDepart).toEqual(['chat', 'conversations'])
    expect(rafraichis(broadcast)).toContain('conversations')
  })
})

describe('une directive envoyée pendant un tour', () => {
  const image: Attachment = {
    name: 'capture.png',
    mimeType: 'image/png',
    size: 4,
    kind: 'image',
    content: 'iVBORw0KGgo='
  }

  it('hors tour, elle est refusée et n’attend nulle part', async () => {
    const { injecter, pendingDirectives } = canauxDuTourEnCours()
    expect(await injecter('Plus vite')).toEqual({ ok: false, motif: 'hors-tour' })
    expect(pendingDirectives.size).toBe(0)
  })

  it('un tour qui s’enregistre juste après le clic la reçoit quand même', async () => {
    const { injecter, ouvrirUnTour, pendingDirectives, fil } = canauxDuTourEnCours()
    const envoi = injecter('Plus vite')
    ouvrirUnTour()
    expect(await envoi).toMatchObject({ ok: true })
    expect(pendingDirectives.get(fil)).toEqual(['Plus vite'])
  })

  it('l’accusé part sans attendre que le tour la lise', async () => {
    const { injecter, ouvrirUnTour, pendingDirectives, fil } = canauxDuTourEnCours()
    ouvrirUnTour()
    expect(await injecter('Plus vite')).toMatchObject({ ok: true })
    // Toujours en file : personne ne l'a lue, et l'écran a déjà sa réponse.
    expect(pendingDirectives.get(fil)).toEqual(['Plus vite'])
  })

  it('ses pièces partent sur le disque et leur chemin suit le texte ; une image seule est un message', async () => {
    const { injecter, ouvrirUnTour, pendingDirectives, fil } = canauxDuTourEnCours()
    ouvrirUnTour()
    expect(await injecter('Comme ça', [image])).toMatchObject({ ok: true })
    expect(await injecter('', [image])).toMatchObject({ ok: true })
    const [avecTexte, sansTexte] = pendingDirectives.get(fil)!
    expect(avecTexte).toMatch(/^Comme ça[\s\S]*capture\.png/)
    expect(sansTexte).toMatch(/^\(image envoyée sans texte\)[\s\S]*capture\.png/)
    // Le pendant : ni texte ni image, il n'y a pas de message.
    expect(await injecter('  ', [])).toEqual({ ok: false, motif: 'vide' })
    await expect(injecter('Comme ça', ['pas une pièce'] as never)).rejects.toThrow()
    expect(pendingDirectives.get(fil)).toHaveLength(2)
  })

  /*
   * Turn 6d0e352f : « /judge mon watchdog » envoyé pendant un tour a été collé dans le fil comme simple
   * phrase, la skill n'a jamais été chargée. Refusée ici, elle repart en message normal.
   */
  it('une commande de skill est rendue à l’écran, sauf jointe à une image', async () => {
    const { injecter, ouvrirUnTour, pendingDirectives, textes } = canauxDuTourEnCours()
    ouvrirUnTour()
    expect(await injecter('/judge mon watchdog')).toEqual({
      ok: false,
      motif: 'commande',
      commande: 'judge'
    })
    expect([pendingDirectives.size, textes().includes('/judge mon watchdog')]).toEqual([0, false])
    expect(await injecter('/judge mon watchdog', [image])).toMatchObject({ ok: true })
  })

  it('le tour la lit une seule fois', () => {
    const pendingDirectives = new Map([['fil', ['Plus vite', 'Et le titre']]])
    const broadcast = vi.fn()
    const vider = jouable<(fil: string) => string[]>(
      chercher(index, ts.isFunctionDeclaration).find(
        (f) => f.name?.text === 'drainPendingDirectives'
      ),
      {
        pendingDirectives,
        broadcast,
        // La file sur disque a ses propres tests ; ici, elle ne retient rien.
        solderOrientationsDuFil: (_fil: string, textes: string[]) => textes
      }
    )
    expect(vider('fil')).toEqual(['Plus vite', 'Et le titre'])
    expect(vider('fil')).toEqual([])
    expect(rafraichis(broadcast)).toEqual(['directives'])
  })

  it('arrivée trop tard, elle ne survit pas au tour : elle revient à l’écran', async () => {
    donneesJetables()
    const { lancer, chat, fil, broadcast, pendingDirectives } = bancDuTour()
    chat.mockImplementationOnce(async (...appel) => {
      ;(appel[1] as (e: PilotEvent) => void)({ kind: 'done', text: 'Fini.' })
      pendingDirectives.set(fil, ['Plus vite'])
    })
    await lancer(undefined, [{ role: 'user', content: 'Corrige' }], fil)
    expect(pendingDirectives.size).toBe(0)
    expect(broadcast).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'directives-orphelines', convId: fil, textes: ['Plus vite'] })
    )
  })
})

describe('le run direct (os:orchestrate)', () => {
  type Cycle = (evenement: { stage: string; runId: string }) => void
  type Regler = (usage: ExecutionUsageSnapshot) => void
  const cloture = (runId: string) => ({
    stage: 'closure',
    runId,
    timestampMs: 1,
    closure: { status: 'green', totalDurationMs: 1, totalCostUsd: 1 }
  })

  /** Le vrai canal ; `run` joue ce que ferait le moteur, avec ses rappels nommés. */
  async function lancer({
    projectPath,
    reprise,
    run = () => undefined
  }: {
    projectPath?: string
    reprise?: { runId: string }
    run?: (rappels: { cycle: Cycle; regler: Regler; oublier: ReturnType<typeof vi.fn> }) => void
  } = {}) {
    const racine = donneesJetables()
    const conversations = new ConversationStore(() => 1)
    const { id } = conversations.create({ title: 'Ticket', provider: 'claude', projectPath })
    const broadcast = vi.fn()
    const oublier = vi.fn()
    const runTask = vi.fn(async (...args: unknown[]) => {
      run({ cycle: args[11] as Cycle, regler: args[13] as Regler, oublier })
      return {
        result: 'Fini.',
        valid: true,
        gateBlocked: false,
        gateReasons: [],
        phaseOutputs: [],
        costUsd: 0,
        usage: depense({ knownCostUsd: null, unpricedCalls: 1 })
      }
    })
    const choix = { provider: 'claude', model: 'fable' }
    const os = {
      conversations,
      roles: { getCatalog: () => [], getBinding: () => choix },
      waitUntilReady: async () => undefined,
      captureOrchestrationRuntime: () => ({ roles: { orchestrator: choix, subagent: choix } }),
      resumableOrchestrationForTask: () =>
        reprise ? { ...reprise, phaseOutputs: [], updatedAt: 1 } : null,
      forgetResumableOrchestration: oublier,
      runTask
    }
    registerOrchestrateIpc({
      broadcast,
      bus: {
        os,
        broadcast,
        registerOrchestration: () => new AbortController(),
        clearOrchestration: vi.fn(),
        observeOutcomeLearning: async () => undefined
      },
      causalTrace: { readConversation: () => [], nextSequence: () => 0, append: (e: unknown) => e },
      os,
      dossierDuTour: () => 'le-dossier-du-fil',
      ledger: { append: vi.fn() },
      parisDePhase: new Map(),
      turnJournalRoot: racine
    } as unknown as ContexteIpcChat)
    const rendu = ecran('os:orchestrate', 'Traite le ticket', id)
    return { id, rendu, runTask, oublier, broadcast }
  }

  it('n’oublie le travail interrompu qu’une fois le nouveau run né sous un autre nom', async () => {
    const avant = vi.fn()
    const { rendu, oublier } = await lancer({
      reprise: { runId: 'ancien' },
      run: ({ cycle, oublier }) => {
        avant(oublier.mock.calls.length)
        cycle(cloture('nouveau'))
        cycle(cloture('nouveau'))
      }
    })
    expect(await rendu).toMatchObject({ ok: true })
    expect(avant).toHaveBeenCalledWith(0)
    expect(oublier.mock.calls).toEqual([['ancien']])

    // Le même run qui continue garde son acquis.
    const suite = await lancer({
      reprise: { runId: 'ancien' },
      run: ({ cycle }) => cycle(cloture('ancien'))
    })
    await suite.rendu
    expect(suite.oublier).not.toHaveBeenCalled()
  })

  it('une dépense réglée après la clôture prévient l’écran ; avant, il n’y a rien à corriger', async () => {
    let regler!: Regler
    const { id, rendu, broadcast } = await lancer({
      run: (rappels) => {
        regler = rappels.regler
        regler(depense({}))
        rappels.cycle(cloture('run'))
      }
    })
    await rendu
    const annonces = () => broadcast.mock.calls.filter(([e]) => e.type === 'orchestrate-usage')
    expect(annonces()).toEqual([])
    regler(depense({ knownCostUsd: 3 }))
    expect(annonces()).toEqual([[{ type: 'orchestrate-usage', convId: id }]])
  })

  it('le run reçoit le dossier du fil : sa copie vit dans ce dépôt', async () => {
    const { rendu, runTask } = await lancer()
    await rendu
    expect(runTask.mock.calls[0]![17]).toEqual({ workspace: 'le-dossier-du-fil' })
  })

  it('un fil dont le dossier a disparu est refusé avant de lancer le run', async () => {
    const { rendu, runTask } = await lancer({ projectPath: 'C:\\dossier-disparu-du-banc' })
    await expect(rendu).rejects.toThrow('dossier-disparu-du-banc')
    expect(runTask).not.toHaveBeenCalled()
  })

  it('une issue sans prix dit « inconnu », pas zéro', async () => {
    const { rendu } = await lancer()
    expect(await rendu).toMatchObject({ result: { knownCostUsd: null, unpricedCalls: 1 } })
  })
})

describe('le catalogue des modèles', () => {
  it('sert le cache tout de suite, et forcé, retient les tours jusqu’au catalogue frais', async () => {
    let modeles = ['ancien']
    let finir!: () => void
    const refresh = vi.fn(
      () => new Promise<void>((suite) => (finir = () => ((modeles = ['frais']), suite())))
    )
    const setTaskReadiness = vi.fn((pret: Promise<unknown>) => void pret.catch(() => undefined))
    const synchroniserFabric = vi.fn()
    registerModelsIpc({
      os: { setTaskReadiness },
      modelCatalog: { refresh, current: () => modeles },
      lireModeles: () => modeles,
      lireTopologie: () => ({ subagents: [], panels: {} }),
      synchroniserFabric
    } as never)
    expect(await ecran('os:models:list')).toEqual(['ancien'])
    expect(refresh).not.toHaveBeenCalled()

    const force = ecran('os:models:list', true)
    expect(refresh).toHaveBeenCalledWith(true)
    // La barrière est posée pendant que la découverte est encore en vol.
    expect(setTaskReadiness).toHaveBeenCalledOnce()
    finir()
    expect(await force).toEqual(['frais'])
    expect(synchroniserFabric).toHaveBeenCalledOnce()
    await expect(intrus('os:models:list')).rejects.toThrow('expéditeur refusé')
  })

  it('un catalogue découvert remet les modèles locaux et prévient l’écran', () => {
    const applyFabricSummaries = vi.fn()
    const broadcast = vi.fn()
    const setCatalog = vi.fn()
    const appliquer = jouable<(modeles: unknown[]) => void>(
      option(appelUnique(index, 'ModelCatalogRefresher'), 'onApply'),
      {
        agentModels: [],
        agentTopology: undefined,
        applyFabricSummaries,
        fabricControlPlane: { list: () => ['machine'] },
        broadcast,
        os: { roles: { setCatalog, all: () => ({}) }, setTaskReadiness: vi.fn() }
      }
    )
    appliquer(['frais'])
    expect(applyFabricSummaries).toHaveBeenCalledWith(['machine'])
    expect(setCatalog).toHaveBeenCalledWith(['frais'])
    expect(rafraichis(broadcast)).toEqual(['roles'])
  })
})

describe('un workflow imposé puis cassé', () => {
  it('le refus est dit dans le chat, et attend un écran encore fermé', async () => {
    const casse = {
      id: 'casse',
      name: 'Cassé',
      graph: { entry: 'absent', nodes: [{ id: 'build-1', phase: 'build' }], edges: [] }
    }
    // Remis tel quel au démarrage : la relecture du disque écarte d'elle-même un schéma cassé.
    demarrage.workflows = { profiles: [casse], activeId: casse.id } as WorkflowProfilesFile
    const broadcast = vi.fn()
    const setActiveWorkflow = vi.fn()
    registerModelesEtTopologieIpc({
      agentModels: [],
      agentModelsReady: Promise.resolve(),
      broadcast,
      bus: {},
      os: { setActiveWorkflow }
    } as unknown as ContexteIpcChat)
    const avis = (await ecran('os:workflowProfiles:notice')) as { id: number; text: string }
    expect(avis.text).toContain(casse.name)
    expect(broadcast).toHaveBeenCalledWith({ type: 'toast', text: avis.text, noticeId: avis.id })
    expect(setActiveWorkflow).toHaveBeenCalledWith(undefined)
    expect(await ecran('os:workflowProfiles:acknowledgeNotice', avis.id)).toBe(true)
    expect(await ecran('os:workflowProfiles:notice')).toBeNull()
  })
})
