import { mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { Conversation } from './conversations'
import { materializeChatArtifact, readConversationArtifact } from './chat-artifact-store'

/**
 * OUVRIR UN FIL ILLUSTRÉ NE TIENT PAS LA FENÊTRE. Chaque image et chaque fichier d'un fil se lisait en
 * bloquant à l'ouverture, jusqu'à 16 Mo pièce : 4,4 s figées ce matin-là (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

describe('l’aperçu d’un fichier du fil — sans gel', () => {
  it('rend le fichier entier sans le lire en bloquant', async () => {
    const base = mkdtempSync(join(tmpdir(), 'apercu-sans-gel-'))
    dossiers.push(base)
    const source = join(base, 'image.png')
    writeFileSync(source, Buffer.from([1, 2, 3]))
    const range = materializeChatArtifact(
      {
        id: 'image-1',
        name: 'image.png',
        mimeType: 'image/png',
        kind: 'image',
        size: 3,
        path: source,
        source: { provider: 'claude', tool: 'Read' }
      } as never,
      'conv-1',
      'turn-1',
      base
    )
    const fil = {
      id: 'conv-1',
      messages: [
        { role: 'assistant', turnId: 'turn-1', parts: [{ kind: 'artifact', artifact: range }] }
      ]
    } as unknown as Conversation
    vi.mocked(fs.readFileSync).mockClear()
    expect(await readConversationArtifact(fil, 'turn-1', 'image-1', base)).toMatchObject({
      ok: true,
      encoding: 'base64',
      content: 'AQID'
    })
    expect(vi.mocked(fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))).not.toContain(
      range.path
    )
  })
})
