// Les animaux que l'on choisit pour ses agents (Panda et panda roux s'ajoutent).
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  appels,
  appelUnique,
  chercher,
  lireLeCode
} from '../main/app/structure-du-code.test-helpers'
import { ANIMAUX_AGENTS, animalLisible } from './quartier-presence'

describe('animalLisible', () => {
  it.each(['tanuki', 'renard', 'panda', 'panda-roux'])('lit %s', (animal) => {
    expect(animalLisible(animal)).toBe(animal)
  })

  it('refuse un animal inconnu ou une valeur qui n’est pas du texte', () => {
    for (const v of ['panda_roux', 'Panda', 'loup', '', null, undefined, 3, {}]) {
      expect(animalLisible(v)).toBeNull()
    }
  })

  it('propose les quatre animaux, dans cet ordre', () => {
    expect([...ANIMAUX_AGENTS]).toEqual(['tanuki', 'renard', 'panda', 'panda-roux'])
  })
})

describe('un atlas par animal choisi', () => {
  // La scène peint sur des toiles WebGL qu'aucun test n'ouvre : on lit son branchement par sa structure.
  const scene = lireLeCode('src/renderer/src/quartier/quartier-scene.ts')
  const adresses = chercher(scene, ts.isVariableDeclaration).find(
    (declaration) => declaration.name.getText() === 'URL_ATLAS'
  )!
  /** Le fichier importé sous ce nom. */
  const importe = (nom: string): string | undefined =>
    chercher(scene, ts.isImportDeclaration)
      .filter((ligne) => ligne.importClause?.name?.text === nom)
      .map((ligne) => (ligne.moduleSpecifier as ts.StringLiteral).text)[0]

  it.each([...ANIMAUX_AGENTS])('%s a son atlas sur le disque, donné à la scène', (animal) => {
    const nom = chercher(adresses, ts.isPropertyAssignment).find(
      (propriete) => (propriete.name as ts.Identifier | ts.StringLiteral).text === animal
    )?.initializer
    const fichier = importe(nom?.getText() ?? '')
    expect(basename(fichier ?? '')).toBe(
      animal === 'tanuki' ? 'atlas.avif' : `atlas-${animal}.avif`
    )
    expect(existsSync(join(__dirname, '../renderer/src/quartier', fichier!))).toBe(true)
  })

  it('la scène peint l’atlas de l’animal demandé', () => {
    const lecture = appels(scene, 'peintureDecodee').filter((appel) =>
      appel.arguments?.some(
        (argument) =>
          ts.isElementAccessExpression(argument) && argument.expression.getText() === 'URL_ATLAS'
      )
    )
    expect(lecture).toHaveLength(1)
    const demande = (lecture[0]!.arguments![0] as ts.ElementAccessExpression).argumentExpression
    expect(appelUnique(scene, 'peindreAtlas').arguments?.[0]?.getText()).toBe(demande.getText())
  })
})
