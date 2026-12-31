import { describe, expect, it, vi } from 'vitest'
import type { Message, SendResult } from '../providers/types'
import { AgentPilot, parseOrderedPilotTokens, type PilotEvent } from './agent-pilot'
import { normaliserFermeturesCmd } from './jetons-de-commande'

/**
 * COMMANDE MALFORMÉE — plus jamais de perte silencieuse.
 *
 * Défaut d'origine (`agent-pilot.ts`, parseur de tokens) : un bloc `<cmd>` inexploitable était
 * supprimé par un `catch {}` vide. Conséquence : le modèle croyait avoir agi, l'utilisateur recevait
 * une conclusion, et AUCUNE action n'avait eu lieu — un faux « c'est fait », le pire défaut possible
 * pour un agent. Il y avait DEUX trous : le JSON illisible, et le JSON valide sans `name`.
 */
describe('parseOrderedPilotTokens — un bloc inexploitable est SIGNALÉ, jamais avalé', () => {
  it('respecte accolades, guillemets et antislashs dans les chaînes imbriquées', () => {
    const args = { liste: [{ texte: '}"\\{' }, '\\'] }
    const json = JSON.stringify({ name: 'local', args })
    const brut = 'avant <cmd>' + json + '</invoke> après'
    expect(normaliserFermeturesCmd(brut)).toBe('avant <cmd>' + json + '</cmd> après')
    expect(parseOrderedPilotTokens(brut)).toContainEqual({ kind: 'command', name: 'local', args })
    const tronque = '<cmd>' + json.slice(0, -1) + '</invoke>'
    expect(normaliserFermeturesCmd(tronque)).toBe(tronque)
  })

  it('JSON illisible → token « invalid » avec sa raison et le bloc reçu', () => {
    const tokens = parseOrderedPilotTokens('avant <cmd>{ pas du json }</cmd> après')
    const invalid = tokens.filter((token) => token.kind === 'invalid')
    expect(invalid).toHaveLength(1)
    if (invalid[0].kind === 'invalid') {
      expect(invalid[0].reason).toContain('JSON illisible')
      expect(invalid[0].raw).toContain('pas du json')
    }
  })

  it('JSON VALIDE mais sans « name » → également signalé (second trou d’origine)', () => {
    const tokens = parseOrderedPilotTokens('<cmd>{"args":{"tab":"chat"}}</cmd>')
    const invalid = tokens.filter((token) => token.kind === 'invalid')
    expect(invalid).toHaveLength(1)
    if (invalid[0].kind === 'invalid') expect(invalid[0].reason).toContain('name')
  })

  it('n’INVENTE aucune commande à partir d’un bloc cassé', () => {
    const tokens = parseOrderedPilotTokens('<cmd>{"nam":"navigate"}</cmd>')
    expect(tokens.filter((token) => token.kind === 'command')).toHaveLength(0)
  })

  it('le texte AUTOUR du bloc cassé reste visible (rien n’est perdu pour l’utilisateur)', () => {
    const tokens = parseOrderedPilotTokens('Je navigue. <cmd>{cassé}</cmd> Voilà.')
    const texts = tokens
      .filter((t) => t.kind === 'text')
      .map((t) => (t.kind === 'text' ? t.text : ''))
    expect(texts.join(' ')).toContain('Je navigue')
    expect(texts.join(' ')).toContain('Voilà')
  })

  it('une commande VALIDE reste inchangée (aucune régression)', () => {
    const tokens = parseOrderedPilotTokens('<cmd>{"name":"navigate","args":{"tab":"chat"}}</cmd>')
    expect(tokens).toEqual([{ kind: 'command', name: 'navigate', args: { tab: 'chat' } }])
  })

  it('args absents → objet vide, pas un invalide', () => {
    const tokens = parseOrderedPilotTokens('<cmd>{"name":"get_state"}</cmd>')
    expect(tokens).toEqual([{ kind: 'command', name: 'get_state', args: {} }])
  })

  it('mélange valide + cassé : la valide s’exécute, la cassée est signalée', () => {
    const tokens = parseOrderedPilotTokens('<cmd>{"name":"get_state"}</cmd> puis <cmd>{oups}</cmd>')
    expect(tokens.filter((t) => t.kind === 'command')).toHaveLength(1)
    expect(tokens.filter((t) => t.kind === 'invalid')).toHaveLength(1)
  })
})

/**
 * Le signalement doit atteindre l'utilisateur ET le modèle : sans ces deux chemins, le token
 * « invalid » ne servirait à rien et le faux « c'est fait » resterait possible.
 */
describe('dans un tour joué — l’échec est visible ET corrigible', () => {
  /** Le modèle rend `premiere`, puis conclut. */
  async function jouer(premiere: string) {
    const reponses = [premiere, 'C’est fait : l’état est nominal.']
    const envois: Message[][] = []
    const exec = vi.fn(async (nom: string) => ({ ok: true, data: nom }))
    const pilote = new AgentPilot(
      {
        send: async (_p: string, messages: Message[]) => {
          envois.push(messages)
          return { text: reponses.shift() ?? 'Terminé.', sessionId: 'sess' } as SendResult
        },
        describePrompt: () => ({ provider: 'claude', messages: [], transport: 't' })
      } as never,
      { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as never,
      {
        catalog: () => [{ name: 'get_state', args: {}, description: 'état' }],
        snapshotForPrompt: async () => ({ tab: 'chat' }),
        exec
      } as never
    )
    const evenements: PilotEvent[] = []
    await pilote.chat([{ role: 'user', content: 'lis l’état' }], (e) => evenements.push(e))
    const echecs = evenements.filter((e) => e.kind === 'result' && e.ok === false)
    const executees = exec.mock.calls.map(([nom]) => nom)
    return { echecs, executees, rendu: JSON.stringify(envois.slice(1)) }
  }

  it.each([
    ['seul', '<cmd>{oups}</cmd>', []],
    [
      'à côté d’une commande valide',
      '<cmd>{"name":"get_state"}</cmd> puis <cmd>{oups}</cmd>',
      ['get_state']
    ]
  ])(
    'un bloc cassé %s : signalé en échec, rendu au modèle, rien d’exécuté pour lui',
    async (_cas, reponse, attendues) => {
      const { echecs, executees, rendu } = await jouer(reponse)
      expect(echecs).toEqual([
        expect.objectContaining({
          name: 'commande illisible',
          data: expect.stringContaining('aucune action')
        })
      ])
      expect(executees).toEqual(attendues)
      expect(rendu).toMatch(/AUCUNE action/)
      expect(rendu).toContain('oups')
    }
  )

  it('jumeau — une commande valide seule ne signale rien', async () => {
    const { echecs, executees, rendu } = await jouer('<cmd>{"name":"get_state"}</cmd>')
    expect(echecs).toEqual([])
    expect(executees).toEqual(['get_state'])
    expect(rendu).not.toMatch(/AUCUNE action/)
  })
})

/**
 * TROISIÈME trou : `if (parsed.name)` acceptait tout truthy. Un `name` numérique/objet passait en
 * token `command` avec un nom NON-STRING → le dispatch en aval (normalisation/comparaison du nom)
 * casse sur une entrée qu'un modèle peut réellement produire.
 */
describe('parseOrderedPilotTokens — « name » doit être une chaîne exploitable', () => {
  const first = (raw: string): ReturnType<typeof parseOrderedPilotTokens>[number] =>
    parseOrderedPilotTokens(raw)[0]

  it('name NUMÉRIQUE → invalid (jamais une commande)', () => {
    const token = first('<cmd>{"name": 42}</cmd>')
    expect(token.kind).toBe('invalid')
    if (token.kind === 'invalid') expect(token.reason).toMatch(/invalide/i)
  })

  it('name OBJET → invalid', () => {
    expect(first('<cmd>{"name": {"a": 1}}</cmd>').kind).toBe('invalid')
  })

  it('name chaîne VIDE ou blanche → invalid', () => {
    expect(first('<cmd>{"name": ""}</cmd>').kind).toBe('invalid')
    expect(first('<cmd>{"name": "   "}</cmd>').kind).toBe('invalid')
  })

  it('name valide est conservé trimé, et args non-objet retombe sur {}', () => {
    const token = first('<cmd>{"name": "  navigate  ", "args": [1,2]}</cmd>')
    expect(token.kind).toBe('command')
    if (token.kind === 'command') {
      expect(token.name).toBe('navigate')
      expect(token.args).toEqual({})
    }
  })

  it('une commande légitime reste intacte (pas de faux refus)', () => {
    const token = first('<cmd>{"name":"navigate","args":{"tab":"chat"}}</cmd>')
    expect(token.kind).toBe('command')
    if (token.kind === 'command') expect(token.args).toEqual({ tab: 'chat' })
  })
})
