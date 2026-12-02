import { describe, expect, it, vi } from 'vitest'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import type { PromptSnapshot } from '../commands/commands'
import type { SendOptions } from '../providers/types'
import { pilotJournalEvents } from '../runs/turn-journal-enrich'
import { VUE_UI_GENERATIVE } from '../../shared/ui-generative'

/**
 * LA PAGE S'AFFICHE PENDANT QU'ELLE S'ÉCRIT, dans un fil de la vue « UI générative ».
 *
 * Le chat ne reçoit le texte de Claude que par blocs entiers : la page (un seul bloc de plusieurs
 * milliers de caractères) arrivait d'un coup, à la fin. Dans un fil de la vue, le tour demande donc
 * le texte en direct (`texteEnDirect`) et relaie chaque morceau en `apercu`, que la vue affiche. Ces
 * morceaux ne vont pas au journal du tour : la réponse entière y est déjà écrite par ses `delta`.
 */
const snapshotForPrompt = async (): Promise<PromptSnapshot> => ({
  tab: 'chat',
  providers: [],
  runsBlocked: [],
  conversationsCount: 0
})

async function tour(vue: string | undefined): Promise<{ events: PilotEvent[]; options: SendOptions }> {
  let options: SendOptions = {}
  const send = vi.fn(
    async (_p: unknown, _m: unknown, o: SendOptions, onChunk?: (c: object) => void) => {
      options = o
      onChunk?.({ delta: '', apercu: '```jsx\nfunction SectionEntete() {' })
      onChunk?.({ delta: '', apercu: ' return <h1>Météo</h1> }\n```' })
      const texte = '```jsx\nfunction SectionEntete() { return <h1>Météo</h1> }\n```'
      onChunk?.({ delta: texte })
      return { text: texte, provider: 'claude' }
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
    { catalog: () => [], snapshotForPrompt, exec: vi.fn(), vueDuFil: () => vue } as never
  ).chat(
    [{ role: 'user', content: 'la météo de Paris' }],
    (e) => events.push(e),
    undefined,
    4,
    'conv-page'
  )
  return { events, options }
}

describe('pilote — page de la vue UI générative en direct', () => {
  it('un fil de la vue demande le texte en direct et relaie chaque morceau en `apercu`', async () => {
    const { events, options } = await tour(VUE_UI_GENERATIVE)
    expect(options.texteEnDirect).toBe(true)
    const apercus = events.filter((e) => e.kind === 'apercu').map((e) => e.text)
    expect(apercus).toEqual(['```jsx\nfunction SectionEntete() {', ' return <h1>Météo</h1> }\n```'])
    // La réponse elle-même part toujours en `delta`, une seule fois.
    expect(events.filter((e) => e.kind === 'delta').map((e) => e.text).join('')).toContain(
      '<h1>Météo</h1>'
    )
  })

  it('jumeau : un fil du chat ne demande pas le texte en direct', async () => {
    const { events, options } = await tour(undefined)
    expect(options.texteEnDirect).toBeUndefined()
    expect(events.some((e) => e.kind === 'apercu')).toBe(false)
  })

  it("l'aperçu n'est pas réécrit au journal du tour : ses `delta` y portent déjà la réponse", () => {
    expect(pilotJournalEvents({ kind: 'apercu', text: 'function', iteration: 0 }, 1)).toEqual([])
  })
})
