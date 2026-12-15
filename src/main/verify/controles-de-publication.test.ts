import { describe, expect, it, vi } from 'vitest'
import { controlerAvantPublication } from './controles-de-publication'
import type { TypageAvantPublication } from './typage-avant-publication'
import type { VerificationAvantPublication } from '../runs/run-autoclose'

const typage = async (): Promise<TypageAvantPublication> => ({ statut: 'vert', projets: ['node'] })
const tests = async (): Promise<VerificationAvantPublication> => ({
  statut: 'vert',
  commande: 'vitest',
  testsJoues: 1
})
const panne = async (): Promise<never> => {
  throw new Error('outil absent')
}

describe('preuves communes avant une publication', () => {
  it.each<() => Promise<TypageAvantPublication | undefined>>([
    async () => undefined,
    panne,
    async () => ({ statut: 'sans-objet' }),
    async () => ({ statut: 'vert', projets: ['web'] }),
    async () => ({ statut: 'vert', projets: ['node'], dejaRouges: 1 }),
    async () => ({ statut: 'non-verifie', raison: 'tsc absent' })
  ])('arrêt avant les tests si le typage applicable manque ou échoue (cas %#)', async (typer) => {
    const verifier = vi.fn(tests)
    const resultat = await controlerAvantPublication('repo', ['src/main/app.ts'], typer, verifier)
    expect(resultat.refus).toBeTruthy()
    expect(verifier).not.toHaveBeenCalled()
  })

  it.each<() => Promise<VerificationAvantPublication | undefined>>([
    async () => undefined,
    panne,
    async () => ({ statut: 'non-verifie', raison: 'indisponible' }),
    async () => ({ statut: 'sans-objet', raison: 'texte ne prouvant rien sur du code' }),
    async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 0 }),
    async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 1, instablesSousCharge: ['a'] })
  ])('bloque si les tests applicables ne sont pas prouvés (cas %#)', async (verifier) => {
    const resultat = await controlerAvantPublication('repo', ['src/main/app.ts'], typage, verifier)
    expect(resultat.refus).toBeTruthy()
  })

  it('un document sans contrôle applicable est distinct d’un échec', async () => {
    const resultat = await controlerAvantPublication(
      'repo',
      ['guide.md'],
      async () => ({ statut: 'sans-objet' }),
      async () => ({ statut: 'sans-objet', raison: 'aucune citation' })
    )
    expect(resultat.refus).toBeUndefined()
    expect(resultat.verification?.statut).toBe('sans-objet')
  })
})
