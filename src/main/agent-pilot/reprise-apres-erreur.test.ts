import { describe, expect, it } from 'vitest'
import { erreurDeBoucle } from '../chat/coupe-boucle'
import type { Cible } from '../providers/bascule-auto'
import { ProviderCallError } from '../providers/types'
import type { ContexteDuTour } from './contexte-du-tour'
import { reprendreApresErreur, type RelaisDeLEnvoi } from './reprise-apres-erreur'

/** Le strict nécessaire du tour pour décider du rejeu : ce que la fonction lit avant de trancher. */
function tour(): { tour: ContexteDuTour; evenements: Array<{ kind: string }> } {
  const evenements: Array<{ kind: string }> = []
  const contexte = {
    etat: { sessionEnCours: undefined, repliApresRefusTente: false },
    emit: (e: { kind: string }) => evenements.push(e),
    provider: 'claude',
    signal: undefined,
    resumeSessionId: undefined,
    convo: []
  } as unknown as ContexteDuTour
  return { tour: contexte, evenements }
}

const relaisVierge = (): RelaisDeLEnvoi => ({
  refusees: new Set(),
  confiees: new Set(),
  premierEssai: 0,
  preuves: []
})

const envoi = (error: unknown, relais = relaisVierge()) => ({
  error,
  i: 0,
  attempt: 0,
  streamId: 's',
  attemptStreamedPrefix: '',
  options: {},
  prompt: { system: '', user: '' },
  callStartedAt: 0,
  relais,
  promptObserve: true,
  repartirSansSession: () => undefined,
  partirSurLeRelais: (cible: Cible) => {
    relais.cible = cible
  }
})

describe('reprendreApresErreur — un compte vide passe la main', () => {
  const CIBLE: Cible = { fournisseur: 'codex', compte: 'X', nom: 'x@exemple.fr', raison: 'Relais' }
  const vide = (cible = CIBLE): ProviderCallError => {
    const erreur = new ProviderCallError(
      'Le compte « A » a son quota épuisé. La suite peut partir sur « x@exemple.fr ». Refus du fournisseur : limite',
      { retryable: false }
    )
    erreur.basculeVers = cible
    return erreur
  }

  it('une erreur non rejouable repart quand même, si le registre confie un relais', async () => {
    const relais = relaisVierge()
    const { tour: t } = tour()
    await expect(reprendreApresErreur(t, envoi(vide(), relais) as never)).resolves.toBe(1)
    expect(relais).toMatchObject({ cible: CIBLE, premierEssai: 1 })
  })

  it('la même cible deux fois sans un refus de plus : le tour s’arrête, sans promettre de suite', async () => {
    const relais = relaisVierge()
    const { tour: t } = tour()
    await reprendreApresErreur(t, envoi(vide(), relais) as never)
    const redite = vide()
    await expect(reprendreApresErreur(t, envoi(redite, relais) as never)).rejects.toBe(redite)
    expect(redite.message).toContain('le tour s’arrête')
    expect(redite.message).toContain('Refus du fournisseur : limite')
    expect(redite.message).not.toContain('La suite peut partir')
    // Jumeaux : un autre modèle du même compte est une autre cible, et un refus de plus rouvre la première.
    const voisin = vide({ ...CIBLE, modele: 'gpt-5.6' })
    await expect(reprendreApresErreur(t, envoi(voisin, relais) as never)).resolves.toBe(1)
    relais.refusees.add('un autre compte')
    await expect(reprendreApresErreur(t, envoi(vide(), relais) as never)).resolves.toBe(1)
  })

  it('un compte écarté sans être appelé ne laisse ni appel échoué ni nouvel essai dans la trace', async () => {
    const { tour: t, evenements } = tour()
    await reprendreApresErreur(t, { ...envoi(vide()), promptObserve: false } as never)
    expect(evenements).toEqual([])
    await reprendreApresErreur(t, envoi(vide()) as never)
    expect(evenements.map((e) => e.kind)).toEqual(['prompt-call', 'retry'])
  })
})

describe('reprendreApresErreur — l’arrêt du coupe-circuit', () => {
  /*
   * conv-2368 (04/12/2026) : le coupe-circuit arrête le tour (8 refus de la copie de travail) ;
   * l'erreur, un simple `Error`, passait pour « ordinaire » et était rejouée aussitôt : le rejeu
   * a relu les mêmes fichiers, renvoyé les mêmes 8 modifications au même endroit, et s'est fait
   * couper pareil 86 s plus tard.
   */
  it('n’est pas rejoué : l’erreur remonte, aucun « retry »', async () => {
    const { tour: t, evenements } = tour()
    const boucle = erreurDeBoucle(
      "boucle détectée : 8 essais d'affilée sans un seul outil réussi — tour arrêté"
    )
    await expect(reprendreApresErreur(t, envoi(boucle) as never)).rejects.toBe(boucle)
    expect(evenements.map((e) => e.kind)).not.toContain('retry')
  })

  it('jumeau : la même phrase dans une erreur ordinaire reste rejouée une fois', async () => {
    const { tour: t, evenements } = tour()
    const ordinaire = new Error('boucle détectée : ancien format')
    await expect(reprendreApresErreur(t, envoi(ordinaire) as never)).resolves.toBe(1)
    expect(evenements.map((e) => e.kind)).toContain('retry')
  })
})
