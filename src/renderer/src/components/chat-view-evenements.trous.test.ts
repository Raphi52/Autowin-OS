import { describe, expect, it } from 'vitest'
import {
  fondreLotDEvenementsPilote,
  hydrateStoredAssistant,
  reduceAssistantPilotEvent,
  settleIfDone,
  settleUnresolvedActions
} from './chat-view-evenements'
import type {
  AssistantPilotEvent,
  ChatPart,
  HydratedAssistantMessage,
  StoredAssistantMessage
} from './chat-view-types'

const vide = (plus: Partial<HydratedAssistantMessage> = {}): HydratedAssistantMessage => ({
  role: 'assistant',
  turnId: 't1',
  parts: [],
  status: 'streaming',
  done: false,
  ...plus
})
const jouer = (
  message: HydratedAssistantMessage,
  ...events: AssistantPilotEvent[]
): HydratedAssistantMessage => {
  fondreLotDEvenementsPilote(message, events)
  return message
}
const stocke = (plus: Partial<StoredAssistantMessage>): StoredAssistantMessage =>
  ({ role: 'assistant', content: '', ...plus }) as StoredAssistantMessage

describe('actions restées sans résultat', () => {
  const ouverte = { kind: 'action', name: 'lire', actionId: 'a' } as ChatPart

  it('un tour clos les marque interrompues, sans toucher à celles qui ont fini', () => {
    const finie = { ...ouverte, ok: false } as ChatPart
    const texte = { kind: 'text', text: 'x' } as ChatPart
    expect(settleUnresolvedActions([texte, finie, ouverte])).toEqual([
      texte,
      finie,
      { ...ouverte, interrupted: true }
    ])
  })

  it('rien à changer : la même liste et le même message reviennent', () => {
    const parts = [{ ...ouverte, interrupted: true } as ChatPart]
    expect(settleUnresolvedActions(parts)).toBe(parts)
    const fini = vide({ done: true, status: 'completed', parts })
    expect(settleIfDone(fini)).toBe(fini)
    const enCours = vide({ parts: [ouverte] })
    expect(settleIfDone(enCours)).toBe(enCours)
    expect(settleIfDone(vide({ done: true, parts: [ouverte] })).parts[0]).toMatchObject({
      interrupted: true
    })
  })
})

describe('réponse relue du disque', () => {
  it('sans statut : terminée, ou échouée si une erreur est gardée', () => {
    expect(hydrateStoredAssistant(stocke({ content: 'bonjour' }))).toEqual({
      role: 'assistant',
      status: 'completed',
      done: true,
      parts: [{ kind: 'text', text: 'bonjour' }]
    })
    expect(hydrateStoredAssistant(stocke({ error: 'panne' }))).toMatchObject({
      status: 'failed',
      done: true,
      error: 'panne',
      parts: []
    })
    expect(hydrateStoredAssistant(stocke({ status: 'streaming' })).done).toBe(false)
  })

  it('une liste de parts vide ne retombe pas sur le contenu', () => {
    expect(hydrateStoredAssistant(stocke({ content: 'enrichi', parts: [] })).parts).toEqual([])
  })

  it('reprend tout ce que le tour a gardé', () => {
    const relu = hydrateStoredAssistant(
      stocke({
        status: 'completed',
        turnId: 't1',
        turnConversationId: 'conv-9',
        ts: 0,
        reasoning: 'pensée',
        lookDecode: 'vu',
        reasoningMs: 0,
        actionsLog: ['un', 'deux'],
        reponsesRemplacees: ['ancienne'],
        fichiersEcrits: ['a.ts']
      } as never)
    )
    expect(relu).toMatchObject({
      turnId: 't1',
      turnConversationId: 'conv-9',
      debutDuTour: 0,
      reasoning: 'pensée',
      lookDecode: 'vu',
      reasoningMs: 0,
      providerStatusLog: ['un', 'deux'],
      providerStatus: 'deux',
      reponsesRemplacees: ['ancienne'],
      fichiersEcrits: ['a.ts']
    })
  })

  it('un journal ou une liste vides ne posent aucun champ', () => {
    const relu = hydrateStoredAssistant(
      stocke({ content: 'x', actionsLog: [], reponsesRemplacees: [], testsDuTerminal: [] } as never)
    )
    expect(Object.keys(relu).sort()).toEqual(['done', 'parts', 'role', 'status'])
  })

  it('relire ne modifie pas les parts stockées', () => {
    const part = { kind: 'action', name: 'lire' } as ChatPart
    hydrateStoredAssistant(stocke({ status: 'completed', parts: [part] } as never))
    expect(part).toEqual({ kind: 'action', name: 'lire' })
  })
})

describe('événements reçus en direct', () => {
  it('un résultat sans identifiant ferme la dernière commande ouverte de ce nom', () => {
    const m = jouer(
      vide(),
      { kind: 'command', name: 'lire', actionId: 'a1', args: 1, at: 7 },
      { kind: 'command', name: 'lire', actionId: 'a2' },
      { kind: 'command', name: 'autre', actionId: 'b' },
      { kind: 'result', name: 'lire', ok: true, data: 'fait' }
    )
    expect(m.parts.map((p) => (p.kind === 'action' ? [p.actionId, p.ok] : p.kind))).toEqual([
      ['a1', undefined],
      ['a2', true],
      ['b', undefined]
    ])
    expect(m.parts[0]).toMatchObject({ args: 1, at: 7 })
    jouer(m, { kind: 'result', name: 'lire', ok: false })
    expect(m.parts[0]).toMatchObject({ actionId: 'a1', ok: false })
  })

  it('une commande sans identifiant en reçoit un de sa position, et une sans nom est ignorée', () => {
    const m = jouer(vide(), { kind: 'command', name: 'lire' }, { kind: 'command', name: 'lire' })
    expect(m.parts.map((p) => (p.kind === 'action' ? p.actionId : ''))).toEqual([
      'action:0',
      'action:1'
    ])
    expect(jouer(vide(), { kind: 'command' }, { kind: 'result', ok: true }).parts).toEqual([])
  })

  it('l’avancement d’une action s’y inscrit ; sans identifiant ou sans texte, rien', () => {
    const m = jouer(vide(), { kind: 'command', name: 'lire', actionId: 'a' })
    const avant = JSON.stringify(m.parts)
    jouer(m, { kind: 'action-progress', text: 'x' }, { kind: 'action-progress', actionId: 'a' })
    expect(JSON.stringify(m.parts)).toBe(avant)
    jouer(m, { kind: 'action-progress', actionId: 'a', text: 'étape 2' })
    expect(JSON.stringify(m.parts)).toContain('étape 2')
  })

  it('le texte se range par flux ; une pensée sans flux prend celui de son itération', () => {
    const m = jouer(
      vide(),
      { kind: 'delta', streamId: 's', text: 'a', at: 3 },
      { kind: 'delta', streamId: 's', text: 'b' },
      { kind: 'think', text: 'c' },
      { kind: 'think', text: 'd', iteration: 2 },
      { kind: 'delta', text: 'perdu' }
    )
    expect(m.parts).toMatchObject([
      { streamId: 's', text: 'ab', at: 3 },
      { streamId: 'fallback:0', text: 'c' },
      { streamId: 'fallback:2', text: 'd' }
    ])
    expect(m.parts).toHaveLength(3)
    expect(m.parts[1]).not.toHaveProperty('at')
  })

  it('effacer un flux retire son texte ; remplacé, le texte est gardé à part', () => {
    const depart = (): HydratedAssistantMessage =>
      jouer(vide(), { kind: 'delta', streamId: 's', text: 'ancien texte' })
    expect(jouer(depart(), { kind: 'stream-reset', streamId: 's' }).parts).toEqual([])
    expect(jouer(depart(), { kind: 'stream-reset' }).parts).toHaveLength(1)
    const remplace = jouer(depart(), { kind: 'stream-reset', streamId: 's', remplacee: true })
    expect(JSON.stringify(remplace.reponsesRemplacees)).toContain('ancien texte')
    expect(jouer(depart(), { kind: 'stream-reset', streamId: 's' }).reponsesRemplacees).toBe(
      undefined
    )
  })

  it('raisonnement, tests et fichiers écrits rejoignent la bulle', () => {
    const m = jouer(
      vide(),
      { kind: 'reasoning', text: 'je pense' },
      { kind: 'look-decode', text: 'je vois' },
      { kind: 'fichiers-ecrits', data: ['a.ts'] }
    )
    expect(m).toMatchObject({ reasoning: 'je pense', fichiersEcrits: ['a.ts'] })
    expect(m.lookDecode).toContain('je vois')
    const intact = vide()
    expect(reduceAssistantPilotEvent(intact, { kind: 'fichiers-ecrits', data: 'abîmé' })).toBe(
      intact
    )
  })

  it('la fin, l’arrêt et la panne closent le tour ; le montant suit la fin', () => {
    expect(jouer(vide(), { kind: 'done', usage: { costUsd: 0 } })).toMatchObject({
      status: 'completed',
      done: true,
      coutUsd: 0
    })
    expect(jouer(vide(), { kind: 'done' })).not.toHaveProperty('coutUsd')
    expect(jouer(vide(), { kind: 'cancellation' })).toMatchObject({
      status: 'cancelled',
      done: true
    })
    expect(jouer(vide(), { kind: 'error', text: 'panne' })).toMatchObject({
      status: 'failed',
      done: true,
      error: 'panne'
    })
    expect(jouer(vide(), { kind: 'error' }).error).toBeTruthy()
  })

  it('le journal d’état garde chaque ligne une fois et prend la cible entière', () => {
    const m = jouer(
      vide(),
      { kind: 'provider-status', text: 'Bash · npm…', data: { target: 'npm test complet' } },
      { kind: 'provider-status', text: 'Bash · npm…', data: { target: 'npm test complet' } },
      { kind: 'provider-status', text: 'Attente avance · un outil' }
    )
    expect(m.providerStatusLog).toEqual(['Bash · npm test complet'])
    expect(m.providerStatus).toBe('Attente avance · un outil')
    expect(
      jouer(vide(), { kind: 'provider-status', text: 'Attente avance · x' }).providerStatusLog
    ).toEqual([])
  })

  it('une ligne d’état avant le tour ne lui invente pas d’identifiant', () => {
    const m = jouer(vide({ turnId: undefined }), { kind: 'provider-status', text: 'Démarre' })
    expect(m.turnId).toBeUndefined()
    jouer(m, { kind: 'delta', streamId: 's', text: 'a', turnId: 't7' })
    expect(m.turnId).toBe('t7')
    expect(m.parts).toHaveLength(1)
  })

  it('l’événement d’un autre tour, ou arrivé après une fin sans tour, est ignoré', () => {
    const m = vide()
    expect(
      reduceAssistantPilotEvent(m, { kind: 'delta', streamId: 's', text: 'x', turnId: 't2', at: 1 })
    ).toBe(m)
    const fini = vide({ turnId: undefined, done: true })
    expect(reduceAssistantPilotEvent(fini, { kind: 'delta', streamId: 's', text: 'x' })).toBe(fini)
  })

  it('le début du tour est l’heure du premier événement daté, jamais corrigée ensuite', () => {
    const m = jouer(vide(), { kind: 'delta', streamId: 's', text: 'a' })
    expect(m.debutDuTour).toBeUndefined()
    jouer(
      m,
      { kind: 'delta', streamId: 's', text: 'b', at: 0 },
      { kind: 'delta', streamId: 's', text: 'c', at: 9 }
    )
    expect(m.debutDuTour).toBe(0)
  })

  it('l’aperçu s’efface avec sa réponse, garde son avance, et tombe à la fin du tour', () => {
    const avec = (...e: AssistantPilotEvent[]): string | undefined =>
      jouer(vide(), { kind: 'apercu', text: ' Bon' }, { kind: 'apercu', text: 'jour' }, ...e).apercu
    const delta = (text: string): AssistantPilotEvent => ({ kind: 'delta', streamId: 's', text })
    expect(avec()).toBe(' Bonjour')
    expect(avec(delta('Bonjour à tous'))).toBeUndefined()
    expect(avec(delta('Bon'))).toBe('jour')
    expect(avec(delta('Autre chose'))).toBe(' Bonjour')
    expect(avec({ kind: 'command', name: 'lire' })).toBe(' Bonjour')
    expect(avec({ kind: 'done' })).toBeUndefined()
  })
})

describe('clôture d’un travail livré', () => {
  const livre = {
    status: 'succeeded',
    valid: true,
    gateBlocked: false,
    reused: false
  }
  const travail = (data: unknown, ok = true): ChatPart =>
    ({ kind: 'action', name: 'orchestrate', actionId: 'o', ok, data }) as ChatPart
  const textes = (parts: ChatPart[]): string =>
    hydrateStoredAssistant(stocke({ status: 'completed', parts } as never))
      .parts.map((p) => (p.kind === 'text' ? p.text : `[${p.kind}]`))
      .join('|')
  const CLOTURE = 'Clôture Autowin : gate validé, RUN fermé green ; publication terminée.'

  it('un travail refusé perd une clôture verte écrite par erreur, sa part vide disparaît', () => {
    expect(textes([travail(undefined, false), { kind: 'text', text: CLOTURE } as ChatPart])).toBe(
      '[action]'
    )
    expect(
      textes([travail(undefined, false), { kind: 'text', text: 'Rouge.\n' + CLOTURE } as ChatPart])
    ).not.toContain('gate validé')
  })

  it('une réponse sans travail lancé garde ses mots tels quels', () => {
    expect(textes([{ kind: 'text', text: CLOTURE } as ChatPart])).toBe(CLOTURE)
  })

  it('un travail livré n’a qu’une clôture, ajoutée si elle manque', () => {
    const une = textes([travail(livre), { kind: 'text', text: 'Tests verts.' } as ChatPart])
    expect(une.match(/gate validé/g)).toHaveLength(1)
    const deux = textes([
      travail(livre),
      { kind: 'text', text: `${CLOTURE}\n${CLOTURE}` } as ChatPart
    ])
    expect(deux.match(/gate validé/g)).toHaveLength(1)
  })

  it('une réponse qui dit elle-même sa fin ne reçoit pas de clôture', () => {
    expect(
      textes([travail(livre), { kind: 'text', text: 'Fini.\nAUTOWIN_FIN_V1' } as ChatPart])
    ).not.toContain('gate validé')
  })
})
