import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import type { RunPilotChat } from '../chat/run-pilot-chat'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { enregistrerEnvoiChat } from './chat'
import { registerTourEnCoursIpc } from './chat-tour-en-cours'
import { behaviourRendererOptions } from './ipc-senders'

/** L'ENVOI D'UN MESSAGE (`os:pilotChat`), canal joué. La retenue des départs : `chat.departs-retenus.test.ts`. */
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

const MESSAGES = [{ role: 'user', content: 'bonjour' }]
/** Seule une suite du mode auto est retenue par un redémarrage. */
const SUITE_AUTO = [{ role: 'user', content: 'bonjour', suiteDuModeAuto: true }]
let dossier = ''
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'envoi-chat-'))
})
afterEach(() => supprimerArbre(dossier))

function monter() {
  const tours = new ActiveChatTurns()
  tours.departs.brancher(dossier)
  const pilote = vi.fn<RunPilotChat>(async () => ({ ok: true, cancelled: false, turnId: 't' }))
  enregistrerEnvoiChat(tours, pilote)
  const fenetre = {}
  const event = {
    sender: fenetre,
    senderFrame: { url: pathToFileURL(behaviourRendererOptions().rendererHtmlPath).href }
  } as IpcMainInvokeEvent
  const canal = vi.mocked(ipcMain.handle).mock.calls.findLast(([nom]) => nom === 'os:pilotChat')![1]
  // `async` : un refus levé tout de suite et un refus rendu plus tard se lisent pareil à l'écran.
  registerTourEnCoursIpc({ activeChatTurns: tours, bus: {} } as never)
  const sonde = vi
    .mocked(ipcMain.handle)
    .mock.calls.findLast(([nom]) => nom === 'os:pilotChat:active')![1]
  const envoyer = async (fil: string, messages = MESSAGES): Promise<unknown> =>
    canal(event, messages, fil)
  return { tours, pilote, fenetre, envoyer, actif: (fil: string): unknown => sonde(event, fil) }
}

describe('l’envoi d’un message', () => {
  it('lance le tour tout de suite, au nom de la fenêtre', async () => {
    const { pilote, fenetre, envoyer } = monter()
    await expect(envoyer('A')).resolves.toMatchObject({ ok: true })
    expect(pilote).toHaveBeenCalledExactlyOnceWith(fenetre, MESSAGES, 'A')
  })

  it.each([
    ['', false],
    [', même quand un redémarrage retient les départs', true]
  ])('un tour repris dans ce fil refuse le second tour%s', async (_cas, retenu) => {
    const { tours, pilote, envoyer } = monter()
    if (retenu) tours.departs.retenir()
    const passer = vi.spyOn(tours.departs, 'passer')
    tours.setRecovered('A', new AbortController(), new Promise<void>(() => undefined))
    await expect(envoyer('A', retenu ? SUITE_AUTO : MESSAGES)).rejects.toThrow('tour repris')
    expect(passer).not.toHaveBeenCalled()
    expect(pilote).not.toHaveBeenCalled()
  })

  it('l’écran voit le fil occupé dès la préparation du tour', () => {
    const { tours, actif } = monter()
    void tours.trackPreparation('A', () => new Promise(() => undefined))
    expect([actif('A'), actif('B')]).toEqual([{ active: true }, { active: false }])
  })

  it('un tour repris ne bloque pas les autres fils', async () => {
    const { tours, pilote, envoyer } = monter()
    tours.setRecovered('A', new AbortController(), new Promise<void>(() => undefined))
    await envoyer('B')
    expect(pilote).toHaveBeenCalledOnce()
  })
})
