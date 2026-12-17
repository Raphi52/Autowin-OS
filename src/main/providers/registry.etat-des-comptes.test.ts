import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compte, monterBanc, refusClaude, type Banc } from './fixtures/banc-de-relais'

/**
 * LE COMPTE QUI A VRAIMENT SERVI AU DERNIER APPEL D'UN FIL.
 *
 * La fenêtre de quota le marque quand ce n'est pas celui du fil. Deux fautes possibles : garder la
 * marque alors que le fil est revenu à son compte, ou la perdre quand l'appelant rejoue le relais avec
 * un compte imposé (la suite partie sur ChatGPT).
 */
const REFUS = "You've hit your weekly limit · resets Nov 3, 1am (Europe/Paris)"
const FIL = { conversationId: 'conv-A' }

describe('registre — état des comptes pour la fenêtre de quota', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T05:30:00Z'))
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const relais = async ({ registry }: Banc, fil?: string): Promise<unknown> =>
    (await registry.etatDesComptes(fil)).relais

  it('relais sur l’autre compte : marqué pour CE fil, puis effacé au retour', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 96), compte('claude', 'B', 20)] })
    await banc.envoyer(FIL)
    expect(await relais(banc, 'conv-A')).toEqual({ fournisseur: 'claude', compte: 'B' })
    expect(await relais(banc, 'conv-B')).toBeUndefined()
    expect(await relais(banc)).toBeUndefined()

    banc.comptes[0] = compte('claude', 'A', 3)
    await banc.envoyer(FIL)
    expect(await relais(banc, 'conv-A')).toBeUndefined()
  })

  it('relais rejoué par l’appelant sur ChatGPT : la marque survit au compte imposé', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 100), compte('codex', 'X', 20)] })
    const { basculeVers } = await banc.echec(FIL)
    expect(basculeVers).toMatchObject({ fournisseur: 'codex', compte: 'X' })
    await banc.envoyer({ ...FIL, compteImpose: basculeVers?.compte }, 'codex')
    expect(await relais(banc, 'conv-A')).toEqual({ fournisseur: 'codex', compte: 'X' })
  })

  it('appelant qui ne sait pas rejouer : aucun relais n’a eu lieu, rien n’est marqué', async () => {
    const banc = monterBanc({
      comptes: [compte('claude', 'A', 10), compte('codex', 'X', 20)],
      repondre: () => ({ erreur: refusClaude(REFUS) })
    })
    await banc.echec({ ...FIL, onBascule: undefined })
    expect(await relais(banc, 'conv-A')).toBeUndefined()
  })

  it('rend les refus reçus, et retire celui qu’une mesure plus récente contredit', async () => {
    const banc = monterBanc({
      comptes: [compte('claude', 'A'), compte('claude', 'B', 20)],
      repondre: ({ compte: id }) => (id === 'A' ? { erreur: refusClaude(REFUS) } : undefined)
    })
    await banc.envoyer(FIL)
    expect((await banc.registry.etatDesComptes()).refus).toEqual([
      { fournisseur: 'claude', compte: 'A', murJusqua: Date.parse('2026-11-03T00:00:00Z') }
    ])

    banc.comptes[0] = compte('claude', 'A', 5, { mesureLe: Date.now() + 1 })
    expect((await banc.registry.etatDesComptes()).refus).toEqual([])
  })
})
