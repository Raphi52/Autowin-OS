import { describe, expect, it, vi } from 'vitest'
import type { SendResult } from '../providers/types'
import { AgentPilot, parseOrderedPilotTokens, texteCmdIlisible } from './agent-pilot'

// Tour 6185f7e7-88fa-4add-bf84-c51741d1b8b0 : `<cmd>{...}</invoke>` → tour muet, rien lancé.
describe('parseOrderedPilotTokens — fermeture </cmd> erronée', () => {
  it('récupère la commande et garde la conclusion visible', () => {
    const raw =
      '<cmd>{"name":"orchestrate","args":{"task":"a } b \\" {"}}</invoke>\n</function_calls>\n</invoke>\n\nJe lance le travail.'
    const tokens = parseOrderedPilotTokens(raw)
    expect(tokens.find((t) => t.kind === 'command')).toMatchObject({
      name: 'orchestrate',
      args: { task: 'a } b " {' }
    })
    const texte = tokens
      .filter((t) => t.kind === 'text')
      .map((t) => (t as { text: string }).text)
      .join('')
    expect(texte).toContain('Je lance le travail.')
    expect(texte).not.toContain('</invoke>')
  })
  it('laisse intact un bloc bien fermé et un JSON incomplet', () => {
    expect(parseOrderedPilotTokens('<cmd>{"name":"x","args":{}}</cmd>')).toEqual([
      { kind: 'command', name: 'x', args: {} }
    ])
    expect(
      parseOrderedPilotTokens('<cmd>{"name":"x","args":{}').some((t) => t.kind === 'command')
    ).toBe(false)
  })
})

// Tour 30876029-68c5-43c8-948c-59786b28a081 : commande perdue affichée « Aucune reponse produite ».
describe('repli de clôture après une commande illisible', () => {
  /** La dernière parole d'un tour dont le modèle rend toujours `reponse`. */
  async function finDuTour(reponse: string): Promise<string> {
    const exec = vi.fn()
    const pilote = new AgentPilot(
      {
        send: async () => ({ text: reponse, sessionId: 'sess' }) as SendResult,
        describePrompt: () => ({ provider: 'claude', messages: [], transport: 't' })
      } as never,
      { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as never,
      { catalog: () => [], snapshotForPrompt: async () => ({ tab: 'chat' }), exec } as never
    )
    const fins: string[] = []
    await pilote.chat([{ role: 'user', content: 'lance le travail' }], (e) => {
      if (e.kind === 'done') fins.push(e.text ?? '')
    })
    expect(exec).not.toHaveBeenCalled()
    expect(fins).toHaveLength(1)
    return fins[0]!
  }

  it('le tour dit que rien n’a été lancé', async () => {
    expect(texteCmdIlisible()).toMatch(/rien n’a été lancé/)
    expect(await finDuTour('<cmd>{"name":"x","args":{}')).toContain(texteCmdIlisible())
  })

  it('jumeau — un tour vide, sans commande, ne parle pas de commande', async () => {
    expect(await finDuTour('')).not.toContain(texteCmdIlisible())
  })
})
