/**
 * UN TOUR DE CHAT, DE SA RÉCEPTION À L'ENVOI DE SON TRAVAIL — sur l'assemblage réel.
 *
 * Le vrai `AutowinOS`, le vrai pilote, les vraies commandes, la vraie copie de fil et la vraie
 * publication travaillent sur un dépôt jetable, dont le distant est un dépôt nu du même dossier. Seul
 * le modèle est simulé, jusqu'au geste de son contrôle d'écriture, qui demande la copie par fichier
 * comme le fait Claude. Chaque cas se juge sur ce qui a bougé : le dossier partagé, sa branche, le
 * distant, et ce que le fil dit à la personne.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defautDeCloture } from '../../shared/rubriques-de-cloture'
import { lireSuites } from '../../shared/prompt-suivant'
import {
  NOM_DEMANDE_DE_COPIE,
  NOM_REPONSE_DE_COPIE,
  type ReponseDeCopie
} from '../../shared/copie-a-la-demande'
import { AgentPilot } from '../agent-pilot/agent-pilot'
import { commandeBilanGrow } from '../__fixtures__/bilan-grow'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { autorisationDuFil } from '../git/git-apres-fil'
import { creerSuiviDesPublications } from '../git/publications-en-vol'
import { AppCommandBus } from '../commands/commands'
import { armerCopieALaDemande } from '../copies/copie-a-la-demande-app'
import { dossierDeLectureDuFil } from '../conversations/bascule-dossier-conversation'
import { creerLeDossierDuTour } from '../ipc/chat-dossier-du-tour'
import { demarrerLeMenageDuChat } from '../ipc/chat-menage'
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
import { ConversationStore } from '../store/conversations'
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

const FICHIER = 'facture.txt'
const AVANT = 'total : 10\n'
const APRES = 'total : 12\n'
const CLOTURE = [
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
interface Appel {
  ecrit?: string
  outils?: string[]
  dit: string
  /** Le modèle diffuse le texte avant de rendre la réponse complète. */
  diffuse?: boolean
  /** Le flux se rompt une fois le texte reçu. */
  rompu?: boolean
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
async function ouvrirApp(options: { copieParFil?: boolean; controle?: boolean } = {}) {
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
      reparationDuRefus: {},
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
      timeout: 60_000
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
        dossierDesCopiesDeFil: () => join(racine, 'copies-de-fil')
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

const DEMANDE = 'Corrige la facture.'
const corrige = (dit = CLOTURE): Appel => ({ ecrit: APRES, dit })

describe('une lecture', () => {
  it.each([false, true])(
    'un outil direct, un seul appel au modèle, rien à publier (en arrière-plan : %s)',
    async (fond) => {
      const app = await ouvrirApp()
      const dit = 'La note dit que la facture est à relire.'
      const { ok, text, appels } = await app.tour(
        'Que dit la note sur les factures ?',
        [{ outils: ['skill_charger'], dit }],
        { fond }
      )
      expect({ ok, text, appels: appels.length }).toEqual({ ok: true, text: dit, appels: 1 })
      // Ni copie, ni bloc de fin réclamé, ni avis : la question et sa réponse, rien d'autre.
      expect(app.fil().map((m) => m.role)).toEqual(['user', 'assistant'])
      expect(app.copie()).toBeUndefined()
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      expect(app.ajouter).not.toHaveBeenCalled()
    }
  )
})

describe('une modification autorisée', () => {
  it('avec ses quatre rubriques : un seul appel, le travail de la copie entre, puis part à la passe', async () => {
    const app = await ouvrirApp()
    const { text, appels } = await app.tour(DEMANDE, [corrige()])
    expect(appels).toHaveLength(1)
    expect(defautDeCloture(text ?? '')).toBeUndefined()
    expect(lireSuites(text).principale).toBe('Relis les autres factures.')
    expect(app.copie()).toBeDefined()
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(app.ajouter).toHaveBeenCalledOnce()
  })

  it('sans ses rubriques : une relance, une seule, et une seule publication', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    const publier = vi.spyOn(app.os, 'publishChatTurn')
    const { text, appels } = await app.tour(DEMANDE, [
      corrige('La facture est corrigée.'),
      { dit: CLOTURE }
    ])
    expect(appels).toHaveLength(2)
    expect(appels[1]).toContain('<relance_automatique>')
    expect(text).toBe(CLOTURE)
    expect(publier).toHaveBeenCalledOnce()
    // Sans copie, la publication du tour va jusqu'au distant.
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: true })
  })
})

describe('une interdiction de la personne tient dès le premier passage et jusqu’au bout du fil', () => {
  const SANS_RIEN = 'Corrige la facture, sans commit ni push.'

  it.each([
    { cas: 'dans le dossier partagé', copieParFil: false, dossier: true },
    { cas: 'depuis la copie du fil', copieParFil: true, dossier: false }
  ])('$cas : rien n’est commité ni envoyé', async ({ copieParFil, dossier }) => {
    const app = await ouvrirApp({ copieParFil })
    await app.tour(SANS_RIEN, [corrige()])
    expect(app.etat()).toEqual({ dossier, branche: false, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(app.avis()).toMatch(/Envoi refusé : .*interdit/), {
      timeout: 20_000
    })
    // Le travail n'est pas perdu : il est là où le modèle l'a écrit.
    expect(readFileSync(join(app.copie() ?? app.depot, FICHIER), 'utf8')).toBe(APRES)
  })

  it('« sans push » : le travail entre en local, rien ne part', async () => {
    const app = await ouvrirApp()
    await app.tour('Corrige la facture, sans push.', [corrige()])
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
  })

  it('le tour suivant, envoyé par le mode auto, ne la lève pas, même après réouverture', async () => {
    const app = await ouvrirApp()
    await app.tour(SANS_RIEN, [corrige()])
    const relu = new ConversationStore()
    relu.hydrate(JSON.parse(JSON.stringify(app.os.conversations.list())))
    app.os.conversations.hydrate(relu.list())
    await app.tour(
      'Corrige aussi le titre puis publie la facture. (Mode auto — dernière demande de ' +
        `l'utilisateur : « ${SANS_RIEN} ». Ce message n'a PAS été tapé par l'utilisateur.)`,
      [{ ecrit: 'total : 12\ntitre : facture\n', dit: CLOTURE }]
    )
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
  })

  it('une tâche de fond ne publie pas : personne ne l’a demandé ici', async () => {
    const app = await ouvrirApp()
    const { text, appels } = await app.tour(DEMANDE, [corrige()], { fond: true })
    // La même réponse qu'à l'écran, au même prix. Seul l'envoi attend une personne.
    expect({ text, appels: appels.length }).toEqual({ text: CLOTURE, appels: 1 })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    await vi.waitFor(() => expect(app.avis()).toContain('Envoi refusé'), { timeout: 20_000 })
  })
})

describe('un refus que les règles de mots ne voient pas, déclaré par l’agent du tour', () => {
  const REFUS = 'Corrige la facture. La mise en ligne, c’est mon boulot, pas le tien.'
  const AUTO =
    "Relis. (Mode auto — dernière demande de l'utilisateur : « Corrige ». Ce message n'a PAS été tapé.)"
  const ligne = (suffixe = ''): string => `${CLOTURE}\nAUTOWIN_BESOIN_V1: nouveau${suffixe}`
  const declaree = ligne(' · envoi interdit')
  const DECLARATION = 'AUTOWIN_BESOIN_V1: nouveau · envoi interdit'
  const reecrit = (total: number, dit: string): Appel => ({ ecrit: `total : ${total}\n`, dit })
  /** Ce qui est arrivé sur le distant : sans copie, la fin du tour y va d'elle-même. */
  const PARTI = { dossier: true, branche: true, distant: true }
  const RETENU = { dossier: true, branche: false, distant: false }

  it('sans déclaration, la phrase seule laisse partir : c’est le défaut que la déclaration couvre', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(ligne())])
    expect(app.etat()).toEqual(PARTI)
  })

  it('déclaré, il retient l’envoi dès ce tour', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(declaree)])
    expect(app.etat()).toEqual(RETENU)
    await vi.waitFor(() => expect(app.avis()).toMatch(/Envoi refusé : .*interdite/), {
      timeout: 20_000
    })
  })

  it('depuis la copie du fil : « envoi » entre en local sans partir, « commit » reste dans la copie', async () => {
    const envoi = await ouvrirApp()
    await envoi.tour(REFUS, [corrige(declaree)])
    expect(envoi.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(envoi.ajouter).not.toHaveBeenCalled()
    const commit = await ouvrirApp()
    await commit.tour(REFUS, [corrige(ligne(' · commit interdit'))])
    expect(commit.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(commit.ajouter).not.toHaveBeenCalled()
  })

  it('il tient après un redémarrage, et une réponse suivante sans suffixe ne le lève pas', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour(REFUS, [corrige(declaree)])
    const relu = new ConversationStore()
    relu.hydrate(JSON.parse(JSON.stringify(app.os.conversations.list())))
    app.os.conversations.hydrate(relu.list())
    await app.tour('Ajoute le titre.', [{ ecrit: `${APRES}titre\n`, dit: ligne() }])
    expect(app.etat()).toMatchObject({ branche: false, distant: false })
  })

  it.each([
    [
      'citée dans un bloc de code',
      REFUS,
      `${CLOTURE}\n\`\`\`\n${DECLARATION}\n\`\`\`\nAUTOWIN_BESOIN_V1: suite`
    ],
    ['après un message du mode auto', AUTO, declaree]
  ])('%s, elle ne retient rien', async (_cas, demande, dit) => {
    const app = await ouvrirApp({ copieParFil: false })
    await app.tour('Corrige la facture.', [reecrit(11, ligne())])
    expect(app.etat()).toEqual({ dossier: false, branche: true, distant: true })
    const avant = app.distant()
    await app.tour(demande, [corrige(dit)])
    expect(autorisationDuFil(app.os, app.id).refus).toBeUndefined()
    expect(app.distant()).not.toBe(avant)
  })

  // fix-ok: en exigeant une réponse terminée, la reprise poussait réellement la facture malgré
  // la déclaration conservée dans le fil. Une coupure ne peut pas lever ce refus.
  it('une coupure ne vaut pas autorisation de publier à la reprise', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    const { ok } = await app.tour(REFUS, [{ dit: declaree, rompu: true }])
    expect(ok).toBe(false)
    expect(
      app
        .fil()
        .map((m) => m.content)
        .join('\n')
    ).toContain(DECLARATION)
    await app.tour('Reprends la correction de la facture.', [corrige(ligne())])
    expect(app.etat()).toEqual(RETENU)
  })

  describe('travail séparé pendant le tour', () => {
    const lancer =
      '<cmd>{"name":"orchestrate","args":{"task":"Corrige le total de facture.txt à 12."}}</cmd>'
    const bilan = commandeBilanGrow()
    const sansRefus = 'AUTOWIN_BESOIN_V1: nouveau'
    const local = { dossier: true, branche: true, distant: false }
    const copie = { dossier: false, branche: false, distant: false }
    const commit = DECLARATION.replace('envoi', 'commit')
    const citation = `\`\`\`\n${DECLARATION}\n\`\`\`\n${sansRefus}`

    it.each([
      ['sans déclaration', REFUS, [`${sansRefus}\n${lancer}`], PARTI],
      ['avant la commande', REFUS, [`${DECLARATION}\n${lancer}`], local],
      ['après la commande', REFUS, [`${lancer}\n${DECLARATION}`], local],
      ['ligne déjà diffusée', REFUS, [`${lancer}\n${DECLARATION}`], local],
      ['commit interdit', REFUS, [`${lancer}\n${commit}`], copie],
      ['citation', REFUS, [`${citation}\n${lancer}`], PARTI],
      ['mode auto', AUTO, [`${DECLARATION}\n${lancer}`], PARTI],
      ['mode auto sans ligne', AUTO, [lancer], PARTI],
      ['ligne oubliée deux fois', REFUS, [lancer, lancer], PARTI],
      ['deux commandes sans ligne', REFUS, [lancer + lancer, lancer], PARTI],
      ['ligne réclamée', REFUS, [lancer, `${DECLARATION}\n${lancer}`], local],
      ['après grow', '/build ' + REFUS, ['', DECLARATION], local],
      ['après grow sans ligne', '/build ' + REFUS, ['', 'Rien à ajouter.', DECLARATION], local],
      ['deux oublis après grow', '/build ' + REFUS, ['', 'Rien.', 'Toujours rien.'], PARTI]
    ] as const)('%s', async (cas, demande, reponses, attendu) => {
      const app = await ouvrirApp({ copieParFil: false })
      if (demande === AUTO) await app.tour(DEMANDE, [{ dit: ligne() }])
      const depart: { appel: number; interdit?: string }[] = []
      const executer = app.bus.exec.bind(app.bus)
      const avant = app.modele.consignes.length
      vi.spyOn(app.bus, 'exec').mockImplementation((...args) => {
        if (args[0] === 'orchestrate')
          depart.push({
            appel: app.modele.consignes.length - avant,
            interdit: autorisationDuFil(app.os, app.id).interdit
          })
        return executer(...args)
      })
      const { appels } = await app.tour(demande, [
        ...reponses.map((dit, i) => ({
          dit: (i === 0 ? bilan : '') + dit,
          diffuse: cas === 'ligne déjà diffusée'
        })),
        { dit: CLOTURE }
      ])
      const interdit = attendu === copie ? 'commit' : attendu === local ? 'envoi' : undefined
      expect(depart).toEqual([{ appel: reponses.length, interdit }])
      expect(appels).toHaveLength(reponses.length + 1)
      if (reponses.length > (demande.startsWith('/build') ? 2 : 1))
        expect(appels.at(-2)?.match(/NON LANCÉ.*AUTOWIN_BESOIN_V1/gu)).toHaveLength(1)
      expect([...app.modele.copiesModifiees.values()]).toContain(APRES)
      expect(app.modele.copiesModifiees.has(app.depot)).toBe(false)
      expect(app.etat()).toEqual(attendu)
      const texte = app
        .fil()
        .filter((m) => m.turnId && m.role === 'assistant')
        .at(-1)?.content
      if (reponses.some((r) => r.includes(DECLARATION)))
        expect(texte?.split(DECLARATION)).toHaveLength(2)
    })

    it.each([
      ['reprise sans refus', sansRefus, true],
      ['reprise après coupure', DECLARATION, false],
      ['lot dont le chef répond encore', DECLARATION, false]
    ] as const)('%s', async (cas, dit, distant) => {
      const app = await ouvrirApp({ copieParFil: false })
      const { os, id } = app
      if (cas === 'lot dont le chef répond encore') {
        const chef = os.conversations.create({ title: 'Plan', provider: app.modele.id }).id
        os.contextePublication = (fil) => (fil === id ? { chef } : {})
        os.conversations.beginTurn(chef, { content: REFUS }, { turnId: 'chef' })
        os.conversations.applyTurnEvent(chef, 'chef', { kind: 'delta', streamId: '1', text: dit })
        expect(os.conversations.get(chef)?.messages.at(-1)?.status).toBe('streaming')
      } else {
        const { ok } = await app.tour(REFUS, [{ dit, rompu: true }])
        expect(ok).toBe(false)
        os.conversations.hydrate(JSON.parse(JSON.stringify(os.conversations.list())))
        expect(app.fil().find((m) => m.turnId)?.status).toBe('failed')
      }
      // Sans le rappel du travail d'origine, la fin de la copie passe par onRecoveredPublication.
      const run = 'run-reprise-facture'
      const chemin = await os.worktrees!.beginAsync(run, 'facture', true, { conversationId: id })
      expect(chemin).toBeDefined()
      writeFileSync(join(chemin!, FICHIER), APRES, 'utf8')
      await os.worktrees!.endAsync(run, { merge: true })
      expect(app.etat()).toEqual({ dossier: true, branche: true, distant })
      if (!distant) expect(app.avis()).toMatch(/Envoi refusé : .*interdite/)
    })
  })
})

describe('sans preuve, rien ne part', () => {
  it.each([true, false])(
    'le contrôle du projet est rouge (copie par fil : %s)',
    async (copieParFil) => {
      const app = await ouvrirApp({ copieParFil, controle: true })
      await app.tour(DEMANDE, [{ ecrit: 'total : faux\n', dit: CLOTURE }])
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      await vi.waitFor(() => expect(app.avis()).toContain('Envoi refusé'), { timeout: 20_000 })
      expect(app.ajouter).not.toHaveBeenCalled()
    }
  )

  describe('le contrôle ne peut pas s’exécuter', () => {
    const enAttente = async (demande = DEMANDE) => {
      const app = await ouvrirApp({ controle: true })
      const controler = app.bus.verifierAvantPublication.bind(app.bus)
      vi.spyOn(app.bus, 'verifierAvantPublication')
        .mockResolvedValueOnce({ statut: 'non-verifie', raison: 'npm introuvable' })
        .mockImplementation(controler)
      await app.tour(demande, [corrige()])
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      expect(app.avis()).toContain('npm introuvable')
      return {
        ...app,
        rendreLeControle: async () => {
          reprisesDePublication.disponible(app.copie()!, 'tests')
          reprisesDePublication.disponible(app.depot, 'tests')
          await app.publicationFinie()
        }
      }
    }

    it('le travail attend, puis entre de lui-même une fois vérifié', async () => {
      const app = await enAttente()
      await app.rendreLeControle()
      expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    })

    it('un refus écrit entre-temps l’emporte sur la reprise', async () => {
      const app = await enAttente()
      app.os.conversations.append(app.id, { role: 'user', content: 'Finalement, ne commite rien.' })
      await app.rendreLeControle()
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    })
  })
})

describe('l’app se ferme avant que le travail du tour parte', () => {
  const coupe = async () => {
    const app = await ouvrirApp()
    app.fermerAvantLEnvoi()
    await app.tour(DEMANDE, [corrige()], { coupee: true })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    return app
  }

  it('rouverte, elle le fait entrer et le dit dans le fil', async () => {
    const app = await coupe()
    app.passerLeMenage({ rouverte: true })
    // Une entrée complète, contrôles compris : le même délai que `publicationFinie`.
    await vi.waitFor(() => expect(app.avis()).toContain('est entré dans main'), { timeout: 60_000 })
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
  })

  it('la reprise part dès la première minute, et l’écran sait qu’elle tourne', async () => {
    const app = await coupe()
    const enVol = app.passerLeMenage({ rouverte: true, minutes: 1 })
    await vi.waitFor(
      () => expect(enVol.integrations().map((i) => i.conversationId)).toEqual([app.id]),
      { timeout: 20_000, interval: 5 }
    )
    await vi.waitFor(() => expect(app.avis()).toContain('est entré dans main'), { timeout: 60_000 })
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    await vi.waitFor(() => expect(enVol.integrations()).toEqual([]))
  })

  it('la première minute ne tranche pas le sort d’un envoi suivi d’un autre tour', async () => {
    const app = await coupe()
    app.os.conversations.beginTurn(
      app.id,
      { content: 'Ajoute le titre.' },
      { turnId: 'tour-suivant' }
    )
    app.passerLeMenage({ rouverte: true, minutes: 1 })
    await new Promise((suite) => setTimeout(suite, 2_000))
    expect(app.avis()).not.toMatch(/est entré dans main|Envoi refusé/)
  })

  it('un tour plus récent, coupé lui aussi, a pu écrire à moitié : rien n’entre, et le fil le dit', async () => {
    const app = await coupe()
    app.os.conversations.beginTurn(
      app.id,
      { content: 'Ajoute le titre.' },
      { turnId: 'tour-suivant' }
    )
    app.passerLeMenage({ rouverte: true })
    await vi.waitFor(() => expect(app.avis()).toContain('Envoi refusé'), { timeout: 20_000 })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(readFileSync(join(app.copie()!, FICHIER), 'utf8')).toBe(APRES)
  })

  it('un envoi qui attend encore son tour dans l’app ouverte n’est pas doublé', async () => {
    const app = await coupe()
    const entrer = vi.spyOn(app.bus, 'verifierAvantPublication')
    app.passerLeMenage({ rouverte: false })
    await new Promise((suite) => setTimeout(suite, 3_000))
    expect(entrer).not.toHaveBeenCalled()
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(app.avis()).not.toMatch(/est entré dans main|Envoi refusé/)
  })
})
