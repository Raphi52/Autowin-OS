import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PilotEvent } from '../agent-pilot/evenements'
import { ConversationStore } from '../store/conversations'
import { createRunPilotChat, type RunPilotChatDeps } from './run-pilot-chat'

/*
 * UN REFUS DU SUPERVISEUR N'EST PAS UN STOP. Il coupe SON signal, jamais celui du tour ; le pilote annonce
 * alors une `cancellation`, puis lève la vraie cause. Lue comme un arrêt voulu, elle affichait « Tour arrêté
 * (bouton Stop) » : douze tâches planifiées refusées les 17 et 18/10/2026 sont passées pour des arrêts de
 * l'utilisateur. Le VRAI tour de chat tourne ici, sur le vrai stockage, avec un faux pilote.
 */
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: () => undefined }))

/** Accepte tout appel : les dépendances que ce test n'observe pas (traces, coûts, tâches). */
function souple(): never {
  return new Proxy((): unknown => souple(), {
    get: (_cible, cle) => {
      if (cle === 'then') return undefined
      if (cle === Symbol.iterator) return () => [][Symbol.iterator]()
      if (cle === Symbol.toPrimitive) return () => ''
      return souple()
    },
    apply: () => souple()
  }) as never
}
const avecRepli = <T extends object>(propres: T): T =>
  new Proxy(propres, {
    get: (cible, cle) => (cle in cible ? cible[cle as keyof T] : souple())
  })

const MOTIF = "Budget d'agents atteint (1)"

async function tourRefuseParLeSuperviseur() {
  const store = new ConversationStore()
  const fil = store.create({ title: 'Tâche planifiée', provider: 'claude' }).id
  const superviseur = new AbortController()
  const deps = avecRepli({
    os: avecRepli({
      waitUntilReady: async () => {},
      roles: { getBinding: () => ({ provider: 'claude', model: 'modele-test' }) },
      conversations: store,
      executionSupervisor: { currentSignal: () => superviseur.signal },
      runChatTurn: async (_contenu: string, _signal: AbortSignal, lancer: () => unknown) => lancer()
    }),
    pilot: {
      chat: async (_messages: unknown, emettre: (event: PilotEvent) => void) => {
        superviseur.abort(MOTIF)
        // Ce que fait `reprendreApresErreur` quand le signal reçu est coupé.
        emettre({
          kind: 'cancellation',
          iteration: 0,
          name: 'claude',
          text: 'Annulation demandée par utilisateur',
          data: { reason: superviseur.signal.reason }
        })
        throw new Error(MOTIF)
      }
    },
    pendingDirectives: new Map<string, string[]>(),
    turnJournalRoot: mkdtempSync(join(tmpdir(), 'autowin-refus-superviseur-')),
    isolatedTestInstance: false,
    broadcast: vi.fn(),
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: vi.fn(),
    watchdogEngine: () => undefined
  }) as unknown as RunPilotChatDeps
  const resultat = await createRunPilotChat(deps)(
    undefined,
    [{ role: 'user', content: 'passe quotidienne' }],
    fil
  )
  return { resultat, reponse: store.get(fil)?.messages.find((m) => m.role === 'assistant') }
}

describe('un tour refusé par le superviseur', () => {
  it('finit en échec avec sa cause, jamais comme un arrêt demandé par l’utilisateur', async () => {
    const { resultat, reponse } = await tourRefuseParLeSuperviseur()
    expect(resultat).toMatchObject({ ok: false, cancelled: false })
    expect(resultat.error).toContain(MOTIF)
    expect(reponse?.status).toBe('failed')
    expect(JSON.stringify(reponse)).toContain(MOTIF)
    expect(JSON.stringify(reponse)).not.toContain('bouton Stop')
  })
})
