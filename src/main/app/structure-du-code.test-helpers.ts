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

/** Le nom qui reçoit `noeud`, par déclaration ou affectation : un test le suit sans l'écrire en dur. */
export function nomDonneA(noeud: ts.Node): string {
  for (let n = noeud; n.parent; n = n.parent) {
    const parent = n.parent
    if (ts.isVariableDeclaration(parent) && parent.initializer === n) return parent.name.getText()
    if (
      ts.isBinaryExpression(parent) &&
      parent.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      parent.right === n
    )
      return nomDe(parent.left)
  }
  throw new Error(`aucun nom ne reçoit : ${noeud.getText().slice(0, 80)}`)
}

/** Ce que `nom` désigne ici, valeur déclarée ou fonction, à jouer par `evaluer`. */
export function declaration(racine: ts.Node, nom: string): ts.Expression {
  const trouvees = chercher(
    racine,
    (noeud): noeud is ts.VariableDeclaration | ts.FunctionDeclaration =>
      (ts.isVariableDeclaration(noeud) || ts.isFunctionDeclaration(noeud)) &&
      noeud.name?.getText() === nom
  )
  const [seule] = trouvees
  const valeur = seule && (ts.isVariableDeclaration(seule) ? seule.initializer : seule)
  if (trouvees.length !== 1 || !valeur)
    throw new Error(`${nom} : ${trouvees.length} déclaration(s), une seule attendue`)
  return valeur as ts.Expression
}

/** Un nom sans valeur donnée : présent, appelable, vrai. */
const PRESENT: unknown = new Proxy(() => undefined, {
  get: (_cible, cle) => (cle === Symbol.toPrimitive ? () => 'présent' : PRESENT),
  apply: () => PRESENT
})

/** Calcule une expression sans effet, avec ces valeurs ; tout autre nom y est « présent », donc vrai. */
export function evaluer(expression: ts.Expression, valeurs: Record<string, unknown> = {}): unknown {
  const portee = new Proxy(valeurs, {
    has: (_cible, cle) => cle !== 'undefined',
    get: (_cible, cle) =>
      cle === Symbol.unscopables
        ? undefined
        : typeof cle === 'string' && cle in valeurs
          ? valeurs[cle]
          : PRESENT
  })
  // Les annotations de type (`x as T`) tombent : seul le calcul se joue.
  const calcul = ts
    .transpile(`(${expression.getText()})`, { target: ts.ScriptTarget.Latest })
    .replace(/;\s*$/u, '')
  return new Function('portee', `with (portee) { return (${calcul}) }`)(portee)
}

const quitte = (instruction: ts.Statement): boolean => {
  const fin = ts.isBlock(instruction) ? instruction.statements.at(-1) : instruction
  return (
    fin !== undefined &&
    (ts.isReturnStatement(fin) || ts.isContinueStatement(fin) || ts.isThrowStatement(fin))
  )
}

/**
 * `noeud` s'exécute-t-il avec ces valeurs ? Suit les `if` qui l'entourent et ceux qui sortent avant lui, jusqu'à
 * `racine`. Une condition qui ne lit aucun des noms donnés est ignorée : elle ne parle pas de ce que le test joue.
 */
export function seJoue(noeud: ts.Node, racine: ts.Node, valeurs: Record<string, unknown>): boolean {
  const lit = (condition: ts.Expression): boolean =>
    chercher(condition, ts.isIdentifier).some((nom) => nom.text in valeurs)
  const vaut = (condition: ts.Expression, attendu: boolean): boolean =>
    !lit(condition) || Boolean(evaluer(condition, valeurs)) === attendu
  for (let n = noeud; n !== racine && n.parent; n = n.parent) {
    const parent = n.parent
    if (ts.isIfStatement(parent) && n !== parent.expression)
      if (!vaut(parent.expression, n === parent.thenStatement)) return false
    if (ts.isBlock(parent))
      for (const avant of parent.statements) {
        if (avant === n) break
        if (
          ts.isIfStatement(avant) &&
          quitte(avant.thenStatement) &&
          !vaut(avant.expression, false)
        )
          return false
      }
  }
  return true
}
