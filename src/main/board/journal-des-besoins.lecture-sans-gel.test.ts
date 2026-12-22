import { appendFileSync, mkdtempSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { cleDuJournal, creerJournalDesBesoins } from './journal-des-besoins'

/**
 * OUVRIR LE BOARD NE TIENT PAS LA FENÊTRE. Le journal des besoins, plusieurs Mo, se relisait d'un bloc en
 * bloquant à chaque tour noté : 3,4 s d'un coup (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    readFileSync: vi.fn(original.readFileSync),
    statSync: vi.fn(original.statSync)
  }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

const ligne = (messageId: string): string =>
  `${JSON.stringify({
    v: 1,
    ts: 1,
    conversationId: 'conv-1',
    messageId,
    turnId: 't',
    demandeur: { nom: 'Ana', email: 'a@a', dossier: 'D:/x' },
    besoin: null
  })}\n`

describe('le journal des besoins — lecture sans gel', () => {
  it('rend les demandes, suit les ajouts, et ne lit jamais en bloquant', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'besoins-sans-gel-'))
    dossiers.push(racine)
    const journal = creerJournalDesBesoins({ racine, identite: async () => null })
    vi.mocked(fs.readFileSync).mockClear()
    vi.mocked(fs.statSync).mockClear()

    expect((await journal.lireHorsFil()).size).toBe(0)
    appendFileSync(journal.chemin, ligne('m1'))
    const premiere = await journal.lireHorsFil()
    expect(premiere.get(cleDuJournal('conv-1', 'm1'))?.demandeur?.nom).toBe('Ana')
    // Fichier inchangé : la même valeur, sans relecture.
    expect(await journal.lireHorsFil()).toBe(premiere)
    appendFileSync(journal.chemin, ligne('m2'))
    expect((await journal.lireHorsFil()).size).toBe(2)

    const bloquants = [fs.readFileSync, fs.statSync].flatMap((f) =>
      vi.mocked(f as typeof fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))
    )
    expect(bloquants.filter((chemin) => chemin === journal.chemin)).toEqual([])
  })
})
