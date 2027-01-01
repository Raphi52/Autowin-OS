import { describe, expect, it, vi } from 'vitest'
import ts from 'typescript'
import { chercher, lireLeCode } from './structure-du-code.test-helpers'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canaux.set(nom, f) }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { registerTracesIpc } from '../ipc/chat-traces'

describe('Native prompt trace read contract', () => {
  it('keeps causal trace consultation read-only', async () => {
    const appelees: string[] = []
    // Toute méthode de la trace se note : une écriture ajoutée à la consultation se verrait ici.
    const causalTrace = new Proxy(
      {},
      {
        get: (_cible, nom) => (fil: string) => {
          appelees.push(`${String(nom)}:${fil}`)
          return nom === 'readConversation' ? ['évènement'] : undefined
        }
      }
    )
    registerTracesIpc({ bus: {}, os: {}, headlessTestInstance: false, causalTrace } as never)

    expect(await canaux.get('os:causalTrace')!({}, 'conv-1')).toEqual(['évènement'])
    expect(appelees).toEqual(['lireDAvance:conv-1', 'readConversation:conv-1'])
  })

  it('no legacy migration runs at startup', () => {
    // La migration de démarrage est RETIRÉE (2026-10-19) : chaque appel de modèle est
    // écrit dans la trace au moment où il a lieu, avec le même identifiant (`run-pilot-chat.ts`,
    // `orchestration-observability.ts`) — 0 appel manquant sur 354 vérifiés. Elle ne rattrapait
    // plus rien et coûtait un `statSync` par conversation à chaque démarrage (9,1 s le 19/10).
    // Interdiction posée sur le code : aucun effet à observer, seul le nom absent le prouve.
    const noms = chercher(lireLeCode('src/main/index.ts'), ts.isIdentifier).map((n) => n.text)
    expect(noms).toContain('TraceStore')
    expect(noms).not.toContain('migrateLegacyCausalTraces')
  })
})
