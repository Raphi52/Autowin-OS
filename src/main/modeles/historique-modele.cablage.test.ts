import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createRunPilotChat, type RunPilotChatDeps } from '../chat/run-pilot-chat'
import type { Message } from '../providers/types'
import { ConversationStore } from '../store/conversations'
import { flattenChatParts, flattenChatPartsForModel } from '../../shared/chat-turn'
import { contenuAssistantPourLeModele } from '../chat/dernier-run-entier'

/**
 * L'HISTORIQUE DU MODELE EST-IL REELLEMENT RECONSTRUIT ?
 *
 * `flattenChatPartsForModel` est teste a part. Ce test-ci verifie le CABLAGE : sans lui, on aurait
 * une fonction correcte que personne n'appelle — « expose mais pas integre », le defaut le plus
 * couteux de ce depot, et celui-la meme qui a laisse cette correction dormir dix jours dans un
 * bureau abandonne.
 *
 * LE TOUR EST JOUÉ, PAS LU. Ce garde cherchait deux lignes dans le texte de `run-pilot-chat.ts` : un
 * nom de variable changé le rendait rouge alors que le modèle recevait la même chose. Il fait
 * maintenant tourner le vrai tour sur le vrai stockage, et lit l'historique remis au modèle.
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

/** Ce que le modèle reçoit à la place de la réponse `enregistree`, au tour suivant du même fil. */
async function reponseRemiseAuModele(donnees: unknown): Promise<string> {
  const store = new ConversationStore()
  const fil = store.create({ title: 'B', provider: 'codex' }).id
  const demande = { role: 'user' as const, content: 'vérifie' }
  store.beginTurn(fil, demande, { turnId: 't1' })
  const outil = { actionId: 'a1', name: 'verify' }
  store.applyTurnEvent(fil, 't1', { kind: 'delta', streamId: 's', text: 'Je vérifie.' })
  store.applyTurnEvent(fil, 't1', { kind: 'command', ...outil })
  store.applyTurnEvent(fil, 't1', { kind: 'result', ...outil, ok: true, data: donnees })
  store.applyTurnEvent(fil, 't1', { kind: 'done' })
  const affichee = store.messagesOf(fil).at(-1)!.content
  const chat = vi.fn(async (_history: Message[]) => ({ text: 'fait' }))
  const deps = avecRepli({
    os: avecRepli({
      waitUntilReady: async () => {},
      roles: {
        bindingDesPetitesTaches: () => ({ provider: 'claude', model: 'petit' }),
        routageChatLectureSeuleActif: () => false,
        getBinding: () => ({ provider: 'codex', model: 'modele-test' })
      },
      conversations: store,
      executionSupervisor: { currentSignal: () => undefined },
      runChatTurn: async (_contenu: string, _signal: AbortSignal, lancer: () => unknown) => lancer()
    }),
    pilot: { chat },
    pendingDirectives: new Map<string, string[]>(),
    turnJournalRoot: mkdtempSync(join(tmpdir(), 'autowin-historique-modele-')),
    isolatedTestInstance: false,
    broadcast: vi.fn(),
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: vi.fn(),
    watchdogEngine: () => undefined
  }) as unknown as RunPilotChatDeps
  await createRunPilotChat(deps)(
    undefined,
    [demande, { role: 'assistant', content: affichee }, { role: 'user', content: 'et alors ?' }],
    fil
  )
  return chat.mock.calls[0][0].at(-2)!.content
}

describe('câblage — l’entrée du modèle est reconstruite depuis les parts', () => {
  // L'entrée qui doit faire échouer un débranchement : parts ignorées, ou lues sans être envoyées. Le
  // modèle ne recevrait que l'étiquette nue « [a exécuté verify] », sans le résultat.
  it('runPilotChat remet au modèle le résultat stocké, pas seulement son étiquette', async () => {
    const remise = await reponseRemiseAuModele({ exitCode: 0, sortie: '12 tests verts' })
    expect(remise).toContain('Je vérifie.')
    expect(remise).toContain('12 tests verts')
  })

  it('un résultat différent change ce que le modèle reçoit', async () => {
    const remise = await reponseRemiseAuModele({ exitCode: 1, sortie: 'tri.test.ts rouge' })
    expect(remise).toContain('tri.test.ts rouge')
    expect(remise).not.toContain('12 tests verts')
  })

  it('sans run à relire, l’entrée du modèle EST flattenChatPartsForModel', () => {
    const parts = [
      { kind: 'text' as const, text: 'Je lance la vérification.' },
      { kind: 'action' as const, actionId: 'a1', name: 'verify', ok: true, data: { exitCode: 0 } }
    ]
    expect(contenuAssistantPourLeModele(parts)).toBe(flattenChatPartsForModel(parts))
  })

  it('l’affichage garde l’étiquette courte — les deux besoins restent séparés', () => {
    const parts = [
      { kind: 'action' as const, actionId: 'a1', name: 'verify', ok: true, data: { exitCode: 0 } }
    ]
    // Si quelqu'un « simplifiait » en faisant pointer les deux vers la même fonction, le rendu
    // deverserait la sortie verbeuse dans l'interface.
    expect(flattenChatParts(parts)).toBe('[a exécuté verify]')
    expect(flattenChatPartsForModel(parts)).toContain('exitCode')
  })
})
