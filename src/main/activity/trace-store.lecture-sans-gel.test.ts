import { mkdtempSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { TraceStore } from './trace-store'
import type { TraceEventV1 } from './trace-event'

/**
 * LA TRACE D'UN FIL SE LIT SANS TENIR LA FENÊTRE. À chaque réponse affichée, l'app relisait la trace du
 * fil en bloquant : 3,4 s d'un coup pour ouvrir un seul fichier (`gels.jsonl`, 2026-12-22). Le journal
 * est lu d'avance hors du fil ; la lecture synchrone qui suit n'a plus rien à ouvrir.
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, openSync: vi.fn(original.openSync) }
})
const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canaux.set(nom, f) },
  app: { getPath: () => '' }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

const dossiers: string[] = []
const magasins: TraceStore[] = []
/** Un magasin garde son journal ouvert : non fermé, son dossier ne se supprime pas sous Node 20. */
function ouvrir(root: string): TraceStore {
  const magasin = new TraceStore(root)
  magasins.push(magasin)
  return magasin
}
afterEach(async () => {
  canaux.clear()
  for (const m of magasins.splice(0)) m.fermer()
  for (const d of dossiers.splice(0)) await supprimerArbreAsync(d)
})

const evenement = (n: number): TraceEventV1 => ({
  schema: 'autowin.trace/v1',
  id: `evt-${n}`,
  conversationId: 'conv-1',
  turnId: 'turn-1',
  parentId: n ? `evt-${n - 1}` : undefined,
  timestamp: new Date(1_000 + n).toISOString(),
  sequence: n,
  type: 'message',
  status: 'completed',
  actor: { id: 'human', kind: 'human', label: 'Vous' },
  recipient: { id: 'autowin', kind: 'system', label: 'Autowin OS' },
  channel: 'user',
  payloads: [{ kind: 'user-message', content: `texte ${n}` }],
  observation: { boundary: 'renderer', fidelity: 'exact' }
})

/** Un journal écrit par une AUTRE instance : celle qui lit n'en a encore rien en mémoire. */
function journal(): { root: string; lecteur: TraceStore } {
  const root = mkdtempSync(join(tmpdir(), 'trace-sans-gel-'))
  dossiers.push(root)
  ouvrir(root).append(evenement(0)).append(evenement(1))
  return { root, lecteur: ouvrir(root) }
}
const lectures = (): unknown[] =>
  vi.mocked(fs.openSync).mock.calls.filter(([, mode]) => mode === 'r' || mode === undefined)

describe('la trace d’un fil — sans gel', () => {
  it.each(['os:causalTrace', 'os:causalTrace:graphe'])(
    '%s rend toute la trace sans ouvrir un fichier en bloquant',
    async (canal) => {
      const { lecteur } = journal()
      const { registerTracesIpc } = await import('../ipc/chat-traces')
      registerTracesIpc({ bus: {}, os: {}, causalTrace: lecteur } as never)
      vi.mocked(fs.openSync).mockClear()
      const rendus = (await canaux.get(canal)!({}, 'conv-1')) as Array<{ id: string }>
      expect(rendus.map((e) => e.id)).toEqual(['evt-0', 'evt-1'])
      expect(lectures()).toEqual([])
    }
  )

  it('une réponse affichée s’enchaîne au dernier événement sans ouvrir le journal en bloquant', async () => {
    const { lecteur, root } = journal()
    const { registerTourEnCoursIpc } = await import('../ipc/chat-tour-en-cours')
    registerTourEnCoursIpc({ bus: {}, os: {}, causalTrace: lecteur } as never)
    vi.mocked(fs.openSync).mockClear()
    await canaux.get('os:causalTrace:displayed')!({}, 'conv-1', 'bonjour')
    expect(lectures()).toEqual([])
    const relus = ouvrir(root).readConversation('conv-1')
    expect(relus).toHaveLength(3)
    expect(relus[2]).toMatchObject({ parentId: 'evt-1', turnId: 'turn-1', sequence: 2 })
  })

  it('ce qui s’écrit après la lecture d’avance est vu quand même', async () => {
    const { lecteur, root } = journal()
    await lecteur.lireDAvance('conv-1')
    ouvrir(root).append(evenement(2))
    expect(lecteur.readConversation('conv-1').map((e) => e.id)).toEqual(['evt-0', 'evt-1', 'evt-2'])
  })
})
