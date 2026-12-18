import { expect, it, vi } from 'vitest'
import type { WebContents } from 'electron'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { creerLeTourDuChat } from './chat-tour'

vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

it('réserve le fil du conseil sans classer, publier, réparer ou appeler le modèle du fil', async () => {
  const activeChatTurns = new ActiveChatTurns()
  const modeleChoisi = { provider: 'codex', model: 'choix-habituel' }
  const os = {
    conversations: { get: () => ({ modeleChoisi }) },
    autoCloseEnabled: () => true,
    publishChatTurn: vi.fn()
  }
  const ctx = { activeChatTurns, os }
  const lancerTour = vi.fn(async () => {
    expect(activeChatTurns.isInFlight('fil')).toBe(true)
    return { ok: true, cancelled: false, turnId: 'essai', text: 'Conseil consultatif' }
  })
  const deps = {
    lancerTour,
    rangerSurLePremierMessage: vi.fn(),
    alignerDossierSurLaDemande: vi.fn(),
    reparationDuRefus: { envoyerTour: vi.fn() },
    suiviDesPlans: { coordinateur: { surFinDeTour: vi.fn() } },
    mesureDesEcarts: { planifier: vi.fn() },
    boardDuPoste: { recopierLeBoard: vi.fn() }
  }
  const { runPilotChat } = creerLeTourDuChat(ctx as never, deps as never)
  const fenetre = {} as WebContents
  const conseil = ['a', 'b', 'c'].map((model) => ({ model, provider: 'claude' }))
  const messages = [{ role: 'user' as const, content: '/council Publier ?', council: conseil }]
  await runPilotChat(fenetre, messages, 'fil')
  expect(lancerTour).toHaveBeenCalledExactlyOnceWith(fenetre, messages, 'fil')
  expect(activeChatTurns.isInFlight('fil')).toBe(false)
  expect(deps.rangerSurLePremierMessage).not.toHaveBeenCalled()
  expect(deps.alignerDossierSurLaDemande).not.toHaveBeenCalled()
  expect(os.publishChatTurn).not.toHaveBeenCalled()
  expect(deps.reparationDuRefus.envoyerTour).not.toHaveBeenCalled()
  expect(deps.suiviDesPlans.coordinateur.surFinDeTour).not.toHaveBeenCalled()
})
