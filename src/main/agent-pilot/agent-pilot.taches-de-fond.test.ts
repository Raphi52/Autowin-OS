import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { configureAutowinAppDataBase } from '../app/app-data'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import type { Message, SendOptions, SendResult } from '../providers/types'
import type ts from 'typescript'
import { appelUnique, evaluer, lireLeCode, option } from '../app/structure-du-code.test-helpers'
import { jouerUnTour } from '../chat/tour-joue.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { demarrerLesPlansEtLesTaches } from '../ipc/chat-plans-et-taches'
import { demarrerLaPublicationDesTravaux } from '../ipc/chat-travaux-d-agents'

const creerRelanceur = vi.hoisted(() => vi.fn())
vi.mock('../chat/relance-taches-de-fond', async (original) => ({
  ...(await original<typeof import('../chat/relance-taches-de-fond')>()),
  creerRelanceurSurDisque: creerRelanceur
}))
vi.mock('../app/point-entree-local', () => ({
  demarrerPointEntreeLocal: () => new Promise(() => undefined)
}))

/**
 * LE TOUR DE CHAT RECOIT LES COMMANDES DE FOND COUPEES, POUR LES RELANCER.
 *
 * Chaîne : le provider les met dans `SendResult.tachesDeFondARelancer` SEULEMENT si l'appelant a
 * annoncé `relancerTachesDeFond` ; le pilote d'une conversation l'annonce et émet `taches-de-fond` ;
 * `run-pilot-chat.ts` le transmet à `relancerTachesDeFond` (câblé dans `ipc/chat.ts`).
 */
const CLOTURE = '✅ Fait.\n📍 Maintenant : vert.\n⏳ Reste à faire : rien.\n👉 Recommandé : rien.'

function pilot(resultat: Partial<SendResult>) {
  const options: SendOptions[] = []
  const registry = {
    send: vi.fn(async (_p: string, _m: Message[], o: SendOptions): Promise<SendResult> => {
      options.push(o)
      return { text: CLOTURE, sessionId: 'sess', ...resultat } as SendResult
    }),
    describePrompt: vi.fn(() => ({ provider: 'claude', messages: [], transport: 't' }))
  }
  const roles = { getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5' })) }
  const bus = {
    catalog: vi.fn(() => []),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => ({ ok: true }))
  }
  const events: PilotEvent[] = []
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    p: new AgentPilot(registry as any, roles as any, bus as any),
    events,
    options,
    onEvent: (e: PilotEvent) => events.push(e)
  }
}

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'taches-fond-pilote-'))
  configureAutowinAppDataBase(racine)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  if (racine) supprimerArbre(racine)
})

const historique: Message[] = [{ role: 'user', content: 'lance les tests' }]
const coupee = { id: 'b1', commande: 'npx vitest run', cwd: 'C:/depot' }

describe('pilote — commandes de fond coupées en fin de tour', () => {
  it('un tour de conversation annonce qu’il sait relancer, et émet les commandes coupées', async () => {
    const { p, events, options, onEvent } = pilot({ tachesDeFondARelancer: [coupee] })
    await p.chat(historique, onEvent, undefined, 4, 'conv-7')
    expect(options[0].claude?.relancerTachesDeFond).toBe(true)
    const emis = events.filter((e) => e.kind === 'taches-de-fond')
    expect(emis).toHaveLength(1)
    expect(emis[0].data).toEqual([coupee])
  })

  it('jumeau — sans conversation, rien n’est promis ni émis', async () => {
    const { p, events, options, onEvent } = pilot({ tachesDeFondARelancer: [coupee] })
    await p.chat(historique, onEvent, undefined, 4)
    expect(options[0].claude?.relancerTachesDeFond).toBeUndefined()
    expect(events.some((e) => e.kind === 'taches-de-fond')).toBe(false)
  })

  it('cas 1 — aucune commande coupée : aucun évènement', async () => {
    const { p, events, onEvent } = pilot({})
    await p.chat(historique, onEvent, undefined, 4, 'conv-7')
    expect(events.some((e) => e.kind === 'taches-de-fond')).toBe(false)
  })
})

describe('câblage — le tour de chat confie les commandes coupées au relanceur', () => {
  it('le tour transmet ses commandes coupées, avec son fil', async () => {
    const relancerTachesDeFond = vi.fn()
    const { id } = await jouerUnTour(
      [
        { kind: 'taches-de-fond', data: [coupee] },
        { kind: 'done', text: CLOTURE }
      ],
      { relancerTachesDeFond }
    )
    expect(relancerTachesDeFond).toHaveBeenCalledExactlyOnceWith(id, [coupee])
  })

  it('jumeau — un tour sans commande coupée ne relance rien', async () => {
    const relancerTachesDeFond = vi.fn()
    await jouerUnTour([{ kind: 'done', text: CLOTURE }], { relancerTachesDeFond })
    expect(relancerTachesDeFond).not.toHaveBeenCalled()
  })

  // `registerChatIpc` monte tous les canaux du chat : seule la fonction qu'il donne au tour est jouée.
  it('l’app remet ces commandes au relanceur en place, et ne lève pas s’il manque encore', () => {
    const donnee = option(
      appelUnique(lireLeCode('src/main/ipc/chat.ts'), 'createRunPilotChat'),
      'relancerTachesDeFond'
    ) as ts.Expression
    const relancer = vi.fn(async () => undefined)
    const avertir = vi.fn()
    const jouer = (relanceur: unknown): void =>
      (
        evaluer(donnee, {
          relanceTachesDeFond: { relanceur },
          console: { warn: avertir }
        }) as (fil: string, taches: unknown[]) => void
      )('conv-7', [coupee])
    jouer({ relancer })
    expect(relancer).toHaveBeenCalledExactlyOnceWith('conv-7', [coupee])
    expect(avertir).not.toHaveBeenCalled()
    jouer(undefined)
    expect(avertir).toHaveBeenCalledOnce()
  })
})

/*
 * Le tour de reprise lui-même, hors du devis de l'appelant : « reprise d'une tâche de fond » dans
 * `src/main/ipc/chat-plans-et-taches.test.ts`.
 */
describe('câblage — le relanceur de l’app', () => {
  it('attend un fil occupé, et c’est lui que le tour trouve en place', () => {
    const enPlace = { relancer: vi.fn() }
    creerRelanceur.mockReturnValue(enPlace)
    const relanceTachesDeFond: { relanceur?: unknown } = {}
    demarrerLesPlansEtLesTaches(
      {
        activeChatTurns: { isInFlight: (fil: string) => fil === 'occupe', departs: {} },
        appDataRoot: racine,
        broadcast: vi.fn(),
        bus: {},
        scheduledTasks: {},
        os: { conversations: {}, registry: {}, setOutilsDuLot: vi.fn() }
      } as never,
      {
        reglageCopieParFil: () => join(racine, 'copie-par-fil.json'),
        runPilotChat: vi.fn(),
        suiviDesPlans: {},
        relanceTachesDeFond,
        reparationDuRefus: {},
        annoncerDansLeFil: vi.fn()
      } as never
    )
    expect(relanceTachesDeFond.relanceur).toBe(enPlace)
    const { conversationOccupee } = creerRelanceur.mock.calls[0]![0] as {
      conversationOccupee: (fil: string) => boolean
    }
    expect(conversationOccupee('occupe')).toBe(true)
    expect(conversationOccupee('libre')).toBe(false)
  })

  it('reprend au démarrage les commandes restées sur le disque', () => {
    vi.useFakeTimers()
    try {
      const reprendreAuDemarrage = vi.fn(async () => undefined)
      demarrerLaPublicationDesTravaux(
        { os: { onFinDeRun: vi.fn() } } as never,
        { suiviGitApresFil: {}, relanceurTachesDeFond: { reprendreAuDemarrage } } as never
      )
      expect(reprendreAuDemarrage).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})
