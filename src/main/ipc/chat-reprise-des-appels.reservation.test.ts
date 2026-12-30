import { beforeEach, expect, it, vi } from 'vitest'
import { promesseOuverte, type PromesseOuverte } from '../../shared/promesse-ouverte'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { reprendreLesAppelsDuChat } from './chat-reprise-des-appels'

/**
 * UN SEUL AGENT PAR FIL APRÈS UN REDÉMARRAGE : la réservation du fil, de la reprise à sa fin. Ce que
 * la reprise rejoue : `chat-reprise-des-appels.test.ts`.
 */
const d = vi.hoisted(() => ({ sortie: undefined as unknown as PromesseOuverte<unknown> }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] }, app: { on: vi.fn() } }))
vi.mock('../runs/turn-journal', async (importer) => ({
  ...(await importer<typeof import('../runs/turn-journal')>()),
  appendTurnEvent: vi.fn()
}))
vi.mock('../runs/chat-provider-recovery', async (importer) => ({
  ...(await importer<typeof import('../runs/chat-provider-recovery')>()),
  waitForRecoverableChatProviderExit: () => d.sortie.promise,
  listRecoverableChatProviderCallsAsync: async () => []
}))
vi.mock('../runs/relais-appel-repris', () => ({
  relayerAppelChatRepris: () => ({ arreter: async () => {} })
}))
vi.mock('../chat/outils-directs-repris', () => ({ rouvrirOutilsDirects: async () => undefined }))
vi.mock('../copies/copie-a-la-demande-app', () => ({
  reprendreCopieALaDemande: () => async () => () => {}
}))
beforeEach(() => {
  d.sortie = promesseOuverte()
})

function monter(orientations: string[] = []) {
  const journal: string[] = []
  const activeChatTurns = new ActiveChatTurns()
  const agentRepris = vi.fn(() => void journal.push('plan prévenu'))
  const broadcast = vi.fn()
  const rejouer = vi.fn()
  const fin = promesseOuverte<unknown>()
  void reprendreLesAppelsDuChat(
    {
      activeChatTurns,
      appelsChatReconnusAuChargement: new Map([
        ['tour', { conversationId: 'fil', turnId: 'tour', journalPath: 'journal', updatedAt: 0 }]
      ]),
      broadcast,
      bus: {},
      debutInventaireAppelsChat: 0,
      drainPendingDirectives: () => orientations,
      os: { conversations: { get: () => undefined }, waitUntilReady: async () => {} },
      turnJournalRoot: 'journaux'
    } as never,
    {
      suiviDesPlans: { coordinateur: { agentRepris } },
      tourCompteDesReception: rejouer,
      ouvrirLaCopieEnPleinTour: vi.fn(),
      observateurDesPlans: (_fil: string, issue: unknown) => {
        journal.push(activeChatTurns.isInFlight('fil') ? 'annoncé occupé' : 'annoncé libre')
        fin.resolve(issue)
      }
    } as never
  )
  return { activeChatTurns, agentRepris, broadcast, fin: fin.promise, journal, rejouer }
}

it('réserve le fil comme tour REPRIS dès le démarrage, et prévient son plan', () => {
  const { activeChatTurns, agentRepris } = monter()
  expect(activeChatTurns.isRecovering('fil')).toBe(true)
  expect(agentRepris).toHaveBeenCalledExactlyOnceWith('fil', 'tour')
})

it('libère le fil AVANT d’annoncer la fin au plan, marquée « reprise »', async () => {
  const { activeChatTurns, fin, journal, rejouer } = monter()
  d.sortie.resolve({ kind: 'stale' })
  await expect(fin).resolves.toMatchObject({ ok: false, repris: true })
  expect(journal).toEqual(['plan prévenu', 'annoncé libre'])
  expect(activeChatTurns.isRecovering('fil')).toBe(false)
  expect(rejouer).not.toHaveBeenCalled()
})

it('rend à l’écran ce qui a été tapé pendant la reprise, avant de déclarer le tour fini', async () => {
  const { activeChatTurns, broadcast } = monter(['ajoute un test'])
  let rendues = false
  broadcast.mockImplementation((evenement: { type: string; textes?: string[] }) => {
    if (evenement.type === 'directives-orphelines') rendues = true
  })
  const finDuTour = activeChatTurns.get('fil')!.completion!.then(() => rendues)
  d.sortie.resolve({ kind: 'stale' })
  await expect(finDuTour).resolves.toBe(true)
  expect(broadcast).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'directives-orphelines',
      convId: 'fil',
      textes: ['ajoute un test']
    })
  )
})
