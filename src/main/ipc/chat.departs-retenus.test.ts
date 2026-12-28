import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { ipcMain, type IpcMainInvokeEvent } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FILS_EN_PARALLELE_MAX } from '../../shared/lancer-en-fils'
import { lireLigneDAttente } from '../../shared/attente-du-tour'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import type { RunPilotChat } from '../chat/run-pilot-chat'
import { enregistrerEnvoiChat, reprendreLesDepartsRetenus } from './chat'
import { registerTourEnCoursIpc } from './chat-tour-en-cours'
import { behaviourRendererOptions } from './ipc-senders'

const vers = vi.hoisted(() => vi.fn())
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0', on: vi.fn() },
  BrowserWindow: { getAllWindows: () => [{ webContents: { send: vers } }] },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))

const TAPE = [{ role: 'user', content: 'bonjour' }]
/** La suite que le mode auto renvoie seul. */
const MESSAGES = [{ role: 'user', content: 'bonjour', suiteDuModeAuto: true }]
let dossier = ''
beforeEach(() => {
  vers.mockClear()
  dossier = mkdtempSync(join(tmpdir(), 'departs-ipc-'))
})
afterEach(() => rmSync(dossier, { recursive: true, force: true }))

function app() {
  const tours = new ActiveChatTurns()
  tours.departs.brancher(dossier)
  const pilote = vi.fn<RunPilotChat>(async () => ({ ok: true, cancelled: false, turnId: 't' }))
  enregistrerEnvoiChat(tours, pilote)
  registerTourEnCoursIpc({
    activeChatTurns: tours,
    bus: { abortOrchestration: () => false }
  } as never)
  const event = {
    sender: {},
    senderFrame: { url: pathToFileURL(behaviourRendererOptions().rendererHtmlPath).href }
  } as IpcMainInvokeEvent
  const appeler = (nom: string, ...args: unknown[]): unknown =>
    vi
      .mocked(ipcMain.handle)
      .mock.calls.findLast(([n]) => n === nom)![1](event, ...args)
  return { tours, pilote, appeler }
}

/**
 * Le 2026-12-28, deux messages tapés sont restés 18 min sur un bloc Raisonnement vide : ils
 * attendaient un redémarrage, lui-même bloqué par le long tour d'un autre fil.
 */
it('un message tapé pendant la retenue part tout de suite', async () => {
  const { tours, pilote, appeler } = app()
  tours.departs.retenir()
  expect(await appeler('os:pilotChat', TAPE, 'A')).toMatchObject({ ok: true })
  expect(pilote).toHaveBeenCalledOnce()
  expect(readdirSync(dossier)).toEqual([])
  expect(vers).not.toHaveBeenCalled()
})

it('une relance automatique retenue dit dans le fil ce qu’elle attend, puis se tait', async () => {
  const { tours, appeler } = app()
  tours.departs.retenir()
  const envoi = appeler('os:pilotChat', MESSAGES, 'A')
  const lignes = (): unknown[] =>
    vers.mock.calls.map(([canal, e]) => [canal, e.conversationId, lireLigneDAttente(e.text)])
  expect(lignes()).toEqual([
    [
      'pilot:event',
      'A',
      { etat: 'attente-legitime', phrase: expect.stringContaining('redémarrer') }
    ]
  ])
  tours.departs.relacher()
  await envoi
  expect(lignes().at(-1)).toEqual(['pilot:event', 'A', { etat: 'finie', phrase: '' }])
})

it('une relance automatique pendant la retenue attend, puis part une fois relâchée', async () => {
  const { tours, pilote, appeler } = app()
  tours.departs.retenir()
  const envoi = appeler('os:pilotChat', MESSAGES, 'A')
  await Promise.resolve()
  expect(pilote).not.toHaveBeenCalled()
  // L'écran ne doit pas le croire interrompu.
  expect(appeler('os:pilotChat:active', 'A')).toEqual({ active: true })
  tours.departs.relacher()
  expect(await envoi).toMatchObject({ ok: true })
  expect(pilote).toHaveBeenCalledOnce()
})

it('Stop sur un message retenu : aucun tour ne part', async () => {
  const { tours, pilote, appeler } = app()
  tours.departs.retenir()
  const envoi = appeler('os:pilotChat', MESSAGES, 'A')
  expect(appeler('os:pilotChat:cancel', 'A')).toEqual({ ok: true })
  expect(await envoi).toMatchObject({ ok: false, cancelled: true })
  expect(pilote).not.toHaveBeenCalled()
  expect(readdirSync(dossier)).toEqual([])
})

it('l’app rouverte envoie les messages retenus une seule fois, sauf ceux d’un fil supprimé', async () => {
  const avant = app()
  avant.tours.departs.retenir()
  void avant.appeler('os:pilotChat', MESSAGES, 'A')
  void avant.appeler('os:pilotChat', MESSAGES, 'supprime')

  const apres = app()
  const os = {
    waitUntilReady: async () => {},
    conversations: { get: (id: string) => (id === 'A' ? {} : undefined) },
    executionSupervisor: { runOutsideCurrent: (f: () => unknown) => f() }
  }
  vi.useFakeTimers()
  try {
    reprendreLesDepartsRetenus(apres.tours, os as never, apres.pilote)
    await vi.advanceTimersByTimeAsync(120_000)
  } finally {
    vi.useRealTimers()
  }
  expect(apres.pilote).toHaveBeenCalledOnce()
  // Envoyé par une personne : la marque survit au redémarrage.
  expect(apres.pilote.mock.calls[0].slice(0, 3)).toEqual(['message-retenu', MESSAGES, 'A'])
  expect(readdirSync(dossier)).toEqual([])
})

/** Le 2026-12-26, un message tapé a attendu 67 min après la réouverture, derrière des tours longs. */
it('l’app rouverte : un message venu de l’écran n’attend pas la fin des tours des autres fils', async () => {
  const avant = app()
  avant.tours.departs.retenir()
  const fils = Array.from({ length: FILS_EN_PARALLELE_MAX + 2 }, (_, i) => `fil-${i}`)
  for (const fil of fils) void avant.appeler('os:pilotChat', MESSAGES, fil)

  const apres = app()
  apres.pilote.mockImplementation(() => new Promise(() => {}))
  const os = {
    waitUntilReady: async () => {},
    conversations: { get: () => ({}) },
    executionSupervisor: { runOutsideCurrent: (f: () => unknown) => f() }
  }
  vi.useFakeTimers()
  try {
    reprendreLesDepartsRetenus(apres.tours, os as never, apres.pilote)
    await vi.advanceTimersByTimeAsync(fils.length * 60_000)
  } finally {
    vi.useRealTimers()
  }
  expect(apres.pilote.mock.calls.map((appel) => appel[2]).sort()).toEqual(fils)
})
