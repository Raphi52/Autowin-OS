/**
 * LE CANAL DES QUÊTES : des fils du poste à la checklist, par le vrai calcul du Board. Entrées qui
 * doivent le faire échouer : un canal ouvert à une page étrangère, une fiche ignorée, un fil écrit.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { Quete } from '../../shared/quetes'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>())
const garde = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, fn: never) => canaux.set(nom, fn) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: garde }))

import { cleDuJournal } from '../board/journal-des-besoins'
import { registerCarteDesBesoinsIpc } from './carte-des-besoins'

const racine = mkdtempSync(join(tmpdir(), 'aw-canal-quetes-'))
afterAll(() => rmSync(racine, { recursive: true, force: true }))

const maintenant = Date.now()
const CLOTURE =
  '✅ Fait\n1. Posé.\n\n📍 Maintenant\nEn place.\n\n⏳ Reste à faire\n- Prix conseillé\n- Le lot 1 doit finir\n\n👉 Recommandé\nRegarde.'
const fil = Object.freeze({
  id: 'conv-1',
  title: 'Un fil',
  updatedAt: maintenant,
  messages: [
    { role: 'user', content: 'glisse les pièces', ts: maintenant - 1_000, messageId: 'u1' },
    { role: 'assistant', content: CLOTURE, ts: maintenant, messageId: 'a1', status: 'completed' }
  ]
})

/** Rangé sous un nom libre, sans dossier : le Board ne le montre pas, la liste des fils si. */
const filDeCategorie = {
  ...fil,
  id: 'conv-2',
  categorie: 'Perso',
  updatedAt: maintenant - 5_000,
  messages: fil.messages.map((m) => ({ ...m, ts: m.ts - 5_000 }))
}

describe('le canal des quêtes', () => {
  afterEach(() => garde.mockReset())
  const quetes = (): Promise<Quete[]> => canaux.get('os:quetes')?.({}) as Promise<Quete[]>
  // Relu une seule fois, à l'enregistrement du canal : aucun dossier au menu du Chat.
  writeFileSync(
    join(racine, 'board-dossiers-du-chat.json'),
    JSON.stringify({ dossiers: [], retires: [] })
  )
  registerCarteDesBesoinsIpc({
    os: {
      conversations: {
        listAvecTexte: () => [fil, filDeCategorie],
        archivesChargees: Promise.resolve()
      },
      runsWithGate: async () => [],
      executionWorkspace: 'C:/projet'
    } as never,
    lireFiches: async () =>
      new Map(['conv-1', 'conv-2'].map((id) => [cleDuJournal(id, 'u1'), `${id}/pieces/RUN.md`])),
    lirePlans: () =>
      [
        {
          chef: 'conv-1',
          statut: 'en-cours',
          creeLe: 0,
          lots: [{ rang: 1, etat: 'en-cours', fil: 'conv-9' }]
        }
      ] as never,
    racineDuPoste: racine,
    prechauffageApres: new Promise(() => undefined)
  })

  it('rend la quête de la fiche, étape vécue puis reste à faire', async () => {
    const [quete] = await quetes()
    expect(quete.cle).toBe('conv-1/pieces/RUN.md')
    expect(quete.etapes.map((e) => e.titre)).toEqual([
      'Glisse les pièces',
      'Prix conseillé',
      'Le lot 1 doit finir'
    ])
    // Par le vrai canal : les plans du poste arrivent jusqu'au calcul.
    expect(quete.etapes.map((e) => e.suivi?.conversationId)).toEqual([
      undefined,
      'conv-1',
      'conv-9'
    ])
    expect(garde).toHaveBeenCalledWith({}, 'Quêtes')
  })

  it('un fil rangé sous une catégorie a sa quête, même si le Board ne montre que les dossiers', async () => {
    expect((await quetes()).map((q) => q.projet)).toContain('Perso')
  })

  it('refuse une page étrangère avant tout calcul', async () => {
    garde.mockImplementation(() => {
      throw new Error('expéditeur refusé')
    })
    await expect(quetes()).rejects.toThrow('expéditeur refusé')
  })
})
