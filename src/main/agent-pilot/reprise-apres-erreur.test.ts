import { describe, expect, it } from 'vitest'
import { erreurDeBoucle } from '../chat/coupe-boucle'
import type { ContexteDuTour } from './contexte-du-tour'
import { reprendreApresErreur } from './reprise-apres-erreur'

/** Le strict nécessaire du tour pour décider du rejeu : ce que la fonction lit avant de trancher. */
function tour(): { tour: ContexteDuTour; evenements: Array<{ kind: string }> } {
  const evenements: Array<{ kind: string }> = []
  const contexte = {
    etat: { sessionEnCours: undefined, repliApresRefusTente: false },
    emit: (e: { kind: string }) => evenements.push(e),
    provider: 'claude',
    signal: undefined,
    resumeSessionId: undefined
  } as unknown as ContexteDuTour
  return { tour: contexte, evenements }
}

const envoi = (error: unknown) => ({
  error,
  i: 0,
  attempt: 0,
  streamId: 's',
  attemptStreamedPrefix: '',
  options: {},
  prompt: { system: '', user: '' },
  callStartedAt: 0,
  repartirSansSession: () => undefined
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
    const boucle = erreurDeBoucle("boucle détectée : 8 essais d'affilée sans un seul outil réussi — tour arrêté")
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
