import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import { configureAutowinAppDataBase, ensureAutowinAppData } from '../app/app-data'
import { enregistrerBilanGrow } from '../chat/grow-avant-travail'
import { fichiersDeRendement } from '../chat/rendement-fin-de-tache'
import { FAMILLES_GROW } from '../../shared/garde-grow-avant-travail'
import type { PromptSnapshot } from '../commands/commands'
import { createChatTurn, reduceChatTurn, type ChatTurnEvent } from '../../shared/chat-turn'

/*
 * À travers le VRAI pilote : les lignes grow et rendement ferment « ✅ Fait » dans le fil affiché, sans
 * rappeler le modèle.
 */
const BILAN = {
  constats: Object.fromEntries(FAMILLES_GROW.map((f) => [f.id, 'rien : sans objet ici'])),
  retenu: 'un test rejouable'
}
let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'lignes-de-fin-'))
  configureAutowinAppDataBase(racine)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  if (racine) rmSync(racine, { recursive: true, force: true })
})

const snapshotForPrompt = async (): Promise<PromptSnapshot> => ({
  tab: 'chat',
  providers: [],
  runsBlocked: [],
  conversationsCount: 0
})

function texteDuFil(events: PilotEvent[]): string {
  let etat = createChatTurn('tour-test')
  for (const e of events) {
    const ev = e as { kind: string; streamId?: string; text?: string; iteration?: number }
    let tourEvent: ChatTurnEvent | undefined
    if (ev.kind === 'delta' && ev.text && ev.streamId)
      tourEvent = { kind: 'delta', streamId: ev.streamId, text: ev.text }
    else if (ev.kind === 'stream-reset' && ev.streamId)
      tourEvent = { kind: 'stream-reset', streamId: ev.streamId }
    else if (ev.kind === 'think' && ev.text)
      tourEvent = { kind: 'delta', streamId: `fallback:${ev.iteration ?? 0}`, text: ev.text }
    if (tourEvent) etat = reduceChatTurn(etat, tourEvent)
  }
  return etat.parts
    .filter((p): p is Extract<typeof p, { kind: 'text' }> => p.kind === 'text')
    .map((p) => p.text)
    .join('\n')
}

async function jouer(reponses: string[], soignee = true): Promise<{ fil: string; appels: number }> {
  const send = vi.fn(
    async (
      _provider: string,
      _messages: unknown,
      _options: unknown,
      onChunk?: (chunk: { delta: string }) => void
    ) => {
      const text = reponses.shift() ?? ''
      onChunk?.({ delta: text })
      // Le modèle rend son bilan grow pendant l'appel, par son outil direct.
      enregistrerBilanGrow('conv-lignes-de-fin', BILAN)
      return {
        text,
        provider: 'claude',
        usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.5 }
      }
    }
  )
  const registry = {
    send,
    describePrompt: () => ({
      provider: 'claude',
      transport: 'fixture',
      messages: [],
      options: {},
      limitation: 'test'
    })
  }
  const roles = {
    getBinding: () => ({ provider: 'claude', model: 'claude-test', reasoningEffort: 'low' })
  }
  const bus = {
    catalog: () => [
      { name: 'get_state', args: {}, description: 'etat' },
      { name: 'remember', args: {}, description: 'memoire' }
    ],
    snapshotForPrompt,
    exec: vi.fn(async () => ({ ok: true, data: { stored: true } }))
  }
  const events: PilotEvent[] = []
  await new AgentPilot(registry as never, roles as never, bus as never).chat(
    [{ role: 'user', content: 'corrige le bouton' }],
    (event) => events.push(event),
    undefined,
    6,
    'conv-lignes-de-fin',
    undefined, // signal
    undefined, // drainDirectives
    undefined, // bindingOverride
    undefined, // turnId
    undefined, // runtimeBinding
    undefined, // recoveredProviderCall
    undefined, // onProviderJournal
    undefined, // sendLimits
    undefined, // routingUserMessageOverride
    undefined, // tourCoupePourCeMessage
    soignee
  )
  return { fil: texteDuFil(events), appels: send.mock.calls.length }
}

const REPONSE =
  'Corrigé.\n\n✅ Fait\n1. Bouton corrigé.\n\n📍 Maintenant : réparé.\n⏳ Reste à faire : aucune étape.\n👉 Recommandé : aucune suite.'

describe('lignes de fin dans une réponse du chat', () => {
  it('grow puis rendement ferment « Fait », sans second appel', async () => {
    const { fil, appels } = await jouer([REPONSE])
    expect(appels).toBe(1)
    expect(fil).toContain(
      '1. Bouton corrigé.\n2. Grow — ajout : un test rejouable\n3. Rendement — 0,50 $ · moins d’une minute\n\n📍 Maintenant'
    )
  })

  it('le résultat d’un passage en coulisses arrive dans la ligne Rendement', async () => {
    const { passages } = fichiersDeRendement(ensureAutowinAppData())
    mkdirSync(join(passages, '..'), { recursive: true })
    writeFileSync(
      passages,
      JSON.stringify([{ ts: 1, motif: 'fil-trop-long', fil: 'conv-9', issue: 'levier posé : X' }])
    )
    const { fil } = await jouer([REPONSE])
    expect(fil).toContain('moins d’une minute · en coulisses : levier posé : X\n')
  })

  it('hors surface de chat soignée, rien n’est ajouté', async () => {
    const { fil } = await jouer([REPONSE], false)
    expect(fil).not.toContain('Rendement —')
  })
})
