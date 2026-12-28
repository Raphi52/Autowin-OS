import { readdirSync, readFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import ts from 'typescript'
import { expect, it } from 'vitest'

/**
 * UN SEUL ENDROIT DÉCIDE QU'UN SILENCE EST TROP LONG : `reglages-attentes.ts`.
 *
 * Cinq détecteurs à 5, 10, 20 et 45 min se contredisaient, chacun dans son fichier : l'un coupait un
 * travail que l'autre laissait finir. Ce contrôle lit la syntaxe de `src/main` et refuse un délai en
 * chiffres donné à un silence, une comparaison de silence à un chiffre, ou un détecteur armé d'un délai
 * qui ne vient pas des réglages.
 */
const RACINE = join(__dirname, '..')
const SILENCE = /silence|inactiv|inactif|muet|sans_?signe|fige|(?<![a-z])idle|Idle(?!r)|IDLE/iu
/** En dessous d'une seconde, c'est un rythme de sondage, pas un silence d'agent. */
const PLUS_COURT_MS = 1_000
/** Et le rang de leur délai parmi leurs arguments. */
const DETECTEURS: Record<string, number> = {
  createStreamWatchdog: 0,
  withIdleDeadline: 1,
  waitUntilRunCanResume: 2
}

/** Ces silences-là ne sont pas l'attente d'un agent. */
const AUTRE_CHOSE: Record<string, string> = {
  'gel/gel-battement-fenetre.ts:SILENCE_AVANT_GEL_MS': 'fenêtre de l’app gelée',
  'gel/gel-battement-fenetre.ts:SILENCE_AVANT_ESCALADE_MS': 'fenêtre de l’app gelée',
  'gel/profil-pendant-gel.ts:silenceAvantProfilMs': 'fenêtre de l’app gelée',
  'bureau/hdesk-tv.ts:INACTIVITE_MS': 'image du bureau caché que plus personne ne regarde',
  'task-manager/chat-dispatch.ts:WATCHDOG_INTERACTIVE_IDLE_TIMEOUT_MS':
    'attend que l’utilisateur ait fini son tour, sans rien arrêter'
}

/** La valeur d'un calcul fait seulement de chiffres : `5 * 60_000`. */
function chiffre(noeud: ts.Node): number | undefined {
  if (ts.isNumericLiteral(noeud)) return Number(noeud.text)
  if (ts.isParenthesizedExpression(noeud)) return chiffre(noeud.expression)
  if (!ts.isBinaryExpression(noeud)) return undefined
  const [a, b] = [chiffre(noeud.left), chiffre(noeud.right)]
  if (a === undefined || b === undefined) return undefined
  if (noeud.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return a * b
  if (noeud.operatorToken.kind === ts.SyntaxKind.PlusToken) return a + b
  return undefined
}

function portesUnDelai(noeud: ts.Node, locales: Map<string, ts.Expression>, deja = 0): boolean {
  if (ts.isFunctionLike(noeud)) return false
  const valeur = chiffre(noeud)
  if (valeur !== undefined) return valeur >= PLUS_COURT_MS
  if (ts.isIdentifier(noeud)) {
    const locale = deja < 5 ? locales.get(noeud.text) : undefined
    return locale !== undefined && portesUnDelai(locale, locales, deja + 1)
  }
  return ts.forEachChild(noeud, (enfant) => portesUnDelai(enfant, locales, deja)) ?? false
}

export function seuilsEcrits(source: string): string[] {
  const arbre = ts.createSourceFile('x.ts', source, ts.ScriptTarget.Latest, true)
  const locales = new Map<string, ts.Expression>()
  const recenser = (noeud: ts.Node): void => {
    if (ts.isVariableDeclaration(noeud) && ts.isIdentifier(noeud.name) && noeud.initializer)
      locales.set(noeud.name.text, noeud.initializer)
    ts.forEachChild(noeud, recenser)
  }
  recenser(arbre)

  const trouves = new Set<string>()
  const lire = (noeud: ts.Node): void => {
    // Constante, valeur par défaut, champ d'un objet : « silenceX = 5 * 60_000 ».
    if (
      (ts.isVariableDeclaration(noeud) ||
        ts.isParameter(noeud) ||
        ts.isBindingElement(noeud) ||
        ts.isPropertyAssignment(noeud) ||
        ts.isPropertyDeclaration(noeud)) &&
      noeud.initializer &&
      SILENCE.test(noeud.name.getText()) &&
      !ts.isFunctionLike(noeud.initializer) &&
      !ts.isObjectLiteralExpression(noeud.initializer) &&
      portesUnDelai(noeud.initializer, new Map())
    )
      trouves.add(noeud.name.getText())
    // « maintenant - dernierSilence > 300_000 »
    if (
      ts.isBinaryExpression(noeud) &&
      /^(?:<|>|<=|>=)$/u.test(noeud.operatorToken.getText()) &&
      [
        [noeud.left, noeud.right],
        [noeud.right, noeud.left]
      ].some(([a, b]) => SILENCE.test(a!.getText()) && (chiffre(b!) ?? 0) >= PLUS_COURT_MS)
    )
      trouves.add(noeud.getText())
    // Une fonction nommée d'après un silence, qui rend un chiffre.
    if (
      ts.isFunctionDeclaration(noeud) &&
      SILENCE.test(noeud.name?.text ?? '') &&
      noeud.body &&
      /return[^\n]*\d_?000/u.test(noeud.body.getText())
    )
      trouves.add(noeud.name!.text)
    // Le détecteur armé d'un délai local, quel que soit le nom de ce délai.
    const rang = ts.isCallExpression(noeud) ? DETECTEURS[noeud.expression.getText()] : undefined
    if (rang !== undefined) {
      const appel = noeud as ts.CallExpression
      const argument = appel.arguments[rang]
      const delai = !argument
        ? []
        : !ts.isObjectLiteralExpression(argument)
          ? [argument]
          : argument.properties.flatMap((p) =>
              p.name?.getText() !== 'inactivityMs'
                ? []
                : [ts.isPropertyAssignment(p) ? p.initializer : p.name]
            )
      if (delai.some((d) => portesUnDelai(d, locales))) trouves.add(appel.expression.getText())
    }
    ts.forEachChild(noeud, lire)
  }
  lire(arbre)
  return [...trouves]
}

it.each([
  ['constante', 'export const SILENCE_MAX_MS = 5 * 60_000', 'SILENCE_MAX_MS'],
  [
    'constante locale',
    'function f() { const PLAFOND_INACTIVITE_MS = 20 * 60 * 1000 }',
    'PLAFOND_INACTIVITE_MS'
  ],
  ['variable d’environnement', "const MUET_MS = envMs('X', 300_000)", 'MUET_MS'],
  ['valeur par défaut', 'function f(silenceMs = 600_000) {}', 'silenceMs'],
  ['comparaison', 'if (silenceMs > 300_000) couper()', 'silenceMs > 300_000'],
  ['fonction', 'function silenceMaxMs() {\n return 30 * 60_000\n}', 'silenceMaxMs'],
  [
    'nom anodin donné à un détecteur',
    'const LIMITE = 45 * 60_000\nwithIdleDeadline(p, LIMITE, "x")',
    'withIdleDeadline'
  ],
  [
    'flux',
    'const D = 9 * 60_000\ncreateStreamWatchdog({ inactivityMs: D, onTrip })',
    'createStreamWatchdog'
  ]
])('refuse un seuil de silence écrit ailleurs : %s', (_cas, source, nom) => {
  expect(seuilsEcrits(source)).toContain(nom)
})

it.each([
  ['le réglage commun', 'const SILENCE_MAX_MS = REGLAGES_ATTENTES.filetDuTourMs'],
  ['un détecteur au réglage commun', 'withIdleDeadline(p, REGLAGES_ATTENTES.filetDeLAppelMs, "x")'],
  ['une mesure', 'const silenceMs = Date.now() - dernierSigneA'],
  ['un délai qui n’est pas un silence', 'const CACHE_MS = 5 * 60_000'],
  ['un rythme de sondage', 'const silenceMs = 250']
])('accepte %s', (_cas, source) => {
  expect(seuilsEcrits(source)).toEqual([])
})

it('aucun seuil de silence hors de src/main/attentes', () => {
  const trouves = readdirSync(RACINE, { recursive: true, encoding: 'utf8' })
    .map((chemin) => chemin.split(sep).join('/'))
    .filter(
      (chemin) =>
        chemin.endsWith('.ts') &&
        !/\.(?:test|test-helpers)\.ts$/u.test(chemin) &&
        !chemin.startsWith('attentes/')
    )
    .flatMap((chemin) => {
      const source = readFileSync(join(RACINE, chemin), 'utf8')
      return SILENCE.test(source) || /createStreamWatchdog|withIdleDeadline/u.test(source)
        ? seuilsEcrits(source).map((nom) => `${chemin}:${nom}`)
        : []
    })
  // Égalité, pas inclusion : une exception devenue inutile se retire aussi.
  expect(trouves.sort()).toEqual(Object.keys(AUTRE_CHOSE).sort())
}, 60_000)
