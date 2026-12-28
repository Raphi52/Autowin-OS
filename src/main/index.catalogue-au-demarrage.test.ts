import { expect, it } from 'vitest'
import { appelUnique, appels, auChargement, lireLeCode } from './app/structure-du-code.test-helpers'

/**
 * Le catalogue relu du cache est remis aux rôles AVANT la découverte en ligne. Sinon
 * `os.roles.getCatalog()` reste vide tant qu'elle n'a pas répondu : un modèle valide est refusé à la
 * création d'un fil, et une tâche déléguée l'annonce à tort comme indisponible.
 *
 * Par structure : ces lignes tournent au chargement d'`index.ts`, qu'aucun test ne peut importer.
 */
it('le cache alimente les rôles dès sa lecture, avant la topologie et la découverte', () => {
  const code = lireLeCode('src/main/index.ts')
  const auDemarrage = (nom: string): number => {
    const appel = appels(code, nom).find(auChargement)
    if (!appel) throw new Error(`${nom} n’est plus appelé au chargement`)
    return appel.pos
  }
  const remise = auDemarrage('os.roles.setCatalog')
  expect(appelUnique(code, 'loadCachedImportedModels').pos).toBeLessThan(remise)
  expect(remise).toBeLessThan(auDemarrage('loadAgentTopology'))
  expect(remise).toBeLessThan(auDemarrage('modelCatalog.refresh'))
})
