/**
 * Mesure la complexité des fonctions et les cycles d’imports statiques dans src, hors tests.
 * Usage : node scripts/mesurer-architecture.mjs [--json] [--sans-cycles]
 *
 * Une décision = condition, boucle, cas, expression ternaire ou catch. Chaque fonction ne
 * reçoit que ses décisions propres. Le graphe suit les imports et réexports locaux, hors
 * types explicites. Il ne prédit ni le coût à l'exécution ni les chargements dynamiques.
 */
import { readFileSync } from 'node:fs'
import { posix, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { fichiersSources } from './fonctions-en-double.mjs'

function dependance(instruction, fichier, chemins) {
  if (!ts.isImportDeclaration(instruction) && !ts.isExportDeclaration(instruction)) return
  const clause = instruction.importClause
  if (instruction.isTypeOnly || clause?.isTypeOnly) return
  const noms = (clause?.namedBindings ?? instruction.exportClause)?.elements
  if (!clause?.name && noms?.length && noms.every((n) => n.isTypeOnly)) return
  const nom = instruction.moduleSpecifier?.text
  if (!nom || (!nom.startsWith('.') && !nom.startsWith('@renderer/'))) return
  const base = nom.startsWith('.')
    ? posix.join(posix.dirname(fichier), nom)
    : nom.replace('@renderer/', 'src/renderer/src/')
  const racine = base.replace(/\.[cm]?jsx?$/, '')
  for (const candidat of [base, racine, racine + '/index']) {
    if (chemins.has(candidat)) return candidat
    for (const extension of ['.ts', '.tsx', '.mts', '.cts']) {
      if (chemins.has(candidat + extension)) return candidat + extension
    }
  }
}

// Les deux parcours de Kosaraju isolent les groupes interdépendants, sans les appelants.
function groupesCycliques(graphe) {
  const inverse = new Map([...graphe.keys()].map((f) => [f, []]))
  for (const [origine, cibles] of graphe) {
    for (const cible of cibles) inverse.get(cible).push(origine)
  }
  const vus = new Set()
  function parcourir(liens, f, ordre) {
    if (vus.has(f)) return
    vus.add(f)
    for (const suivant of liens.get(f)) parcourir(liens, suivant, ordre)
    ordre.push(f)
  }
  const ordre = []
  for (const f of graphe.keys()) parcourir(graphe, f, ordre)
  vus.clear()
  const cycles = []
  for (const f of ordre.reverse()) {
    if (vus.has(f)) continue
    const groupe = []
    parcourir(inverse, f, groupe)
    if (groupe.length > 1 || graphe.get(f).includes(f)) cycles.push(groupe.sort())
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]))
}

function estDecision(n) {
  return (
    ts.isIfStatement(n) ||
    ts.isIterationStatement(n, false) ||
    ts.isConditionalExpression(n) ||
    ts.isCaseClause(n) ||
    ts.isCatchClause(n)
  )
}

export function mesurerArchitecture(noms, lire = (f) => readFileSync(f, 'utf8')) {
  const chemins = new Set(noms.filter((f) => !/\.d\.[cm]?ts$/.test(f)))
  if (!chemins.size) throw new Error('Aucun fichier source à analyser')
  const graphe = new Map()
  const fichiers = []
  const fonctions = []
  for (const chemin of chemins) {
    const source = ts.createSourceFile(chemin, lire(chemin), ts.ScriptTarget.Latest, true)
    const erreur = source.parseDiagnostics[0]
    if (erreur)
      throw new Error(chemin + ' — ' + ts.flattenDiagnosticMessageText(erreur.messageText, '\n'))
    const ligneDe = (pos) => source.getLineAndCharacterOfPosition(pos).line + 1
    const lignes = source.end ? ligneDe(source.end - 1) : 0
    const fichier = { chemin, lignes, decisions: 0 }
    fichiers.push(fichier)
    graphe.set(chemin, source.statements.map((i) => dependance(i, chemin, chemins)).filter(Boolean))
    function visiter(noeud, fonction) {
      if (ts.isFunctionLike(noeud) && noeud.body) {
        const ligne = ligneDe(noeud.getStart(source))
        const nom = noeud.name?.getText(source) ?? noeud.parent.name?.getText(source) ?? '(anonyme)'
        fonction = { chemin, nom, ligne, lignes: ligneDe(noeud.end) - ligne + 1, decisions: 0 }
        fonctions.push(fonction)
      }
      if (estDecision(noeud)) {
        fichier.decisions++
        if (fonction) fonction.decisions++
      }
      ts.forEachChild(noeud, (enfant) => visiter(enfant, fonction))
    }
    visiter(source)
  }
  const parDecisions = (a, b) => b.decisions - a.decisions || b.lignes - a.lignes
  return {
    cycles: groupesCycliques(graphe),
    fichiers: fichiers.sort(parDecisions),
    fonctions: fonctions.sort(parDecisions)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const bilan = mesurerArchitecture(fichiersSources('src').map((f) => f.split(sep).join('/')))
  const { cycles, fichiers, fonctions } = bilan
  if (process.argv.includes('--json')) console.log(JSON.stringify(bilan))
  else {
    console.log(
      fichiers.length,
      'fichiers,',
      fonctions.length,
      'fonctions,',
      cycles.length,
      'groupes cycliques'
    )
    for (const groupe of cycles) console.log(groupe.join(', '))
    console.table(fichiers.slice(0, 12))
    console.table(fonctions.slice(0, 12))
  }
  if (process.argv.includes('--sans-cycles') && cycles.length) process.exitCode = 1
}
