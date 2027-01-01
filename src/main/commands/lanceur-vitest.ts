/**
 * Au-delà, la liste des chemins passe par un fichier : `cmd.exe` refuse une ligne de plus de 8 191
 * caractères (« La ligne de commande est trop longue »), sans lancer un seul test. La marge couvre
 * `cmd.exe /c` et les guillemets.
 */
export const LIGNE_DE_COMMANDE_MAX = 7_000

/**
 * UN SEUL LANCEMENT, QUELLE QUE SOIT LA LISTE. Le programme rendu ici pose `args` dans `process.argv`,
 * puis charge la commande `vitest` que le PATH désigne : la même que sans lui, avec les mêmes arguments.
 *
 * Couper la liste en plusieurs lancements tenait aussi dans la ligne, mais `vitest related` rejouait
 * dans chacun les tests liés à plusieurs d'entre eux : 283 suites sur 1 120 le 2026-12-17, soit un quart
 * du temps de contrôle de ce travail.
 */
export function sourceDuLanceurVitest(args: readonly string[]): string {
  return `import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'

const vitest = (process.env.PATH ?? '')
  .split(delimiter)
  .map((dossier) => join(dossier, '..', 'vitest', 'vitest.mjs'))
  .find((chemin) => existsSync(chemin))
if (!vitest) {
  console.error('Error: vitest introuvable dans le PATH')
  process.exit(1)
}
process.argv = [process.argv[0], vitest, ...${JSON.stringify(args)}]
await import(pathToFileURL(vitest).href)
`
}

/**
 * Rapporteur vitest qui note, dans un fichier, chaque fichier de test commencé (« + ») et fini (« - »).
 *
 * Le rapporteur habituel ne nomme un fichier qu'une fois fini : sur une suite figée, celui qui la retient
 * est justement celui qu'il tait. Rien n'est écrit sur la sortie, dont le silence décide de la coupure.
 */
export function sourceDuSuiviDesFichiers(vers: string): string {
  return `import { appendFileSync } from 'node:fs'
const noter = (signe, module) => {
  try { appendFileSync(${JSON.stringify(vers)}, signe + module.moduleId + '\\n') } catch {}
}
export default class {
  onTestModuleQueued(module) { noter('+', module) }
  onTestModuleEnd(module) { noter('-', module) }
}
`
}

/** Les fichiers commencés et jamais finis, dans l'ordre où ils ont commencé. */
export function fichiersEnCours(suivi: string): string[] {
  const enCours = new Set<string>()
  for (const ligne of suivi.split('\n')) {
    if (ligne.startsWith('+')) enCours.add(ligne.slice(1))
    else if (ligne.startsWith('-')) enCours.delete(ligne.slice(1))
  }
  return [...enCours]
}
