/**
 * GARDE-FOU : aucun `rmSync` récursif dans le processus principal, ni dans un test qui crée un dépôt git.
 *
 * POURQUOI. Sous le moteur de l'app (Electron 44, qui joue aussi la suite entière), `rmSync(x, { recursive:
 * true })` a deux défauts que le Node du poste n'a pas :
 *  - il échoue en EPERM dès qu'un fichier est en lecture seule, et git en crée dans `.git/objects`. Le
 *    2026-12-31, 34 fichiers de test étaient rouges dans l'app, la plupart pour ce seul ménage ;
 *  - il TRAVERSE une jonction et vide sa cible : supprimer une copie de travail viderait le `node_modules`
 *    du dépôt.
 * Un agent joue ses tests sous le Node du poste : il les voit verts, et rien ne l'avertit. Le remède
 * existe : `supprimerArbre` et `supprimerArbreAsync` (`src/main/fichiers/fs-supprimer.ts`).
 *
 * CE QUI COMPTE est lu dans l'arbre syntaxique TypeScript, pas dans le texte : un appel à `rmSync` ou
 * `rmdirSync` (alias d'import compris) dont les options ne sont pas visiblement non récursives. Des options
 * passées par une variable comptent donc aussi. `fs/promises.rm` ne compte pas : mesuré sous les deux
 * moteurs, il retire la lecture seule et laisse intacte la cible d'une jonction.
 *
 * QUELS FICHIERS : tout `src/main` hors tests, et les tests et leurs aides qui créent un dépôt git ou un
 * lien, eux-mêmes ou par une aide de test qu'ils importent. Aucun plafond ni dispense : le compte est zéro.
 *
 * DEUX POINTS DE PASSAGE, comme `appels-bloquants.mjs` : `suppressions-recursives.test.mjs` tient l'arbre
 * entier dans la suite, et `.githooks/pre-commit` tient ce que le commit emporte (`--commit`).
 *
 * Usage :
 *   node scripts/suppressions-recursives.mjs            tous les fichiers suivis par git
 *   node scripts/suppressions-recursives.mjs --commit   ce que le commit emporte (lancé par le hook)
 * Codes : 0 = rien · 1 = refus · 2 = le contrôle n'a pas pu tourner.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// Chargé à part : un import statique introuvable sortirait en code 1, que le hook prendrait pour un refus.
const ts = await import('typescript').then(
  (module) => module.default,
  () => null
)

const RACINE_DEPOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const FONCTIONS = ['rmSync', 'rmdirSync']
const CODE = /\.(?:ts|tsx|mts|cts|mjs|cjs|js)$/
const TEST = /\.(?:test|spec)\.[a-z]+$|[.-]test-helpers\.[a-z]+$|\.harness\.[a-z]+$|^tests\//
/** Bancs d'essai : des copies de travail gardées comme relevés, hors de la suite (`vitest.config.ts`). */
const HORS_SUITE = /^(?:\.arena|bench|Audit|artifacts)\//

const estUnTest = (chemin) => CODE.test(chemin) && TEST.test(chemin) && !HORS_SUITE.test(chemin)
const estDuProduit = (chemin) =>
  chemin.startsWith('src/main/') &&
  CODE.test(chemin) &&
  !chemin.endsWith('.d.ts') &&
  !TEST.test(chemin)

export const estSurveille = (chemin) => estDuProduit(chemin) || estUnTest(chemin)

function arbre(texte, chemin) {
  if (!ts) throw new Error('le module typescript est introuvable (npm install)')
  const genre = /x$/.test(chemin)
    ? ts.ScriptKind.TSX
    : /ts$/.test(chemin)
      ? ts.ScriptKind.TS
      : ts.ScriptKind.JS
  return ts.createSourceFile(chemin, texte, ts.ScriptTarget.Latest, true, genre)
}

/** Les noms locaux des deux fonctions : les leurs, plus leurs alias d'import. */
function nomsLocaux(source) {
  const noms = new Set(FONCTIONS)
  for (const instruction of source.statements) {
    if (!ts.isImportDeclaration(instruction)) continue
    const liaisons = instruction.importClause?.namedBindings
    if (!liaisons || !ts.isNamedImports(liaisons)) continue
    for (const { propertyName, name } of liaisons.elements)
      if (propertyName && FONCTIONS.includes(propertyName.text)) noms.add(name.text)
  }
  return noms
}

/** Sans options, ou avec un objet écrit sur place où `recursive` est absent ou `false` : rien de récursif. */
function visiblementSimple(options) {
  if (!options) return true
  if (!ts.isObjectLiteralExpression(options)) return false
  return options.properties.every((propriete) => {
    if (ts.isSpreadAssignment(propriete)) return false
    if (propriete.name?.text !== 'recursive') return true
    return (
      ts.isPropertyAssignment(propriete) &&
      propriete.initializer.kind === ts.SyntaxKind.FalseKeyword
    )
  })
}

/** Les lignes (à partir de 1) des suppressions récursives d'un texte. */
export function lignesFautives(texte, chemin = 'fichier.ts') {
  if (!FONCTIONS.some((nom) => texte.includes(nom))) return []
  const source = arbre(texte, chemin)
  const noms = nomsLocaux(source)
  const lignes = []
  const visiter = (noeud) => {
    if (ts.isCallExpression(noeud)) {
      const appele = noeud.expression
      const nom = ts.isPropertyAccessExpression(appele)
        ? appele.name.text
        : ts.isIdentifier(appele)
          ? appele.text
          : ''
      if (noms.has(nom) && !visiblementSimple(noeud.arguments[1]))
        lignes.push(source.getLineAndCharacterOfPosition(noeud.getStart(source)).line + 1)
    }
    ts.forEachChild(noeud, visiter)
  }
  visiter(source)
  return lignes
}

const PEUT_CREER = /init|clone|worktree|symlink|junction/
const GIT_DANS_UN_TEXTE = /\bgit (?:init|clone|worktree add)\b/

/**
 * `init`, `clone` ou `worktree add` donnés en ARGUMENTS d'une commande (`['init', '-q']`, `git(depot, 'init')`).
 * La même chaîne en valeur d'un champ n'en est pas une : le flux de Claude porte `subtype: 'init'`.
 */
function estUneCommandeGit(litteral) {
  const parent = litteral.parent
  const arguments_ = ts.isArrayLiteralExpression(parent)
    ? parent.elements
    : ts.isCallExpression(parent)
      ? parent.arguments
      : []
  const rang = arguments_.indexOf(litteral)
  if (rang < 0) return false
  if (litteral.text === 'init' || litteral.text === 'clone') return true
  return litteral.text === 'worktree' && arguments_[rang + 1]?.text === 'add'
}

/** Le texte crée-t-il un dépôt git ou un lien ? Lu dans le code et ses chaînes, jamais dans un commentaire. */
export function creeDepotOuLien(texte, chemin = 'fichier.ts') {
  if (!PEUT_CREER.test(texte)) return false
  let trouve = false
  const visiter = (noeud) => {
    if (trouve) return
    if (ts.isIdentifier(noeud)) trouve = noeud.text === 'symlinkSync' || noeud.text === 'symlink'
    else if (ts.isStringLiteralLike(noeud) || ts.isTemplateHead(noeud))
      trouve = estUneCommandeGit(noeud) || GIT_DANS_UN_TEXTE.test(noeud.text)
    ts.forEachChild(noeud, visiter)
  }
  visiter(arbre(texte, chemin))
  return trouve
}

/** Les aides de test (chemins possibles) qu'un fichier importe par un chemin relatif. */
function aidesImportees(texte, chemin) {
  const cibles = [...texte.matchAll(/(?:from|import)\s*\(?\s*['"](\.[^'"]+)['"]/g)].map(
    ([, cible]) => posix.join(posix.dirname(chemin), cible)
  )
  return cibles.flatMap((cible) =>
    CODE.test(cible) ? [cible] : ['.ts', '.tsx', '.mjs'].map((suffixe) => cible + suffixe)
  )
}

/**
 * Les fautes de `chemins`. `lire` rend le texte d'un fichier, ou `undefined` s'il n'existe pas : l'arbre de
 * travail pour la suite, l'index de git pour un commit.
 */
export function fautes(chemins, lire) {
  const connus = new Map()
  const monteUnDepot = (chemin) => {
    if (connus.has(chemin)) return connus.get(chemin)
    connus.set(chemin, false) // deux aides qui s'importent l'une l'autre ne bouclent pas
    const texte = lire(chemin)
    const reponse =
      texte !== undefined &&
      (creeDepotOuLien(texte, chemin) ||
        aidesImportees(texte, chemin).some((aide) => estUnTest(aide) && monteUnDepot(aide)))
    connus.set(chemin, reponse)
    return reponse
  }
  return chemins.filter(estSurveille).flatMap((chemin) => {
    const lignes = lignesFautives(lire(chemin) ?? '', chemin)
    return lignes.length > 0 && (estDuProduit(chemin) || monteUnDepot(chemin))
      ? [{ chemin, lignes }]
      : []
  })
}

const git = (args, cwd) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe']
  })

/** Tous les fichiers suivis ou nouveaux (hors `.gitignore`), lus dans l'arbre de travail. */
export function fichiersDuDepot(racine = RACINE_DEPOT) {
  return git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], racine)
    .split('\0')
    .filter(estSurveille)
}

export function fautesDuDepot(racine = RACINE_DEPOT) {
  return fautes(fichiersDuDepot(racine), (chemin) => {
    const absolu = join(racine, chemin)
    return existsSync(absolu) ? readFileSync(absolu, 'utf8') : undefined
  })
}

/** Ce que CE commit emporte, lu dans l'index : l'arbre partagé porte le travail d'autres fils. */
function fautesDuCommit() {
  const emportes = git(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z']).split('\0')
  if (!emportes.some(estSurveille)) return []
  const indexes = new Set(git(['ls-files', '-z']).split('\0'))
  return fautes(emportes, (chemin) =>
    indexes.has(chemin) ? git(['show', `:${chemin}`]) : undefined
  )
}

/** Le texte du refus : il dit quoi écrire à la place, pas seulement ce qui est interdit. */
export function messageDeRefus(trouvees) {
  return [
    'REFUSÉ : suppression récursive par rmSync, qui casse sous le moteur de l’app (Electron).',
    ...trouvees.map(({ chemin, lignes }) => `  ${chemin} : ligne ${lignes.join(', ')}`),
    'Elle échoue sur les fichiers en lecture seule de git, et vide la cible d’une jonction (node_modules).',
    'À la place : supprimerArbre(chemin), ou supprimerArbreAsync (src/main/fichiers/fs-supprimer.ts).',
    ''
  ].join('\n')
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const trouvees = process.argv.includes('--commit') ? fautesDuCommit() : fautesDuDepot()
    if (trouvees.length > 0) {
      process.stderr.write(messageDeRefus(trouvees))
      process.exitCode = 1
    }
  } catch (erreur) {
    process.stderr.write(`suppressions-recursives : contrôle non fait (${erreur.message}).\n`)
    process.exitCode = 2
  }
}
