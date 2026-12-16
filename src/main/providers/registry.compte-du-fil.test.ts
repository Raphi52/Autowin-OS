import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { estMurDeQuota } from '../../shared/reprise-quota'
import { compte, monterBanc, parcours, refusClaude, type Banc } from './fixtures/banc-de-relais'
import { ProviderCallError } from './types'

/**
 * LE COMPTE CHOISI POUR UN FIL SERT D'ABORD, ET N'EST JAMAIS REMPLACÉ EN SILENCE.
 *
 * Deux fautes à ne pas refaire. Un fil réglé sur le compte pro, vide, tournait sur un autre compte sans
 * un mot. Puis, à l'inverse, le tour s'arrêtait net alors qu'un autre compte avait du quota. Le relais
 * vaut donc pour UN appel, il se dit, et ni le choix du fil ni le compte actif ne bougent.
 */
const REFUS = "You've hit your weekly limit · resets Nov 3, 1am (Europe/Paris)"

describe('registre — fil au compte choisi', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-01T05:30:00Z'))
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  /** Le fil conv-A est réglé sur « pro » ; l'application est sur « perso ». `vides` refusent. */
  function monter(vides: string[] = ['pro'], options: Parameters<typeof monterBanc>[0] = {}): Banc {
    return monterBanc({
      comptes: [compte('claude', 'pro', 10), compte('claude', 'perso', 20)],
      actifs: { claude: 'perso', codex: 'X' },
      choisis: { 'conv-A': 'pro' },
      repondre: ({ compte: id }) =>
        vides.includes(id) ? { erreur: refusClaude(REFUS) } : undefined,
      ...options
    })
  }
  const intact = ({ etat }: Banc): void => {
    expect(etat).toEqual({
      actifs: { claude: 'perso', codex: 'X' },
      choisis: { 'conv-A': 'pro' }
    })
  }

  it('le compte choisi a du quota : il sert, même si le compte actif est un autre', async () => {
    const banc = monter([])
    await banc.envoyer({ conversationId: 'conv-A' })
    expect(parcours(banc)).toEqual(['claude/pro'])
    expect(banc.appels[0].options.compteImpose).toBeUndefined()
    expect(banc.bascules).toEqual([])
  })

  it('refusé avant tout texte : l’appel part sur l’autre compte, qui est dit, et rien d’autre ne bouge', async () => {
    const banc = monter()
    const rendu = await banc.envoyer({ conversationId: 'conv-A' })

    expect(rendu.text).toBe('ok')
    expect(parcours(banc)).toEqual(['claude/pro', 'claude/perso'])
    expect(banc.appels[1].options.compteImpose).toBe('perso')
    expect(banc.bascules.map(({ phrase }) => phrase)).toEqual([
      'Compte « pro@exemple.fr » vide (quota épuisé) → suite sur « perso@exemple.fr »'
    ])
    expect(console.info).toHaveBeenCalledWith('[bascule]', banc.bascules[0].phrase)
    intact(banc)
  })

  it('presque vide : l’appel part tout de suite ailleurs, puis revient dès que la marge revient', async () => {
    const banc = monter([])
    banc.comptes[0] = compte('claude', 'pro', 96)
    await banc.envoyer({ conversationId: 'conv-A' })
    expect(banc.bascules[0].raison).toBe('96 % sur Session')
    banc.comptes[0] = compte('claude', 'pro', 3)
    await banc.envoyer({ conversationId: 'conv-A' })

    expect(parcours(banc)).toEqual(['claude/perso', 'claude/pro'])
    intact(banc)
  })

  it('compte déjà connu comme vide : il n’est plus appelé jusqu’à son heure, puis il resert', async () => {
    const banc = monter()
    await banc.envoyer({ conversationId: 'conv-A' })
    await banc.envoyer({ conversationId: 'conv-A' })
    expect(parcours(banc)).toEqual(['claude/pro', 'claude/perso', 'claude/perso'])

    vi.setSystemTime(new Date('2026-11-03T00:01:00Z'))
    await banc.envoyer({ conversationId: 'conv-A' })
    expect(parcours(banc)[3]).toBe('claude/pro')
  })

  it('refusé APRÈS du texte : rien n’est rejoué ici, l’erreur garde son coût et nomme la suite', async () => {
    const usage = { inputTokens: 900, outputTokens: 40, costUsd: 0.5 }
    const origine = refusClaude(REFUS, usage)
    const banc = monter([], {
      repondre: () => ({ avant: { delta: 'je commence' }, erreur: origine })
    })
    const erreur = await banc.echec({ conversationId: 'conv-A' })

    expect(erreur).toBe(origine)
    expect(erreur).toMatchObject({ code: 'success', retryable: false, usage })
    expect(erreur.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'perso' })
    expect(erreur.message).toContain("« pro@exemple.fr » a son quota épuisé jusqu'au mardi 3")
    expect(estMurDeQuota(erreur.message)).toBe(true)
    expect(parcours(banc)).toEqual(['claude/pro'])
    expect(banc.textes).toEqual(['je commence'])
    expect(banc.bascules).toHaveLength(1)
    intact(banc)
  })

  it('un raisonnement ou un statut n’est pas du texte : le relais reste invisible', async () => {
    const banc = monter([], {
      repondre: ({ compte: id }) =>
        id === 'pro'
          ? { avant: { delta: '', reasoning: 'je réfléchis' }, erreur: refusClaude(REFUS) }
          : undefined
    })
    await expect(banc.envoyer({ conversationId: 'conv-A' })).resolves.toMatchObject({ text: 'ok' })
  })

  it('le fil d’un run compte aussi : un agent orchestré part du compte de son fil', async () => {
    const banc = monter()
    await banc.envoyer({
      execution: {
        cwd: 'D:/copie',
        sandbox: 'read-only',
        agentEnv: { AUTOWIN_CONVERSATION_ID: 'conv-A' }
      }
    })
    expect(parcours(banc)).toEqual(['claude/pro', 'claude/perso'])
    intact(banc)
  })

  it('le compte imposé par l’appelant passe devant le choix du fil', async () => {
    const banc = monter([])
    await banc.envoyer({ conversationId: 'conv-A', compteImpose: 'perso' })
    expect(parcours(banc)).toEqual(['claude/perso'])
    expect(banc.bascules).toEqual([])
  })

  it('aucun autre compte : le tour s’arrête, nomme le compte choisi et son retour, sans rien relancer', async () => {
    const banc = monter(['pro'], { comptes: [compte('claude', 'pro', 10)] })
    const premiere = await banc.echec({ conversationId: 'conv-A' })
    const seconde = await banc.echec({ conversationId: 'conv-A' })

    expect(premiere).toBeInstanceOf(ProviderCallError)
    expect(premiere.basculeVers).toBeUndefined()
    for (const { message } of [premiere, seconde]) {
      expect(message).toContain('Tous les comptes possibles sont vides')
      expect(message).toContain('« pro@exemple.fr » choisi pour ce fil')
      expect(message).toContain('mardi 3 novembre')
      expect(message).not.toContain('sans changer de compte')
      // Le refus d'origine reste cité : la reprise automatique y relit l'heure et le vocabulaire.
      expect(message).toContain(REFUS)
      expect(estMurDeQuota(message)).toBe(true)
    }
    expect(banc.appels).toHaveLength(1)
    intact(banc)
  })

  it('le compte vide d’un fil ne ferme pas la porte du compte actif aux autres fils', async () => {
    const banc = monter()
    await banc.envoyer({ conversationId: 'conv-A' })
    await banc.envoyer({ conversationId: 'conv-B' })
    expect(parcours(banc).at(-1)).toBe('claude/perso')
    expect(banc.bascules).toHaveLength(1)
  })
})
