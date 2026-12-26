/**
 * Supprimer un fil dont un RUN de développement tourne doit l'ARRÊTER, comme le bouton Stop
 * (2026-10-22).
 *
 * Le défaut : `os:pilotChat:cancel` (Stop) coupe le run (`abortOrchestration`) ET le tour ; les deux
 * canaux de suppression ne coupaient que le tour. Or le run n'écoute QUE son propre interrupteur
 * (`commands.ts`, `runTask(…, abortController.signal)`), et le tour l'attend sans écouter le sien
 * (`agent-pilot.ts`, `execCommandTolerante`). Le run allait donc au bout, et la suppression attendait
 * sa fin : le fil restait affiché tant que le run tournait.
 *
 * Le modèle ci-dessous reproduit exactement cette dépendance : un tour dont la fin n'arrive QUE quand
 * le run est coupé. Une version fausse laisse la suppression en attente ; le test le voit au bout de
 * 300 ms au lieu de pendre.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from '../store/conversations'
import { ActiveChatTurns } from '../chat/active-chat-turns'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn)
  }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { registerConversationsIpc } from './conversations'
import { CorbeilleDesConversations } from '../store/corbeille-conversations'

const store = new ConversationStore(() => 1)
const tours = new ActiveChatTurns()
/** Les runs en vol, par fil : ce que tient `AppCommandBus.activeOrchestrations`. */
const runs = new Map<string, AbortController>()
const coupes: Array<{ id: string; motif: string }> = []
/** Les fils dont les fichiers ont été effacés pour de bon : aucun, tant qu'ils sont en corbeille. */
const effaces: string[] = []
const dossier = mkdtempSync(join(tmpdir(), 'aos-arret-'))
const corbeille = new CorbeilleDesConversations({
  store,
  path: join(dossier, 'conversations.json'),
  effacerFichiers: (id) => void effaces.push(id)
})
afterAll(() => rmSync(dossier, { recursive: true, force: true }))

beforeAll(() => {
  registerConversationsIpc({
    os: { conversations: store } as never,
    activeChatTurns: tours,
    corbeille,
    broadcast: () => undefined,
    couperLeRun: (id: string, motif: string) => {
      coupes.push({ id, motif })
      const run = runs.get(id)
      run?.abort(motif)
      return Boolean(run)
    }
  } as never)
})

afterEach(() => {
  // Libère un tour resté pendu par une version fausse : le test suivant part propre.
  for (const run of runs.values()) run.abort('fin du test')
  runs.clear()
  coupes.length = 0
  effaces.length = 0
})

const appeler = (canal: string, ...args: unknown[]): Promise<unknown> => {
  const handler = handlers.get(canal)
  if (!handler) throw new Error(`canal absent : ${canal}`)
  return Promise.resolve(handler({}, ...args))
}

/** Un fil, son run en vol, et le tour de chat qui attend ce run sans écouter son propre arrêt. */
function filAvecRunEnCours(titre: string): {
  id: string
  run: AbortController
  tour: AbortController
} {
  const { id } = store.create({ title: titre, provider: 'claude' })
  const run = new AbortController()
  runs.set(id, run)
  const tour = new AbortController()
  const finDuTour = new Promise<void>((resolve) =>
    run.signal.addEventListener('abort', () => resolve(), { once: true })
  )
  tours.set(id, tour, finDuTour)
  return { id, run, tour }
}

const issueEn300ms = (suppression: Promise<unknown>): Promise<string> =>
  Promise.race([
    suppression.then(() => 'supprimée'),
    new Promise<string>((resolve) => setTimeout(() => resolve('toujours en attente'), 300))
  ])

describe('supprimer un fil arrête son run, comme le bouton Stop', () => {
  it('os:conversations:remove coupe le run ET le tour, puis supprime', async () => {
    const { id, run, tour } = filAvecRunEnCours('run en cours')

    expect(await issueEn300ms(appeler('os:conversations:remove', id))).toBe('supprimée')

    expect(run.signal.aborted).toBe(true)
    expect(run.signal.reason).toBe('conversation-deleted')
    expect(tour.signal.aborted).toBe(true)
    expect(store.get(id)).toBeUndefined()
    // Un arrêt voulu : la fin rouge du run coupé ne doit pas devenir un incident.
    expect(tours.wasDeliberatelyStopped(id)).toBe(true)
    expect(effaces).toEqual([])
    expect(await appeler('os:conversations:restaurer', id)).toEqual({ ok: true })
    expect(store.get(id)?.title).toBe('run en cours')
  })

  it('os:conversations:removeMany coupe le run de CHAQUE fil du lot, et seulement eux', async () => {
    const a = filAvecRunEnCours('lot a')
    const b = filAvecRunEnCours('lot b')
    const temoin = filAvecRunEnCours('hors du lot')

    expect(await issueEn300ms(appeler('os:conversations:removeMany', [a.id, b.id]))).toBe(
      'supprimée'
    )

    expect(a.run.signal.aborted && b.run.signal.aborted).toBe(true)
    expect(store.get(a.id) ?? store.get(b.id)).toBeUndefined()
    // Le fil non nommé garde son run et son tour.
    expect(temoin.run.signal.aborted).toBe(false)
    expect(temoin.tour.signal.aborted).toBe(false)
    expect(store.get(temoin.id)).toBeDefined()
    expect(effaces).toEqual([])
    const { fils } = (await appeler('os:conversations:corbeille')) as { fils: { id: string }[] }
    expect(fils.map((fil) => fil.id).sort()).toEqual([a.id, b.id].sort())
  })

  it.each([[undefined], [null], [42], [{}]])(
    'un identifiant mal typé (%j) est refusé sur chaque canal',
    async (id) => {
      const avant = store.list().length
      for (const canal of ['remove', 'restaurer', 'effacerDefinitivement'])
        await expect(
          (async () => appeler(`os:conversations:${canal}`, id))(),
          canal
        ).rejects.toThrow(/string attendue/)
      await expect(appeler('os:conversations:removeMany', ['conv-1', id])).rejects.toThrow()
      await expect(appeler('os:conversations:removeMany', id)).rejects.toThrow(/tableau/)
      expect(coupes).toEqual([])
      expect(store.list().length).toBe(avant)
    }
  )

  it('un lot trop grand est refusé AVANT de couper quoi que ce soit', async () => {
    const { id, run } = filAvecRunEnCours('refus du lot')
    const tropGrand = [id, ...Array.from({ length: 200 }, (_, i) => `absente-${i}`)]

    await expect(appeler('os:conversations:removeMany', tropGrand)).rejects.toThrow(/trop grand/)

    expect(run.signal.aborted).toBe(false)
    expect(coupes).toEqual([])
    expect(store.get(id)).toBeDefined()
  })
})
