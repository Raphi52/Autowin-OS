/**
 * LES CANAUX D'UN TOUR EN COURS, sur un vrai fil, un vrai bus et de vrais tours : un test les appelle
 * comme le ferait l'écran, et juge ce qu'ils rendent.
 */
import { fenetre } from './electron-simule.test-helpers'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished, vi, type Mock } from 'vitest'
import type { Attachment } from '../providers/types'
import { configureAutowinAppDataBase } from '../app/app-data'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import type { ContexteIpcChat } from '../index'
import { registerTourEnCoursIpc } from '../ipc/chat-tour-en-cours'
import { ConversationStore } from '../store/conversations'
import { ActiveChatTurns } from './active-chat-turns'

/** Un dossier de données jetable : les canaux y écrivent journaux et pièces. */
export function donneesJetables(): string {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-canaux-'))
  configureAutowinAppDataBase(racine)
  onTestFinished(async () => {
    // Une écriture de fond peut finir après le tour : effacer le dossier sous elle échouerait par hasard.
    await attendreFichier()
    configureAutowinAppDataBase(undefined)
    supprimerArbre(racine)
  })
  return racine
}

interface CanauxDuTourEnCours {
  bus: AppCommandBus
  broadcast: Mock
  conversations: ConversationStore
  fil: string
  pendingDirectives: Map<string, string[]>
  activeChatTurns: ActiveChatTurns
  /** Les messages du fil, dans l'ordre. */
  textes(): string[]
  /** Un tour s'ouvre : son message est dans le fil, son arrêt est armé. */
  ouvrirUnTour(): AbortController
  injecter(
    texte: string,
    pieces?: Attachment[],
    origine?: string
  ): Promise<{ ok: boolean; messageId?: string; motif?: string; commande?: unknown }>
  ecran: ReturnType<typeof fenetre>
}

export function canauxDuTourEnCours(): CanauxDuTourEnCours {
  donneesJetables()
  let instant = 1000
  const conversations = new ConversationStore(() => instant++)
  const fil = conversations.create({ title: 'Banc', provider: 'claude' }).id
  const bus = new AppCommandBus({} as never, () => undefined)
  const activeChatTurns = new ActiveChatTurns()
  const pendingDirectives = new Map<string, string[]>()
  const broadcast = vi.fn()
  registerTourEnCoursIpc({
    activeChatTurns,
    broadcast,
    bus,
    causalTrace: {},
    os: { conversations },
    pendingDirectives
  } as unknown as ContexteIpcChat)
  const ecran = fenetre()
  return {
    bus,
    broadcast,
    conversations,
    fil,
    pendingDirectives,
    activeChatTurns,
    textes: () => conversations.get(fil)!.messages.map((message) => message.content),
    ouvrirUnTour() {
      const tour = new AbortController()
      conversations.beginTurn(fil, { content: 'Corrige' }, { turnId: 'tour' })
      activeChatTurns.set(fil, tour, Promise.resolve())
      return tour
    },
    injecter: (texte: string, pieces?: Attachment[], origine?: string) =>
      ecran('os:pilotChat:inject', fil, texte, pieces, origine) as ReturnType<
        CanauxDuTourEnCours['injecter']
      >,
    ecran
  }
}
