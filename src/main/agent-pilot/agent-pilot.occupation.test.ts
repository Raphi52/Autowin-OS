import { describe, expect, it, vi } from 'vitest'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import type { PromptSnapshot } from '../commands/commands'

/**
 * LE PANNEAU « CONTEXTE » SUIT LE TOUR (2026-12-10). Un tour lancé à 19:46 tournait encore à 20 h
 * et le panneau disait « mesuré à 19:40 », chiffres du tour d'avant : rien ne sortait avant la fin.
 * L'adaptateur joint désormais l'occupation de chaque appel, et le détail mesuré, à un fragment sans
 * texte (`occupation`) ; le pilote doit les relayer tels quels en un événement `occupation`, avec le
 * fournisseur et le modèle qui donnent sa fenêtre à la jauge. Ce qui fait échouer ce test : un champ
 * jeté en route, ou un fragment sans texte pris pour le premier mot de la réponse.
 */
const snapshotForPrompt = async (): Promise<PromptSnapshot> => ({
  tab: 'chat',
  providers: [],
  runsBlocked: [],
  conversationsCount: 0
})

describe('pilote — l’occupation part à l’écran pendant le tour', () => {
  it('relaie chaque `occupation` avec son fournisseur et son modèle, sans texte parasite', async () => {
    const contexte = {
      categories: [{ nom: 'System prompt', tokens: 8_000, differe: false }],
      reserve: 0,
      outilsMcp: [],
      fichiersMemoire: [],
      skills: [],
      max: 1_000_000,
      mesureLe: 1
    }
    const send = vi.fn(
      async (_p: unknown, _m: unknown, _o: unknown, onChunk?: (c: object) => void) => {
        onChunk?.({ delta: '', occupation: { contexte } })
        onChunk?.({
          delta: '',
          occupation: { derniereEntree: 90_020, derniereEntreeCache: 90_000 }
        })
        onChunk?.({
          delta: '',
          occupation: { derniereEntree: 99_040, model: 'claude-opus-5-5' }
        })
        return { text: 'Voilà.', provider: 'claude' }
      }
    )
    const events: PilotEvent[] = []
    await new AgentPilot(
      {
        send,
        describePrompt: () => ({
          provider: 'claude',
          transport: 'fixture',
          messages: [],
          options: {},
          limitation: 'test'
        })
      } as never,
      {
        getBinding: () => ({ provider: 'claude', model: 'claude-test', reasoningEffort: 'low' })
      } as never,
      { catalog: () => [], snapshotForPrompt, exec: vi.fn() } as never
    ).chat(
      [{ role: 'user', content: 'travaille' }],
      (e) => events.push(e),
      undefined,
      4,
      'conv-occupation'
    )

    expect(events.filter((e) => e.kind === 'occupation').map((e) => e.data)).toEqual([
      // Sans modèle rapporté, celui demandé : la jauge a besoin d'une fenêtre.
      { contexte, provider: 'claude', model: 'claude-test' },
      {
        derniereEntree: 90_020,
        derniereEntreeCache: 90_000,
        provider: 'claude',
        model: 'claude-test'
      },
      { derniereEntree: 99_040, provider: 'claude', model: 'claude-opus-5-5' }
    ])
    // L'occupation n'est pas une réponse : aucun morceau de texte vide n'en sort.
    expect(events.filter((e) => e.kind === 'delta' && !e.text)).toEqual([])
  })
})
