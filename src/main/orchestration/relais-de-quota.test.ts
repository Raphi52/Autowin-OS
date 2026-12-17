import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  compte,
  monterBanc,
  parcours,
  refusClaude,
  UN_TOUR,
  type Banc
} from '../providers/fixtures/banc-de-relais'
import type { SendResult } from '../providers/types'
import type { Cible } from '../providers/bascule-auto'
import { basculeNouvelle, registreAvecRelais, type RegistreDuRun } from './relais-de-quota'

const HEBDO = "You've hit your weekly limit · resets 6pm (Europe/Paris)"
const usage = (costUsd: number): NonNullable<SendResult['usage']> => ({
  inputTokens: 10,
  outputTokens: 5,
  costUsd
})

/** Claude « A » (20 % utilisés) et ChatGPT « X » : seul l'appelant peut passer de l'un à l'autre. */
describe('registreAvecRelais — l’envoi d’un run ne s’arrête pas au premier compte vide', () => {
  let phrases: string[]
  const monter = (vides: string[], pourcentDeA = 20): { banc: Banc; registre: RegistreDuRun } => {
    const banc = monterBanc({
      comptes: [compte('claude', 'A', pourcentDeA), compte('codex', 'X', 10)],
      repondre: ({ compte: id }) =>
        vides.includes(id) ? { erreur: refusClaude(HEBDO, usage(1)) } : undefined
    })
    return {
      banc,
      registre: registreAvecRelais(banc.registry, ({ phrase }) => phrases.push(phrase))
    }
  }

  beforeEach(() => {
    phrases = []
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('part chez la cible confiée, sur son modèle et son effort par défaut, et dit la bascule', async () => {
    const { banc, registre } = monter(['A'])
    const opts = { model: 'claude-opus-5-5', reasoningEffort: 'high' as const }
    const resultat = await registre.send('claude', UN_TOUR, opts)

    expect(parcours(banc)).toEqual(['claude/A/claude-opus-5-5', 'codex/X'])
    expect(banc.appels[1].options).toMatchObject({ reasoningEffort: undefined, compteImpose: 'X' })
    // Le coût du premier essai n'est pas perdu.
    expect(resultat).toMatchObject({ provider: 'codex', usage: { costUsd: 1 } })
    expect(phrases).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « X@exemple.fr »'
    ])
    // Les options de l'appelant restent les siennes : l'étape suivante les relit.
    expect(opts).toEqual({ model: 'claude-opus-5-5', reasoningEffort: 'high' })
  })

  it('part avant le refus quand le compte choisi est presque vide', async () => {
    const { banc, registre } = monter([], 96)
    await registre.send('claude', UN_TOUR)
    expect(parcours(banc)).toEqual(['codex/X'])
    expect(phrases).toEqual([
      'Compte « A@exemple.fr » presque vide (96 % sur Session) → suite sur « X@exemple.fr »'
    ])
  })

  it('une session reprise ne part ailleurs qu’avec le contexte entier', async () => {
    const entier = { role: 'user' as const, content: 'tout le contexte' }
    const avec = monter(['A'])
    await avec.registre.send('claude', UN_TOUR, { resumeSessionId: 's-1' }, undefined, () => ({
      messages: [entier],
      opts: { system: 'consigne entière' }
    }))
    expect(avec.banc.appels.map(({ session }) => session)).toEqual(['s-1', undefined])
    expect(avec.banc.appels[1].options.system).toBe('consigne entière')

    // JUMEAU : sans lui, l'appelant reçoit le refus, et un compte presque vide répond jusqu'au bout.
    const sans = monter(['A'])
    await expect(
      sans.registre.send('claude', UN_TOUR, { resumeSessionId: 's-1' })
    ).rejects.toHaveProperty('basculeVers.compte', 'X')
    expect(parcours(sans.banc)).toEqual(['claude/A'])
    const presqueVide = monter([], 96)
    await presqueVide.registre.send('claude', UN_TOUR, { resumeSessionId: 's-1' })
    expect(parcours(presqueVide.banc)).toEqual(['claude/A'])
  })

  it('toutes les cibles vides : une erreur qui nomme chaque compte et porte tout le coût', async () => {
    const { banc, registre } = monter(['A', 'X'])
    const erreur = await registre.send('claude', UN_TOUR).catch((e: unknown) => e)
    expect(erreur).toMatchObject({ usage: { costUsd: 2 } })
    expect((erreur as Error).message).toMatch(/Tous les comptes possibles sont vides.*A@exemple/)
    expect(parcours(banc)).toEqual(['claude/A', 'codex/X'])
  })

  it('une jauge trop optimiste ne cache pas un compte presque vide : il finit l’étape', async () => {
    const { banc, registre } = monter(['X'], 97)
    // X refuse, mais son relevé le dit encore libre.
    banc.comptes[1].mesureLe = Date.now() + 60_000
    await expect(registre.send('claude', UN_TOUR)).resolves.toMatchObject({ provider: 'claude' })
    expect(parcours(banc)).toEqual(['codex/X', 'claude/A'])
  })

  it('un arrêt demandé, ou une panne sans rapport, ne relaie rien', async () => {
    const arret = new AbortController()
    const { banc, registre } = monter(['A'])
    const envoyer = banc.registry.send.bind(banc.registry)
    banc.registry.send = (...args) => envoyer(...args).finally(() => arret.abort())
    await expect(registre.send('claude', UN_TOUR, { signal: arret.signal })).rejects.toThrow()
    expect(parcours(banc)).toEqual(['claude/A'])

    const panne = monterBanc({ repondre: () => ({ erreur: new Error('TypeError: boom') }) })
    await expect(
      registreAvecRelais(panne.registry, () => undefined).send('claude', UN_TOUR)
    ).rejects.toThrow('boom')
    expect(panne.appels).toHaveLength(1)
  })

  it('une bascule déjà dite se reconnaît malgré un autre pourcentage ou un autre modèle', () => {
    const dites = new Set<string>()
    const cible = (id: string, modele?: string): Cible => ({
      fournisseur: 'claude',
      compte: id,
      modele,
      raison: ''
    })
    const dire = (de: Cible, vers: Cible, phrase: string): boolean =>
      basculeNouvelle(dites, { de, vers, raison: '', phrase })
    expect(dire(cible('A', 'opus'), cible('B', 'opus'), 'A vide (96 %) → B')).toBe(true)
    expect(dire(cible('A', 'opus'), cible('B', 'opus'), 'A vide (97 %) → B')).toBe(false)
    expect(dire(cible('A', 'sonnet'), cible('B', 'sonnet'), 'A vide (97 %) → B')).toBe(false)
    // JUMEAU : un autre compte d'arrivée est une autre bascule.
    expect(dire(cible('A', 'opus'), cible('C', 'opus'), 'A vide (97 %) → C')).toBe(true)
  })

  it('délègue le reste au vrai registre', () => {
    const { banc, registre } = monter([])
    expect(registre.ids()).toEqual(banc.registry.ids())
    expect(registre.get('claude')).toBe(banc.registry.get('claude'))
  })
})
