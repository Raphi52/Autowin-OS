import * as fs from 'node:fs'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * LES APPELS D'UN FIL S'OUVRENT SANS TENIR LA FENÊTRE. `gels.jsonl` : 12 gels imputés à
 * `os:promptCalls` en 14 jours, pire 3,5 s. Les vieux journaux portent encore des images recopiées
 * (150 Mo pour un fil) : les lire d'un bloc, ou les envoyer à l'écran, fige tout.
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

const appel = (id: string, image: string): Record<string, unknown> => ({
  id,
  ts: '2026-12-22T09:00:00.000Z',
  conversationId: 'conv-9',
  turnId: id,
  systemRef: 'empreinte',
  messages: [
    {
      role: 'user',
      content: 'regarde é',
      attachments: [{ name: 'photo.jpg', mimeType: 'image/jpeg', content: image }]
    }
  ],
  response: ''
})
type Appel = {
  id: string
  system?: string
  messages: Array<{ content: string; attachments: Array<{ content: string }> }>
}

async function preparer(lignes: string): Promise<() => Promise<Appel[]>> {
  racine.dossier = mkdtempSync(join(tmpdir(), 'appels-sans-gel-'))
  dossiers.push(racine.dossier)
  const { dossierDesSystemes, promptObservabilityRoot } =
    await import('../activity/prompt-observability')
  const systemes = dossierDesSystemes(promptObservabilityRoot())
  mkdirSync(systemes, { recursive: true })
  writeFileSync(join(systemes, 'empreinte.txt'), 'le prompt système')
  writeFileSync(join(promptObservabilityRoot(), 'conv-9.jsonl'), lignes)
  const { registerTracesIpc } = await import('./chat-traces')
  registerTracesIpc({ bus: {}, os: {} } as never)
  vi.mocked(fs.readFileSync).mockClear()
  return async () => (await canaux.get('os:promptCalls')!({}, 'conv-9')) as Appel[]
}

describe('os:promptCalls — sans gel', () => {
  it('rend les appels avec leur prompt système, sans lecture synchrone ni image recopiée', async () => {
    const lire = await preparer(
      `${JSON.stringify(appel('a', 'A'.repeat(50_000)))}\nligne abîmée\n${JSON.stringify(appel('b', 'court'))}\n`
    )
    const appels = await lire()

    const lues = vi.mocked(fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))
    expect(lues.filter((chemin) => chemin.includes(racine.dossier))).toEqual([])
    expect(appels.map(({ id }) => id)).toEqual(['a', 'b'])
    expect(appels[0].system).toBe('le prompt système')
    expect(appels[0].messages[0].content).toBe('regarde é')
    expect(appels[0].messages[0].attachments[0].content).toContain('50000 caracteres')
    expect(appels[1].messages[0].attachments[0].content).toBe('court')
  })

  it('rend la main entre les lignes d’un gros journal', async () => {
    const lire = await preparer(
      Array.from({ length: 6 }, (_, i) =>
        JSON.stringify(appel(`a${i}`, 'A'.repeat(2_000_000)))
      ).join('\n')
    )
    // Un battement armé à la PREMIÈRE ligne analysée doit passer AVANT que la dernière le soit.
    const analyser = JSON.parse
    let lignes = 0
    let lignesAuBattement = 0
    vi.spyOn(JSON, 'parse').mockImplementation((texte: string) => {
      if (lignes === 0) setImmediate(() => (lignesAuBattement = lignes))
      lignes += 1
      return analyser(texte)
    })
    try {
      expect(await lire()).toHaveLength(6)
    } finally {
      vi.mocked(JSON.parse).mockRestore()
    }
    expect(lignesAuBattement).toBeGreaterThan(0)
    expect(lignesAuBattement).toBeLessThan(6)
  })
})
