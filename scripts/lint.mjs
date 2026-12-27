/**
 * LINT DE TOUT LE DÉPÔT, erreurs seules, un par place du poste (scripts/places-de-tests.mjs).
 *
 *     npm run lint                    tout le dépôt
 *     npm run lint -- <options>       les options passent à eslint
 *
 * ERREURS SEULES (`--quiet`) : eslint n'exécute alors pas les règles qui ne font qu'avertir. La mise en forme
 * (prettier) en est une : 62 % du temps du lint, pour 11 669 avertissements qui n'ont jamais bloqué personne.
 * Elle reste visible dans l'éditeur et par `npx eslint <fichiers>`.
 */
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prendreUnePlace } from './places-de-tests.mjs'

/** Arguments à donner à `node` pour linter le dépôt. */
export function commandeDeLint(racine, options = []) {
  const eslint = join(racine, 'node_modules', 'eslint', 'bin', 'eslint.js')
  return [eslint, '--cache', '--quiet', ...options, '.']
}

async function principal() {
  const racine = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const place = await prendreUnePlace({ cibles: ['lint complet'] })
  const args = commandeDeLint(racine, process.argv.slice(2))
  const fin = spawnSync(process.execPath, args, { cwd: racine, stdio: 'inherit' })
  await place.liberer()
  if (fin.error) console.error(fin.error.message)
  return fin.status ?? 1
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await principal()
}
