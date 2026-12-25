import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebContents } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { suivreLesGestes } from '../activity/gestes-en-direct'
import type { PilotEvent } from '../agent-pilot/evenements'
import type { Message } from '../providers/types'
import { ConversationStore } from '../store/conversations'
import { createRunPilotChat, type RunPilotChatDeps } from './run-pilot-chat'

/*
 * LE BRANCHEMENT DU SUIVI DES GESTES : deux VRAIS tours de chat tournent ensemble sur le vrai stockage, avec
 * un faux modèle qui annonce ses outils. Débranché, l'app ne saurait plus qui a écrit quoi, et la copie d'un
 * fil ne reprendrait plus rien ; tous les tests de la règle elle-même resteraient verts.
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

const dossiers: string[] = []
const dossier = (nom: string): string => {
  const neuf = realpathSync.native(mkdtempSync(join(tmpdir(), nom)))
  dossiers.push(neuf)
  return neuf
}
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

type Tour = (emettre: (event: PilotEvent) => void) => Promise<void>

function banc(depot: string) {
  const store = new ConversationStore()
  const tours = new Map<string, Tour>()
  const deps = avecRepli({
    os: avecRepli({
      waitUntilReady: async () => {},
      executionWorkspace: depot,
      roles: { getBinding: () => ({ provider: 'claude', model: 'modele-test' }) },
      conversations: store,
      executionSupervisor: { currentSignal: () => undefined },
      runChatTurn: async (_contenu: string, _signal: AbortSignal, lancer: () => unknown) => lancer()
    }),
    pilot: {
      chat: async (messages: Message[], emettre: (event: PilotEvent) => void) => {
        await tours.get(messages.at(-1)!.content)!(emettre)
        return { text: 'fait' }
      }
    },
    pendingDirectives: new Map<string, string[]>(),
    turnJournalRoot: dossier('gestes-journal-'),
    isolatedTestInstance: false,
    broadcast: vi.fn(),
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: vi.fn(),
    watchdogEngine: () => undefined
  }) as unknown as RunPilotChatDeps
  const lancer = createRunPilotChat(deps)
  return {
    fil: (projet: string): string => store.create({ title: projet, provider: 'claude' }).id,
    jouer: (fil: string, tour: Tour): Promise<unknown> => {
      tours.set(fil, tour)
      return lancer({} as WebContents, [{ role: 'user', content: fil }], fil)
    }
  }
}

describe('un vrai tour de chat dit qui écrit dans le dossier partagé', () => {
  it('deux tours ensemble : chaque fichier revient à son fil ; un tour fini ne tient plus rien d’ouvert', async () => {
    const depot = dossier('gestes-depot-')
    const { fil, jouer } = banc(depot)
    const [moi, autre] = [fil('moi'), fil('autre')]
    const suivi = suivreLesGestes(moi)
    const ecrire =
      (nom: string, suite: () => Promise<void>, finir = false): Tour =>
      async (emettre) => {
        emettre({ kind: 'provider-status', text: `Bash · python gen.py ${nom}`, iteration: 0 })
        writeFileSync(join(depot, nom), 'contenu\n')
        if (finir) emettre({ kind: 'provider-status', text: 'Bash terminé - 0 s', iteration: 0 })
        await suite()
      }
    try {
      let vu: unknown
      await jouer(
        autre,
        ecrire('autre.ts', async () => {
          await jouer(
            moi,
            ecrire(
              'moi.ts',
              async () => {
                vu = await suivi.attribuer(depot, ['autre.ts', 'moi.ts'])
              },
              true
            )
          )
        })
      )
      expect(vu).toEqual({ duFil: ['moi.ts'], douteux: [] })

      // L'autre n'a jamais annoncé la fin de sa commande : c'est la fin de son tour qui la ferme.
      await new Promise((suite) => setTimeout(suite, 150))
      writeFileSync(join(depot, 'apres.ts'), 'écrit à la main\n')
      expect(await suivi.attribuer(depot, ['apres.ts'])).toEqual({ duFil: [], douteux: [] })
    } finally {
      suivi.fermer()
    }
  })
})
