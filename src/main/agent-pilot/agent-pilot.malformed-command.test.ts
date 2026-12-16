import { describe, expect, it } from 'vitest'
import { parseOrderedPilotTokens } from './agent-pilot'
import { normaliserFermeturesCmd } from './jetons-de-commande'
import { sourceDuPilote } from './source-du-pilote.test-helpers'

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
    const texts = tokens.filter((t) => t.kind === 'text').map((t) => (t.kind === 'text' ? t.text : ''))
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
    const tokens = parseOrderedPilotTokens(
      '<cmd>{"name":"get_state"}</cmd> puis <cmd>{oups}</cmd>'
    )
    expect(tokens.filter((t) => t.kind === 'command')).toHaveLength(1)
    expect(tokens.filter((t) => t.kind === 'invalid')).toHaveLength(1)
  })
})

/**
 * Contrat de CABLAGE : le signalement doit atteindre l'utilisateur ET le modèle. Sans ces deux
 * chemins, le token « invalid » ne servirait à rien et le faux « c'est fait » resterait possible.
 */
describe('câblage — l’échec est visible ET corrigible', () => {
  // L'exécution des `<cmd>` vit dans agent-pilot/execution-des-commandes.ts
  // (lot 4) : on lit la famille du pilote.
  const source = (): string => sourceDuPilote()

  it('le parseur ne contient plus de catch VIDE', () => {
    // Le parseur vit dans agent-pilot/jetons-de-commande.ts (lot 1) : on lit la
    // famille, et la tranche s'arrête à la fin de la fonction, plus sur sa voisine d'avant.
    const code = sourceDuPilote()
    const debut = code.indexOf('export function parseOrderedPilotTokens')
    const parser = code.slice(debut, code.indexOf('\n}\n', debut) + 2)
    // Un catch qui ne fait rien = la perte silencieuse d'origine.
    expect(parser).not.toMatch(/catch\s*\{\s*\/\*[^*]*\*\/\s*\}/)
    expect(parser).toContain("kind: 'invalid'")
  })

  it('émet un résultat en ÉCHEC visible dans le fil', () => {
    const code = source()
    const branch = code.slice(code.indexOf("if (token.kind === 'invalid')"))
    expect(branch).toContain("ok: false")
    expect(branch).toContain('commande illisible')
  })

  it('réinjecte une demande de correction au modèle', () => {
    const code = source()
    const branch = code.slice(code.indexOf("if (token.kind === 'invalid')"))
    expect(branch).toContain('results.push(')
    expect(branch).toContain('AUCUNE action')
    // Et surtout : rien n'est execute pour un bloc casse.
    expect(branch.slice(0, branch.indexOf('continue'))).not.toContain('this.bus.exec(')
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
