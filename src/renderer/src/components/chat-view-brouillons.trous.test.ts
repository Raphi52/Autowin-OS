// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { encodeAttachment } from './chat-attachments'
import { addFiles, type BrouillonsCtx } from './chat-view-brouillons'
import { MAX_ATTACHMENTS, MAX_ATTACHMENTS_BYTES, MAX_ATTACHMENT_BYTES } from './chat-view-outils'
import type { ChatAttachment, ComposerDraft } from './chat-view-types'
import { fauxCtx, suites } from './chat-view-ctx.test-helpers'

vi.mock('./chat-attachments', () => ({ encodeAttachment: vi.fn() }))

const piece = (name: string, size = 1): ChatAttachment =>
  ({ name, size, type: 'text/plain' }) as unknown as ChatAttachment
const fichier = (name: string, size = 1): File =>
  ({ name, size, type: 'text/plain' }) as unknown as File
const vide = (attachments: ChatAttachment[] = []): ComposerDraft =>
  ({ input: '', attachments, error: null }) as unknown as ComposerDraft

function banc(depart: ComposerDraft): {
  ctx: BrouillonsCtx
  brouillon: () => ComposerDraft
  erreur: () => string | null
  signaler: ReturnType<typeof vi.fn>
} {
  const carte = new Map([['fil', depart]])
  const signaler = vi.fn()
  let erreur: string | null = null
  const ctx = fauxCtx<BrouillonsCtx>({
    composerDraftKeyRef: { current: 'fil' },
    composerDraftsRef: { current: carte },
    getComposerDraft: (cle) => carte.get(cle) ?? vide(),
    setDraftError: (_cle, e) => (erreur = e),
    setDraftAttachments: (cle, maj) => {
      const d = carte.get(cle)!
      carte.set(cle, { ...d, attachments: maj(d.attachments) })
    },
    signalerLecture: signaler
  })
  return { ctx, brouillon: () => carte.get('fil')!, erreur: () => erreur, signaler }
}

beforeEach(() => {
  vi.mocked(encodeAttachment)
    .mockReset()
    .mockImplementation(async (f) => piece(f.name, f.size))
})

describe('ajouter des pièces jointes', () => {
  it('accepte le nombre maximal, refuse la pièce suivante en le disant', async () => {
    const b = banc(vide(Array.from({ length: MAX_ATTACHMENTS - 1 }, (_, i) => piece(`${i}`))))
    await addFiles(b.ctx, [fichier('dernière')])
    expect(b.brouillon().attachments).toHaveLength(MAX_ATTACHMENTS)
    expect(b.erreur()).toBeNull()
    await addFiles(b.ctx, [fichier('de trop')])
    expect(b.brouillon().attachments).toHaveLength(MAX_ATTACHMENTS)
    expect(b.erreur()).toContain(String(MAX_ATTACHMENTS))
  })

  it('accepte un fichier au plafond, refuse un octet de plus en le nommant', async () => {
    const b = banc(vide())
    await addFiles(b.ctx, [fichier('pile', MAX_ATTACHMENT_BYTES)])
    expect(b.brouillon().attachments).toHaveLength(1)
    await addFiles(b.ctx, [fichier('trop-gros', MAX_ATTACHMENT_BYTES + 1)])
    expect(b.brouillon().attachments).toHaveLength(1)
    expect(b.erreur()).toContain('trop-gros')
  })

  it('accepte un total au plafond, refuse un octet de plus', async () => {
    const reste = MAX_ATTACHMENTS_BYTES - MAX_ATTACHMENT_BYTES
    const b = banc(vide([piece('a', MAX_ATTACHMENT_BYTES)]))
    await addFiles(b.ctx, [fichier('b', reste)])
    expect(b.brouillon().attachments).toHaveLength(2)
    const c = banc(vide([piece('a', MAX_ATTACHMENT_BYTES)]))
    await addFiles(c.ctx, [fichier('b', reste), fichier('c', 1)])
    expect(c.brouillon().attachments).toHaveLength(1)
    expect(c.erreur()).toBeTruthy()
  })

  it('signale la lecture en cours, puis sa fin, compteur revenu à zéro', async () => {
    const b = banc(vide())
    const ajout = addFiles(b.ctx, [fichier('a')])
    expect(b.brouillon().lectures).toBe(1)
    await ajout
    expect(b.brouillon().lectures).toBe(0)
    expect(b.signaler.mock.calls).toEqual([
      ['fil', true],
      ['fil', false]
    ])
  })

  it.each([
    [new Error('disque débranché'), 'disque débranché'],
    ['coupé', 'coupé']
  ])('une lecture ratée (%s) est dite, et libère l’envoi', async (panne, dit) => {
    vi.mocked(encodeAttachment).mockRejectedValueOnce(panne)
    const b = banc(vide())
    await addFiles(b.ctx, [fichier('a'), fichier('b')])
    await suites()
    expect(b.erreur()).toContain(dit)
    expect(b.brouillon()).toMatchObject({ attachments: [], lectures: 0 })
  })

  it('un fil supprimé pendant la lecture ne redevient pas un brouillon', async () => {
    const b = banc(vide())
    const ajout = addFiles(b.ctx, [fichier('a')])
    b.ctx.composerDraftsRef.current.set('fil', vide())
    await ajout
    expect(b.brouillon().lectures).toBeUndefined()
    expect(b.signaler).toHaveBeenCalledTimes(1)
  })
})
