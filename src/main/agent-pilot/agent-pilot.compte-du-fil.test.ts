import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import {
  claudeCompteDuFil,
  configureClaudeActiveAccountId,
  configureClaudeCompteDuFil
} from '../providers/claude-accounts'
import type { CompteMesure } from '../providers/bascule-auto'
import { compte, refusClaude } from '../providers/fixtures/banc-de-relais'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { estLigneDAttente } from '../../shared/attente-du-tour'

/**
 * LE CHOIX DE COMPTE D'UN FIL NE BOUGE JAMAIS TOUT SEUL.
 *
 * Câblé sur le VRAI `ProviderRegistry` : c'est la jonction registre → tour qui compte. Le compte
 * actif de l'application bouge sous le fil (un autre fil tourne) : le fil ne perd ni sa session ni son
 * compte. Son compte se vide : un autre sert CET appel, et le suivant redemande le compte choisi.
 */
type Appel = { options: SendOptions; contenu: string }

const COMPTES = { 'conv-Q': { id: 'pro', nom: 'Compte pro', env: {} } }
const HEBDO = "You've hit your weekly limit · resets Dec 28, 1am (Europe/Paris)"

function monter(
  reponse: (rang: number) => SendResult | Error,
  etat: { actif: string },
  comptes: () => CompteMesure[] = () => []
): { pilote: AgentPilot; appels: Appel[] } {
  const appels: Appel[] = []
  const claude: ProviderAdapter = {
    id: 'claude',
    honoursSessionResume: true,
    async auth() {
      return true
    },
    async *send(messages: Message[], options: SendOptions = {}) {
      appels.push({ options: { ...options }, contenu: messages[0]?.content ?? '' })
      const issue = reponse(appels.length - 1)
      if (issue instanceof Error) {
        yield { delta: 'Je commence le travail…' } as StreamChunk
        throw issue
      }
      return issue
    }
  }
  const registry = new ProviderRegistry(
    undefined,
    undefined,
    () => etat.actif,
    (_provider, fil) => claudeCompteDuFil(fil),
    undefined,
    { relever: async () => comptes(), amenerLaSession: async () => 'suivie' }
  ).register(claude)
  const roles = { getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5' })) }
  const bus = {
    catalog: vi.fn(() => [{ name: 'get_state', description: 'etat', args: {} }]),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async () => ({ ok: true }))
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { pilote: new AgentPilot(registry, roles as any, bus as any), appels }
}

const fil = (...tours: string[]): Message[] =>
  tours.map(
    (content, rang) => ({ role: rang % 2 === 0 ? 'user' : 'assistant', content }) as Message
  )

const OK = (sessionId: string): SendResult =>
  ({ text: 'voila la reponse', provider: 'claude', systemInjected: false, sessionId }) as SendResult

describe('chat() — fil au compte choisi', () => {
  let etat: { actif: string }

  beforeEach(() => {
    configureAutowinAppDataBase(mkdtempSync(join(tmpdir(), 'aos-compte-du-fil-')))
    etat = { actif: 'gmail' }
    configureClaudeActiveAccountId(() => etat.actif)
    configureClaudeCompteDuFil((id) => COMPTES[id as keyof typeof COMPTES])
  })
  afterEach(() => {
    configureClaudeActiveAccountId(() => undefined)
    configureClaudeCompteDuFil(() => undefined)
    configureAutowinAppDataBase(undefined)
  })

  it('le compte actif change entre deux tours : le fil garde sa session, car son compte n’a pas bougé', async () => {
    await monter(() => OK('sess-pro'), etat).pilote.chat(
      fil('bonjour'),
      () => {},
      undefined,
      1,
      'conv-Q'
    )

    etat.actif = 'autre'
    const { pilote, appels } = monter(() => OK('sess-pro'), etat)
    await pilote.chat(fil('bonjour', 'r', 'suite'), () => {}, undefined, 1, 'conv-Q')

    expect(appels[0]!.options.resumeSessionId).toBe('sess-pro')
  })

  it('compte actif changé PENDANT le tour : la session n’est pas lâchée', async () => {
    const { pilote, appels } = monter((rang) => {
      if (rang === 0) {
        etat.actif = 'autre'
        return {
          ...OK('sess-pro'),
          text: '<cmd>{"name":"get_state","args":{}}</cmd>'
        } as SendResult
      }
      return OK('sess-pro')
    }, etat)

    await pilote.chat(fil('regarde l etat'), () => {}, undefined, 4, 'conv-Q')

    expect(appels.length).toBeGreaterThanOrEqual(2)
    expect(appels[1]!.options.resumeSessionId).toBe('sess-pro')
  })

  it('compte choisi vide en plein tour : un autre finit la réponse, et le choix du fil reste', async () => {
    const pro = (pourcent: number, mesureLe = 0): CompteMesure =>
      compte('claude', 'pro', pourcent, { nom: 'Compte pro', mesureLe })
    let comptes = [pro(10), compte('claude', 'gmail', 10)]
    const { pilote, appels } = monter(
      (rang) => (rang === 0 ? refusClaude(HEBDO) : OK('sess-gmail')),
      etat,
      () => comptes
    )
    const evenements: PilotEvent[] = []
    const avis = (): string[] =>
      evenements.flatMap((e) =>
        e.kind === 'provider-status' && e.text && !estLigneDAttente(e.text) ? [e.text] : []
      )
    const jouer = (...tours: string[]): Promise<void> =>
      pilote.chat(fil(...tours), (e) => evenements.push(e), undefined, 1, 'conv-Q')

    await jouer('bonjour')
    // Le compte du fil est toujours vide : le tour suivant le redemande, et le relais reprend la main.
    await jouer('bonjour', 'r', 'suite')
    // Il a de nouveau du quota : le fil y revient de lui-même, avec la session du relais.
    comptes = [pro(2, Date.now() + 1), comptes[1]]
    await jouer('bonjour', 'r', 'suite', 'r', 'fin')

    expect(appels.map(({ options }) => options.compteImpose)).toEqual([
      undefined,
      'gmail',
      'gmail',
      undefined
    ])
    expect(appels[3].options.resumeSessionId).toBe('sess-gmail')
    // Une ligne par tour relayé, aucune pour le tour revenu au compte choisi.
    expect(avis()).toEqual(
      Array(2).fill('Compte « Compte pro » vide (quota épuisé) → suite sur « gmail@exemple.fr »')
    )
    expect(claudeCompteDuFil('conv-Q')?.id).toBe('pro')
    expect(etat.actif).toBe('gmail')
  })

  it('aucun autre compte : aucun rejeu, et le fil dit pourquoi il s’arrête', async () => {
    const { pilote, appels } = monter(
      () => refusClaude(HEBDO),
      etat,
      () => [compte('claude', 'pro', 10)]
    )
    const evenements: PilotEvent[] = []

    const issue = await pilote
      .chat(fil('bonjour'), (e) => evenements.push(e), undefined, 1, 'conv-Q')
      .catch((e: Error) => e)

    expect(appels).toHaveLength(1)
    expect(evenements.some((e) => e.kind === 'retry')).toBe(false)
    expect((issue as Error).message).toContain('« Compte pro » choisi pour ce fil')
  })
})
