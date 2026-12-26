/**
 * UN TOUR DE CHAT, DE SA RÉCEPTION À L'ENVOI DE SON TRAVAIL — sur l'assemblage réel.
 *
 * Le vrai `AutowinOS`, le vrai pilote, les vraies commandes, la vraie copie de fil et la vraie
 * publication travaillent sur un dépôt jetable, dont le distant est un dépôt nu du même dossier. Seul
 * le modèle est simulé, jusqu'au geste de son contrôle d'écriture, qui demande la copie par fichier
 * comme le fait Claude. Chaque cas se juge sur ce qui a bougé : le dossier partagé, sa branche, le
 * distant, et ce que le fil dit à la personne.
 *
 * Montage commun aux suites `fin-de-tour.*.test.ts`. Une seule suite de quinze minutes retenait tout
 * l'envoi pendant que trois places sur quatre attendaient : ses cas, indépendants, sont répartis.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, vi } from 'vitest'
import {
  NOM_DEMANDE_DE_COPIE,
  NOM_REPONSE_DE_COPIE,
  type ReponseDeCopie
} from '../../shared/copie-a-la-demande'
import { AgentPilot } from '../agent-pilot/agent-pilot'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { creerSuiviDesPublications } from '../git/publications-en-vol'
import { AppCommandBus } from '../commands/commands'
import { armerCopieALaDemande } from '../copies/copie-a-la-demande-app'
import { dossierDeLectureDuFil } from '../conversations/bascule-dossier-conversation'
import { creerLeDossierDuTour } from '../ipc/chat-dossier-du-tour'
import { demarrerLeMenageDuChat } from '../ipc/chat-menage'
import type { ReparationDuRefus } from '../ipc/chat-boites'
import { creerLeTourDuChat } from '../ipc/chat-tour'
import {
  creerDepotJetable,
  demonterOs,
  monterOsReel,
  type DepotJetable
} from '../orchestration/e2e-chaine.harness'
import {
  ProviderCallError,
  type Message,
  type ProviderAdapter,
  type SendOptions,
  type SendResult,
  type StreamChunk
} from '../providers/types'
import { attendreEcrituresJournal } from '../runs/turn-journal'
import { reprisesDePublication } from '../verify/controles-de-publication'
import { ActiveChatTurns } from './active-chat-turns'
import { creerAvisAvantTour } from './avis-avant-tour'
import { createRunPilotChat } from './run-pilot-chat'

// fix-ok: l'app abandonne la photo du début de tour après 5 s, et rien ne part alors ; sur un poste chargé,
// ce banc jugeait la charge et pas la règle. Seul ce délai change ici.
vi.mock('./chat-turn-publication', async (importer) => {
  const reel = await importer<typeof import('./chat-turn-publication')>()
  return {
    ...reel,
    photographierDebutDeTour: (dossier: string) =>
      reel.photographierDebutDeTour(dossier, undefined, undefined, 60_000)
  }
})
vi.mock('../copies/demande-finie', async (importer) => {
  const reel = await importer<typeof import('../copies/demande-finie')>()
  return {
    noterLaDemandeFinie: (entree: Parameters<typeof reel.noterLaDemandeFinie>[0]) =>
      reel.noterLaDemandeFinie({ ...entree, delaiMaxMs: 60_000 })
  }
})
vi.mock('electron', () => ({
  app: {
    getPath: () => '',
    getAppPath: () => '',
    isPackaged: false,
    getVersion: () => '0.0.0',
    on: vi.fn()
  },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  Notification: class {},
  shell: {}
}))

// Un dépôt, son distant, une copie et leurs commandes git par cas.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 60_000 })

export const FICHIER = 'facture.txt'
export const AVANT = 'total : 10\n'
export const APRES = 'total : 12\n'
export const CLOTURE = [
  'Le total de la facture est corrigé.',
  '',
  '✅ Fait',
  '1. Total corrigé dans facture.txt.',
  '',
  '📍 Maintenant',
  'Le total vaut 12.',
  '',
  '⏳ Reste à faire',
  'Relire les autres factures.',
  '',
  '👉 Recommandé',
  'Relis les autres factures.',
  'AUTOWIN_PROMPT_V1: [80] Relis les autres factures.'
].join('\n')

/** Ce que fait le modèle pendant UN appel, puis ce qu'il répond. */
export interface Appel {
  ecrit?: string
  outils?: string[]
  dit: string
  /** Le modèle diffuse le texte avant de rendre la réponse complète. */
  diffuse?: boolean
  /** Le flux se rompt une fois le texte reçu. */
  rompu?: boolean
  /** Attendu avant la réponse : le tour reste en cours tant qu'il n'est pas rendu. */
  pendant?: () => Promise<unknown>
  /** Ce que l'agent fait de son travail une fois écrit, avant de répondre (un commit, un push). */
  puis?: (dossier: string) => void
}

class ModeleSimule implements ProviderAdapter {
  // Claude : le seul dont l'app sert les outils directs et ouvre la copie à la première écriture.
  readonly id = 'claude'
  readonly supportsExecution = true
  readonly appels: Appel[] = []
  readonly consignes: string[] = []
  readonly copiesModifiees = new Map<string, string>()
  servir?: (nom: string, args: Record<string, unknown>) => Promise<unknown>
  constructor(private readonly racine: string) {}

  async auth(): Promise<boolean> {
    return true
  }

  async *send(
    messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const rendre = (text: string): SendResult => ({ provider: this.id, text, systemInjected: true })
    // Titre, rangement, ligne de compréhension : des appels annexes, jamais le tour.
    if (!options.execution && options.model === 'petit') return rendre('')
    if (!options.execution) this.consignes.push(messages.map((m) => m.content).join('\n'))
    const appel = options.execution ? corrige('VALIDE') : this.appels.shift()
    if (!appel) throw new Error('appel au modèle de trop : ' + this.consignes.at(-1)?.slice(-400))
    for (const nom of appel.outils ?? []) await this.servir?.(nom, { nom: 'look' })
    await appel.pendant?.()
    if (appel.rompu) {
      yield { delta: appel.dit }
      // Non rejouable : rejouée, la réponse serait effacée puis réécrite, et rien ne resterait coupé.
      throw new ProviderCallError('connexion perdue', { retryable: false })
    }
    if (appel.diffuse) yield { delta: appel.dit }
    if (!appel.ecrit) return rendre(appel.dit)
    // Les battements d'outils du CLI : c'est par eux que le pilote sait ce que le modèle a fait.
    yield { delta: '', status: `Read · ${FICHIER}` }
    const dossier = options.execution?.cwd ?? (await this.dossierDEcriture(options))
    yield { delta: '', status: `Edit · ${FICHIER}` }
    writeFileSync(join(dossier, FICHIER), appel.ecrit, 'utf8')
    appel.puis?.(dossier)
    if (options.execution)
      this.copiesModifiees.set(dossier, readFileSync(join(dossier, FICHIER), 'utf8'))
    return {
      ...rendre(appel.dit),
      executionEvidence: [
        {
          type: 'file_change',
          kind: 'mutation',
          status: 'completed',
          ok: true,
          summary: `${FICHIER} modifié`,
          // Comme le vrai CLI, l'édition nomme son fichier et ses lignes : sans eux, l'envoi ne dépend
          // que des photos git du dépôt, qui manquent sur un poste chargé.
          path: join(dossier, FICHIER),
          workspaceRoot: dossier,
          writtenLineFingerprints: appel.ecrit
            .split('\n')
            .filter((ligne) => ligne.trim())
            .map(exactLineFingerprint)
        },
        {
          type: 'command_execution',
          kind: 'verification',
          status: 'completed',
          ok: true,
          summary: 'total relu',
          command: 'npm test',
          exitCode: 0
        }
      ]
    }
  }

  /** Le geste du contrôle d'écriture du CLI : il demande la copie par fichier, puis y écrit. */
  private async dossierDEcriture(options: SendOptions): Promise<string> {
    const cwd = options.workspaceCwd!
    const dossier = mkdtempSync(join(this.racine, 'controle-'))
    const arreter = await armerCopieALaDemande({
      dossier,
      conversationId: options.conversationId,
      cwd,
      intervalleMs: 5
    })
    try {
      writeFileSync(join(dossier, NOM_DEMANDE_DE_COPIE), '{}')
      const reponse = join(dossier, NOM_REPONSE_DE_COPIE)
      // Aucune conf posée : ce tour n'attend pas de copie, il écrit là où il est.
      if (!existsSync(join(dossier, 'copie-a-la-demande.json'))) return cwd
      await vi.waitFor(() => expect(existsSync(reponse)).toBe(true), { timeout: 30_000 })
      const rendue = JSON.parse(readFileSync(reponse, 'utf8')) as ReponseDeCopie
      if (!rendue.ok) throw new Error(rendue.raison)
      return rendue.chemin
    } finally {
      arreter()
    }
  }
}

const ouverts: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const fermer of ouverts.splice(0)) await fermer()
  vi.restoreAllMocks()
})

/** L'application câblée comme au démarrage (`ipc/chat.ts`), fenêtre et modèle exceptés. */
export async function ouvrirApp(
  options: { copieParFil?: boolean; controle?: boolean; sansDistant?: boolean } = {}
) {
  const jetable: DepotJetable = creerDepotJetable(FICHIER, AVANT)
  const { depot, racine } = jetable
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  if (options.controle) {
    // Le contrôle que ce dépôt déclare : il juge vraiment le contenu qui part.
    writeFileSync(
      join(depot, 'package.json'),
      JSON.stringify({ name: 'jetable', scripts: { test: 'node controle.cjs' } })
    )
    writeFileSync(
      join(depot, 'controle.cjs'),
      `process.exit(/total : 1[02]/.test(require('fs').readFileSync('${FICHIER}', 'utf8')) ? 0 : 1)`
    )
    git(depot, 'add', '.')
    git(depot, 'commit', '-m', 'contrôle')
    git(depot, 'push', '--quiet')
  }
  // Un dépôt purement local, comme après « Créer l'historique local ».
  if (options.sansDistant) git(depot, 'remote', 'remove', 'origin')
  const depart = git(depot, 'rev-parse', 'HEAD')

  const modele = new ModeleSimule(racine)
  const os = await monterOsReel(depot, modele)
  os.setAutoClose(true)
  os.setGitApresFil(true)
  // Les appels annexes partent sur le modèle des sous-agents : le modèle simulé les reconnaît à ce nom.
  os.roles.setBinding('subagent', { provider: modele.id, model: 'petit' })
  const reglage = join(racine, 'copie-par-fil.json')
  writeFileSync(reglage, JSON.stringify({ actif: options.copieParFil ?? true }))
  const bus = new AppCommandBus(os, () => undefined)
  const dossierDuTour = (id?: string): string =>
    dossierDeLectureDuFil(
      id ? os.conversations.get(id)?.projectPath : undefined,
      os.executionWorkspace
    )
  const pilot = new AgentPilot(os.registry, os.roles, bus, undefined, undefined, dossierDuTour, {
    demarrer: (async (lanceur: { exec: NonNullable<ModeleSimule['servir']> }) => {
      modele.servir = lanceur.exec
      return {
        configMcp: () => '{}',
        nomsExposes: () => [],
        arreter: async () => undefined
      }
    }) as never
  })
  const activeChatTurns = new ActiveChatTurns()
  const ajouter = vi.fn()
  const ctx = {
    os,
    bus,
    activeChatTurns,
    appDataRoot: undefined,
    agentModelsReady: Promise.resolve(),
    agentModels: [],
    broadcast: () => undefined,
    dossierDuTour,
    fichesDeDemande: {},
    journalDesBesoins: { noterTour: async () => null },
    mascotteDuBureau: { finDeTour: () => undefined },
    publicationsEnVol: creerSuiviDesPublications()
  }
  const avisAvantTour = creerAvisAvantTour({ fil: os.conversations, rafraichir: () => undefined })
  const lancerTour = createRunPilotChat({
    os,
    pilot,
    bus,
    activeChatTurns,
    causalTrace: {
      preparerEcriture: () => undefined,
      nextSequence: () => 0,
      readConversation: () => [],
      readConversationBestEffort: () => [],
      append: () => undefined
    },
    pendingDirectives: new Map(),
    turnJournalRoot: join(racine, 'tours'),
    isolatedTestInstance: false,
    broadcast: () => undefined,
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: () => undefined,
    watchdogEngine: () => undefined,
    libererLesAvisDAvantTour: (id: string) => avisAvantTour.liberer(id)
  } as never)
  const dossierDuFil = creerLeDossierDuTour(ctx as never, {
    avisAvantTour,
    reglageCopieParFil: () => reglage
  })
  // Vide, aucun tour de réparation ne part ; une suite qui les observe y pose son lanceur.
  const reparationDuRefus: ReparationDuRefus = {}
  const { tourCompteDesReception } = creerLeTourDuChat(
    ctx as never,
    {
      ...dossierDuFil,
      // Un appel annexe au petit modèle, sans effet sur la fin du tour.
      rangerSurLePremierMessage: async () => undefined,
      lancerTour,
      avisAvantTour,
      notifierFinDeTour: () => undefined,
      suiviGitApresFil: { file: { ajouter } },
      suiviDesPlans: {},
      reparationDuRefus,
      planifierLeMenageDesCopies: () => undefined
    } as never
  )
  const { id } = os.conversations.create({ title: 'Factures', provider: modele.id })
  ouverts.push(async () => {
    reprisesDePublication.annuler(id)
    await attendreEcrituresJournal()
    await demonterOs(os, jetable)
  })

  async function tour(
    demande: string,
    appels: Appel[],
    politique: { fond?: boolean; coupee?: boolean } = {}
  ) {
    modele.appels.push(...appels)
    const avant = modele.consignes.length
    const passes = (os.conversations.get(id)?.messages ?? []).map((m) => ({
      role: m.role,
      content: m.content
    }))
    const resultat = await tourCompteDesReception(
      politique.fond ? undefined : ({} as never),
      [...passes, { role: 'user', content: demande }],
      id,
      undefined,
      undefined,
      politique.fond ? { background: true, readOnly: false, maxIterations: 6 } : undefined
    )
    if (!politique.coupee) await publicationFinie()
    return { ...resultat, appels: modele.consignes.slice(avant) }
  }
  /** La publication suit le tour sans le retenir : elle se constate, elle ne se devine pas. */
  async function publicationFinie(): Promise<void> {
    await vi.waitFor(() => expect(ctx.publicationsEnVol.conversations()).toEqual([]), {
      timeout: 180_000
    })
    // L'annonce dans le fil suit le rapport d'une microtâche.
    await new Promise((suite) => setTimeout(suite, 20))
  }
  /** L'app se ferme : les envois qui attendaient leur tour en mémoire ne rendent jamais d'issue. */
  function fermerAvantLEnvoi(): void {
    vi.spyOn(os, 'publishChatTurn').mockReturnValueOnce(new Promise(() => undefined))
  }
  /** Le ménage, `minutes` après un démarrage. Rouverte, l'app n'a plus aucun envoi en mémoire. */
  function passerLeMenage({ rouverte, minutes = 5 }: { rouverte: boolean; minutes?: number }) {
    const publicationsEnVol = rouverte ? creerSuiviDesPublications() : ctx.publicationsEnVol
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      demarrerLeMenageDuChat({ ...ctx, publicationsEnVol } as never, {
        dossierDesRetours: () => join(racine, 'retours-de-tour'),
        dossierDesCopiesDeFil: () => join(racine, 'copies-de-fil'),
        reparationDuRefus,
        suiviDesPlans: {}
      })
      vi.advanceTimersByTime(minutes * 60_000)
    } finally {
      vi.useRealTimers()
    }
    return publicationsEnVol
  }
  return {
    fermerAvantLEnvoi,
    passerLeMenage,
    os,
    bus,
    id,
    modele,
    depot,
    ajouter,
    reparationDuRefus,
    tour,
    publicationFinie,
    /** Où est arrivé le travail : dossier partagé, sa branche, le distant. */
    etat: () => ({
      dossier: readFileSync(join(depot, FICHIER), 'utf8') === APRES,
      branche: git(depot, 'rev-parse', 'HEAD') !== depart,
      distant: git(join(racine, 'origin.git'), 'rev-parse', 'main') !== depart
    }),
    distant: () => git(join(racine, 'origin.git'), 'rev-parse', 'main'),
    copie: () => os.conversations.get(id)?.copieDuFil?.chemin,
    fil: () => os.conversations.get(id)?.messages ?? [],
    /** Ce que l'app a écrit elle-même dans le fil. */
    avis: () =>
      (os.conversations.get(id)?.messages ?? [])
        .filter((m) => m.role === 'assistant' && !m.turnId)
        .map((m) => m.content)
        .join('\n')
  }
}

export const DEMANDE = 'Corrige la facture.'
export const corrige = (dit = CLOTURE): Appel => ({ ecrit: APRES, dit })

// Un refus d'envoyer que seul l'agent du tour a compris, et la ligne par laquelle il le déclare.
export const REFUS = 'Corrige la facture. La mise en ligne, c’est mon boulot, pas le tien.'
export const AUTO =
  "Relis. (Mode auto — dernière demande de l'utilisateur : « Corrige ». Ce message n'a PAS été tapé.)"
export const ligne = (suffixe = ''): string => `${CLOTURE}\nAUTOWIN_BESOIN_V1: nouveau${suffixe}`
export const declaree = ligne(' · envoi interdit')
export const DECLARATION = 'AUTOWIN_BESOIN_V1: nouveau · envoi interdit'
/** Ce qui est arrivé sur le distant : sans copie, la fin du tour y va d'elle-même. */
export const PARTI = { dossier: true, branche: true, distant: true }
export const RETENU = { dossier: true, branche: false, distant: false }
