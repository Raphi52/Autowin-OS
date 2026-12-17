import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { ipcMain } from 'electron'
import { registerTourEnCoursIpc } from '../ipc/chat-tour-en-cours'
import { solderOrientations } from '../../shared/orientations-en-cours'
import { ConversationStore } from '../store/conversations'
import { createRunPilotChat, type RunPilotChatDeps } from './run-pilot-chat'

/**
 * FIN DE TOUR : UNE ORIENTATION DÉJÀ REMISE N'EST PAS ORPHELINE (2026-10-28).
 *
 * Depuis c1736619, le contrôle lancé avant chaque outil du CLI remet au modèle une orientation
 * en plein appel (tour 2e218711-cf9d-4a92-b161-b7840f791264, saisie ts 1793225455947).
 * Elle reste pourtant dans la file en mémoire tant que la boucle ne l'a pas relue. Si le tour
 * s'arrête avant (Stop, erreur), le `finally` la rendait à l'écran : renvoyée comme un tour de plus,
 * alors que le modèle l'avait déjà lue. Le `finally` passe donc la file par le journal (`rendue`).
 */
const solde = vi.hoisted(() => ({
  appels: [] as Array<{ fil: string; textes: string[]; par: string }>
}))
vi.mock('../conversations/orientations-en-cours-app', () => ({
  deposerOrientationDuFil: vi.fn(),
  solderOrientationsDuFil: (fil: string, textes: string[], par: string) => {
    solde.appels.push({ fil, textes: [...textes], par })
    return solderOrientations(
      { lire: () => '', ajouter: vi.fn() },
      'journal',
      fil,
      textes,
      2000,
      'rendue',
      () => [
        { type: 'orientation', fil, id: 'a', texte: 'déjà remise par le contrôle' },
        { type: 'solde', fil, ids: ['a'], par: 'controle' }
      ]
    )
  }
}))
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: () => {} }))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

function souple(): never {
  const fn = (): unknown => souple()
  return new Proxy(fn, {
    get: (_cible, cle) => {
      if (cle === 'then') return undefined
      if (cle === Symbol.iterator) return () => [][Symbol.iterator]()
      if (cle === Symbol.toPrimitive) return () => ''
      return souple()
    },
    apply: () => souple()
  }) as never
}

const avecRepli = <T extends object>(propres: T): T =>
  new Proxy(propres, {
    get: (cible, cle) => (cle in cible ? cible[cle as keyof T] : souple())
  })

describe('fin de tour — orientations déjà remises par le contrôle', () => {
  it.each([false, true])('ne rend que les orientations non lues, clic auto %s', async (auto) => {
    solde.appels.length = 0
    vi.mocked(ipcMain.handle).mockClear()
    let t = 1000
    const store = new ConversationStore(() => t++)
    const fil = store.create({ title: 'B', provider: 'codex' })
    const pendingDirectives = new Map<string, string[]>()
    registerTourEnCoursIpc({
      pendingDirectives,
      os: { conversations: store },
      broadcast: vi.fn(),
      activeChatTurns: { waitForActive: async () => true }
    } as unknown as Parameters<typeof registerTourEnCoursIpc>[0])
    const injecter = vi
      .mocked(ipcMain.handle)
      .mock.calls.find(([nom]) => nom === 'os:pilotChat:inject')![1]
    await expect(
      injecter({} as never, fil.id, 'jamais lue', undefined, 'inconnue')
    ).resolves.toEqual({ ok: false })
    expect(pendingDirectives.has(fil.id)).toBe(false)
    const pilot = {
      chat: vi.fn(async (_messages: unknown, surEvenement: (e: unknown) => void) => {
        // fix-ok: la première orientation déjà lue décale le rang du clic auto rendu à l'écran.
        pendingDirectives.set(fil.id, ['déjà remise par le contrôle'])
        await injecter({} as never, fil.id, 'jamais lue', undefined, auto ? 'mode-auto' : undefined)
        surEvenement({ kind: 'done', text: 'fini' })
        return { text: 'fini' }
      })
    }
    const os = avecRepli({
      waitUntilReady: async () => {},
      roles: { getBinding: () => ({ provider: 'codex', model: 'modele-test' }) },
      conversations: store,
      executionSupervisor: { currentSignal: () => undefined },
      runChatTurn: async (_contenu: string, _signal: AbortSignal, lancer: () => unknown) => lancer()
    })
    const broadcast = vi.fn()
    const deps = avecRepli({
      os,
      pilot,
      pendingDirectives,
      turnJournalRoot: mkdtempSync(join(tmpdir(), 'autowin-orient-remises-')),
      isolatedTestInstance: false,
      broadcast,
      drainPendingDirectives: () => [],
      notifyWatchdogWorkflowIncident: vi.fn(),
      watchdogEngine: () => undefined
    }) as unknown as RunPilotChatDeps

    await createRunPilotChat(deps)(undefined, [{ role: 'user', content: 'go' }], fil.id)

    expect(solde.appels).toEqual([
      { fil: fil.id, textes: ['déjà remise par le contrôle', 'jamais lue'], par: 'rendue' }
    ])
    const orphelines = broadcast.mock.calls
      .map(([e]) => e as { type: string; textes?: string[] })
      .filter((e) => e.type === 'directives-orphelines')
    expect(orphelines).toEqual([
      {
        type: 'directives-orphelines',
        convId: fil.id,
        textes: ['jamais lue'],
        ...(auto && { rangsModeAuto: [0] })
      }
    ])
    expect(pendingDirectives.has(fil.id)).toBe(false)
  })
})
