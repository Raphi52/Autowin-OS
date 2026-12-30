/**
 * LE CANAL DE LA VILLE : la dernière gardée se rend sans calcul, et seule une ville complète se garde.
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import type { VilleDuPoste } from '../../shared/ville'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => Promise<unknown>>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, fn: never) => canaux.set(nom, fn) }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { FICHIER_DE_LA_VILLE } from '../board/ville-gardee'
import { registerCarteDesBesoinsIpc } from './carte-des-besoins'

let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aw-canal-ville-'))
  // Un projet où rien n'a été écrit n'a pas de ville : ce fil y a écrit un fichier.
  writeFileSync(join(racine, 'A.ts'), 'export const un = 1111')
  mkdirSync(join(racine, 'conversation-file-trace-spool'))
  writeFileSync(
    join(racine, 'conversation-file-trace-spool', 'events.jsonl'),
    JSON.stringify({
      conversationId: 'conv-1',
      turnId: 't1',
      workspaceRoot: racine,
      source: 'chat_tool',
      nommeParCommande: true,
      paths: ['A.ts']
    })
  )
})
afterEach(() => rmSync(racine, { recursive: true, force: true }))

const fil = {
  id: 'conv-1',
  title: 'Un fil',
  updatedAt: 10,
  messages: [
    { role: 'user', content: 'fais X', ts: 1_000, messageId: 'u1' },
    { role: 'assistant', content: 'fait', ts: 2_000, messageId: 'a1', turnId: 't1' }
  ]
}
const ville = (...args: unknown[]): Promise<VilleDuPoste | null> =>
  canaux.get('os:ville')?.({}, ...args) as Promise<VilleDuPoste | null>

function monter(archivesChargees: Promise<unknown>): { lectures: () => number } {
  const list = vi.fn(() => [fil])
  registerCarteDesBesoinsIpc({
    os: {
      conversations: { listAvecTexte: list, archivesChargees },
      runsWithGate: async () => [],
      executionWorkspace: racine
    } as never,
    racineDuPoste: racine,
    prechauffageApres: new Promise(() => undefined)
  })
  return { lectures: () => list.mock.calls.length }
}

describe('le canal de la ville', () => {
  it('rend la ville d’avant le redémarrage sans attendre les archives ni rien calculer', async () => {
    monter(Promise.resolve(0))
    expect(await ville(true)).toBeNull()
    const neuve = await ville()
    expect(neuve?.projets[0].demandes).toHaveLength(1)
    await attendreQue(() => existsSync(join(racine, FICHIER_DE_LA_VILLE)))

    const { lectures } = monter(new Promise(() => undefined))
    expect(await ville(true)).toEqual(neuve)
    expect(lectures()).toBe(0)
  })

  it('la neuve attend les archives : sans elles, il manquerait des demandes', async () => {
    let charger: () => void = () => {}
    const { lectures } = monter(new Promise<void>((r) => (charger = r)))
    const neuve = ville()
    await new Promise((r) => setTimeout(r, 20))
    expect(lectures()).toBe(0)
    charger()
    expect((await neuve)?.projets).toHaveLength(1)
    await attendreQue(() => existsSync(join(racine, FICHIER_DE_LA_VILLE)))
  })

  it('archives illisibles : la ville se montre, mais ne remplace pas la complète gardée', async () => {
    monter(Promise.reject(new Error('illisibles')))
    expect((await ville())?.projets).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(join(racine, FICHIER_DE_LA_VILLE))).toBe(false)
  })
})
