import { readFile } from 'node:fs/promises'
import { isBuiltin } from 'node:module'
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import type { Attente, AttenteReconnue } from './verdict-attente'

/**
 * CE QU'UN INTERPRÈTE EXÉCUTE : la pause d'un `attendre.ps1` ne se lit ni dans sa ligne de commande,
 * ni dans ses mesures, seulement dans son fichier.
 *
 * La pause d'un programme ne se voit dans aucune mesure : elle ressemble trait pour trait à un blocage.
 * Seul un code LU EN ENTIER, sans aucun minuteur, laisse donc conclure. Tout autre est `illisible` :
 * son silence ne prouve rien.
 */

export interface Programme {
  texte?: string
  /** Code introuvable, lu en partie, ou qui cite un minuteur : il dort peut-être. */
  illisible?: boolean
}
/** Par numéro de processus. */
export type Programmes = Map<number, Programme>

type Langage = 'powershell' | 'python' | 'node' | 'perl'

export function langageDe(nom: string): Langage | undefined {
  if (/^(?:powershell|pwsh)\.exe$/u.test(nom)) return 'powershell'
  if (/^(?:python[\d.]*|py)\.exe$/u.test(nom)) return 'python'
  if (nom === 'perl.exe') return 'perl'
  return /^(?:node|bun|deno)\.exe$/u.test(nom) ? 'node' : undefined
}

const BOUCLE = /\b(?:while|until|for|foreach|do)\b/iu
/** La durée n'est retenue que si elle est écrite en clair et entière : `60 * 5` ne vaut pas 60. */
const NOMBRE = String.raw`\s*(?:([\d_.]+(?:e\d+)?)(?=\s*[),]))?`
const PAUSES: Record<Langage, RegExp> = {
  powershell: /\bStart-Sleep\b(?:\s+-(m\w*|s\w*))?(?:\s+([\d.]+)(?![\w.]|\s*[*+]))?/giu,
  python: new RegExp(String.raw`\b(?:time\.|asyncio\.)?sleep\(${NOMBRE}`, 'gu'),
  perl: /\bsleep\b(?:\s*\(?\s*([\d_.]+)(?![\w.]|\s*[*+]))?/gu,
  node: new RegExp(
    String.raw`\bAtomics\.wait\(|\bsetInterval\(|\bnew Promise(?:<[^>]*>)?\([^;]{0,120}?\bsetTimeout\(\s*[\w.]+\s*,${NOMBRE}|\bawait\s+(?:\w+\.)?(?:setTimeout|sleep|delay)\(${NOMBRE}`,
    'gu'
  )
}

/**
 * Un `setTimeout` que rien n'attend : une pause si sa durée est en clair et qu'il n'est pas un garde-fou
 * (`setTimeout(() => process.exit(1), …)`). Les autres restent des minuteurs, donc `illisible`.
 */
const MINUTEUR_NU =
  /\bsetTimeout\((?![^;]{0,160}\b(?:exit|abort|reject|kill|destroy)\b)[\s\S]{0,400}?,\s*([\d_.]+(?:e\d+)?)(?=\s*\))/gu

function decoder(commande: string): string {
  const encode = /\s-e(?:nc|ncodedcommand)?\s+([A-Za-z0-9+/=]{8,})/iu.exec(commande)?.[1]
  return encode ? Buffer.from(encode, 'base64').toString('utf16le') : commande
}

/** Les pauses écrites dans un programme, ou `null` s'il n'en a pas. */
export function pausesDuProgramme(nom: string, commande: string): AttenteReconnue | null {
  const langage = langageDe(nom)
  if (!langage) return null
  const programme = langage === 'powershell' ? decoder(commande) : commande
  if (
    langage === 'powershell' &&
    /\bWait-Process\b|\.WaitForExit\(|\s-Wait\b|\battendre-fin\.ps1\b/iu.test(programme)
  ) {
    return { motif: "attend la fin d'un autre processus", dureeMs: null }
  }
  const pauses = [...programme.matchAll(PAUSES[langage])]
  if (pauses.length === 0) {
    const nus = langage === 'node' && !BOUCLE.test(programme) ? programme.matchAll(MINUTEUR_NU) : []
    const durees = [...nus].map(([, ecrit]) => Number(ecrit.replaceAll('_', '')))
    return durees.length ? { motif: 'minuteur en cours', dureeMs: Math.max(...durees) } : null
  }
  const total = pauses.reduce((somme, [, ...groupes]) => {
    const ecrit = groupes.find((g) => g && /^\d/u.test(g))
    const enMs = langage === 'node' || groupes[0]?.toLowerCase().startsWith('m')
    return somme + Number(ecrit?.replaceAll('_', '') ?? NaN) * (enMs ? 1 : 1000)
  }, 0)
  return {
    motif: 'pause volontaire (sleep)',
    dureeMs: BOUCLE.test(programme) || Number.isNaN(total) ? null : total
  }
}

const mots = (commande: string): string[] =>
  [...commande.matchAll(/"([^"]*)"|(\S+)/gu)].map(([, cite, nu]) =>
    (cite ?? nu).replace(/^['&]+|'+$/gu, '')
  )
const EST_UN_SCRIPT: Record<Langage, RegExp> = {
  powershell: /\.ps1$/iu,
  python: /\.pyw?$/iu,
  node: /\.[mc]?[jt]sx?$/iu,
  perl: /\.p[lm]$/iu
}
const INSTALLE = /[\\/](?:node_modules|site-packages)[\\/]/iu
const LANCE_UN_AUTRE_SCRIPT = /[\\/](?:tsx|ts-node|vite-node|jiti)[\\/]/iu
/** Outils installés qui calculent, ou attendent un enfant jugé à part : jamais de pause à eux. */
const OUTIL_SANS_PAUSE =
  /[\\/]node_modules[\\/](?:npm|pnpm|yarn|corepack|eslint|prettier|typescript[\w-]*)[\\/]/iu
/** Tout ce qui, de près ou de loin, annonce un minuteur. Large exprès : un faux ami rend « inconnu ». */
const CITE_UN_MINUTEUR =
  /sleep|(?<!\ba)wait|time_?out|timer|setInterval|setImmediate|delay|pause|poll|select|alarm|sched|retry|backoff|dormir|attendre/iu

/** Bibliothèque de Python : ses pauses portent un nom que `CITE_UN_MINUTEUR` reconnaît. */
const PYTHON_FOURNI = new Set(
  (
    '__future__ argparse array ast base64 binascii bisect codecs collections concurrent contextlib copy csv ' +
    'ctypes dataclasses datetime decimal difflib enum fnmatch fractions functools gc getpass glob gzip ' +
    'hashlib heapq hmac html http inspect io itertools json locale logging math mimetypes msvcrt ' +
    'multiprocessing operator os pathlib pickle platform pprint queue random re secrets shlex shutil ' +
    'signal socket sqlite3 statistics string struct subprocess sys tempfile textwrap threading time ' +
    'traceback types typing unicodedata urllib uuid warnings winreg xml zipfile zlib'
  ).split(' ')
)
const IMPORT_PYTHON =
  /(?:^|[;"'\n])\s*(?:from\s+([\w.]+)\s+import\b|import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*))/gu
const IMPORT_NODE = /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"]([^'"]+)['"]/gu

/** Ce code en appelle-t-il un autre, qu'on n'a pas lu ? `voisinsLus` : ses modules voisins le sont. */
const APPELLE_DU_CODE_NON_LU: Record<Langage, (code: string, voisinsLus: boolean) => boolean> = {
  node: (code, voisinsLus) =>
    /\b(?:import|require)\(\s*[^'"\s)]/u.test(code) ||
    [...code.matchAll(IMPORT_NODE)].some(
      ([, module]) => !isBuiltin(module) && !(voisinsLus && module.startsWith('.'))
    ),
  python: (code) =>
    /__import__|\bimportlib\b|\brunpy\b|\bexec\(/u.test(code) ||
    [...code.matchAll(IMPORT_PYTHON)]
      .flatMap(([, depuis, liste]) => (depuis ?? liste).split(','))
      .some((module) => !PYTHON_FOURNI.has(module.trim().split(/[.\s]/u)[0])),
  powershell: (code) =>
    /\.ps[md]?1\b|\bImport-Module\b|\busing\s+module\b|\bInvoke-Expression\b|\biex\b|\bAdd-Type\b/iu.test(
      code
    ),
  perl: (code) => /\b(?:use|require|do)\s+(?!strict\b|warnings\b|utf8\b|v?\d|\{)/u.test(code)
}

const dortPeutEtre = (langage: Langage, code: string, voisinsLus = false): boolean =>
  CITE_UN_MINUTEUR.test(code) || APPELLE_DU_CODE_NON_LU[langage](code, voisinsLus)

const CODE_DANS_LA_LIGNE: Record<Exclude<Langage, 'powershell'>, RegExp> = {
  python: /^-\w*c$/u,
  node: /^(?:-e|-p|-pe|--eval|--print)$/u,
  perl: /^-\w*[eE]$/u
}

type Source =
  | { ou: 'fichier'; chemin: string }
  /** Le programme arrive par l'entrée (`python - <<EOF`). */
  | { ou: 'entree' | 'ligne' | 'sans-pause' | 'inconnue' }

function sourceDe(langage: Langage, commande: string): Source {
  const [, ...suite] = mots(commande)
  const scripts = suite.filter((m) => EST_UN_SCRIPT[langage].test(m))
  if (langage === 'powershell') {
    if (scripts.length > 1) return { ou: 'inconnue' }
    if (scripts[0]) return { ou: 'fichier', chemin: scripts[0] }
    // Sans commande, ou `-Command -` : elle lui est dictée.
    return suite.some((m) => !m.startsWith('-')) && suite.at(-1) !== '-'
      ? { ou: 'ligne' }
      : { ou: 'inconnue' }
  }
  const premier = scripts[0]
  const drapeau = suite.findIndex((m) => CODE_DANS_LA_LIGNE[langage].test(m))
  // Après le script, `-p 3000` est une option du script.
  if (drapeau >= 0 && (!premier || drapeau < suite.indexOf(premier))) return { ou: 'ligne' }
  if (suite.length === 0 || suite.includes('-')) return { ou: 'entree' }
  if (!premier) return { ou: 'inconnue' }
  if (!INSTALLE.test(premier)) return { ou: 'fichier', chemin: premier }
  if (OUTIL_SANS_PAUSE.test(premier)) return { ou: 'sans-pause' }
  const lance = LANCE_UN_AUTRE_SCRIPT.test(premier)
    ? scripts.find((m) => !INSTALLE.test(m) && !m.startsWith('file:'))
    : undefined
  return lance ? { ou: 'fichier', chemin: lance } : { ou: 'inconnue' }
}

const LISIBLE_MAX = 512 * 1024
const IMPORTS_LUS_MAX = 20

async function lire(chemin: string): Promise<string | undefined> {
  try {
    const contenu = await readFile(chemin)
    if (contenu.length > LISIBLE_MAX) return undefined
    // PowerShell écrit volontiers en UTF-16.
    return contenu.toString(contenu[0] === 0xff && contenu[1] === 0xfe ? 'utf16le' : 'utf8')
  } catch {
    return undefined
  }
}

const IMPORT_VOISIN = /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"](\.{1,2}\/[^'"]+)['"]/gu

/** Le script et ses modules voisins : la fonction qui dort est souvent dans un fichier d'à côté. */
async function lireAvecImports(
  chemin: string
): Promise<{ texte: string; complet: boolean } | undefined> {
  const premier = await lire(chemin)
  if (premier === undefined) return undefined
  if (!EST_UN_SCRIPT.node.test(chemin)) return { texte: premier, complet: true }
  let complet = true
  const textes = [premier]
  const vus = new Set([chemin])
  const aLire = [{ chemin, texte: premier }]
  for (let courant = aLire.pop(); courant; courant = aLire.pop()) {
    for (const [, cite] of courant.texte.matchAll(IMPORT_VOISIN)) {
      const voisin = resolve(dirname(courant.chemin), cite)
      const essais = extname(voisin)
        ? [voisin, voisin.replace(/\.js$/u, '.ts')]
        : [`${voisin}.ts`, `${voisin}.js`]
      if (essais.some((essai) => vus.has(essai))) continue
      let trouve = false
      for (const essai of vus.size > IMPORTS_LUS_MAX ? [] : essais) {
        const texte = await lire(essai)
        if (texte === undefined) continue
        vus.add(essai)
        textes.push(texte)
        aLire.push({ chemin: essai, texte })
        trouve = true
        break
      }
      complet &&= trouve
    }
  }
  return { texte: textes.join('\n'), complet }
}

/** `/c/x` de Git Bash désigne `C:/x`. */
const cheminWindows = (chemin: string): string => chemin.replace(/^\/([a-z])\//iu, '$1:/')

async function programmeDe(
  langage: Langage,
  commande: string,
  { nom, dossier }: Pick<Attente, 'nom' | 'dossier'>
): Promise<Programme | undefined> {
  const ligne = langage === 'powershell' ? decoder(commande) : commande
  const source = sourceDe(langage, ligne)
  if (source.ou === 'sans-pause') return undefined
  if (source.ou === 'inconnue') return { illisible: true }
  if (source.ou === 'ligne') {
    // Windows échappe les guillemets du code : `require(\"net\")`.
    const code = ligne.replaceAll('\\"', '"')
    return dortPeutEtre(langage, code) ? { illisible: true } : undefined
  }
  let script: string
  if (source.ou === 'fichier') script = source.chemin
  else {
    const redirige = /(?<!<)<\s*"?([^\s"<>|&;]+)/u.exec(nom.replace(/<\s*\/dev\/null/gu, ''))?.[1]
    if (!redirige) {
      // Le suivi garde 2 000 caractères de la commande : au-delà, la pause a pu être coupée.
      const entier = nom.includes('<<') && nom.length < 2_000
      return {
        ...(/<<|\|/u.test(nom) ? { texte: nom } : {}),
        ...(entier && !dortPeutEtre(langage, nom) ? {} : { illisible: true })
      }
    }
    script = redirige
  }
  const chemin = cheminWindows(script)
  const bases = isAbsolute(chemin)
    ? ['']
    : [
        ...[...nom.matchAll(/\bcd\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/gu)].map((cd) =>
          resolve(dossier ?? '', cheminWindows(cd[1] ?? cd[2] ?? cd[3]))
        ),
        ...(dossier ? [dossier] : [])
      ]
  for (const base of bases) {
    const lu = await lireAvecImports(resolve(base, chemin))
    if (!lu) continue
    const illisible =
      !lu.complet || CITE_UN_MINUTEUR.test(ligne) || dortPeutEtre(langage, lu.texte, true)
    return { texte: lu.texte, ...(illisible ? { illisible } : {}) }
  }
  return { illisible: true }
}

export async function lireLesProgrammes(
  arbre: Array<{ pid: number; nom: string; commande: string }>,
  attente: Pick<Attente, 'nom' | 'dossier'>
): Promise<Programmes> {
  const programmes: Programmes = new Map()
  for (const { pid, nom, commande } of arbre) {
    const langage = langageDe(nom)
    const programme = langage && (await programmeDe(langage, commande, attente))
    if (programme) programmes.set(pid, programme)
  }
  return programmes
}
