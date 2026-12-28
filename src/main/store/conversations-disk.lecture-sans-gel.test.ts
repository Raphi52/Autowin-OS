/**
 * LA RELECTURE DU DÉMARRAGE NE TIENT PLUS L'APP. Mesuré du 20 au 27/12/2026 : lire et décoder les
 * conversations d'un trait figeait le lancement jusqu'à 5 s sur disque mécanique. Deux contrats :
 * aucune lecture synchrone et la main rendue pendant le décodage ; le MÊME résultat que la lecture d'un trait.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ConversationStore, type Conversation } from './conversations'
import {
  attendreEcrituresConversations,
  conversationJournalPath,
  lireConversationsSansGel,
  loadConversations,
  persistConversations
} from './conversations-disk'

vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  return {
    ...reel,
    existsSync: vi.fn(reel.existsSync),
    readFileSync: vi.fn(reel.readFileSync),
    statSync: vi.fn(reel.statSync)
  }
})
const SYNCHRONES = [existsSync, readFileSync, statSync]

let dossier = ''
let chemin = ''
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'aos-lecture-'))
  chemin = join(dossier, 'conversations.json')
})
afterEach(async () => {
  await attendreEcrituresConversations()
  rmSync(dossier, { recursive: true, force: true })
})

const fil = (id: string, texte = 'bonjour'): Conversation =>
  ({
    id,
    title: `Fil ${id}`,
    provider: 'claude',
    createdAt: 1,
    updatedAt: 2,
    messages: [
      { role: 'user', content: texte, ts: 1 },
      { role: 'assistant', content: 'début', ts: 2, turnId: `t-${id}`, status: 'streaming' }
    ]
  }) as Conversation

/** Un texte qui imite, à l'intérieur d'un message, la frontière sur laquelle le snapshot est découpé. */
const PIEGE = 'x\n },\n {\n  "id": "faux"\n }\n]'
const poserSnapshot = (fils: Conversation[]): void =>
  writeFileSync(chemin, JSON.stringify(fils, null, 1), 'utf8')
const poserJournal = (lignes: object[], fin = '\n'): void =>
  writeFileSync(
    conversationJournalPath(chemin),
    lignes
      .map((ligne) => JSON.stringify({ schema: 'autowin.conversation-change/v1', ...ligne }))
      .join('\n') + fin,
    'utf8'
  )
const MOUVEMENTS = [
  { op: 'upsert', conversation: fil('conv-9') },
  {
    op: 'append-messages',
    id: 'conv-1',
    messages: [{ role: 'user', content: 'suite', ts: 5 }],
    updatedAt: 5
  },
  {
    op: 'turn-event',
    id: 'conv-2',
    turnId: 't-conv-2',
    event: { kind: 'delta', text: ' et suite' },
    updatedAt: 6
  },
  { op: 'delete', id: 'conv-3' }
]

describe('lireConversationsSansGel', () => {
  it.each([
    ['snapshot de l’app', 1],
    ['snapshot écrit sur une ligne', undefined]
  ])('%s et journal : même résultat, aucune lecture synchrone', async (_nom, retrait) => {
    writeFileSync(
      chemin,
      JSON.stringify([fil('conv-1', PIEGE), fil('conv-2'), fil('conv-3')], null, retrait)
    )
    poserJournal(MOUVEMENTS)
    const attendu = loadConversations(chemin)
    for (const lecture of SYNCHRONES) vi.mocked(lecture).mockClear()

    const lues = await lireConversationsSansGel(chemin)

    for (const lecture of SYNCHRONES) expect(vi.mocked(lecture)).not.toHaveBeenCalled()
    expect(lues.conversations).toEqual(attendu)
    expect(lues.conversations.map(({ id }) => id)).toEqual(['conv-2', 'conv-1', 'conv-9'])
    expect(lues.conversations[1].messages.map(({ content }) => content)).toContain(PIEGE)
    expect(lues.conversations[0].messages[1].content).toContain('et suite')
    expect([...lues.supprimees]).toEqual(['conv-3'])
    expect(lues.journalPresent).toBe(true)
  })

  it('sans fichier, sans journal, ou avec une dernière ligne coupée : comme la lecture d’un trait', async () => {
    expect(await lireConversationsSansGel(chemin)).toEqual({
      conversations: [],
      supprimees: new Set(),
      journalPresent: false
    })
    poserSnapshot([fil('conv-1')])
    expect((await lireConversationsSansGel(chemin)).conversations).toEqual(
      loadConversations(chemin)
    )
    poserJournal(MOUVEMENTS.slice(0, 2), '\n{"schema":"autowin.conv')
    expect((await lireConversationsSansGel(chemin)).conversations).toEqual(
      loadConversations(chemin)
    )
  })

  it('snapshot abîmé : récupéré depuis son fichier temporaire, sinon l’échec est nommé', async () => {
    writeFileSync(chemin, '[\n {\n  "id": \n }\n]', 'utf8')
    await expect(lireConversationsSansGel(chemin)).rejects.toThrow(/corrompu/)
    writeFileSync(`${chemin}.tmp`, JSON.stringify([fil('conv-1')]), 'utf8')
    expect((await lireConversationsSansGel(chemin)).conversations.map(({ id }) => id)).toEqual([
      'conv-1'
    ])
  })

  it('rend la main pendant le décodage d’un gros historique', async () => {
    poserSnapshot([1, 2, 3, 4, 5, 6].map((n) => fil(`conv-${n}`)))
    // Chaque conversation « coûte » 20 ms : au-delà d'une tranche, l'app doit passer entre deux.
    const vrai = JSON.parse
    let respirations = 0
    const vues: number[] = []
    const espion = vi.spyOn(JSON, 'parse').mockImplementation((texte, relecteur) => {
      const fin = performance.now() + 20
      while (performance.now() < fin);
      vues.push(respirations)
      return vrai(texte, relecteur)
    })
    let enCours = true
    const respirer = (): void => {
      respirations += 1
      if (enCours) setImmediate(respirer)
    }
    setImmediate(respirer)
    try {
      await lireConversationsSansGel(chemin)
    } finally {
      enCours = false
      espion.mockRestore()
    }
    expect(vues).toHaveLength(6)
    expect(new Set(vues).size).toBe(6)
  })

  it('un store branché sur une lecture déjà faite ne relit rien et continue d’écrire', async () => {
    poserSnapshot([fil('conv-1')])
    poserJournal(MOUVEMENTS.slice(1, 2))
    const dejaLues = await lireConversationsSansGel(chemin)
    const store = new ConversationStore(() => 10)
    vi.mocked(readFileSync).mockClear()
    persistConversations(store, chemin, { dejaLues })
    expect(vi.mocked(readFileSync).mock.calls.map(([lu]) => String(lu))).not.toContain(chemin)
    expect(store.get('conv-1')?.messages.some(({ content }) => content === 'suite')).toBe(true)

    store.rename('conv-1', 'Renommé')
    await attendreEcrituresConversations()
    expect(loadConversations(chemin)[0].title).toBe('Renommé')
  })
})
