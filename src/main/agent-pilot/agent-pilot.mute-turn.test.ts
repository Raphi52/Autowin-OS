import { describe, expect, it, vi } from 'vitest'
import { AgentPilot } from './agent-pilot'
import type { Message, SendOptions, SendResult } from '../providers/types'

/**
 * TOUR MUET — un tour qui a AGI doit dire ce qu'il a fait.
 *
 * Constaté (2026-07-29) : trois messages assistant de 40 à 64 caractères, contenant
 * uniquement « [a exécuté edit_file] [a exécuté verify] ». Aucun texte de l'agent. L'utilisateur a
 * cru que les sous-agents ne se lançaient plus, alors que 18 appels avaient tourné pour 10,05 $ — il
 * n'avait simplement aucun moyen de le savoir.
 *
 * Le prompt demandait DÉJÀ de conclure (« termine par ta réponse en clair SANS commande ») : un
 * correctif déclaratif n'aurait rien garanti. La relance est donc MÉCANIQUE, et bornée à une fois.
 */
function pilot(responses: string[]) {
  const sent: string[] = []
  const registry = {
    send: vi.fn(async (_p: string, messages: Message[], _o: SendOptions): Promise<SendResult> => {
      sent.push(messages.at(-1)?.content ?? '')
      return { text: responses.shift() ?? '', sessionId: 'sess' } as SendResult
    }),
    describePrompt: vi.fn(() => ({ provider: 'claude', messages: [], transport: 't' }))
  }
  const roles = { getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5' })) }
  const bus = {
    catalog: vi.fn(() => [{ name: 'get_state', args: {}, description: 'état' }]),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => ({ ok: true, data: { ok: true } }))
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { pilot: new AgentPilot(registry as any, roles as any, bus as any), sent }
}

const ask = undefined
const history: Message[] = [{ role: 'user', content: 'fais quelque chose' }]

describe('un tour qui a AGI ne peut plus rester muet', () => {
  it('agir sans rien dire déclenche une RELANCE de conclusion', async () => {
    // 1er appel : une commande, aucun texte. 2e : encore rien. 3e : la conclusion.
    const { pilot: p, sent } = pilot([
      '<cmd>{"name":"get_state","args":{}}</cmd>',
      '',
      'J’ai relu l’état : rien à changer.'
    ])
    const events: string[] = []
    await p.chat(history, (e) => events.push(`${e.kind}:${e.text ?? ''}`), ask, 6, 'conv-A')

    // La relance est explicite et cite ce qui manque a l'utilisateur.
    const relaunch = sent.find((content) => content.includes('tu as agi mais tu n’as rien dit'))
    expect(relaunch).toBeDefined()
    expect(relaunch).toContain('SANS')
    // Le tour finit par un `done` PORTEUR de texte, pas par des etiquettes nues.
    const done = events.find((e) => e.startsWith('done:'))
    expect(done).toContain('rien à changer')
  })

  it('un tour qui PARLE n’est jamais relancé (aucun appel superflu)', async () => {
    const { pilot: p, sent } = pilot([
      'Voilà l’état.<cmd>{"name":"get_state","args":{}}</cmd>',
      'C’est fait : l’état est nominal.'
    ])
    await p.chat(history, () => {}, ask, 6, 'conv-A')
    expect(sent.some((c) => c.includes('tu as agi mais tu n’as rien dit'))).toBe(false)
  })

  it('un tour SANS action et sans texte n’est pas relancé (rien à raconter)', async () => {
    const { pilot: p, sent } = pilot([''])
    await p.chat(history, () => {}, ask, 6, 'conv-A')
    expect(sent.some((c) => c.includes('tu as agi mais tu n’as rien dit'))).toBe(false)
  })

  it('la relance n’a lieu QU’UNE fois, même si le modèle reste muet', async () => {
    const { pilot: p, sent } = pilot(['<cmd>{"name":"get_state","args":{}}</cmd>', '', '', '', ''])
    await p.chat(history, () => {}, ask, 6, 'conv-A').catch(() => undefined)
    const relaunches = sent.filter((c) => c.includes('tu as agi mais tu n’as rien dit'))
    expect(relaunches).toHaveLength(1)
  })

  it('un tour qui a parlé puis finit sur une réponse vide n’est pas relancé', async () => {
    // Le silence se juge sur le TOUR ENTIER : « Avant. <action> », puis rien, a déjà tout dit.
    const { pilot: p, sent } = pilot(['Avant.<cmd>{"name":"get_state","args":{}}</cmd>', '', ''])
    await p.chat(history, () => {}, ask, 6, 'conv-A').catch(() => undefined)
    expect(sent.length).toBeGreaterThan(1)
    expect(sent.some((c) => c.includes('tu as agi mais tu n’as rien dit'))).toBe(false)
  })

  it('la relance demande les preuves observées, le reste et les échecs, pas une formule', async () => {
    const { pilot: p, sent } = pilot(['<cmd>{"name":"get_state","args":{}}</cmd>', '', 'Rien.'])
    await p.chat(history, () => {}, ask, 6, 'conv-A')
    const relance = sent.find((c) => c.includes('tu as agi mais tu n’as rien dit'))
    expect(relance).toContain('exit codes')
    expect(relance).toContain('ce qui reste')
    expect(relance).toContain('a échoué')
  })
})
