import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import {
  appels,
  auChargement,
  filetAutourDe,
  lireLeCode
} from './app/structure-du-code.test-helpers'

/**
 * AUCUN ARRÊT MUET AU DÉMARRAGE. Une lecture de disque qui lève dans le corps du module principal, avant
 * `app.whenReady`, laisse un processus vivant sans fenêtre ni message : l'utilisateur voit
 * « l'application ne se lance plus », sans piste. Chaque chargement bloquant doit donc nommer sa cause
 * et sortir.
 *
 * Par structure : ce corps de module démarre l'application, aucun test ne peut l'importer.
 */
const code = lireLeCode('src/main/index.ts')

describe('démarrage : aucun échec muet avant la fenêtre', () => {
  it.each([
    ['la topologie', () => appels(code, 'loadAgentTopology').filter(auChargement)],
    ['l’historique', () => appels(code, 'persistConversations')]
  ])('%s : un échec nomme sa cause et sort', (_cas, lectures) => {
    expect(lectures().length).toBeGreaterThan(0)
    for (const lecture of lectures()) {
      const filet = filetAutourDe(lecture)
      expect(filet, 'lecture sans filet').toBeDefined()
      expect(appels(filet!, 'console.error').length).toBeGreaterThan(0)
      expect(appels(filet!, 'app.exit').length).toBeGreaterThan(0)
    }
  })

  it('chaque sortie a son code : la cause se lit dans le code de sortie', () => {
    const codes = appels(code, 'app.exit').flatMap((sortie) => {
      const [valeur] = sortie.arguments ?? []
      return valeur && ts.isNumericLiteral(valeur) ? [valeur.text] : []
    })
    expect(codes.length).toBeGreaterThan(1)
    expect(new Set(codes).size).toBe(codes.length)
  })
})
