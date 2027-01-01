import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { argumentsDuPilote, bancDuTour } from './banc-du-tour-de-chat.test-helpers'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { AppCommandBus } from '../commands/commands'
import {
  CHAT_INACTIVITE_ABORT_PREFIX,
  estCoupureVeilleur,
  motifInactivite,
  terminalDuTour
} from './chat-turn-arret'

/**
 * MESURE, 2026-09-02 — le défaut que ces tests interdisent.
 *
 * Un tour lance une orchestration ; elle travaille 25 min (1 508 365 ms mesurées). Le veilleur
 * d'inactivité la croit morte à 20 min et coupe le tour AVEC un motif nommé. L'utilisateur n'a
 * jamais lu ce motif : le `catch` ne requalifiait que la coupure BUDGET, donc cet arrêt devenait
 * `cancelled` et le texte du tour retombait sur les étiquettes d'action. Le fil affichait
 * « [a exécuté orchestrate] » — ni réponse, ni erreur. Le run, lui, a fini VERT 5 min plus tard.
 *
 * Deux causes, deux séries de tests : la requalification de l'arrêt (ici) et le battement de vie
 * de l'orchestration (plus bas).
 */
describe('arrêt d’un tour de chat — un motif machine n’est jamais une annulation', () => {
  it('la coupure du veilleur finit `failed` AVEC son motif, pas `cancelled`', () => {
    const reason = motifInactivite(20 * 60 * 1000)
    const terminal = terminalDuTour({ aborted: true, reason })
    expect(terminal.kind).toBe('failed')
    // Le motif doit VOYAGER : c'est le seul texte que l'utilisateur lira à la place d'une bulle muette.
    expect(terminal.kind === 'failed' && terminal.error).toContain('aucun signe de vie')
    expect(terminal.kind === 'failed' && terminal.error).toContain('20 minutes')
  })

  it('un stop VOLONTAIRE reste `cancelled` — on ne transforme pas un choix en panne', () => {
    // `activeChatTurns.abort(conversationId, 'user')` : le bouton stop du fil.
    expect(terminalDuTour({ aborted: true, reason: 'user' })).toEqual({ kind: 'cancelled' })
    expect(terminalDuTour({ aborted: true, reason: 'conversation-deleted' })).toEqual({
      kind: 'cancelled'
    })
  })

  it('un abort sans cause RECONNUE reste une annulation — plus de requalification budget', () => {
    // Le plafond de coût du tour a été supprimé le 2026-09-16 : ce motif n'est plus produit,
    // et rien ne doit le repêcher en échec. Seul le veilleur d'inactivité porte encore une cause.
    expect(terminalDuTour({ aborted: true, reason: 'budget du tour dépassé' })).toEqual({
      kind: 'cancelled'
    })
    expect(terminalDuTour({ aborted: true, reason: motifInactivite(1_200_000) })).toEqual({
      kind: 'failed',
      error: motifInactivite(1_200_000)
    })
  })

  it('sans abort, l’erreur levée est l’échec — et son message survit', () => {
    expect(
      terminalDuTour({ aborted: false, reason: undefined, erreur: new Error('502 amont') })
    ).toEqual({ kind: 'failed', error: '502 amont' })
  })

  it('le préfixe reconnaît le motif du veilleur, et lui seul', () => {
    expect(estCoupureVeilleur(motifInactivite(1_200_000))).toBe(true)
    expect(estCoupureVeilleur(CHAT_INACTIVITE_ABORT_PREFIX)).toBe(true)
    expect(estCoupureVeilleur('user')).toBe(false)
    expect(estCoupureVeilleur(undefined)).toBe(false)
  })
})

/** CÂBLAGE — le vrai tour, sous une horloge simulée : le motif du veilleur va jusqu'au fil. */
describe('câblage du tour de chat', () => {
  it('un tour muet finit en échec avec le motif du veilleur, rendu à l’appelant et gardé dans le fil', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    onTestFinished(() => void vi.useRealTimers())
    const { chat, lancer, conversations, fil } = bancDuTour()
    const parti = new Promise<void>((pret) => {
      chat.mockImplementationOnce((...appel) => {
        const { signal } = argumentsDuPilote(appel)
        return new Promise((_, refuser) => {
          signal.addEventListener('abort', () => refuser(new Error('appel coupé')))
          pret()
        })
      })
    })
    const tour = lancer(undefined, [{ role: 'user', content: 'Relis' }], fil)
    await parti
    vi.advanceTimersByTime(REGLAGES_ATTENTES.filetDuTourMs + 60_000)

    const motif = motifInactivite(REGLAGES_ATTENTES.filetDuTourMs)
    expect(await tour).toMatchObject({ ok: false, cancelled: false, error: motif })
    expect(conversations.get(fil)?.messages.at(-1)).toMatchObject({
      status: 'failed',
      error: motif
    })
  })
})

/**
 * SIGNE DE VIE — l'autre cause, celle qui déclenchait la coupure.
 *
 * Une orchestration n'émettait RIEN vers le tour pendant tout son travail, et le veilleur la prenait
 * pour morte. Le vrai `orchestrate` est joué, avec un run simulé qui rend ses étapes.
 */
describe('l’orchestration bat un signe de vie vers le tour', () => {
  it('chaque étape finie arrive au tour, nommée', async () => {
    const conversation = { id: 'conv-1', title: 'Fil', provider: 'claude', messages: [] }
    const os = {
      executionWorkspace: process.cwd(),
      conversations: {
        get: () => conversation,
        attachRun: () => conversation,
        list: () => [conversation],
        listAvecTexte: () => [conversation]
      },
      registry: { ids: () => ['claude'] },
      roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
      runsWithGate: () => [],
      budget: () => ({ spent: 0 }),
      runTask: async (tache: string, surEtape: (etape: { step: string }) => void) => {
        surEtape({ step: 'exec' })
        surEtape({ step: 'judge' })
        const issue = { gateBlocked: false, gateReasons: [], valid: true, costUsd: 0 }
        return { task: tache, result: '', phaseOutputs: [], ...issue }
      }
    }
    const vus: string[] = []
    const bus = new AppCommandBus(os as never, () => {})
    const noter = (texte: string): void => void vus.push(texte)
    const tache = { task: '/build corrige la typo' }
    const rendu = await bus.exec('orchestrate', tache, 'conv-1', undefined, undefined, noter)
    expect(rendu.ok, rendu.error).toBe(true)
    expect(vus).toEqual(['phase exec', 'phase judge'])
  })
})
