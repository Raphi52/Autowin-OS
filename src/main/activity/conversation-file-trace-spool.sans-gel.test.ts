import * as fs from 'node:fs'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  appendConversationFileTrace,
  attendreEcrituresDesTraces,
  flushConversationFileTraces,
  readConversationFileTraces,
  type ConversationFileTrace
} from './conversation-file-trace-spool'

/**
 * GEL MESURÉ (2026-10-23, `gels.jsonl`) : de 09:44:09 à 09:44:57 UTC, quatre
 * `appendFileSync` de `conversation-file-trace-spool/events.jsonl` (une ligne de quelques Ko) ont
 * tenu la fenêtre 8,2 s, 10,0 s, 9,8 s puis 7,6 s — 37 s figées depuis le démarrage de 08:01, appelé
 * par `trace-workspace-mutation.ts:91` après chaque écriture d'un outil du chat. Le disque était
 * saturé ; la ligne, elle, est minuscule : c'est l'écriture SUR LE FIL DE LA FENÊTRE qui gèle.
 *
 * DISQUE LENT SIMULÉ : l'écriture asynchrone de `events.jsonl` attend LATENCE_MS hors du fil. Une
 * écriture synchrone se voit à son APPEL, compté : un silence de la boucle mesuré en millisecondes
 * disait la charge du poste autant que le défaut.
 */
const etat = vi.hoisted(() => ({ disqueLent: false }))
const LATENCE_MS = 300

const versJournal = (chemin: unknown): boolean => String(chemin).endsWith('events.jsonl')

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    appendFileSync: vi.fn(original.appendFileSync),
    writeFileSync: vi.fn(original.writeFileSync)
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...original,
    appendFile: vi.fn(async (...args: Parameters<typeof original.appendFile>) => {
      if (etat.disqueLent && versJournal(args[0])) {
        await new Promise((fin) => setTimeout(fin, LATENCE_MS))
      }
      return original.appendFile(...args)
    })
  }
})

const racines: string[] = []
afterEach(() => {
  etat.disqueLent = false
  for (const racine of racines.splice(0)) supprimerArbre(racine)
})

function racineJetable(): string {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trace-sans-gel-'))
  racines.push(racine)
  return racine
}

function trace(conversationId: string, eventId?: string): ConversationFileTrace {
  return {
    ...(eventId ? { eventId } : {}),
    timestamp: new Date().toISOString(),
    conversationId,
    turnId: 'tour-1',
    workspaceRoot: 'C:/depot',
    source: 'chat_tool',
    paths: ['src/a.ts']
  }
}

describe('journal des traces de fichiers — écrire sans tenir la boucle', () => {
  it('disque lent : la trace est lisible aussitôt, et rien ne s’écrit sur le fil de la fenêtre', async () => {
    const racine = racineJetable()
    const journal = join(racine, 'conversation-file-trace-spool', 'events.jsonl')
    etat.disqueLent = true
    vi.mocked(fs.appendFileSync).mockClear()
    vi.mocked(fs.writeFileSync).mockClear()

    expect(appendConversationFileTrace(trace('conv-a'), racine)).toBe('appended')
    // Lue AUSSITÔT, avant que le disque lent ait fini : la trace fait déjà partie du journal.
    expect(readConversationFileTraces('conv-a', racine)).toHaveLength(1)
    // L'appel est revenu avant que le disque ait fini.
    expect(existsSync(journal)).toBe(false)
    await attendreQue(() => existsSync(journal) && readFileSync(journal, 'utf8').endsWith('\n'))
    // Posée UNE fois sur le disque, relue une fois.
    expect(readFileSync(journal, 'utf8').match(/"conv-a"/g)).toHaveLength(1)
    expect(readConversationFileTraces('conv-a', racine)).toHaveLength(1)
    // Aucune écriture synchrone du journal.
    const synchrones = [
      ...vi.mocked(fs.appendFileSync).mock.calls,
      ...vi.mocked(fs.writeFileSync).mock.calls
    ]
    expect(synchrones.filter(([chemin]) => versJournal(chemin))).toHaveLength(0)
  })

  it('une publication rejouée pendant que la première écriture est encore en route reste un doublon', async () => {
    const racine = racineJetable()
    const journal = join(racine, 'conversation-file-trace-spool', 'events.jsonl')
    etat.disqueLent = true

    expect(appendConversationFileTrace(trace('conv-b', 'publication:1'), racine)).toBe('appended')
    expect(appendConversationFileTrace(trace('conv-b', 'publication:1'), racine)).toBe('duplicate')
    await attendreEcrituresDesTraces()
    expect(readFileSync(journal, 'utf8').match(/"conv-b"/g)).toHaveLength(1)
  })

  it("l'arrêt de l'app pose sur le disque, tout de suite, une trace encore en route", async () => {
    const racine = racineJetable()
    const journal = join(racine, 'conversation-file-trace-spool', 'events.jsonl')
    etat.disqueLent = true

    expect(appendConversationFileTrace(trace('conv-c'), racine)).toBe('appended')
    flushConversationFileTraces()
    expect(readFileSync(journal, 'utf8')).toContain('"conv-c"')
    await attendreEcrituresDesTraces()
  })
})
