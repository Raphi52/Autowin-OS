/**
 * FEUILLES DE THÈME GÉNÉRÉES : dit lesquelles sont en retard sur les feuilles de l'interface, et les régénère.
 *
 *   node scripts/feuilles-generees.mjs             régénère toutes celles qui sont en retard
 *   node scripts/feuilles-generees.mjs --verifier  n'écrit rien ; code 1 s'il en reste une en retard
 *
 * Pourquoi : onze feuilles de `src/renderer/src/assets` sont calculées par trois générateurs à partir
 * de TOUTES les autres. Modifier une feuille d'écran sans les relancer laisse les thèmes sur l'ancienne
 * couleur, et le test qui le voyait ne montrait qu'un écart de milliers de lignes, sans nommer ni la
 * feuille ni la commande. Ici un retard se dit en une ligne, et UNE commande les rattrape tous.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { genererGrisClair, genererPlanchers } from './gen-malvoyant-planchers.mjs'
import {
  generer,
  genererCoucheClaire,
  genererMainClair,
  genererNierAutomata,
  genererNinjaClaude,
  genererTableaux,
  genererVanillaClaude
} from './theme-nebuleuse-verre.mjs'
import { genererPalettes } from './theme-tableaux.mjs'

const RACINE = fileURLToPath(new URL('..', import.meta.url))
const ASSETS = join(RACINE, 'src/renderer/src/assets')
export const COMMANDE = 'node scripts/feuilles-generees.mjs'

/** Chaque feuille générée et ce qui la calcule. L'ordre suit les dépendances : les planchers lisent les autres. */
export const FEUILLES = {
  'theme-tableaux.palettes.css': genererPalettes,
  'theme-nebuleuse-verre.genere.css': () => generer().css,
  'theme-holographique-clair.css': genererMainClair,
  'theme-holographique-clair.genere.css': () => genererCoucheClaire().css,
  'theme-ninja-claude.genere.css': () => genererNinjaClaude().css,
  'theme-vanilla-claude.genere.css': () => genererVanillaClaude().css,
  'theme-nier-automata.genere.css': () => genererNierAutomata().css,
  'theme-tableaux-clair.genere.css': () => genererTableaux('tableaux-clair').css,
  'theme-tableaux-sombre.genere.css': () => genererTableaux('tableaux-sombre').css,
  'theme-malvoyant-planchers.css': genererPlanchers,
  'theme-clair-gris.css': genererGrisClair
}

/** Les morceaux d'une feuille générée, par feuille d'origine (l’en-tête de commentaire de chacun). */
function morceaux(css) {
  const sortie = new Map()
  let nom = ''
  for (const ligne of css.split('\n')) {
    const entete = /^\/\* (?:---- )?(\S+\.css)\b.*\*\/$/.exec(ligne)
    if (entete) nom = entete[1]
    sortie.set(nom, `${sortie.get(nom) ?? ''}${ligne}\n`)
  }
  return sortie
}

/** Les feuilles d'origine dont la part diffère entre le disque et le calcul. */
export function originesEnEcart(surDisque, attendu) {
  const [a, b] = [morceaux(surDisque), morceaux(attendu)]
  return [...new Set([...a.keys(), ...b.keys()])].filter((n) => n && a.get(n) !== b.get(n)).sort()
}

/** `null` si la feuille est à jour, sinon LA ligne à afficher : la feuille, l'origine, la commande. */
export function messageDeRetard(nom, surDisque, attendu) {
  if (surDisque === attendu) return null
  const origines = originesEnEcart(surDisque, attendu)
  const cause = origines.length
    ? ` (écart venu de ${origines.slice(0, 3).join(', ')}${origines.length > 3 ? '…' : ''})`
    : ''
  return `${nom} est en retard${cause} : lance « ${COMMANDE} »`
}

/** Le retard d'une feuille sur le disque. */
export function retardDe(nom) {
  const calculer = FEUILLES[nom]
  if (!calculer) throw new Error(`${nom} n'est pas une feuille générée connue`)
  return messageDeRetard(nom, readFileSync(join(ASSETS, nom), 'utf8'), calculer())
}

/**
 * Pour les tests : échoue avec LA ligne de retard comme message. Une comparaison `expect(…)` la
 * couperait dans le résumé de vitest, juste avant la commande à lancer.
 */
export function exigerAJour(nom) {
  const retard = retardDe(nom)
  if (retard) throw new Error(retard)
}

/** Réécrit les feuilles en retard ; repasse tant qu'une réécriture en met une autre en retard. */
export function regenerer(ecrire = (nom, css) => writeFileSync(join(ASSETS, nom), css)) {
  const ecrites = new Set()
  for (let passe = 0; passe < 4; passe += 1) {
    const enRetard = Object.keys(FEUILLES).filter((nom) => {
      const attendu = FEUILLES[nom]()
      if (readFileSync(join(ASSETS, nom), 'utf8') === attendu) return false
      ecrire(nom, attendu)
      return true
    })
    if (enRetard.length === 0) return [...ecrites]
    for (const nom of enRetard) ecrites.add(nom)
  }
  throw new Error(`Les feuilles ne se stabilisent pas : ${[...ecrites].join(', ')}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Les générateurs malvoyants lisent leurs chemins depuis le dossier courant.
  process.chdir(RACINE)
  const option = process.argv[2]
  if (option === '--verifier') {
    const retards = Object.keys(FEUILLES).map(retardDe).filter(Boolean)
    for (const r of retards) console.error(r)
    if (retards.length === 0) console.log('Feuilles générées : toutes à jour.')
    process.exitCode = retards.length ? 1 : 0
  } else if (option !== undefined) {
    console.error(`option inconnue : ${option}. Usage : ${COMMANDE} [--verifier]`)
    process.exitCode = 2
  } else {
    const ecrites = regenerer()
    console.log(
      ecrites.length ? `Régénérées : ${ecrites.join(', ')}` : 'Feuilles générées : toutes à jour.'
    )
  }
}
