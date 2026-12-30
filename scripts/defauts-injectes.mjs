/**
 * MESURER CE QUE LES TESTS ATTRAPENT — introduit des défauts un par un dans une copie séparée et joue les tests concernés.
 *
 * Un test vert ne dit pas ce qu'il surveille. Ici, on casse le code exprès : si aucun test ne rougit, le
 * même défaut écrit par erreur partirait chez l'utilisateur.
 *
 * Usage : node scripts/defauts-injectes.mjs --graine <mot> [--nombre 70] [--tirage-seul]
 *             [--part 1/2]            une part du tirage, pour le partager entre deux copies
 *             [--ids a1b2c3d4,…]      seulement ces défauts du tirage (rejoués même s'ils sont déjà notés)
 *             [--zones "<nom>,<nom>"] ne tire que dans ces ZONES, par la même règle ; vaut pour une graine neuve
 *             [--sauf <graine>]       écarte les emplacements d'un tirage précédent (option répétable)
 *             [--max-tests 12]        fichiers de test joués au plus par défaut
 *             [--sans-effet <json>]   { "<id>": "<raison>" } : défauts jugés sans effet observable
 *             [--tableau]             n'injecte rien : le tableau de ce qui est déjà noté
 * Résultats : `.autowin-tmp/defauts-injectes/<graine>.tirage.json` et `<graine>.jsonl` ; relancé, il reprend.
 * Sortie 0 = tout est joué et rien n'est manqué ; 1 = un manqué, un incertain ou un non joué ; 2 = mauvais appel ou refus.
 *
 * LA RÈGLE DE TIRAGE, écrite avant de regarder un seul résultat :
 *  1. tous les emplacements des ZONES où l'un des cinq défauts s'écrit sont relevés par l'arbre syntaxique ;
 *  2. chacun reçoit un rang : l'empreinte de « graine + identité de l'emplacement » ;
 *  3. chaque zone reçoit la même part, prise tour à tour dans les cinq défauts, au plus petit rang ;
 *  4. deux emplacements au plus par fichier, pour qu'un gros fichier ne remplisse pas sa zone.
 * Même graine et mêmes sources : même tirage.
 *
 * UN ROUGE NE COMPTE QUE S'IL VIENT DU DÉFAUT : le même test doit tomber deux fois avec le défaut, et passer sur le
 * code d'origine. Un seul rejeu ne suffit pas : un test instable passait pour une détection.
 *
 * LE FICHIER EST TOUJOURS RENDU : son contenu est mis de côté sur disque avant l'injection, remis à la fin, sur
 * erreur, sur interruption, et au lancement suivant si le processus a été tué net. Dans le dossier partagé, le
 * script refuse : l'app y tourne et d'autres fils y lisent le code.
 */
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, posix, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'
import { lireRapport } from './test-sous-charge.mjs'

const RACINE = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const DELAI_D_UN_LANCEMENT_MS = 15 * 60_000
/** Jusqu'à trois fichiers, un lancement ne fait pas la queue (`tests/place-de-tests.ts`). */
const PAR_LANCEMENT = 3
const PAR_FICHIER = 2

export const DEFAUTS = [
  'condition inversée',
  'borne décalée',
  'appel retiré',
  'erreur avalée',
  'valeur par défaut fausse'
]

/** Les zones où un défaut coûte cher à l'utilisateur. Un fichier va à la première qui le nomme. */
export const ZONES = [
  {
    nom: 'publication et fusion',
    motif:
      /^src\/main\/(git\/(?!reprises-)|copies\/|store\/worktree-manager|commands\/(verification-avant-)?publication|chat\/chat-turn-publication)/
  },
  {
    nom: 'conversations sur disque',
    motif: /^src\/main\/(store\/conversations|conversations\/)/
  },
  {
    nom: 'coûts et quotas',
    motif: /^src\/(main|shared)\/(.*\/)?([^/]*-)?(quotas?|couts?|cost|budget)(-[^/]*)?\.ts$/
  },
  {
    nom: 'reprise des tours',
    motif:
      /^src\/main\/(.*\/)?[^/]*(repris|resume|relais|reattach|recovery)[^/]*\.ts$|^src\/main\/runs\/(turn-journal|journal-replay|orchestration-state)|^src\/shared\/(reprise-surcharge|resume-staleness)/
  },
  {
    nom: 'plans de lots',
    motif: /^src\/(shared|main\/(chat|orchestration))\/([^/]*-)?(plans?-de-)?(lots?)(-[^/]*)?\.ts$/
  },
  {
    nom: 'gardes destructrices',
    motif: /^src\/(shared\/garde-|main\/gardes\/)/
  },
  {
    nom: 'chat côté interface',
    motif: /^src\/renderer\/src\/components\/(chat-|Chat|conversation-|composer-)/
  }
]

const EST_TEST = /\.test\.[cm]?[jt]sx?$/
/** Ce qui n'est pas du code livré : bancs, aides de test, déclarations de types. */
const HORS_PRODUIT =
  /\.(test|harness|test-helpers|d)\.|(^|\/)(__fixtures__|fixtures)\/|(^|\/)(fixture-|banc-)/

export const zoneDe = (fichier) =>
  /\.tsx?$/.test(fichier) && !HORS_PRODUIT.test(fichier)
    ? ZONES.find((z) => z.motif.test(fichier))?.nom
    : undefined

const empreinte = (texte) => createHash('sha256').update(texte).digest('hex')

/** Écrire une trace n'a pas d'effet pour l'utilisateur : retirer l'appel ne prouverait rien. */
const TRACE = /^(console\b|[\w.?]*\b(log|logger|debug|tracer?)\()/i

function valeurFausse(noeud) {
  if (ts.isNumericLiteral(noeud)) return Number(noeud.text) === 0 ? '1' : '0'
  if (ts.isStringLiteral(noeud) || ts.isNoSubstitutionTemplateLiteral(noeud))
    return noeud.text === '' ? "'valeur fausse'" : "''"
  if (noeud.kind === ts.SyntaxKind.TrueKeyword) return 'false'
  if (noeud.kind === ts.SyntaxKind.FalseKeyword) return 'true'
  return undefined
}

const BORNES = new Map([
  [ts.SyntaxKind.LessThanToken, '<='],
  [ts.SyntaxKind.LessThanEqualsToken, '<'],
  [ts.SyntaxKind.GreaterThanToken, '>='],
  [ts.SyntaxKind.GreaterThanEqualsToken, '>']
])

function nomDuConteneur(noeud) {
  for (let n = noeud.parent; n; n = n.parent) {
    if (!ts.isFunctionLike(n)) continue
    const nom =
      n.name ??
      (ts.isVariableDeclaration(n.parent) || ts.isPropertyAssignment(n.parent)
        ? n.parent.name
        : undefined)
    if (nom) return nom.getText()
  }
  return ''
}

const dansUneFonction = (noeud) => {
  for (let n = noeud.parent; n; n = n.parent) if (ts.isFunctionLike(n)) return true
  return false
}

/** Tous les endroits d'un fichier où l'un des cinq défauts peut s'écrire. */
export function emplacements(fichier, texte) {
  const source = ts.createSourceFile(
    fichier,
    texte,
    ts.ScriptTarget.Latest,
    true,
    fichier.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  const trouves = []
  const dejaVus = new Map()
  const ajouter = (defaut, noeud, remplacement) => {
    const debut = noeud.getStart(source)
    const fin = noeud.getEnd()
    const avant = texte.slice(debut, fin)
    const conteneur = nomDuConteneur(noeud)
    // Le parent distingue deux « < » du même fichier ; le numéro d'ordre, deux lignes identiques.
    const autour = noeud.parent.getText(source).slice(0, 200)
    const cle = [fichier, defaut, conteneur, avant, autour].join('\u0000')
    const ordre = (dejaVus.get(cle) ?? 0) + 1
    dejaVus.set(cle, ordre)
    trouves.push({
      id: empreinte(`${cle}\u0000${ordre}`).slice(0, 8),
      zone: zoneDe(fichier),
      fichier,
      ligne: source.getLineAndCharacterOfPosition(debut).line + 1,
      defaut,
      conteneur,
      debut,
      fin,
      avant,
      apres: remplacement(avant),
      contexte: autour.replace(/\s+/g, ' ')
    })
  }
  const visiter = (n) => {
    if (ts.isIfStatement(n)) ajouter(DEFAUTS[0], n.expression, (a) => `!(${a})`)
    if (ts.isBinaryExpression(n)) {
      const borne = BORNES.get(n.operatorToken.kind)
      if (borne) ajouter(DEFAUTS[1], n.operatorToken, () => borne)
      if (n.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) {
        const fausse = valeurFausse(n.right)
        if (fausse) ajouter(DEFAUTS[4], n.right, () => fausse)
      }
    }
    if (ts.isExpressionStatement(n)) {
      let appel = n.expression
      while (ts.isAwaitExpression(appel) || ts.isVoidExpression(appel)) appel = appel.expression
      if (
        ts.isCallExpression(appel) &&
        appel.expression.kind !== ts.SyntaxKind.SuperKeyword &&
        !TRACE.test(appel.getText(source))
      )
        ajouter(DEFAUTS[2], n.expression, () => 'void 0')
    }
    if (ts.isThrowStatement(n) && dansUneFonction(n))
      ajouter(DEFAUTS[3], n, () => 'return undefined;')
    if (ts.isCatchClause(n) && n.block.statements.length) ajouter(DEFAUTS[3], n.block, () => '{}')
    if ((ts.isParameter(n) || ts.isBindingElement(n)) && n.initializer) {
      const fausse = valeurFausse(n.initializer)
      if (fausse) ajouter(DEFAUTS[4], n.initializer, () => fausse)
    }
    ts.forEachChild(n, visiter)
  }
  visiter(source)
  return trouves
}

export const injecter = (texte, e) => texte.slice(0, e.debut) + e.apres + texte.slice(e.fin)

/** La règle de tirage de l'en-tête. `sauf` : identifiants déjà tirés ailleurs. */
export function tirer(tous, graine, nombre, sauf = new Set()) {
  const pris = []
  const parFichier = new Map()
  const files = new Map()
  for (const e of tous) {
    if (!e.zone || sauf.has(e.id)) continue
    const cle = `${e.zone}|${e.defaut}`
    if (!files.has(cle)) files.set(cle, [])
    files.get(cle).push({ e, rang: empreinte(`${graine}|${e.id}`) })
  }
  for (const file of files.values()) file.sort((a, b) => (a.rang < b.rang ? -1 : 1))
  const suivant = (zone, defaut) => {
    const file = files.get(`${zone}|${defaut}`) ?? []
    while (file.length) {
      const { e } = file.shift()
      const deja = parFichier.get(e.fichier) ?? 0
      if (deja >= PAR_FICHIER) continue
      parFichier.set(e.fichier, deja + 1)
      return e
    }
  }
  const epuisees = new Set()
  for (let tour = 0; pris.length < nombre && epuisees.size < ZONES.length; tour++) {
    for (const [z, { nom }] of ZONES.entries()) {
      if (pris.length >= nombre) break
      if (epuisees.has(nom)) continue
      let e
      // Chaque zone commence par un défaut différent : un petit tirage les couvre tous quand même.
      for (let k = 0; k < DEFAUTS.length && !e; k++)
        e = suivant(nom, DEFAUTS[(tour + z + k) % DEFAUTS.length])
      if (e) pris.push(e)
      else epuisees.add(nom)
    }
  }
  return pris
}

const IMPORTS =
  /(?:\bfrom\s*|\bimport\s*\(?\s*|\bimportActual(?:<[^\n]*?>)?\(\s*)['"]([^'"\n]+)['"]/g

/** Qui importe quoi, dans tout le dépôt : Map fichier → fichiers qui l'importent. */
export function importateurs(fichiers, lire) {
  const connus = new Set(fichiers)
  const inverse = new Map()
  for (const f of fichiers) {
    for (const [, cible] of lire(f).matchAll(IMPORTS)) {
      let base
      if (cible.startsWith('.')) base = posix.join(posix.dirname(f), cible)
      else if (cible.startsWith('@renderer/')) base = `src/renderer/src/${cible.slice(10)}`
      else continue
      base = base.replace(/\?.*$/, '')
      const vers = [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.mjs`,
        base.replace(/\.js$/, '.ts'),
        `${base}/index.ts`
      ].find((c) => connus.has(c))
      if (!vers) continue
      if (!inverse.has(vers)) inverse.set(vers, new Set())
      inverse.get(vers).add(f)
    }
  }
  return inverse
}

/** Lignes lues de part et d'autre du défaut pour savoir de quoi il parle. */
const AUTOUR = 25

/** Noms, libellés et identifiants d'écran des lignes qui entourent le défaut, tels qu'écrits. */
const motsAutour = (texte, ligne) =>
  new Set(
    texte
      .split('\n')
      .slice(Math.max(0, ligne - 1 - AUTOUR), ligne + AUTOUR)
      .join('\n')
      .match(/[\p{L}_$][\p{L}\d_$-]{5,}/gu) ?? []
  )

/** Les mots ramenés à leur racine : `exigerMotifs` et « refuse sans motif » ont « motif » en commun. */
const racines = (texte) =>
  (texte.replace(/(\p{Ll}|\d)(\p{Lu})/gu, '$1 $2').match(/\p{L}{4,}/gu) ?? [])
    .map((mot) =>
      mot
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .toLowerCase()
        .replace(/(ees|es|ee|er|s|e)$/, '')
    )
    .filter((mot) => mot.length > 3)

const TITRES = /\b(?:it|test|describe)(?:\.\w+(?:\([^\n]*?\))?)?\(\s*(['"`])((?:(?!\1).)+)\1/g
const titresLus = new Map()
/** Ce qu'un test dit surveiller : son nom de fichier et chacun de ses titres, en racines. */
function titresDe(fichier, texte) {
  const cle = `${fichier}\u0000${texte}`
  if (!titresLus.has(cle)) {
    const titres = [posix.basename(fichier), ...[...texte.matchAll(TITRES)].map((t) => t[2])]
    titresLus.set(
      cle,
      titres.map((t) => new Set(racines(t)))
    )
  }
  return titresLus.get(cle)
}

/** Les racines autour du défaut, d'autant plus lourdes qu'elles en sont proches ; le nom de la fonction prime. */
function racinesAutour(texte, e) {
  const poids = new Map()
  for (const [i, contenu] of texte.split('\n').entries()) {
    const ecart = Math.abs(i + 1 - e.ligne)
    if (ecart > AUTOUR) continue
    for (const mot of racines(contenu))
      poids.set(mot, Math.max(poids.get(mot) ?? 0, 1 / (1 + ecart / 8)))
  }
  for (const mot of racines(e.conteneur)) poids.set(mot, 1.5)
  return poids
}

/**
 * Les tests concernés. Trois classements sont pris tour à tour, car chacun seul en oublie :
 *  - la proximité : les tests du fichier, puis ceux qui l'importent, puis à travers un, deux ou trois modules ; à
 *    égalité, celui dont UN titre décrit le mieux les lignes touchées ;
 *  - la mention rare : celui qui cite un nom de ces lignes que presque aucun autre test ne cite ;
 *  - la ressemblance : celui qui partage avec elles le plus de mots peu courants.
 * Un test qui cite une seule fois le bon canal est noyé dans la ressemblance par les gros fichiers qui partagent
 * tout le reste ; un test qui passe par une autre porte (`search` pour un tri interne) ne se trahit que par son titre.
 */
export function testsConcernes(e, inverse, lire) {
  const racineDuNom = e.fichier.replace(/\.tsx?$/, '')
  const distance = new Map()
  let front = [e.fichier]
  const vus = new Set(front)
  for (let d = 1; d <= 4 && front.length; d++) {
    const prochain = []
    for (const f of front)
      for (const qui of inverse.get(f) ?? []) {
        if (vus.has(qui)) continue
        vus.add(qui)
        if (EST_TEST.test(qui)) distance.set(qui, d)
        else prochain.push(qui)
      }
    front = prochain
  }
  const candidats = [...distance.keys()].filter((t) => !/\.live\.test\./.test(t)).sort()
  const zero = () => new Map(candidats.map((t) => [t, 0]))

  const ressemblance = zero()
  const rarete = zero()
  for (const mot of motsAutour(lire(e.fichier), e.ligne)) {
    const porteurs = candidats.filter((t) => lire(t).includes(mot))
    const poids = Math.log(candidats.length / porteurs.length)
    for (const t of porteurs) {
      ressemblance.set(t, ressemblance.get(t) + poids)
      rarete.set(t, Math.max(rarete.get(t), poids))
    }
  }

  const titre = zero()
  const titres = new Map(candidats.map((t) => [t, titresDe(t, lire(t))]))
  const poidsDesRacines = racinesAutour(lire(e.fichier), e)
  for (const [mot, poids] of poidsDesRacines) {
    const porteurs = candidats.filter((t) => titres.get(t).some((mots) => mots.has(mot))).length
    poidsDesRacines.set(mot, poids * Math.log(1 + candidats.length / (porteurs + 0.5)))
  }
  for (const t of candidats)
    for (const mots of titres.get(t)) {
      let total = 0
      for (const mot of mots) total += poidsDesRacines.get(mot) ?? 0
      titre.set(t, Math.max(titre.get(t), total))
    }

  const rang = new Map(
    candidats.map((t) => {
      const nomme = e.conteneur.length > 3 && lire(t).includes(e.conteneur) ? 0 : 0.5
      return [t, (t.startsWith(racineDuNom + '.') ? 0 : distance.get(t)) + nomme]
    })
  )
  const plus = (score) => (a, b) => score.get(b) - score.get(a)
  const proches = [...candidats].sort(
    (a, b) => rang.get(a) - rang.get(b) || plus(titre)(a, b) || plus(ressemblance)(a, b)
  )
  const rares = [...candidats].sort((a, b) => plus(rarete)(a, b) || plus(ressemblance)(a, b))
  const ressemblants = [...candidats].sort(
    (a, b) => plus(ressemblance)(a, b) || rang.get(a) - rang.get(b)
  )
  return [...new Set(proches.flatMap((t, i) => [t, rares[i], ressemblants[i]]))]
}

/** Une copie liée porte un FICHIER `.git` ; le dépôt partagé, un dossier. */
export function refusDuDossier(racine) {
  let info
  try {
    info = statSync(join(racine, '.git'))
  } catch {
    return `${racine} n'est pas une copie de travail git`
  }
  if (info.isDirectory())
    return `${racine} est le dossier partagé : lance ce script depuis une copie séparée (git worktree)`
  return undefined
}

function vivant(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (erreur) {
    return erreur.code === 'EPERM'
  }
}

/** Tient le fichier cassé, et le contenu à lui rendre. */
export function atelier(racine) {
  const dossier = join(racine, '.autowin-tmp', 'defauts-injectes')
  const fiche = join(dossier, 'en-cours.json')
  mkdirSync(dossier, { recursive: true })
  const rendre = () => {
    if (!existsSync(fiche)) return undefined
    const { fichier, contenu } = JSON.parse(readFileSync(fiche, 'utf8'))
    writeFileSync(join(racine, fichier), Buffer.from(contenu, 'base64'))
    rmSync(fiche)
    return fichier
  }
  return {
    dossier,
    rendre,
    /** Après un arrêt brutal ; refuse si le lancement qui tient la fiche vit encore. */
    reprendre() {
      if (!existsSync(fiche)) return undefined
      const { pid } = JSON.parse(readFileSync(fiche, 'utf8'))
      if (pid !== process.pid && vivant(pid))
        throw new Error(`un autre lancement (processus ${pid}) travaille déjà dans cette copie`)
      return rendre()
    },
    casser(e) {
      const chemin = join(racine, e.fichier)
      const octets = readFileSync(chemin)
      const texte = octets.toString('utf8')
      if (texte.slice(e.debut, e.fin) !== e.avant)
        throw new Error(`${e.fichier}:${e.ligne} a changé depuis le relevé`)
      const contenu = octets.toString('base64')
      writeFileSync(fiche, JSON.stringify({ fichier: e.fichier, pid: process.pid, contenu }))
      writeFileSync(chemin, injecter(texte, e))
    }
  }
}

/** → `{ verts, rouges: [{ fichier, test, motif }], blocage, echec }` */
export function lancerVitest(racine, fichiers) {
  const dossier = mkdtempSync(join(tmpdir(), 'defauts-injectes-'))
  const sortie = join(dossier, 'rapport.json')
  const args = [join(racine, 'node_modules', 'vitest', 'vitest.mjs'), 'run', ...fichiers]
  args.push('--bail=1', '--reporter=json', `--outputFile=${sortie}`)
  return new Promise((ok) => {
    const enfant = spawn(process.execPath, args, {
      cwd: racine,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe']
    })
    let blocage = false
    let erreurs = ''
    const minuteur = setTimeout(() => {
      blocage = true
      enfant.kill()
    }, DELAI_D_UN_LANCEMENT_MS)
    enfant.stderr.on('data', (octets) => (erreurs += octets))
    enfant.on('close', () => {
      clearTimeout(minuteur)
      try {
        const rapport = JSON.parse(readFileSync(sortie, 'utf8'))
        const parFichier = (rapport.testResults ?? []).map((r) => ({
          fichier: fichiers.find((f) => r.name.replaceAll('\\', '/').endsWith(f)) ?? r.name,
          ...lireRapport({ testResults: [r] })
        }))
        ok({
          blocage,
          verts: parFichier.reduce((n, r) => n + r.verts, 0),
          rouges: parFichier.flatMap((r) => r.rouges.map((x) => ({ fichier: r.fichier, ...x })))
        })
      } catch {
        ok({ blocage, verts: 0, rouges: [], echec: erreurs.trim().slice(0, 300) || 'sans rapport' })
      } finally {
        rmSync(dossier, { recursive: true, force: true })
      }
    })
  })
}

const cleDuRouge = (r) => `${r.fichier}|${r.test}`
const estVert = (r) => r.verts > 0 && !r.echec && !r.blocage && !r.rouges.length

/**
 * Un défaut : casse, joue les tests par petits paquets, s'arrête au premier rouge confirmé, rend le fichier.
 * `attrapé` | `manqué` | `incertain` (un paquet n'a rien prouvé, ni vert ni rouge dû au défaut).
 * `instables` : les tests tombés une fois puis repassés au vert, défaut toujours en place.
 */
export async function jouerUnDefaut(e, tests, { banc, lancer }) {
  const joues = []
  const instables = []
  let doute
  const avecLeDefaut = async (paquet) => {
    banc.casser(e)
    try {
      return await lancer(paquet)
    } finally {
      banc.rendre()
    }
  }
  /** Rejoue jusqu'à un paquet vert, ou jusqu'à revoir le même rouge ; `undefined` après trois essais. */
  const verdictStable = async (paquet) => {
    const vus = new Map()
    let blocages = 0
    let dernier
    for (let essai = 1; essai <= 3; essai++) {
      dernier = await avecLeDefaut(paquet)
      if (estVert(dernier)) {
        instables.push(...vus.keys())
        return { vert: true }
      }
      if (dernier.blocage && ++blocages === 2) return { blocage: true, suspects: paquet }
      for (const r of dernier.rouges) {
        if (vus.has(cleDuRouge(r))) return { rouge: r, suspects: [r.fichier] }
        vus.set(cleDuRouge(r), r)
      }
    }
    doute = dernier.echec ?? `rouges jamais les mêmes ou aucun test joué : ${paquet.join(', ')}`
    return undefined
  }
  for (let i = 0; i < tests.length; i += PAR_LANCEMENT) {
    const paquet = tests.slice(i, i + PAR_LANCEMENT)
    joues.push(...paquet)
    const verdict = await verdictStable(paquet)
    if (!verdict || verdict.vert) continue
    const sain = await lancer(verdict.suspects)
    if (!estVert(sain)) {
      doute = `pas vert sur le code d'origine : ${verdict.suspects.join(', ')}`
      continue
    }
    const trouve = verdict.rouge
      ? { par: `${verdict.rouge.fichier} — ${verdict.rouge.test}`, motif: verdict.rouge.motif }
      : { par: paquet.join(', '), motif: 'les tests ne finissent plus' }
    return { resultat: 'attrapé', ...trouve, joues, instables }
  }
  return doute
    ? { resultat: 'incertain', motif: doute, joues, instables }
    : { resultat: 'manqué', joues, instables }
}

const NOMBRES = { '--nombre': 'nombre', '--max-tests': 'maxTests' }

export function lireArguments(argv) {
  const lu = { nombre: 70, part: [1, 1], sauf: [], maxTests: 12 }
  for (let i = 0; i < argv.length; i++) {
    const option = argv[i]
    if (option === '--tirage-seul') lu.tirageSeul = true
    else if (option === '--tableau') lu.tableau = true
    else {
      const valeur = argv[++i]
      if (!valeur || valeur.startsWith('--')) return { erreur: `${option} attend une valeur` }
      if (option === '--graine') lu.graine = valeur
      else if (option === '--sauf') lu.sauf.push(valeur)
      else if (option === '--zones') {
        lu.zones = valeur.split(',').map((z) => z.trim())
        const inconnues = lu.zones.filter((z) => !ZONES.some(({ nom }) => nom === z))
        if (inconnues.length)
          return {
            erreur: `zone inconnue : ${inconnues.join(', ')}. Zones : ${ZONES.map((z) => z.nom).join(', ')}`
          }
      } else if (option === '--ids') lu.ids = valeur.split(',')
      else if (option === '--sans-effet') lu.sansEffet = valeur
      else if (NOMBRES[option]) {
        if (!/^[1-9]\d*$/.test(valeur)) return { erreur: `${option} attend un entier positif` }
        lu[NOMBRES[option]] = Number(valeur)
      } else if (option === '--part') {
        const [rang, sur] = valeur.split('/').map(Number)
        if (!(rang >= 1 && rang <= sur)) return { erreur: '--part attend 1/2, 2/2…' }
        lu.part = [rang, sur]
      } else return { erreur: `option inconnue : ${option}` }
    }
  }
  return /^[\w-]+$/.test(lu.graine ?? '') ? lu : { erreur: '--graine attend un mot' }
}

/** Le tableau et le taux. Un défaut sans effet observable sort du calcul, jamais du compte. */
export function bilan(tirage, notes, sansEffet = {}) {
  const lignes = tirage.map((e) => {
    const note = notes.get(e.id)
    // Un test qui rougit prouve l'effet : la raison écrite à la main ne vaut que pour un manqué.
    if (note?.resultat === 'manqué' && sansEffet[e.id])
      return { ...e, resultat: 'sans effet', detail: sansEffet[e.id] }
    return { ...e, resultat: note?.resultat ?? 'non joué', detail: note?.par ?? note?.motif ?? '' }
  })
  const compte = (r) => lignes.filter((l) => l.resultat === r).length
  const attrapes = compte('attrapé')
  const manques = compte('manqué')
  return {
    lignes,
    attrapes,
    manques,
    incertains: compte('incertain'),
    sansEffet: compte('sans effet'),
    nonJoues: compte('non joué'),
    taux: attrapes + manques ? attrapes / (attrapes + manques) : undefined
  }
}

const cellule = (texte) => String(texte).replace(/\s+/g, ' ').replaceAll('|', '\\|').slice(0, 110)

export function enMarkdown(b) {
  return [
    '| id | zone | fichier:ligne | défaut | code touché | résultat | par |',
    '|---|---|---|---|---|---|---|',
    ...b.lignes.map(
      (l) =>
        `| ${l.id} | ${l.zone} | ${l.fichier}:${l.ligne} | ${l.defaut} | ${cellule(l.contexte)} | ${l.resultat} | ${cellule(l.detail)} |`
    ),
    '',
    `${b.lignes.length} défauts : ${b.attrapes} attrapés, ${b.manques} manqués, ${b.sansEffet} sans effet, ` +
      `${b.incertains} incertains, ${b.nonJoues} non joués. ` +
      `Taux : ${b.taux === undefined ? 'inconnu' : `${Math.round(b.taux * 100)} %`}`
  ].join('\n')
}

function lireNotes(chemin) {
  const lignes = existsSync(chemin) ? readFileSync(chemin, 'utf8').split('\n').filter(Boolean) : []
  return new Map(lignes.map((ligne) => JSON.parse(ligne)).map((note) => [note.id, note]))
}

/** Les identifiants du tirage, gardés : corriger une source ne doit pas changer les défauts qu'on rejoue. */
function tirageGarde(dossier, demande, tous) {
  const chemin = (graine) => join(dossier, `${graine}.tirage.json`)
  const lire = (graine) => JSON.parse(readFileSync(chemin(graine), 'utf8'))
  const permis = demande.zones ? tous.filter((e) => demande.zones.includes(e.zone)) : tous
  if (existsSync(chemin(demande.graine))) {
    const ids = lire(demande.graine)
    const dehors = new Set(tous.map((e) => e.id))
    for (const e of permis) dehors.delete(e.id)
    if (ids.some((id) => dehors.has(id)))
      return {
        erreur: `la graine « ${demande.graine} » a déjà servi hors de ces zones : prends-en une autre`
      }
    return { ids }
  }
  const absent = demande.sauf.find((graine) => !existsSync(chemin(graine)))
  if (absent) return { erreur: `aucun tirage « ${absent} » à écarter` }
  const sauf = new Set(demande.sauf.flatMap(lire))
  const ids = tirer(permis, demande.graine, demande.nombre, sauf).map((e) => e.id)
  writeFileSync(chemin(demande.graine), JSON.stringify(ids))
  return { ids }
}

/** Les sources du dépôt, y compris celles que git ne suit pas encore ; jamais ce qu'il ignore. */
export function listerLesSources(racine) {
  const listes = spawnSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', 'src', 'scripts', 'tests'],
    { cwd: racine, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(listes.stdout.split('\n'))].filter(
    (f) => /\.([cm]?[jt]s|tsx)$/.test(f) && existsSync(join(racine, f))
  )
}

export async function principal(
  argv = process.argv.slice(2),
  sortie = console.log,
  {
    racine = RACINE,
    lancer = (fichiers) => lancerVitest(racine, fichiers),
    lister = listerLesSources
  } = {}
) {
  const demande = lireArguments(argv)
  const refus = demande.erreur ?? refusDuDossier(racine)
  if (refus) {
    sortie(refus)
    return 2
  }
  const banc = atelier(racine)
  if (!demande.tableau) {
    try {
      const rendu = banc.reprendre()
      if (rendu) sortie(`rendu après un arrêt brutal : ${rendu}`)
    } catch (erreur) {
      sortie(erreur.message)
      return 2
    }
  }

  const fichiers = lister(racine)
  const contenus = new Map()
  const lire = (f) => {
    if (!contenus.has(f)) contenus.set(f, readFileSync(join(racine, f), 'utf8'))
    return contenus.get(f)
  }
  const tous = fichiers.filter(zoneDe).flatMap((f) => emplacements(f, lire(f)))
  const { ids, erreur } = tirageGarde(banc.dossier, demande, tous)
  if (erreur) {
    sortie(erreur)
    return 2
  }
  const parId = new Map(tous.map((e) => [e.id, e]))
  const disparus = ids.filter((id) => !parId.has(id))
  if (disparus.length) sortie(`emplacements disparus du code : ${disparus.join(', ')}`)
  const tirage = ids.filter((id) => parId.has(id)).map((id) => parId.get(id))
  sortie(
    `${tous.length} emplacements relevés, ${tirage.length} tirés (graine « ${demande.graine} »)`
  )

  const journal = join(banc.dossier, `${demande.graine}.jsonl`)
  const notes = lireNotes(journal)
  if (!demande.tirageSeul && !demande.tableau) {
    const inverse = importateurs(fichiers, lire)
    const [part, parts] = demande.part
    const aJouer = tirage.filter((e, i) =>
      demande.ids ? demande.ids.includes(e.id) : i % parts === part - 1 && !notes.has(e.id)
    )
    const surArret = () => process.exit(130)
    process.on('exit', banc.rendre)
    process.on('SIGINT', surArret)
    process.on('SIGTERM', surArret)
    try {
      for (const [n, e] of aJouer.entries()) {
        const tests = testsConcernes(e, inverse, lire)
        const debut = Date.now()
        const note = {
          id: e.id,
          ...(await jouerUnDefaut(e, tests.slice(0, demande.maxTests), { banc, lancer })),
          testsExistants: tests.length,
          date: new Date().toISOString()
        }
        notes.set(e.id, note)
        appendFileSync(journal, `${JSON.stringify(note)}\n`)
        sortie(
          `${n + 1}/${aJouer.length} ${note.resultat} ${e.id} ${e.fichier}:${e.ligne} ${e.defaut} ` +
            `(${Math.round((Date.now() - debut) / 1000)} s, ${note.joues.length}/${tests.length} fichiers de test) ` +
            (note.par ?? note.motif ?? '')
        )
      }
    } finally {
      banc.rendre()
      process.off('exit', banc.rendre)
      process.off('SIGINT', surArret)
      process.off('SIGTERM', surArret)
    }
  }
  const sansEffet = demande.sansEffet ? JSON.parse(readFileSync(demande.sansEffet, 'utf8')) : {}
  const b = bilan(tirage, notes, sansEffet)
  sortie(enMarkdown(b))
  return demande.tirageSeul || !(b.manques || b.incertains || b.nonJoues) ? 0 : 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await principal())
