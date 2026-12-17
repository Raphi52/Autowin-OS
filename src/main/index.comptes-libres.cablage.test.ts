import { describe, expect, it } from 'vitest'
import { sourceProcessPrincipal } from './app/source-process-principal.test-helpers'

/**
 * Ce qui a été suspendu faute de compte demande au registre s'il doit encore attendre. Les deux
 * dépendances sont facultatives : oubliées dans la composition de l'app, rien ne rougirait ailleurs, et
 * un run ou un plan attendrait son heure pendant qu'un compte répond.
 */
describe('index.ts — le registre dit si un compte répond', () => {
  const source = sourceProcessPrincipal()

  it('au réveil des runs suspendus', () => {
    expect(source).toMatch(
      /const reveilApresQuota = creerReveilApresQuota[\s\S]{0,900}cibleLibre: async \(\) => \(await os\.registry\.comptesLibres\(\)\) > 0/u
    )
  })

  it('au coordinateur des plans de lots', () => {
    expect(source).toMatch(
      /new CoordinateurDesPlans\(\{[\s\S]+?comptesLibres: \(\) => os\.registry\.comptesLibres\(\)/u
    )
  })
})
