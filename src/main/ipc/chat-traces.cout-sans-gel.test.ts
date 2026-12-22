import { appendFileSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * LE COÛT D'UN FIL SE LIT SANS TENIR LA FENÊTRE. `gels.jsonl` : `os:costBreakdown` a figé toute l'app
 * 334 s en deux jours (303 `readFileSync`, pire 213 s d'un coup), à chaque fil ouvert et à chaque fin
 * de tour. Le disque ne répondait plus, et la lecture synchrone faisait attendre la fenêtre avec lui.
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})
const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canaux.set(nom, f) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))
const racine = vi.hoisted(() => ({ dossier: '' }))
vi.mock('../app/app-data', async (original) => ({
  ...(await original<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => racine.dossier
}))

const dossiers: string[] = []
afterEach(async () => {
  canaux.clear()
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

const appel = (id: string, costUsd: number): string =>
  `${JSON.stringify({
    id,
    ts: '2026-12-22T09:00:00.000Z',
    conversationId: 'conv-9',
    turnId: id,
    iteration: 0,
    actor: 'orchestrator',
    provider: 'claude',
    model: 'claude-opus',
    messages: [],
    response: '',
    usage: { inputTokens: 10, outputTokens: 5, costUsd }
  })}\n`

describe('os:costBreakdown — sans gel', () => {
  it('rend le coût du fil sans une seule lecture synchrone de ses journaux', async () => {
    racine.dossier = mkdtempSync(join(tmpdir(), 'cout-sans-gel-'))
    dossiers.push(racine.dossier)
    const { promptObservabilityRoot } = await import('../activity/prompt-observability')
    mkdirSync(promptObservabilityRoot(), { recursive: true })
    const journal = join(promptObservabilityRoot(), 'conv-9.jsonl')
    writeFileSync(journal, appel('a', 0.25))
    appendFileSync(journal, appel('b', 0.5))
    const { appendConvActivity } = await import('../activity/conv-activity')
    appendConvActivity('conv-9', {
      kind: 'exec',
      label: 'sous-agent',
      costUsd: 1,
      usageCallId: 'z'
    })
    const { registerTracesIpc } = await import('./chat-traces')
    registerTracesIpc({ bus: {}, os: {} } as never)

    vi.mocked(fs.readFileSync).mockClear()
    const lignes = (await canaux.get('os:costBreakdown')!({}, 'actor', 'conv-9')) as Array<{
      calls: number
      costUsd: number
    }>

    const lues = vi.mocked(fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))
    expect(lues.filter((chemin) => chemin.includes('conv-9'))).toEqual([])
    // Les deux journaux comptent : 0,25 + 0,5 pour les appels, 1 pour le sous-agent de l'activité.
    expect(lignes.reduce((total, l) => total + l.costUsd, 0)).toBeCloseTo(1.75)
    expect(lignes.reduce((total, l) => total + l.calls, 0)).toBe(3)
  })
})
