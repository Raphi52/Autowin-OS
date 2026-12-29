// @vitest-environment happy-dom
/**
 * UNE RÉPONSE, UNE SEULE LECTURE — de la saisie au tour suivant, sur l'assemblage réel.
 *
 * Écran, envoi, pilote, fil enregistré et relecture sont ceux de l'application. Seuls Electron, le
 * modèle, l'état git du dépôt et l'écriture des journaux sont simulés. Chaque cas joue la même réponse par toutes les voies
 * (bouton, Tab, « go », mode auto à l'écran et en arrière-plan), dans le fil vivant puis après une
 * réouverture : un lecteur qui diverge fait échouer la ligne qui porte son nom.
 */
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { AgentPilot } from '../../../main/agent-pilot/agent-pilot'
import { ActiveChatTurns } from '../../../main/chat/active-chat-turns'
import { createRunPilotChat, type RunPilotChatDeps } from '../../../main/chat/run-pilot-chat'
import { contenuDeNotificationDeFinDeTour } from '../../../main/app/notification-fin-de-tour'
import { CATALOG } from '../../../main/commands/catalogue'
import type { Message } from '../../../main/providers/types'
import { ConversationStore } from '../../../main/store/conversations'
import { CLE_MODE_AUTO_CONVS } from './chat-auto-convs'

/** Les fenêtres vivantes que voit le processus principal : celle du banc en cours. */
const fenetres = vi.hoisted(
  () => [] as { webContents: { send: (canal: string, charge: unknown) => void } }[]
)
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => fenetres },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
/*
 * Les journaux du tour sont tenus par leur vrai code (il refuse une clôture en double), mais leurs lignes
 * ne vont pas sur le disque : aucun cas ne les relit. Leur dossier est partagé par tous les tests du
 * poste : `prompt-observability/conv-1.jsonl` y pesait 47 Mo, que l'antivirus relisait à chaque ligne
 * ajoutée (11 s au pire). Un cas dépassait son délai et laissait l'écran suivant sans aucun fil.
 */
vi.mock('node:fs/promises', async (charger) => {
  const reel = await charger<typeof import('node:fs/promises')>()
  const disque = { ...reel, appendFile: async () => undefined, mkdir: async () => undefined }
  return { ...disque, default: disque }
})
vi.mock('../../../main/activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../../../main/activity/conv-activity')>()),
  appendConvActivity: vi.fn()
}))
vi.mock('../../../main/store/journal-saisie', () => ({ rattacherSaisieAuTour: vi.fn() }))
vi.mock('../../../main/scout/scout-memoire', () => ({ noterChoixScout: vi.fn() }))
/*
 * Chaque tour photographie le dépôt avant et après le modèle. Sur le vrai dépôt, c'étaient six
 * processus git par tour, d'autant plus lents qu'il porte du travail non commité : sur un poste
 * chargé, les cas dépassaient leur délai à cause de fichiers sans rapport. Ici, un dépôt propre.
 */
vi.mock('../../../main/git/git-read-main', async (charger) => ({
  ...(await charger<typeof import('../../../main/git/git-read-main')>()),
  readGitState: async () => ({
    available: true,
    state: { branch: 'main', ahead: 0, behind: 0, changes: [] },
    history: []
  })
}))

const { chatApi, installRafShim, mountChat, passerImages } = await import('./ChatView.harness')

const DEMANDE = 'Relis les notes du panneau.'
const AVIS_AVANT = '🔄 Copie du fil mise à jour avec main : 3 fichiers venus des autres fils.'
const AVIS_APRES =
  '⛔ Envoi refusé : Publication interdite par une demande du fil. Le travail reste.'
const suite = (note: number, texte: string): string => `AUTOWIN_PROMPT_V1: [${note}] ${texte}`
const reponse = (...lignes: string[]): string => ['Les notes sont relues.', ...lignes].join('\n')

type Voie = 'bouton' | 'tab' | 'go' | 'auto' | 'arriere-plan'
interface Options {
  demande?: string
  /** L'app écrit avant et après la réponse, comme autour d'une copie et d'une publication. */
  avis?: boolean
  /** Le fil est relu depuis sa forme enregistrée, dans une fenêtre neuve. */
  rouvrir?: boolean
}

const ouvertes = new Set<() => Promise<void>>()

/** L'application, sans Electron ni modèle : `repondre` tient lieu de fournisseur. */
async function ouvrirApp(sauvegarde?: ReturnType<ConversationStore['list']>) {
  const store = new ConversationStore()
  if (sauvegarde) store.hydrate(JSON.parse(JSON.stringify(sauvegarde)))
  else for (const title of ['A', 'B']) store.create({ title, provider: 'codex' })
  const [idA, idB] = store
    .list()
    .sort((a, b) => a.title.localeCompare(b.title))
    .map((c) => c.id)
  const recus: string[] = []
  const reponses: string[] = []
  /** Posée, le modèle « réfléchit » : le tour ne finit qu'une fois la porte rouverte. */
  let retenue: Promise<void> | undefined
  let finir = (): void => undefined
  let signalerReception = (): void => undefined
  const registry = {
    describePrompt: (_fournisseur: string, messages: Message[]) => ({
      provider: 'codex',
      transport: 'essai',
      messages,
      options: {}
    }),
    send: async (_fournisseur: string, messages: Message[]) => {
      recus.push(messages.map((m) => m.content).join('\n'))
      signalerReception()
      await retenue
      return { provider: 'codex', text: reponses.shift() ?? 'Bien reçu.' }
    }
  }
  const roles = {
    getBinding: () => ({ provider: 'codex', model: 'essai' })
  }
  const bus = {
    catalog: () => CATALOG,
    snapshotForPrompt: async () => ({ tab: 'chat', runs: [] }),
    exec: vi.fn(async () => ({ ok: true }))
  }
  let surApp: (e: unknown) => void = () => undefined
  const lancer = createRunPilotChat({
    os: {
      waitUntilReady: async () => undefined,
      roles,
      registry,
      conversations: store,
      executionSupervisor: { currentSignal: () => undefined, currentSnapshot: () => undefined },
      runChatTurn: (_texte: string, _signal: AbortSignal, faire: () => unknown) => faire()
    },
    pilot: new AgentPilot(registry as never, roles as never, bus as never),
    bus,
    activeChatTurns: new ActiveChatTurns(),
    causalTrace: {
      preparerEcriture: () => undefined,
      nextSequence: () => 0,
      readConversationBestEffort: () => [],
      append: () => undefined
    },
    pendingDirectives: new Map(),
    turnJournalRoot: 'aucun-journal',
    isolatedTestInstance: false,
    broadcast: (e: unknown) => surApp(e),
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: () => undefined,
    watchdogEngine: () => undefined
  } as unknown as RunPilotChatDeps)
  const enVol = new Set<Promise<unknown>>()
  const choisir = (id: string): string => `.conv-item[data-conversation-id="${id}"] .conv-pick`
  const copie = <T>(valeur: T): T => JSON.parse(JSON.stringify(valeur)) as T
  const vue = await mountChat(
    chatApi({
      pilotChat: vi.fn((messages: Parameters<typeof lancer>[1], id: string) => {
        const tour = lancer({} as never, messages, id)
        enVol.add(tour)
        void tour.finally(() => enVol.delete(tour))
        return tour
      }),
      fichierExiste: vi.fn(async () => true),
      conversations: vi.fn(async () => copie(store.list()).sort((a, b) => (a.id < b.id ? -1 : 1))),
      conversation: vi.fn(async (id: string) => copie(store.get(id) ?? null)),
      onPilotEvent: vi.fn((cb: (e: unknown) => void) => {
        fenetres.splice(0, fenetres.length, {
          webContents: { send: (canal, charge) => void (canal === 'pilot:event' && cb(charge)) }
        })
        return () => undefined
      }),
      onAppEvent: vi.fn((cb: (e: unknown) => void) => {
        surApp = cb
        return () => undefined
      })
    })
  )
  const calmer = (): Promise<void> =>
    act(async () => {
      do {
        await Promise.all(enVol)
        await passerImages()
      } while (enVol.size)
    })
  const fermer = async (): Promise<void> => {
    ouvertes.delete(fermer)
    finir()
    await calmer()
    await vue.unmount()
  }
  ouvertes.add(fermer)
  return {
    vue,
    store,
    idA,
    recus,
    reponses,
    exec: bus.exec,
    calmer,
    fermer,
    /** Les messages partis au rôle utilisateur dans A, dans l'ordre. */
    envoyes: () =>
      (store.get(idA)?.messages ?? []).filter((m) => m.role === 'user').map((m) => m.content),
    /** Un message que l'app écrit elle-même dans le fil, comme à la fin d'une publication. */
    annoncer: async (content: string) => {
      store.append(idA, { role: 'assistant', content })
      await act(async () => surApp({ type: 'refresh', scope: 'chat', convId: idA }))
      await calmer()
    },
    voir: async (id: string) => {
      await vue.click(choisir(id))
      await calmer()
    },
    /** Pose la demande dans A puis passe à B : le tour de A finit hors de l'écran. */
    demanderPuisQuitter: async (texte: string) => {
      retenue = new Promise((resolve) => (finir = resolve))
      const reception = new Promise<void>((resolve) => (signalerReception = resolve))
      await vue.type(texte)
      await vue.click('.composer-send')
      await vue.click(choisir(idB))
      await act(() => reception)
      expect(recus).toHaveLength(1)
      retenue = undefined
      return finir
    },
    boutons: () =>
      [...vue.container.querySelectorAll('.composer-suite-texte')].map((b) => b.textContent),
    touche: (key: string) =>
      act(async () => {
        vue.textarea().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
      }),
    ecrire: async (texte: string) => {
      await vue.type(texte)
      await vue.click('.composer-send')
    }
  }
}

type App = Awaited<ReturnType<typeof ouvrirApp>>

/** Un avis posé au départ du tour : sous la demande, au-dessus de la réponse encore vierge. */
function aviserAuDepart({ store }: App): void {
  const debut = store.beginTurn.bind(store)
  vi.spyOn(store, 'beginTurn').mockImplementationOnce((id, ...reste) => {
    const fil = debut(id, ...reste)
    store.append(id, { role: 'assistant', content: AVIS_AVANT, avantLaReponseEnCours: true })
    return fil
  })
}

const basculerAuto = ({ vue }: App): Promise<void> =>
  vue.click('[data-testid="composer-auto-toggle"]')

/** Retient les sondes de fichier du mode auto (cinq minutes) : le test décide quand elles tirent. */
function retenirLesSondes(): Map<number, () => void> {
  const sondes = new Map<number, () => void>()
  const armer = window.setTimeout.bind(window)
  const annuler = window.clearTimeout.bind(window)
  let numero = 0
  vi.spyOn(window, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
    if (ms === undefined || ms < 299_000 || ms > 300_000) return armer(fn, ms)
    sondes.set(--numero, fn)
    return numero
  }) as typeof window.setTimeout)
  vi.spyOn(window, 'clearTimeout').mockImplementation(((id?: number) => {
    if (id === undefined || !sondes.delete(id)) annuler(id)
  }) as typeof window.clearTimeout)
  return sondes
}

/** Joue `texte` dans le fil A, puis sa suite par UNE voie : ce qui est montré, ce qui part. */
async function jouer(voie: Voie, texte: string, options: Options = {}) {
  window.localStorage.clear()
  let app = await ouvrirApp()
  // Armé avant la demande, le mode auto suit le tour. Armé après, il reprend la réponse affichée.
  const enDirect = voie === 'arriere-plan' || (voie === 'auto' && !options.rouvrir)
  await app.voir(app.idA)
  if (enDirect) await basculerAuto(app)
  if (options.avis) aviserAuDepart(app)
  app.reponses.push(texte)
  const demande = options.demande ?? DEMANDE
  if (voie === 'arriere-plan') (await app.demanderPuisQuitter(demande))()
  else await app.ecrire(demande)
  await app.calmer()
  if (options.avis) await app.annoncer(AVIS_APRES)
  if (options.rouvrir) {
    const sauvegarde = app.store.list()
    await app.fermer()
    app = await ouvrirApp(sauvegarde)
    await app.voir(app.idA)
  }
  const boutons = app.boutons()
  const avant = app.recus.length
  if (voie === 'bouton' && boutons.length) {
    await app.vue.click('[data-testid="composer-suite"]')
    await app.vue.click('.composer-send')
  } else if (voie === 'tab') {
    await app.touche('Tab')
    if (app.vue.textarea().value) await app.vue.click('.composer-send')
  } else if (voie === 'go') await app.ecrire('go')
  else if (voie === 'auto' && !enDirect) await basculerAuto(app)
  await app.calmer()
  const suivants = app.envoyes().slice(1)
  const recu = app.recus.slice(avant).join('\n')
  return {
    boutons,
    suivants,
    recu,
    exec: app.exec,
    /** La suite transmise, sans l'ancrage que le mode auto ajoute à la sienne. */
    transmis:
      voie === 'go'
        ? /RELANCE SANS CIBLE[^\n]*\n([^\n]+)/u.exec(recu)?.[1]
        : suivants[0]?.split('\n\n(Mode auto')[0]
  }
}

beforeAll(installRafShim)
afterEach(async () => {
  for (const fermer of ouvertes) await fermer()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const A = 'Relis le premier panneau.'
const B = 'Relis le second panneau.'
const ENSEMBLE = `Fais ces 2 suites proposées, dans cet ordre :\n1. ${A}\n2. ${B}`

interface Cas {
  cas: string
  texte: string
  demande?: string
  /** Ce que désignent le bouton, Tab, « go » et la notification. */
  cible?: string
  /** Ce que le mode auto envoie, quand ce n'est pas la même chose. */
  auto?: string | null
}

const CAS: Cas[] = [
  {
    cas: 'deux alternatives (95 et 67) : la mieux notée, jamais les deux',
    texte: reponse(suite(67, B), suite(95, A)),
    cible: A
  },
  {
    cas: 'deux tâches compatibles et une alternative : les compatibles ensemble',
    texte: reponse(
      suite(90, `[cumulable] ${A}`),
      suite(80, 'Relis les titres.'),
      suite(70, `[cumulable] ${B}`)
    ),
    cible: A,
    auto: ENSEMBLE
  },
  { cas: 'une proposition unique notée 15', texte: reponse(suite(15, A)) },
  { cas: 'une note de 59', texte: reponse(suite(59, A)) },
  { cas: 'la note minimale, 60', texte: reponse(suite(60, A)), cible: A },
  {
    cas: 'la fin déclarée prime sur une suite écrite par erreur',
    texte: reponse(suite(95, A), 'AUTOWIN_FIN_V1')
  },
  {
    cas: 'un exemple en bloc de code et un autre en citation : la vraie suite',
    texte: reponse(
      '```text',
      suite(95, B),
      'AUTOWIN_FIN_V1',
      '```',
      `> ${suite(90, B)}`,
      '',
      suite(80, A)
    ),
    cible: A
  },
  {
    cas: 'un envoi à un tiers attend la personne',
    texte: reponse(suite(95, 'Transmets le rapport au client.')),
    cible: 'Transmets le rapport au client.',
    auto: null
  },
  {
    cas: 'une question posée à la personne suspend le mode auto',
    texte: reponse('Veux-tu transmettre le rapport au client ?', suite(95, A)),
    cible: A,
    auto: null
  },
  {
    cas: 'une publication que personne n’a demandée n’est proposée par aucune voie',
    texte: reponse(suite(95, 'Publie le panneau sur main.'))
  }
]

describe.each(CAS)('$cas', ({ texte, demande, cible, auto = cible ?? null }) => {
  it.each(['bouton', 'go', 'auto'] as const)(
    '%s, en direct puis après réouverture',
    async (voie) => {
      for (const options of [{ demande }, { demande, avis: true, rouvrir: true }]) {
        const { transmis, boutons, exec } = await jouer(voie, texte, options)
        const attendu = voie === 'auto' ? (auto ?? undefined) : cible
        expect(transmis, JSON.stringify(options)).toBe(attendu)
        if (voie !== 'auto') expect(boutons[0], JSON.stringify(options)).toBe(cible)
        // Aucune commande : le modèle n'en a demandé aucune.
        expect(exec).not.toHaveBeenCalled()
      }
    }
  )

  it('arrière-plan et notification', async () => {
    const { transmis } = await jouer('arriere-plan', texte, { demande, avis: true })
    expect(transmis).toBe(auto ?? undefined)
    const bulle = contenuDeNotificationDeFinDeTour({
      ok: true,
      cancelled: false,
      text: texte,
      demandeDuTour: demande ?? DEMANDE,
      fenetreRegardee: false,
      instanceDeTest: false,
      tourDeFond: false
    })
    expect(bulle?.suites?.[0]).toBe(cible)
  })
})

describe('une réponse se lit pareil par toutes les voies', () => {
  it.each<[Voie, Options]>([
    ['tab', { avis: true }],
    ['go', { avis: true }],
    ['auto', { avis: true }],
    ['arriere-plan', { avis: true }],
    ['tab', { rouvrir: true }]
  ])(
    'la rubrique d’un ancien fil, sur deux lignes et répétée : la dernière, entière (%s, %j)',
    async (voie, options) => {
      const texte = reponse(
        '👉 Recommandé',
        B,
        '',
        '👉 Recommandé',
        'Relis le premier panneau',
        'et ses titres.'
      )
      const { transmis } = await jouer(voie, texte, options)
      expect(transmis).toBe('Relis le premier panneau et ses titres.')
    }
  )

  it('« go » ne vaut pas un accord : la limite part avec la suite', async () => {
    const { recu, suivants } = await jouer(
      'go',
      reponse(suite(95, 'Transmets le rapport au client.')),
      {
        avis: true,
        rouvrir: true
      }
    )
    expect(suivants).toEqual(['go'])
    expect(recu).toContain("Elle n'accorde aucune permission.")
  })
})

describe('les messages de l’app ne déplacent pas la suite', () => {
  /*
   * Le message qui porte la demande est souvent la suite elle-même, cliquée ou envoyée par le mode
   * auto. Prise pour une demande « inconnue », elle laissait revenir une publication jamais demandée
   * sous la forme d'un « /git : trie… et publie ».
   */
  it.each(['bouton', 'auto'] as const)(
    'après une suite partie par %s, publier n’est toujours pas proposé',
    async (voie) => {
      window.localStorage.clear()
      const app = await ouvrirApp()
      await app.voir(app.idA)
      if (voie === 'auto') await basculerAuto(app)
      app.reponses.push(reponse(suite(95, A)), reponse(suite(95, 'Publie le panneau sur main.')))
      await app.ecrire(DEMANDE)
      await app.calmer()
      if (voie === 'bouton') {
        await app.vue.click('[data-testid="composer-suite"]')
        await app.vue.click('.composer-send')
        await app.calmer()
      }
      expect(app.envoyes()).toHaveLength(2)
      expect(app.boutons()).toEqual([])
      await app.touche('Tab')
      expect(app.vue.textarea().value).toBe('')
    }
  )

  it('un avis arrivé après l’envoi automatique n’en déclenche pas un deuxième', async () => {
    window.localStorage.clear()
    const app = await ouvrirApp()
    await app.voir(app.idA)
    await basculerAuto(app)
    app.reponses.push(reponse(suite(95, A)), 'Le premier panneau est relu.')
    await app.ecrire(DEMANDE)
    await app.calmer()
    const partis = app.envoyes()
    expect(partis).toHaveLength(2)
    await app.annoncer(AVIS_APRES)
    await app.annoncer('📂 Ce fil travaille maintenant dans sa copie.')
    expect(app.envoyes()).toEqual(partis)
  })

  it('mode auto resté armé : rouvrir un fil que l’app a commenté ne relance rien', async () => {
    window.localStorage.clear()
    let app = await ouvrirApp()
    await app.voir(app.idA)
    app.reponses.push(reponse(suite(95, A)))
    await app.ecrire(DEMANDE)
    await app.calmer()
    await app.annoncer(AVIS_APRES)
    const sauvegarde = app.store.list()
    await app.fermer()
    window.localStorage.setItem(CLE_MODE_AUTO_CONVS, JSON.stringify([app.idA]))
    app = await ouvrirApp(sauvegarde)
    await app.voir(app.idA)
    expect(app.boutons()).toEqual([A])
    expect(app.envoyes()).toEqual([DEMANDE])
  })

  it.each([true, false])(
    'une attente de fichier déjà programmée survit à l’avis (fil affiché : %s)',
    async (affiche) => {
      window.localStorage.clear()
      const app = await ouvrirApp()
      await app.voir(app.idA)
      await basculerAuto(app)
      app.reponses.push(reponse(suite(95, 'Quand fin.txt existe, relis le premier panneau.')))
      const finir = affiche ? undefined : await app.demanderPuisQuitter(DEMANDE)
      const sondes = retenirLesSondes()
      if (finir) finir()
      else await app.ecrire(DEMANDE)
      await app.calmer()
      expect(sondes.size).toBe(1)
      expect(app.envoyes()).toEqual([DEMANDE])
      await app.annoncer(AVIS_APRES)
      await act(async () => [...sondes.values()][0]())
      await app.calmer()
      expect(app.envoyes()).toHaveLength(2)
      expect(app.envoyes()[1]).toContain('relis le premier panneau')
    }
  )
})
