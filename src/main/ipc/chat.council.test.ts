import { expect, it, vi } from 'vitest'
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron'
import { pathToFileURL } from 'node:url'
import { behaviourRendererOptions } from './ipc-senders'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { creerLeTourDuChat } from './chat-tour'
import { enregistrerEnvoiChat } from './chat'
import { registerTourEnCoursIpc } from './chat-tour-en-cours'
import { promesseOuverte } from '../../shared/promesse-ouverte'

vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

it.each([true, false])(
  'après rechargement attend la tentative précise puis lit son inscription (%s)',
  async (accepte) => {
    const activeChatTurns = new ActiveChatTurns()
    const tentativeCouncil = crypto.randomUUID()
    const ancien = crypto.randomUUID()
    const messages = [
      { role: 'assistant', status: 'completed', runtime: { tentativeCouncil: ancien } }
    ]
    const controle = promesseOuverte<void>()
    const consultation = promesseOuverte<void>()
    const suivi = enregistrerEnvoiChat(activeChatTurns, async () => {
      await controle.promise
      if (accepte) {
        messages.push({ role: 'assistant', status: 'streaming', runtime: { tentativeCouncil } })
        suivi.inscrire('A', tentativeCouncil)
        await consultation.promise
      }
      return {
        ok: accepte,
        cancelled: false,
        turnId: 'tour',
        ...(!accepte && { councilNonEnregistre: true as const, error: 'Catalogue indisponible' })
      }
    })
    const os = { waitUntilReady: async () => {}, conversations: { get: () => ({ messages }) } }
    registerTourEnCoursIpc({ activeChatTurns, os } as never, suivi.attendre)
    const canal = (nom: string) =>
      vi.mocked(ipcMain.handle).mock.calls.findLast(([n]) => n === nom)![1]
    const event = {
      sender: {},
      senderFrame: { url: pathToFileURL(behaviourRendererOptions().rendererHtmlPath).href }
    } as IpcMainInvokeEvent
    const envoi = canal('os:pilotChat')(
      event,
      [{ role: 'user', content: '/council Avis ?', tentativeCouncil }],
      'A'
    )
    const lire = canal('os:pilotChat:active')
    const fini = vi.fn()
    const sonde = lire(event, 'A', tentativeCouncil).then(fini)
    expect(await lire(event, 'A', ancien)).toMatchObject({
      enregistre: true,
      etatConseil: 'termine'
    })
    expect(await lire(event, 'A', crypto.randomUUID())).toMatchObject({ enregistre: false })
    expect(fini).not.toHaveBeenCalled()
    controle.resolve()
    await sonde
    const attendu = { enregistre: accepte, ...(!accepte && { motif: 'Catalogue indisponible' }) }
    expect(fini).toHaveBeenCalledWith(expect.objectContaining(attendu))
    expect(await lire(event, 'A', tentativeCouncil)).toMatchObject(attendu)
    if (accepte) {
      expect(await lire(event, 'A', ancien)).toMatchObject({
        enregistre: true,
        etatConseil: 'remplace'
      })
      expect(await lire(event, 'A', tentativeCouncil)).toMatchObject({ etatConseil: 'en-cours' })
      messages[1].status = 'cancelled'
      expect(await lire(event, 'A', tentativeCouncil)).toMatchObject({ etatConseil: 'interrompu' })
    }
    expect(await lire(event, 'A')).toEqual({ active: false })
    consultation.resolve()
    await envoi
  }
)

it('os:pilotChat refuse le message ordinaire et le conseil sans interrompre le tour repris', async () => {
  const activeChatTurns = new ActiveChatTurns()
  const controller = new AbortController()
  const reprise = promesseOuverte<void>()
  activeChatTurns.setRecovered('fil', controller, reprise.promise)
  const reponse = { ok: true, cancelled: false, turnId: 'suivant' }
  const runPilotChat = vi.fn().mockResolvedValue(reponse)
  enregistrerEnvoiChat(activeChatTurns, runPilotChat)
  const canal = vi.mocked(ipcMain.handle).mock.calls.findLast(([nom]) => nom === 'os:pilotChat')![1]
  const event = {
    sender: {},
    senderFrame: { url: pathToFileURL(behaviourRendererOptions().rendererHtmlPath).href }
  } as IpcMainInvokeEvent
  const council = ['a', 'b', 'c'].map((model) => ({ model, provider: 'claude' }))
  const demande = [{ role: 'user', content: '/council Avis ?', council }]
  const ordinaire = [{ role: 'user', content: 'Message suivant' }]
  expect(() => canal({} as IpcMainInvokeEvent, demande, 'fil')).toThrow()
  expect(() => canal(event, ordinaire, 'fil')).toThrow(/tour repris/)
  expect(() => canal(event, [...demande, ...ordinaire], 'fil')).toThrow(/tour repris/)
  expect(runPilotChat).not.toHaveBeenCalled()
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
  activeChatTurns.delete('fil', controller)
  reprise.resolve()
  expect(await canal(event, ordinaire, 'fil')).toEqual(reponse)
  expect(runPilotChat).toHaveBeenCalledTimes(2)
  expect(runPilotChat).toHaveBeenLastCalledWith(event.sender, ordinaire, 'fil')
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
