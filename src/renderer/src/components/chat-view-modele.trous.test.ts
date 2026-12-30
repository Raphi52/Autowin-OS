// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  changerModeleDuFil,
  changerModeleSousAgentsDuFil,
  choixDeCreationDuFil,
  poserCompteArme,
  poserModeleArme,
  poserOrchestrateurDuStudio,
  useComptesClaude,
  type ComptesClaudeCtx
} from './chat-view-modele'
import type { Conv } from './chat-view-types'
import { etat, fauxCtx, suites } from './chat-view-ctx.test-helpers'

type Ctx = Parameters<typeof changerModeleDuFil>[0]
type Option = Parameters<typeof changerModeleDuFil>[1]
const option = (reasoningEffort?: string): Option =>
  ({ provider: 'claude', model: 'opus', reasoningEffort }) as Option
const pont = (api: Record<string, unknown>): void => {
  ;(window as unknown as { api: unknown }).api = api
}
const PANNES: [unknown, string][] = [
  [new Error('disque plein'), 'disque plein'],
  ['coupé', 'coupé']
]

beforeAll(() => {
  ;(globalThis as unknown as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => vi.useRealTimers())

/** Un fil ouvert, deux fils dans la liste : seul le bon doit changer. */
function banc(valeurs: Partial<Ctx> = {}) {
  const convs = etat([{ id: 'a' }, { id: 'b' }] as Conv[])
  const erreur = etat<string | null>('ancienne')
  const attente = etat(false)
  const ctx = fauxCtx<Ctx>({
    activeId: 'a',
    busy: false,
    modelChangePending: false,
    modeleNouveauFilRef: { current: { provider: 'codex' } } as Ctx['modeleNouveauFilRef'],
    setConvs: convs.poser,
    setModelChangeError: erreur.poser,
    setModelChangePending: vi.fn(attente.poser),
    ...valeurs
  })
  return { ctx, convs, erreur, attente }
}

describe('modèle de l’application', () => {
  it('est enregistré, puis montré, sans inventer d’effort', async () => {
    const setRole = vi.fn(async () => undefined)
    pont({ setRole })
    const { ctx } = banc({ orchestratorBindingRef: { current: null } as never })
    await poserOrchestrateurDuStudio(ctx, option())
    expect(setRole).toHaveBeenCalledWith('orchestrator', 'claude', 'opus', undefined)
    expect(ctx.orchestratorBindingRef.current).toEqual({ provider: 'claude', model: 'opus' })
    expect(ctx.setOrchestratorBinding).toHaveBeenCalledWith({ provider: 'claude', model: 'opus' })
  })

  it.each(PANNES)('un refus (%s) est dit, et l’ancien modèle reste', async (panne, dit) => {
    pont({ setRole: vi.fn().mockRejectedValue(panne) })
    const { ctx, erreur } = banc({ orchestratorBindingRef: { current: null } as never })
    await poserOrchestrateurDuStudio(ctx, option('high'))
    expect(erreur.valeur).toContain(dit)
    expect(ctx.orchestratorBindingRef.current).toBeNull()
  })
})

describe('modèle d’un fil', () => {
  it('change ce fil seulement, efface le choix armé et rend la main', async () => {
    pont({ conversationSetModel: async () => ({ provider: 'claude', model: 'opus' }) })
    const { ctx, convs, erreur, attente } = banc()
    await changerModeleDuFil(ctx, option('high'))
    expect(convs.valeur).toEqual([
      { id: 'a', modeleChoisi: { provider: 'claude', model: 'opus' } },
      { id: 'b' }
    ])
    expect(ctx.modeleNouveauFilRef.current).toBeNull()
    expect(ctx.setModeleNouveauFil).toHaveBeenCalledWith(null)
    expect(ctx.poserOrchestrateurDuStudio).toHaveBeenCalledWith(option('high'))
    expect(erreur.valeur).toBeNull()
    expect(ctx.setModelChangePending).toHaveBeenCalledWith(true)
    expect(attente.valeur).toBe(false)
  })

  it('un choix non retenu laisse le fil tel quel', async () => {
    pont({ conversationSetModel: async () => null })
    const { ctx, convs } = banc()
    await changerModeleDuFil(ctx, option())
    expect(convs.valeur).toEqual([{ id: 'a' }, { id: 'b' }])
  })

  it.each(PANNES)('un refus (%s) est dit, rien ne change, la main revient', async (panne, dit) => {
    pont({ conversationSetModel: vi.fn().mockRejectedValue(panne) })
    const { ctx, convs, erreur, attente } = banc()
    await changerModeleDuFil(ctx, option())
    expect(erreur.valeur).toContain(dit)
    expect(convs.valeur).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(ctx.poserOrchestrateurDuStudio).not.toHaveBeenCalled()
    expect(attente.valeur).toBe(false)
  })

  it('une app trop ancienne demande un redémarrage au lieu de se taire', async () => {
    pont({})
    const { ctx, erreur } = banc()
    await changerModeleDuFil(ctx, option())
    expect(erreur.valeur).toBeTruthy()
    expect(ctx.poserOrchestrateurDuStudio).not.toHaveBeenCalled()
  })

  it('sans fil ouvert, le choix est armé pour le prochain', async () => {
    const conversationSetModel = vi.fn()
    pont({ conversationSetModel })
    const { ctx } = banc({ activeId: null })
    await changerModeleDuFil(ctx, option('low'))
    const arme = { provider: 'claude', model: 'opus', reasoningEffort: 'low' }
    expect(ctx.modeleNouveauFilRef.current).toEqual(arme)
    expect(ctx.setModeleNouveauFil).toHaveBeenCalledWith(arme)
    expect(ctx.poserOrchestrateurDuStudio).toHaveBeenCalledTimes(1)
    expect(conversationSetModel).not.toHaveBeenCalled()
  })

  it.each([{ busy: true }, { modelChangePending: true }])(
    'ne change rien pendant %j',
    async (v) => {
      const appel = vi.fn()
      pont({ conversationSetModel: appel, conversationSetSubagentModel: appel })
      const { ctx, erreur } = banc(v)
      await changerModeleDuFil(ctx, option())
      await changerModeleSousAgentsDuFil(ctx, option())
      expect(appel).not.toHaveBeenCalled()
      expect(erreur.valeur).toBe('ancienne')
    }
  )
})

describe('modèle des sous-agents', () => {
  it('se pose sur ce fil, et « identique au chat » le retire', async () => {
    const appel = vi.fn(async (_id: string, provider: string | null) =>
      provider ? { provider } : null
    )
    pont({ conversationSetSubagentModel: appel })
    const { ctx, convs, erreur, attente } = banc()
    await changerModeleSousAgentsDuFil(ctx, option('high'))
    expect(appel).toHaveBeenLastCalledWith('a', 'claude', 'opus', 'high')
    expect(convs.valeur).toEqual([
      { id: 'a', modeleSousAgents: { provider: 'claude' } },
      { id: 'b' }
    ])
    await changerModeleSousAgentsDuFil(ctx, null)
    expect(appel).toHaveBeenLastCalledWith('a', null, undefined, undefined)
    expect(convs.valeur).toEqual([{ id: 'a' }, { id: 'b' }])
    expect(ctx.retenirModeleSousAgents).toHaveBeenLastCalledWith(null)
    expect(erreur.valeur).toBeNull()
    expect(ctx.setModelChangePending).toHaveBeenCalledWith(true)
    expect(attente.valeur).toBe(false)
  })

  it.each(PANNES)('un refus (%s) est dit et le choix n’est pas retenu', async (panne, dit) => {
    pont({ conversationSetSubagentModel: vi.fn().mockRejectedValue(panne) })
    const { ctx, erreur, attente } = banc()
    await changerModeleSousAgentsDuFil(ctx, option())
    expect(erreur.valeur).toContain(dit)
    expect(ctx.retenirModeleSousAgents).not.toHaveBeenCalled()
    expect(attente.valeur).toBe(false)
  })

  it('sans fil ouvert, le choix est retenu pour le prochain sans appel', async () => {
    pont({})
    const { ctx } = banc({ activeId: null })
    await changerModeleSousAgentsDuFil(ctx, option())
    expect(ctx.retenirModeleSousAgents).toHaveBeenCalledWith(
      expect.objectContaining({ provider: 'claude', model: 'opus' })
    )
  })
})

describe('un fil qui vient de naître', () => {
  it('prend le modèle armé, à défaut celui de l’application', () => {
    const choix = (arme: unknown): unknown =>
      choixDeCreationDuFil(
        fauxCtx<Ctx>({
          modeleNouveauFilRef: { current: arme } as never,
          orchestratorBindingRef: { current: { provider: 'codex', model: 'gpt' } } as never,
          modeleSousAgentsNouveauFilRef: { current: null } as never
        })
      )
    expect(choix({ provider: 'claude', model: 'opus' })).toMatchObject({
      modeleChoisi: { provider: 'claude' }
    })
    expect(choix(null)).toMatchObject({ modeleChoisi: { provider: 'codex' } })
    expect(choix(null)).not.toHaveProperty('modeleSousAgents')
  })

  it('reçoit le compte armé une seule fois', async () => {
    const conversationSetClaudeAccount = vi.fn(async () => undefined)
    pont({ conversationSetClaudeAccount })
    const { ctx } = banc({ compteNouveauFilRef: { current: 'pro' } })
    await poserCompteArme(ctx, 'neuf')
    await poserCompteArme(ctx, 'neuf')
    expect(conversationSetClaudeAccount.mock.calls).toEqual([['neuf', 'pro']])
    expect(ctx.setCompteNouveauFil).toHaveBeenCalledWith(null)
    expect(ctx.setCompteError).not.toHaveBeenCalled()
  })

  it.each(PANNES)('un compte refusé (%s) est dit', async (panne, dit) => {
    pont({ conversationSetClaudeAccount: vi.fn().mockRejectedValue(panne) })
    const { ctx } = banc({ compteNouveauFilRef: { current: 'pro' } })
    await poserCompteArme(ctx, 'neuf')
    expect(ctx.setCompteError).toHaveBeenCalledWith(dit)
  })

  const choix = {
    modeleChoisi: { provider: 'claude', model: 'opus' },
    modeleSousAgents: { provider: 'codex', model: 'gpt' }
  } as Parameters<typeof poserModeleArme>[2]

  it('complète les deux modèles manquants, sur lui seul', async () => {
    pont({
      conversationSetModel: async (_i: string, provider: string) => ({ provider }),
      conversationSetSubagentModel: async (_i: string, provider: string) => ({ provider })
    })
    const { ctx, convs } = banc()
    const pose = { modeleChoisi: { provider: 'claude' }, modeleSousAgents: { provider: 'codex' } }
    expect(await poserModeleArme(ctx, { id: 'a' }, choix)).toEqual(pose)
    expect(convs.valeur).toEqual([{ id: 'a', ...pose }, { id: 'b' }])
    expect(ctx.modeleNouveauFilRef.current).toBeNull()
    expect(ctx.setModeleNouveauFil).toHaveBeenCalledWith(null)
  })

  it('ne redemande pas ce que la création a déjà gravé', async () => {
    const appel = vi.fn()
    pont({ conversationSetModel: appel, conversationSetSubagentModel: appel })
    const { ctx } = banc()
    await poserModeleArme(ctx, { id: 'a', ...choix }, choix)
    expect(appel).not.toHaveBeenCalled()
  })

  it.each(PANNES)('deux refus (%s) sont dits, le fil naît quand même', async (panne, dit) => {
    const refus = vi.fn().mockRejectedValue(panne)
    pont({ conversationSetModel: refus, conversationSetSubagentModel: refus })
    const setModelChangeError = vi.fn()
    const { ctx, convs } = banc({ setModelChangeError })
    expect(await poserModeleArme(ctx, { id: 'a' }, choix)).toEqual({})
    expect(setModelChangeError.mock.calls.map(([t]) => String(t).includes(dit))).toEqual([
      true,
      true
    ])
    expect(convs.valeur).toEqual([{ id: 'a' }, { id: 'b' }])
  })
})

describe('comptes Claude', () => {
  type Choisir = (id: string) => Promise<void>
  async function monter(valeurs: Partial<ComptesClaudeCtx> = {}): Promise<{
    ctx: ComptesClaudeCtx
    choisir: Choisir
    demonter: () => void
  }> {
    const ctx = fauxCtx<ComptesClaudeCtx>({ activeId: 'a', compteBusy: false, ...valeurs })
    let choisir!: Choisir
    const Hote = (): null => {
      choisir = useComptesClaude(ctx).choisirCompteDeConversation
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Hote)))
    return { ctx, choisir, demonter: () => act(() => root.unmount()) }
  }
  const comptes = { activeId: 'pro', accounts: [{ id: 'pro', displayName: 'Pro' }] }

  it('relit la liste après un échec, cinq essais au plus', async () => {
    vi.useFakeTimers()
    const claudeAccounts = vi.fn().mockRejectedValue(new Error('pas prêt'))
    pont({ claudeAccounts })
    const { ctx, demonter } = await monter()
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(claudeAccounts).toHaveBeenCalledTimes(5)
    expect(ctx.setComptesClaude).not.toHaveBeenCalled()
    demonter()
  })

  it('une liste vide est redemandée, une liste pleine est posée et close', async () => {
    vi.useFakeTimers()
    const claudeAccounts = vi
      .fn()
      .mockResolvedValueOnce({ activeId: '', accounts: [] })
      .mockResolvedValue(comptes)
    pont({ claudeAccounts })
    const { ctx, demonter } = await monter()
    expect(ctx.setComptesClaude).not.toHaveBeenCalled()
    await act(async () => vi.advanceTimersByTimeAsync(60_000))
    expect(claudeAccounts).toHaveBeenCalledTimes(2)
    expect(ctx.setComptesClaude).toHaveBeenCalledWith(comptes)
    demonter()
  })

  it('un écran fermé ne relance plus la lecture', async () => {
    vi.useFakeTimers()
    const claudeAccounts = vi.fn().mockResolvedValue(null)
    pont({ claudeAccounts })
    const { demonter } = await monter()
    demonter()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(claudeAccounts).toHaveBeenCalledTimes(1)
  })

  it('choisir un compte l’épingle au fil, bascule l’app et rafraîchit le quota', async () => {
    const conversationSetClaudeAccount = vi.fn(async () => undefined)
    pont({ conversationSetClaudeAccount, claudeAccountSwitch: async () => comptes })
    const quota = vi.fn()
    window.addEventListener('autowin:quotas-stale', quota)
    const convs = etat([{ id: 'a' }, { id: 'b' }] as Conv[])
    const { ctx, choisir, demonter } = await monter({ setConvs: convs.poser })
    await choisir('pro')
    window.removeEventListener('autowin:quotas-stale', quota)
    expect(conversationSetClaudeAccount).toHaveBeenCalledWith('a', 'pro')
    expect(convs.valeur).toEqual([{ id: 'a', claudeAccountId: 'pro' }, { id: 'b' }])
    expect(ctx.setComptesClaude).toHaveBeenCalledWith(comptes)
    expect(quota).toHaveBeenCalledTimes(1)
    expect(vi.mocked(ctx.setCompteBusy).mock.calls).toEqual([[true], [false]])
    demonter()
  })

  it('sans fil ouvert, le compte est armé pour le prochain', async () => {
    pont({})
    const { ctx, choisir, demonter } = await monter({ activeId: null })
    await choisir('pro')
    expect(ctx.setCompteNouveauFil).toHaveBeenCalledWith('pro')
    expect(ctx.setConvs).not.toHaveBeenCalled()
    demonter()
  })

  it.each(PANNES)('un refus (%s) est dit et rend la main', async (panne, dit) => {
    pont({ conversationSetClaudeAccount: vi.fn().mockRejectedValue(panne) })
    const { ctx, choisir, demonter } = await monter()
    await choisir('pro')
    await suites()
    expect(ctx.setCompteError).toHaveBeenLastCalledWith(dit)
    expect(ctx.setCompteBusy).toHaveBeenLastCalledWith(false)
    expect(ctx.setConvs).not.toHaveBeenCalled()
    demonter()
  })

  it('un second clic pendant la bascule ne fait rien', async () => {
    pont({})
    const { ctx, choisir, demonter } = await monter({ compteBusy: true })
    await choisir('pro')
    expect(ctx.setCompteBusy).not.toHaveBeenCalled()
    demonter()
  })
})
