import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hydrateStoredAssistant } from '../../renderer/src/components/chat-view-evenements'
import type { Msg as MsgDeLEcran } from '../../renderer/src/components/chat-view-types'
import { lireSuitesDuFil } from '../../renderer/src/components/markdown-recommandation'
import { createRunPilotChat, type RunPilotChatDeps } from '../chat/run-pilot-chat'
import type { Message } from '../providers/types'
import { ConversationStore } from '../store/conversations'
import { blocRelanceSansCible } from './relance-sans-cible'

/**
 * « GO » ET LE BOUTON DÉSIGNENT LA MÊME SUITE, même quand deux réponses du fil ont le même texte.
 *
 * Le vrai tour de chat prépare l'historique depuis le vrai stockage ; le bouton est lu par son vrai code.
 * Seul le modèle est faux.
 */
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: () => undefined }))

/** Accepte tout appel : traces, coûts et tâches ne sont pas observés ici. */
function souple(): never {
  return new Proxy(() => undefined, {
    get: (_cible, cle) => {
      if (cle === 'then') return undefined
      if (cle === Symbol.iterator) return () => [][Symbol.iterator]()
      return cle === Symbol.toPrimitive ? () => '' : souple()
    },
    apply: () => souple()
  }) as never
}
const avecRepli = <T extends object>(propres: T): T =>
  new Proxy(propres, { get: (cible, cle) => (cle in cible ? cible[cle as keyof T] : souple()) })

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
})

const SUITE = 'Relis le rapport'
const REPONSE = `Contrôle fait.\n\n👉 Recommandé : ${SUITE}.\nAUTOWIN_PROMPT_V1: [90] ${SUITE}`

type Fin = 'done' | 'cancelled' | 'interrupted'

function fil(fins: readonly Fin[]) {
  const store = new ConversationStore(() => Date.parse('2026-12-17T10:00:00+01:00'))
  const { id } = store.create({ title: 'Go', provider: 'codex' })
  fins.forEach((fin, rang) => {
    const turnId = `tour-${rang}`
    store.beginTurn(id, { content: `contrôle ${rang}` }, { turnId })
    store.applyTurnEvent(id, turnId, { kind: 'delta', streamId: 't', text: REPONSE })
    store.applyTurnEvent(id, turnId, { kind: fin })
  })
  const racine = mkdtempSync(join(tmpdir(), 'autowin-go-'))
  dossiers.push(racine)
  const chat = vi.fn(async (_historique: Message[] = []) => ({ text: 'fait' }))
  const lancer = createRunPilotChat(
    avecRepli({
      os: avecRepli({
        waitUntilReady: async () => {},
        roles: { getBinding: () => ({ provider: 'codex', model: 'modele-test' }) },
        conversations: store,
        executionSupervisor: { currentSignal: () => undefined },
        runChatTurn: async (_contenu: string, _signal: AbortSignal, jouer: () => unknown) => jouer()
      }),
      pilot: { chat },
      pendingDirectives: new Map<string, string[]>(),
      turnJournalRoot: racine,
      isolatedTestInstance: false,
      broadcast: vi.fn(),
      drainPendingDirectives: () => [],
      notifyWatchdogWorkflowIncident: vi.fn(),
      watchdogEngine: () => undefined
    }) as unknown as RunPilotChatDeps
  )
  return {
    /** Ce que le bouton propose à l'écran. */
    bouton: (): string | null =>
      lireSuitesDuFil(
        store
          .messagesOf(id)
          .map((m) =>
            m.role === 'assistant'
              ? (hydrateStoredAssistant(m as never) as unknown as MsgDeLEcran)
              : ({ role: 'user', content: m.content } as MsgDeLEcran)
          )
      ).principale,
    /** L'historique remis au modèle quand la personne tape « go » ; `garde` messages seulement. */
    go: async (garde = Infinity): Promise<Message[]> => {
      const recus = store.messagesOf(id).map(({ role, content }) => ({ role, content }))
      await lancer({} as never, [...recus.slice(-garde), { role: 'user', content: 'go' }], id)
      return chat.mock.calls.at(-1)![0]!
    }
  }
}

const arretes = (historique: readonly Message[]): boolean[] =>
  historique
    .filter((m) => m.role === 'assistant')
    .map((m) => Boolean((m as { arrete?: boolean }).arrete))

describe('« go » après deux réponses identiques', () => {
  it.each(['cancelled', 'interrupted'] as const)(
    'la première coupée (%s), la seconde terminée : la même suite que le bouton',
    async (coupure) => {
      const { bouton, go } = fil([coupure, 'done'])
      expect(bouton()).toBe(SUITE)
      const historique = await go()
      expect(arretes(historique)).toEqual([true, false])
      expect(blocRelanceSansCible(historique).split('\n').at(-1)).toBe(SUITE)
    }
  )

  it('la première terminée, la seconde coupée : ni « go » ni bouton', async () => {
    const { bouton, go } = fil(['done', 'cancelled'])
    expect(bouton()).toBeNull()
    const historique = await go()
    expect(arretes(historique)).toEqual([false, true])
    expect(blocRelanceSansCible(historique)).toBe('')
  })

  it('un historique tronqué à gauche garde la bonne réponse', async () => {
    const { go } = fil(['cancelled', 'cancelled', 'done'])
    const historique = await go(2)
    expect(arretes(historique)).toEqual([false])
    expect(blocRelanceSansCible(historique).split('\n').at(-1)).toBe(SUITE)
  })
})
