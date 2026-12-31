import { describe, expect, it, onTestFinished } from 'vitest'
import { noyauReel } from '../app/os-reel.test-helpers'
import {
  appelUnique,
  auChargement,
  evaluer,
  lireLeCode
} from '../app/structure-du-code.test-helpers'
import {
  compteRetenuDuFil,
  configureClaudeActiveAccountId,
  configureClaudeCompteDuFil,
  configureClaudeNomDuCompte
} from '../providers/claude-accounts'
import { ConversationStore } from './conversations'

/**
 * LE COMPTE CLAUDE APPARTIENT A LA CONVERSATION.
 *
 * Deux exigences distinctes : le store le MEMORISE (et l'oublie proprement), et chaque appel du fil
 * le LIT — sans ce second point, le choix serait un decor : le CLI partirait sur le compte actif.
 */
describe('ConversationStore — compte Claude par conversation', () => {
  const clock = (): (() => number) => {
    let t = 1000
    return () => t++
  }

  it('memorise le compte choisi, et l’efface sur null', () => {
    const store = new ConversationStore(clock())
    const conv = store.create({ title: 'A', provider: 'claude' })

    expect(store.choisirCompteClaude(conv.id, 'compte-2')?.claudeAccountId).toBe('compte-2')
    expect(store.get(conv.id)?.claudeAccountId).toBe('compte-2')
    expect(store.choisirCompteClaude(conv.id, null)?.claudeAccountId).toBeUndefined()
    expect('claudeAccountId' in (store.get(conv.id) as object)).toBe(false)
  })

  it('rend undefined sur un id inconnu plutot que de jeter', () => {
    const store = new ConversationStore(clock())
    expect(store.choisirCompteClaude('conv-inconnue', 'compte-2')).toBeUndefined()
  })

  /*
   * Le choix ne passe plus par le compte actif, global, que tout autre fil pouvait
   * changer. Il voyage avec chaque appel. Le comportement est prouvé dans
   * `registry.compte-du-fil.test.ts`, `agent-pilot.compte-du-fil.test.ts` et
   * `claude.lancement.test.ts` ; ici, le branchement que ces tests remplacent par un double.
   */
  it('chaque appel lit le compte sur SA conversation, un lot sans choix suit son chef', () => {
    const choix: Record<string, string> = {
      'conv-A': 'pro',
      'conv-chef': 'perso',
      'conv-B': 'retiré'
    }
    const plans: Record<string, { role: string; plan: { chef: string } }> = {
      'conv-lot': { role: 'enfant', plan: { chef: 'conv-chef' } },
      'conv-chef': { role: 'chef', plan: { chef: 'conv-A' } }
    }
    const pose = appelUnique(lireLeCode('src/main/index.ts'), 'configureClaudeCompteDuFil')
    expect(auChargement(pose)).toBe(true)
    // Le branchement d'`index.ts` se joue : ses voisins sont des doubles, la règle est la vraie.
    const compteDe = evaluer(pose.arguments![0]!, {
      compteRetenuDuFil,
      os: { conversations: { get: (fil: string) => ({ claudeAccountId: choix[fil] }) } },
      bus: { plansDeLots: { planDuFil: (fil: string) => plans[fil] } },
      claudeAccounts: {
        compteDuFil: (id: string) => (id === 'retiré' ? undefined : { id }),
        active: () => ({ id: 'compte-actif' })
      }
    }) as (fil: string) => { id: string } | undefined
    expect(compteDe('conv-A')).toEqual({ id: 'pro' })
    expect(compteDe('conv-lot')).toEqual({ id: 'perso' })
    expect(compteDe('conv-chef')).toEqual({ id: 'perso' })
    // Ni choix, ni compte encore là : rien d'imposé, l'appel suit le compte de l'application.
    expect(compteDe('conv-sans-choix')).toBeUndefined()
    expect(compteDe('conv-B')).toBeUndefined()
  })

  it('le noyau donne ce compte à chaque appel Claude du fil, et à lui seul', () => {
    configureClaudeCompteDuFil((fil) =>
      fil === 'conv-A' ? { id: 'pro', nom: 'Pro', env: {} } : undefined
    )
    configureClaudeActiveAccountId(() => 'actif')
    configureClaudeNomDuCompte((id) => `${id}@exemple.fr`)
    onTestFinished(() => {
      configureClaudeCompteDuFil(() => undefined)
      configureClaudeActiveAccountId(() => undefined)
      configureClaudeNomDuCompte(() => undefined)
    })
    const { registry } = noyauReel().os
    expect(registry.compteEnService('claude', 'conv-A')?.compte).toBe('pro')
    expect(registry.compteEnService('claude', 'conv-autre')?.compte).toBe('actif')
    expect(registry.compteEnService('codex', 'conv-A')?.compte).not.toBe('pro')
  })
})
