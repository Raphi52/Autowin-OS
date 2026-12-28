import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript'

/**
 * VÉRIFIER UN BRANCHEMENT PAR SA STRUCTURE, quand aucun test ne peut l'exécuter.
 *
 * Réservé au corps d'`index.ts`, qui démarre l'application dès qu'on l'importe. Partout ailleurs, un
 * test appelle la fonction et regarde son effet. La lecture par arbre syntaxique ne voit ni les
 * retours à la ligne, ni les commentaires, ni les guillemets : reformuler sans rien changer reste
 * vert, retirer l'appel rougit.
 */
export function lireLeCode(chemin: string): ts.SourceFile {
  return analyser(readFileSync(join(process.cwd(), chemin), 'utf8'), chemin)
}

export function analyser(texte: string, chemin = 'essai.ts'): ts.SourceFile {
  return ts.createSourceFile(chemin, texte, ts.ScriptTarget.Latest, true)
}

/** Tous les nœuds d'un genre sous `racine`, dans l'ordre du source. */
export function chercher<T extends ts.Node>(
  racine: ts.Node,
  garde: (noeud: ts.Node) => noeud is T
): T[] {
  const trouves: T[] = []
  const visiter = (noeud: ts.Node): void => {
    if (garde(noeud)) trouves.push(noeud)
    ts.forEachChild(noeud, visiter)
  }
  visiter(racine)
  return trouves
}

/** `os.registry?.comptesLibres` et `os.registry.comptesLibres` nomment la même fonction. */
export function nomDe(expression: ts.Expression): string {
  if (ts.isPropertyAccessExpression(expression))
    return `${nomDe(expression.expression)}.${expression.name.text}`
  if (ts.isParenthesizedExpression(expression) || ts.isNonNullExpression(expression))
    return nomDe(expression.expression)
  return ts.isIdentifier(expression) ? expression.text : `<${ts.SyntaxKind[expression.kind]}>`
}

/** Les appels (et les `new`) de `nom`, dans l'ordre du source. */
export function appels(racine: ts.Node, nom: string): Array<ts.CallExpression | ts.NewExpression> {
  return chercher(
    racine,
    (noeud): noeud is ts.CallExpression | ts.NewExpression =>
      (ts.isCallExpression(noeud) || ts.isNewExpression(noeud)) && nomDe(noeud.expression) === nom
  )
}

/** L'appel unique de `nom` ; zéro ou plusieurs est une erreur, jamais un choix silencieux. */
export function appelUnique(racine: ts.Node, nom: string): ts.CallExpression | ts.NewExpression {
  const trouves = appels(racine, nom)
  if (trouves.length !== 1) throw new Error(`${nom} : ${trouves.length} appel(s), un seul attendu`)
  return trouves[0]!
}

/** La valeur donnée à l'option `nom` dans un argument objet de l'appel, raccourci compris. */
export function option(
  appel: ts.CallExpression | ts.NewExpression,
  nom: string
): ts.Node | undefined {
  for (const argument of appel.arguments ?? []) {
    if (!ts.isObjectLiteralExpression(argument)) continue
    for (const propriete of argument.properties) {
      if (!propriete.name || !('text' in propriete.name) || propriete.name.text !== nom) continue
      return ts.isPropertyAssignment(propriete) ? propriete.initializer : propriete
    }
  }
  return undefined
}

/** Les affectations `nom = …` (la déclaration n'en est pas une), dans l'ordre du source. */
export function affectations(racine: ts.Node, nom: string): ts.BinaryExpression[] {
  return chercher(
    racine,
    (noeud): noeud is ts.BinaryExpression =>
      ts.isBinaryExpression(noeud) &&
      noeud.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      nomDe(noeud.left) === nom
  )
}

/** La fonction posée sur l'évènement `evenement` par `emetteur.on('evenement', …)`. */
export function ecouteur(racine: ts.Node, emetteur: string, evenement: string): ts.Node {
  const poses = appels(racine, `${emetteur}.on`).filter((appel) => {
    const premier = appel.arguments?.[0]
    return premier && ts.isStringLiteralLike(premier) && premier.text === evenement
  })
  const fonction = poses[0]?.arguments?.[1]
  if (poses.length !== 1 || !fonction)
    throw new Error(`${emetteur}.on('${evenement}') : ${poses.length} pose(s), une seule attendue`)
  return fonction
}

/** Le `catch` qui rattrape une erreur levée par `noeud`, sans sortir de sa fonction. */
export function filetAutourDe(noeud: ts.Node): ts.CatchClause | undefined {
  for (let n = noeud; n.parent; n = n.parent) {
    if (ts.isFunctionLike(n)) return undefined
    if (ts.isTryStatement(n.parent) && n.parent.tryBlock === n) return n.parent.catchClause
  }
  return undefined
}

/** Le nœud s'exécute au chargement du module, hors de toute fonction. */
export function auChargement(noeud: ts.Node): boolean {
  for (let n = noeud.parent; n; n = n.parent) if (ts.isFunctionLike(n)) return false
  return true
}
