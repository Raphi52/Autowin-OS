import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/**
 * Parmi `noms`, les feuilles que `App.tsx` importe vraiment, dans l'ordre où il les charge : à poids
 * égal, la dernière chargée gagne. Une feuille oubliée manque au résultat ; comparer à la liste
 * attendue vérifie donc la présence et l'ordre.
 */
export function ordreDeChargement(...noms: string[]): string[] {
  const app = readFileSync(join(process.cwd(), 'src/renderer/src/App.tsx'), 'utf8')
  return ts
    .preProcessFile(app)
    .importedFiles.map(({ fileName }) => fileName.replace('./assets/', ''))
    .filter((nom) => noms.includes(nom))
}
