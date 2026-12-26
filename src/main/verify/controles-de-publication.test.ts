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
    // Un « sans objet » qui ne nomme pas TOUS les fichiers n'établit rien pour les autres.
    async () => ({ statut: 'sans-objet', raison: 'un seul des deux', sansTest: ['autre.cs'] })
  ])('bloque si les tests applicables ne sont pas prouvés (cas %#)', async (verifier) => {
    const resultat = await controlerAvantPublication('repo', ['src/main/app.ts'], typage, verifier)
    expect(resultat.refus).toBeTruthy()
  })

  /*
   * Choix de l'utilisateur du 2026-10-01 et du 2026-10-11 : ces rouges ne sont pas dus à ce qui part.
   * Bloqués le 2026-12-15 au matin sans qu'il l'ait demandé, ils ont retenu conv-2580, vérifié, pour
   * `champs.test.tsx`, rouge en lot et vert seul.
   */
  it.each([
    { instablesSousCharge: ['web/src/champs.test.tsx'] },
    { dejaRouges: ['a.test.ts'] },
    { rougesDAilleurs: ['b.test.ts'] }
  ])('laisse partir en le gardant au rapport : %o', async (nomme) => {
    const resultat = await controlerAvantPublication(
      'repo',
      ['src/main/app.ts'],
      async () => ({ statut: 'vert', projets: ['node'], dejaRouges: 1 }),
      async () => ({ statut: 'vert', commande: 'vitest', testsJoues: 3, ...nomme })
    )
    expect(resultat.refus).toBeUndefined()
    expect(resultat.verification).toMatchObject(nomme)
    expect(resultat.typage).toMatchObject({ dejaRouges: 1 })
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

  // Une commande de publication cite des dizaines de chemins ; un affichage coupé doit garder la cause.
  it('un refus nomme sa cause avant une commande très longue', async () => {
    const commande = 'vitest related ' + 'src/main/x.ts '.repeat(360)
    expect(commande.length).toBeGreaterThan(5_000)
    const refusDesTests = async (testsEnEchec: string[]): Promise<string | undefined> => {
      const resultat = await controlerAvantPublication(
        'repo',
        ['src/main/app.ts'],
        typage,
        async () => ({
          statut: 'echec',
          commande,
          testsEnEchec,
          detail: 'tests coupés au plafond de temps'
        })
      )
      return resultat.refus?.slice(0, 200)
    }
    expect(await refusDesTests(['src/main/app.test.ts'])).toContain('src/main/app.test.ts')
    expect(await refusDesTests([])).toContain('tests coupés au plafond de temps')

    const typageRouge = await controlerAvantPublication(
      'repo',
      ['src/main/app.ts'],
      async () => ({
        statut: 'echec',
        projets: ['node'],
        commande,
        erreurs: ['src/main/app.ts(1,1): TS2304']
      }),
      tests
    )
    expect(typageRouge.refus?.slice(0, 200)).toContain('TS2304')
    expect(typageRouge.refus).toContain(commande)
  })
})
