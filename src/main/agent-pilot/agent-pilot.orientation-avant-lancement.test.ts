import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot } from './agent-pilot'
import { debutDesOrientations } from '../providers/claude'
import type { Message, SendOptions, SendResult } from '../providers/types'
import {
  deposerOrientation,
  livrerOrientationsEnAttente,
  type IoJournalOrientations
} from '../../shared/orientations-en-cours'
import { lignesDuJournal } from '../../shared/messages-entre-fils'

/*
 * UN MESSAGE ENVOYÉ AVANT LE LANCEMENT DU MODÈLE LUI ARRIVE (tour 589dec61, conv-630). La boucle relit
 * sa file, puis l'app relève les fichiers du projet (4 min ce jour-là), puis le modèle part. Un message
 * de 17:43:17 avec deux images est tombé entre les deux : le contrôle ne remettait que ce qui suivait
 * le lancement (17:44:24). Il n'a été lu qu'à 20:04, une fois 100 images livrées sans lui.
 */
const relever = vi.hoisted(() => ({ pendant: (): void => undefined }))
vi.mock('./aides-du-tour', async (original) => ({
  ...(await original<typeof import('./aides-du-tour')>()),
  captureSaufAnnulation: async () => {
    relever.pendant()
    return undefined
  }
}))

const CLOTURE = '✅ Fait.\n📍 Maintenant : vert.\n⏳ Reste à faire : rien.\n👉 Recommandé : rien.'
let dossier: string
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'orient-avant-'))
  vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
})
afterEach(() => {
  vi.useRealTimers()
  relever.pendant = () => undefined
  rmSync(dossier, { recursive: true, force: true })
})

/** Joue un tour et rend ce que le contrôle remettrait au premier outil du modèle. */
async function remisAuPremierOutil(io: IoJournalOrientations): Promise<string | undefined> {
  let depuis = Number.NaN
  const registry = {
    send: vi.fn(async (_p: string, _m: Message[], o: SendOptions): Promise<SendResult> => {
      depuis = debutDesOrientations(o)
      return { text: CLOTURE, sessionId: 's' } as SendResult
    }),
    describePrompt: vi.fn(() => ({ provider: 'claude', messages: [], transport: 't' }))
  }
  const bus = {
    catalog: vi.fn(() => []),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => ({ ok: true })),
    workspaceDuTour: dossier
  }
  await new AgentPilot(
    registry as never,
    { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as never,
    bus as never
  ).chat(
    [{ role: 'user', content: 'go' }],
    () => {},
    undefined,
    2,
    'conv-630',
    undefined,
    () => []
  )
  expect(registry.send).toHaveBeenCalled()
  const conf = { fil: 'conv-630', journal: 'j', depuis }
  return livrerOrientationsEnAttente(io, conf, 1_250_000, lignesDuJournal)?.texte
}

const memoire = (): IoJournalOrientations => {
  let contenu = ''
  return { lire: () => contenu, ajouter: (_c, l) => void (contenu += `${l}\n`) }
}

describe('message envoyé pendant la préparation du tour', () => {
  it('est remis au premier outil du modèle', async () => {
    const io = memoire()
    relever.pendant = () => {
      vi.setSystemTime(1_030_000)
      const texte = 'avec mes cartes'
      deposerOrientation(io, 'j', { id: 'o1', at: Date.now(), fil: 'conv-630', texte })
      vi.setSystemTime(1_240_000)
      relever.pendant = () => undefined
    }
    expect(await remisAuPremierOutil(io)).toContain('avec mes cartes')
  })

  it('jumeau : un message d’avant la relecture de la file ne ressurgit pas', async () => {
    const io = memoire()
    deposerOrientation(io, 'j', { id: 'v', at: 999_000, fil: 'conv-630', texte: 'vieux' })
    expect(await remisAuPremierOutil(io)).toBeUndefined()
  })

  it('un appel hors du chat garde l’heure de son lancement', () => {
    expect(debutDesOrientations({})).toBe(1_000_000)
  })

  it('les deux lanceurs (Claude ; Codex et agy) s’en servent', () => {
    for (const f of ['claude.ts', 'gardes-tour.ts'])
      expect(readFileSync(join(__dirname, '..', 'providers', f), 'utf8')).toMatch(
        /\.\.\.reservation, depuis: debutDesOrientations\(opts\)/
      )
  })
})
