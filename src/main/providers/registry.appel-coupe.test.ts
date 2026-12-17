import { beforeEach, describe, expect, it, vi } from 'vitest'
import { attacherEvidenceALErreur, evidenceDeLErreur } from './evidence-portee-par-erreur'
import { compte, monterBanc, refusClaude, type Banc } from './fixtures/banc-de-relais'
import type { AppelCoupe, ProviderCallError, SendOptions } from './types'

/**
 * UN REFUS LU APRÈS COUP VAUT UN REFUS REÇU. L'appel a fini sans l'app : le registre pose le mur et choisit
 * la suite par la même boucle qu'en direct, sans rappeler personne, et la confie à l'appelant.
 */
const REFUS = "You've hit your 5-hour limit · resets 2:50pm (Europe/Paris)"
const coupe = (plus: Partial<AppelCoupe> = {}): AppelCoupe => ({
  fournisseur: 'claude',
  compte: 'A',
  erreur: refusClaude(REFUS),
  finiA: Date.now(),
  ...plus
})
const relire = (banc: Banc, opts: SendOptions): Promise<ProviderCallError> => banc.echec(opts)
const murs = async (banc: Banc): Promise<string[]> =>
  (await banc.registry.etatDesComptes()).refus.map(
    ({ fournisseur, compte: id }) => `${fournisseur}/${id}`
  )

describe('registre — un appel coupé relu après un redémarrage', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })

  it('pose le mur, dit la bascule et confie la suite sans appeler aucun moteur', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 10), compte('claude', 'B', 10)] })
    const erreur = refusClaude(REFUS, { inputTokens: 3, outputTokens: 4, costUsd: 0.5 })
    attacherEvidenceALErreur(erreur, [
      { type: 'Edit', kind: 'mutation', status: 'completed', ok: true, summary: 'Edit a.ts' }
    ])
    const ciblesRefusees = new Set<string>()

    const rendue = await relire(banc, { appelCoupe: coupe({ erreur }), ciblesRefusees })

    expect(banc.appels).toEqual([])
    expect(rendue.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'B' })
    expect(rendue.usage).toMatchObject({ costUsd: 0.5 })
    expect(evidenceDeLErreur(rendue)).toHaveLength(1)
    expect(banc.bascules.map(({ phrase }) => phrase)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « B@exemple.fr »'
    ])
    expect(await murs(banc)).toEqual(['claude/A'])
    expect(ciblesRefusees.size).toBe(1)
  })

  it('coupé sur un relais d’un autre fournisseur : c’est lui qui est muré, le compte choisi reprend', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 10), compte('codex', 'X', 10)] })
    const rendue = await relire(banc, {
      appelCoupe: coupe({
        fournisseur: 'codex',
        compte: 'X',
        erreur: new Error("codex exec échec\nYou've hit your usage limit.")
      })
    })
    expect(rendue.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'A' })
    expect(await murs(banc)).toEqual(['codex/X'])
  })

  it('la limite d’un seul modèle laisse le compte ouvert au modèle voisin', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 10)] })
    const rendue = await relire(banc, {
      model: 'claude-opus-5-5',
      appelCoupe: coupe({
        modele: 'claude-opus-5-5',
        erreur: refusClaude("You've reached your Opus limit. Switch to another model to continue.")
      })
    })
    expect(rendue.basculeVers).toMatchObject({ fournisseur: 'claude', compte: 'A' })
    expect(rendue.basculeVers?.modele).toMatch(/sonnet/)
  })

  it('aucune autre cible : l’erreur nomme le compte vide et son heure', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 10)] })
    const rendue = await relire(banc, { appelCoupe: coupe() })
    expect(rendue.basculeVers).toBeUndefined()
    expect(rendue.message).toContain('« A@exemple.fr » a son quota épuisé jusqu')
    expect(rendue.message).toContain('resets 2:50pm')
  })

  it('une heure de retour déjà passée ne mure plus rien : le compte choisi resert', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 10), compte('claude', 'B', 10)] })
    const rendue = await relire(banc, {
      appelCoupe: coupe({ finiA: Date.now() - 24 * 3_600_000 })
    })
    expect(rendue.basculeVers).toMatchObject({ compte: 'A' })
    expect(banc.bascules).toEqual([])
    expect(await murs(banc)).toEqual([])
  })

  it('dit à chaque appel quel compte il a réellement servi, relais compris', async () => {
    const appeles: unknown[] = []
    const banc = monterBanc({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 10)],
      repondre: ({ compte: id, options }) => {
        options.onJournal?.(`jeton-${id}`, `${id}.jsonl`)
        return id === 'A' ? { erreur: refusClaude(REFUS) } : undefined
      }
    })
    await banc.envoyer({
      model: 'claude-opus-5-5',
      onJournal: (jeton, _chemin, appele) => appeles.push([jeton, appele])
    })
    expect(appeles).toEqual([
      ['jeton-A', { compte: 'A', modele: 'claude-opus-5-5' }],
      ['jeton-B', { compte: 'B', modele: 'claude-opus-5-5' }]
    ])
  })
})
