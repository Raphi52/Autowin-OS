import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompteEnService } from '../../shared/compte-en-service'
import { compte, monterBanc, type Banc, type Reponse } from './fixtures/banc-de-relais'

/**
 * LE COMPTE ÉCRIT EN HAUT D'UN FIL : celui dont les tokens partent.
 *
 * Trois fautes possibles : nommer le compte choisi alors qu'un autre répond à sa place, nommer le
 * nouveau choix pendant que l'appel en cours vide encore l'ancien, ou garder une bascule finie.
 */
const FIL = { conversationId: 'conv-A' }
const nomme = (fournisseur: string, id: string): CompteEnService => ({
  fournisseur,
  compte: id,
  nom: `${id}@exemple.fr`
})

describe('registre — compte en service d’un fil', () => {
  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const lire = ({ registry }: Banc, fil?: string, fournisseur = 'claude'): unknown =>
    registry.compteEnService(fournisseur, fil)

  it('avant tout appel : le compte choisi pour le fil, sinon celui de l’application', () => {
    const banc = monterBanc({ choisis: { 'conv-A': 'B' } })
    expect(lire(banc, 'conv-A')).toEqual(nomme('claude', 'B'))
    expect(lire(banc, 'conv-B')).toEqual(nomme('claude', 'A'))
    expect(lire(banc)).toEqual(nomme('claude', 'A'))
    expect(lire(banc, 'conv-A', 'codex')).toEqual(nomme('codex', 'X'))
  })

  it('un fournisseur sans compte connu ne nomme personne', () => {
    expect(lire(monterBanc({}), 'conv-A', 'grok')).toBeUndefined()
  })

  it('pendant un appel, changer de compte ne change pas celui qui se vide', async () => {
    const vus: unknown[] = []
    const banc: Banc = monterBanc({
      comptes: [compte('claude', 'A', 10), compte('claude', 'B', 10)],
      repondre: (): Reponse | undefined => {
        banc.etat.choisis['conv-A'] = 'B'
        vus.push(lire(banc, 'conv-A'))
        return undefined
      }
    })
    await banc.envoyer(FIL)
    expect(vus).toEqual([nomme('claude', 'A')])
    expect(lire(banc, 'conv-A')).toEqual(nomme('claude', 'B'))
  })

  it('bascule : le compte qui répond, et celui qu’il remplace ; effacée au retour', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 96), compte('claude', 'B', 20)] })
    await banc.envoyer(FIL)
    expect(lire(banc, 'conv-A')).toEqual({ ...nomme('claude', 'B'), remplace: 'A@exemple.fr' })
    expect(lire(banc, 'conv-B')).toEqual(nomme('claude', 'A'))

    banc.comptes[0] = compte('claude', 'A', 3)
    await banc.envoyer(FIL)
    expect(lire(banc, 'conv-A')).toEqual(nomme('claude', 'A'))
  })

  it('un nouveau choix après une bascule l’emporte : le prochain appel partira de lui', async () => {
    const banc = monterBanc({ comptes: [compte('claude', 'A', 96), compte('claude', 'B', 20)] })
    await banc.envoyer(FIL)
    banc.etat.choisis['conv-A'] = 'C'
    expect(lire(banc, 'conv-A')).toEqual(nomme('claude', 'C'))
  })

  it('bascule chez ChatGPT : dite pendant et après, sous le modèle Claude du fil', async () => {
    const vus: unknown[] = []
    const banc: Banc = monterBanc({
      comptes: [compte('claude', 'A', 100), compte('codex', 'X', 20)],
      repondre: (): Reponse | undefined => {
        vus.push(lire(banc, 'conv-A'))
        return undefined
      }
    })
    const { basculeVers } = await banc.echec(FIL)
    await banc.envoyer({ ...FIL, compteImpose: basculeVers?.compte }, 'codex')
    const attendu = { ...nomme('codex', 'X'), remplace: 'A@exemple.fr' }
    expect(vus).toEqual([attendu])
    expect(lire(banc, 'conv-A')).toEqual(attendu)
  })

  it('un appel du même fil chez un autre fournisseur ne prend pas la place du sien', async () => {
    const vus: unknown[] = []
    const banc: Banc = monterBanc({
      comptes: [compte('claude', 'A', 10), compte('codex', 'X', 10)],
      repondre: (): Reponse | undefined => {
        vus.push(lire(banc, 'conv-A'))
        return undefined
      }
    })
    await banc.envoyer(FIL, 'codex')
    expect(vus).toEqual([nomme('claude', 'A')])
  })

  it('prévient au départ et à la fin de chaque appel du fil, même refusé', async () => {
    const fils: string[] = []
    const banc = monterBanc({
      comptes: [compte('claude', 'A', 10)],
      repondre: (_appel, rang) => (rang === 1 ? { erreur: new Error('panne') } : undefined)
    })
    banc.registry.surCompteEnService((fil) => fils.push(fil))
    await banc.envoyer(FIL)
    expect(fils).toEqual(['conv-A', 'conv-A'])
    await expect(banc.envoyer(FIL)).rejects.toThrow('panne')
    expect(fils).toHaveLength(4)
    await banc.registry.send('codex', [{ role: 'user', content: 'sans fil' }])
    expect(fils).toHaveLength(4)
  })
})
