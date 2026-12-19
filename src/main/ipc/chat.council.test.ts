import { expect, it, vi } from 'vitest'
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { pathToFileURL } from 'node:url'
import { behaviourRendererOptions } from './ipc-senders'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { creerLeTourDuChat } from './chat-tour'
import { enregistrerEnvoiChat } from './chat'

vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

it('os:pilotChat refuse le conseil avant inscription et protège le tour en récupération', async () => {
  const activeChatTurns = new ActiveChatTurns()
  const controller = new AbortController()
  activeChatTurns.setRecovered('fil', controller, Promise.withResolvers<void>().promise)
  const runPilotChat = vi.fn()
  enregistrerEnvoiChat(activeChatTurns, runPilotChat)
  const canal = vi.mocked(ipcMain.handle).mock.calls.find(([nom]) => nom === 'os:pilotChat')![1]
  const event = {
    sender: {},
    senderFrame: { url: pathToFileURL(behaviourRendererOptions().rendererHtmlPath).href }
  } as IpcMainInvokeEvent
  const council = ['a', 'b', 'c'].map((model) => ({ model, provider: 'claude' }))
  const demande = [{ role: 'user', content: '/council Avis ?', council }]
  expect(() => canal({} as IpcMainInvokeEvent, demande, 'fil')).toThrow()
  expect(() =>
    canal(event, [...demande, { role: 'user', content: 'Message suivant' }], 'fil')
  ).toThrow()
  const refus = await canal(event, demande, 'fil')
  expect(refus).toMatchObject({
    ok: false,
    cancelled: false,
    councilNonEnregistre: true,
    error: expect.any(String),
    turnId: expect.any(String)
  })
  expect(refus.error.length).toBeGreaterThan(0)
  expect(runPilotChat).not.toHaveBeenCalled()
  expect(activeChatTurns.isRecovering('fil')).toBe(true)
  expect(activeChatTurns.get('fil')?.controller).toBe(controller)
  expect(controller.signal.aborted).toBe(false)
  await canal(event, demande, 'autre')
  expect(runPilotChat).toHaveBeenCalledExactlyOnceWith(event.sender, demande, 'autre')
})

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
