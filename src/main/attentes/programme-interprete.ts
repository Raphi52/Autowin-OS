import { readFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import type { Attente, AttenteReconnue } from './verdict-attente'

/**
 * CE QU'UN INTERPRÈTE EXÉCUTE : la pause d'un `attendre.ps1` ne se lit ni dans sa ligne de commande,
 * ni dans ses mesures, seulement dans son fichier.
 *
 * La pause d'un programme ne se voit dans aucune mesure : elle ressemble trait pour trait à un blocage.
 * Pas plus que l'attente d'un autre programme : service Windows, Excel, tuyau, fichier guetté. Seul un
 * code LU EN ENTIER, fait d'appels connus (`CONNUS`), laisse donc conclure. Tout autre est
 * `illisible` : son silence ne prouve rien.
 */

export interface Programme {
  texte?: string
  /** Code introuvable, lu en partie, ou qui appelle autre chose que `CONNUS` : il attend peut-être. */
  illisible?: boolean
  /** Il n'est là que pour un enfant : sans lui, on ne sait pas ce qu'il attend. */
  lanceur?: boolean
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
const IMPORT_NODE = /(?:\bfrom|\bimport|\bimport\(|\brequire\()\s*['"]([^'"]+)['"]/gu

/** Outils installés qui calculent seuls. */
const OUTIL_SANS_PAUSE = /[\\/]node_modules[\\/](?:eslint|prettier|typescript[\w-]*)[\\/]/iu
/** Ils attendent un enfant, jugé à part ; seuls, ils attendent le réseau ou une nouvelle tentative. */
const LANCEUR = /[\\/]node_modules[\\/](?:npm|pnpm|yarn|corepack)[\\/]/iu
/** Il guette un fichier que quelqu'un d'autre écrira. */
const GUETTE = /\s(?:-w|--watch\S*|--serve\S*|--follow)(?=\s|$)/u
/** `\\serveur\partage`, `\\.\pipe\x`, échappés ou non : la réponse vient d'un autre programme. */
const HORS_DU_PROGRAMME =
  /(?<![\w:.\\])\\{2,}[\w.-]+\\+\w|(?<![\w:.\\/])\/\/[\w.-]+\/+\w|\\pipe\\/iu
export const attendDehors = (commande: string): boolean =>
  HORS_DU_PROGRAMME.test(commande) || GUETTE.test(commande)

/** Tout ce qui, de près ou de loin, annonce un minuteur. Large exprès : un faux ami rend « inconnu ». */
const CITE_UN_MINUTEUR =
  /sleep|(?<!\ba)wait|time_?out|timer|setInterval|setImmediate|delay|pause|poll|alarm|sched|retry|backoff|dormir|attendre/iu

const liste = (texte: string): Set<string> => new Set(texte.trim().split(/\s+/u))

/**
 * LES SEULS APPELS CONNUS POUR NE RIEN ATTENDRE AU-DEHORS : calcul, fichiers, clavier, verrou interne,
 * programme enfant (jugé à part).
 *
 * On liste le sûr, jamais le dangereux. Un service Windows, Excel, un tuyau, un guet de fichier : les
 * façons d'attendre ailleurs ne s'énumèrent pas, et une seule oubliée arrêtait un travail vivant. Un
 * nom absent d'ici rend « inconnu ». Avant d'en ajouter un : peut-il attendre un autre programme ?
 */
const CONNUS: Record<Langage, Set<string>> = {
  node: liste(`
    if while for switch catch return typeof function await of in new super constructor async
    fs promises path url os util assert buffer readline child_process process crypto node
    console log error warn info JSON parse stringify Object keys values entries assign fromEntries freeze
    Array isArray from map filter forEach reduce some every find findIndex includes indexOf push pop
    shift unshift slice splice concat join sort reverse flat flatMap fill at length
    String trim split replace replaceAll match matchAll test exec startsWith endsWith padStart padEnd
    toUpperCase toLowerCase toString fromCharCode charCodeAt substring repeat normalize toFixed
    Number parseInt parseFloat isNaN isFinite isInteger Boolean Math max min round floor ceil abs random
    Date now toISOString getTime Map Set get set has add delete clear size Error message stack RegExp
    argv env cwd chdir exit exitCode pid platform stdin stdout stderr write resume setEncoding on once end
    readFile readFileSync writeFile writeFileSync appendFile appendFileSync existsSync mkdir mkdirSync
    readdir readdirSync stat statSync isFile isDirectory unlink unlinkSync rm rmSync copyFile copyFileSync
    rename renameSync resolve dirname basename extname relative sep createHash update digest
    createInterface question close execFileSync execSync spawnSync spawn status then finally
  `),
  python: liste(`
    if elif while for in not and or with except print lambda yield return assert class
    import argparse array base64 bisect codecs collections contextlib copy csv dataclasses datetime decimal
    enum fnmatch fractions functools glob gzip hashlib heapq html io itertools json math operator os
    path pathlib pickle pprint random re shutil statistics string struct subprocess sys textwrap
    threading time traceback types typing unicodedata zipfile zlib
    len range open input str int float bool bytes list dict set tuple sorted reversed sum min max
    enumerate zip map filter abs round any all isinstance repr type iter next ord chr hash
    argv stdin stdout stderr exit environ getcwd chdir listdir walk makedirs mkdir remove unlink rename
    exists isfile isdir join basename dirname abspath splitext Path read_text write_text rglob iterdir
    read readline readlines write writelines flush close split rsplit splitlines strip lstrip rstrip
    replace format startswith endswith lower upper title encode decode find count index
    append extend insert items keys values get setdefault pop add discard sort copy
    loads load dumps dump reader writer writerow match search findall finditer sub compile group groups
    defaultdict Counter most_common deque namedtuple chain product now today strftime strptime isoformat
    perf_counter monotonic sqrt floor ceil sha256 md5 hexdigest update Exception ValueError
    Lock RLock acquire release run Popen check_output check_call communicate returncode name suffix stem
  `),
  // Un programme externe (git, node…) apparaît dans l'arbre, où il se juge lui-même.
  powershell: liste(`
    if else elseif while for foreach do until switch function param return try catch finally throw exit
    break continue begin process end in % ? echo cd ls dir cat type select where sort measure ft fl
    write-output write-host write-error read-host get-content set-content add-content out-file out-null
    out-string get-childitem get-item test-path set-location get-location push-location pop-location
    join-path split-path resolve-path select-object select-string where-object foreach-object sort-object
    measure-object group-object format-table format-list convertto-json convertfrom-json get-date
    new-item remove-item copy-item move-item
    git node python py npm npx pnpm yarn perl rg tsc eslint
    console io.file io.path system.io.file system.io.path math string int int64 double bool datetime
    char regex pscustomobject array hashtable
    readline readkey readtoend write writeline flush trim trimstart trimend split replace tolower toupper
    substring contains startswith endswith indexof tostring add join exists format match isnullorempty
    readalltext readalllines writealltext getfilename getdirectoryname getextension combine round max min
  `),
  perl: liste(`
    use strict warnings utf8 my our local if elsif else unless while until for foreach sub return and or
    not eq ne lt gt le ge print printf say split join push pop shift unshift splice scalar keys values
    each exists delete defined length substr index rindex sprintf sort reverse map grep uc lc ucfirst
    chomp chop open close eof binmode die warn exit next last STDIN STDOUT STDERR BEGIN END
    q qq qr m s tr y g i x e n w
  `)
}

const NOMS_CITES: Record<Exclude<Langage, 'powershell' | 'perl'>, RegExp> = {
  // `import { watch } from`, `const { watch } = require(…)`
  node: /\{([^{}]*)\}\s*(?:=|from\b)/gu,
  // `import a, b`, `from a import b as c`, `from a import (b,\n c)`
  python: /\b(?:from|import)\s+([\w.,* \t]+(?:\([^()]*\))?)/gu
}
/** `const { promises: { watch } } = fs`, `for (const { watch } of …)`, `({ watch }) => …`. */
const EXTRAIT = /\{([\w$\s,:=.]{0,400})\}(?=[\w$\s,:=.{}[\]]{0,200}?\)?\s*(?:=|of\b|\{))/gu
/** `fs['watch']`. */
const MEMBRE_CITE = /(?<=[\w$)\]])\s*\[\s*['"`]([^'"`]*)['"`]\s*\]/gu
/** Fournis sans import, ils se donnent à une autre fonction sans être appelés : `urls.map(fetch)`. */
const FOURNI_QUI_ATTEND: Partial<Record<Langage, RegExp>> = {
  node: /\b(?:fetch|WebSocket|EventSource|BroadcastChannel|Worker|eval|Function|globalThis|global)\b/u,
  python: /\b(?:__\w*import\w*__|__builtins__|eval|exec|getattr|globals|locals|vars|breakpoint)\b/u
}
const DEFINIS_ICI: Record<Exclude<Langage, 'powershell'>, RegExp> = {
  node: /\bfunction\s*\*?\s*(\w+)|\b(?:const|let|var)\s+(\w+)\s*=\s*(?:async\s*)?(?:function\b|\([^()]*\)\s*=>|\w+\s*=>)/gu,
  python: /\b(?:def|class)\s+(\w+)/gu,
  perl: /\bsub\s+(\w+)/gu
}
/** Une valeur appelée sans être nommée : `x['f'](`, `x?.(`, `f()(`. */
const APPEL_ANONYME = /(?:\]|\?\.|(?<!\}\s*)\))\s*\(/u

/**
 * PowerShell, découpé EN ENTIER. Une commande s'y écrit à trop d'endroits (`foreach ($f in Get-X)`,
 * `$n += Get-X`, `. $x`) pour qu'on liste ceux où la chercher : tout mot est donc une commande, sauf
 * prouvé argument d'une commande connue, et un signe que rien ne reconnaît ici rend le code illisible.
 */
const JETONS_POWERSHELL = new RegExp(
  [
    /(?<blanc>[^\S\n]+|(?<=\s)`\r?\n|(?<=^|[\s;|{}()])(?:#[^\n]*|<#[\s\S]*?#>))/u,
    /(?<texte>@'\r?\n[\s\S]*?\n'@|@"\r?\n[\s\S]*?\n"@|'(?:[^']|'')*'|"(?:[^"`]|""|`[\s\S])*")/u,
    /(?<variable>\$\{[^}]*\}|[$@](?:\w+:(?!:))?\w+|\$[?$^])/u,
    /\[\s*(?<type>[a-z_][\w.]*)\s*(?=[\][])/u,
    /(?<=[\w)\]}'"])(?:\.|::)(?<membre>\w+)(?<appel>\()?/u,
    /(?<redirection>\d?>&\d)/u,
    /(?<separateur>&&|\|\||[\n;|(){}[\]]|[$@](?=[({]))/u,
    /(?<option>-[a-z]\w*:?)/u,
    /(?<nombre>\d[\d.]*(?:[kmgt]b)?(?![\w\-$"'`&@#]))/u,
    /(?<signe>\+\+|--|[-+*/%=!,>])/u,
    /(?<mot>[^\s;|{}()[\]$"'`,&@#]+)/u
  ]
    .map(({ source }) => source)
    .join('|'),
  'iuy'
)
const ARGUMENT_POWERSHELL = /[^\s;|{}()[\]$"'`,&@#]+/uy
/** Ils n'ont pas d'argument : ce qui les suit est encore une commande. */
const MOTS_CLES_POWERSHELL = liste(`
  if else elseif while for foreach do until switch function param return try catch finally throw exit
  break continue begin process end in
`)
/** Un lecteur PowerShell est servi par un programme : `WSMan:\` interroge un service. */
const LECTEUR = /^["']?(?!env:)[a-z]\w+:(?!:)\S/iu

function powershellPeutAttendre(code: string): boolean {
  // PowerShell y voit de vrais guillemets, et une fin de ligne.
  if (/[\u2018-\u201e]|\r(?!\n)/u.test(code)) return true
  const appelees: string[] = []
  const definies = new Set<string>()
  /** `libres` : ceux d'une commande connue. `blocs` : `ForEach-Object Refresh` appellerait `Refresh`. */
  let enArguments: 'libres' | 'blocs' | undefined
  let apresUneValeur = false
  let nomDeFonction = false
  for (let ici = 0; ici < code.length;) {
    JETONS_POWERSHELL.lastIndex = ici
    let jeton: Record<string, string | undefined> | undefined = JETONS_POWERSHELL.exec(code)?.groups
    if (!jeton) return true
    let fin = JETONS_POWERSHELL.lastIndex
    if (enArguments === 'libres' && (jeton.option || jeton.nombre || jeton.signe || jeton.mot)) {
      ARGUMENT_POWERSHELL.lastIndex = ici
      const argument = ARGUMENT_POWERSHELL.exec(code)?.[0]
      if (argument) {
        jeton = { argument }
        fin = ARGUMENT_POWERSHELL.lastIndex
      }
    }
    ici = fin
    const suite = code.slice(ici, ici + 80)
    const { blanc, texte, type, membre, appel, separateur, option, signe, argument } = jeton
    if (blanc) continue
    if (
      enArguments === 'blocs' &&
      separateur !== '{' &&
      !/^-(?:begin|process|end)$/iu.test(option ?? '')
    ) {
      return true
    }
    if (LECTEUR.test(texte ?? argument ?? '')) return true
    if (texte && /^@?"/u.test(texte)) {
      const reste = texte.replace(/\$\(([^()"]*(?:\([^()"]*\)[^()"]*)*)\)/gu, (tout, dedans) =>
        powershellPeutAttendre(dedans) ? tout : ''
      )
      if (reste.includes('$(')) return true
    }
    if (type && !CONNUS.powershell.has(type.toLowerCase())) return true
    if (membre && appel) {
      if (!CONNUS.powershell.has(membre.toLowerCase())) return true
      // `.ForEach('Refresh')` appelle `Refresh`.
      if (/^(?:foreach|where)$/iu.test(membre) && !/^\s*\{/u.test(suite)) return true
    }
    if (separateur || appel) enArguments = undefined
    const mot = jeton.mot ?? (signe === '%' && !apresUneValeur ? '%' : undefined)
    if (mot) {
      const nom = mot.toLowerCase()
      // `dir$x`, `Get-"Content"` : le nom continue.
      if (/^[$"'`,&@#=[]/u.test(suite)) return true
      const motCle = MOTS_CLES_POWERSHELL.has(nom) && (nom !== 'foreach' || /^\s*\(/u.test(suite))
      if (nomDeFonction) definies.add(nom)
      else appelees.push(nom)
      nomDeFonction = nom === 'function' && !nomDeFonction
      if (!motCle) enArguments = /^(?:foreach|foreach-object|%)$/u.test(nom) ? 'blocs' : 'libres'
    }
    // Pas `)` ni `}` : ils ferment aussi une instruction (`if ($x) {…} % 'Refresh'`).
    apresUneValeur = !mot && !signe && !option && (!separateur || separateur === ']')
  }
  return !appelees.every((nom) => CONNUS.powershell.has(nom) || definies.has(nom))
}

function nomsAppeles(
  langage: Exclude<Langage, 'powershell'>,
  code: string
): { nus: string[]; membres: string[] } {
  const tous = (motif: RegExp): string[] =>
    [...code.matchAll(motif)].flatMap(([, ...groupes]) => groupes.filter(Boolean))
  if (langage === 'perl') {
    return { nus: tous(/(?<![$@%\w\\])([A-Za-z_]\w*)/gu), membres: [] }
  }
  return {
    nus: tous(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/gu),
    membres: [
      ...tous(/\.\s*([A-Za-z_$][\w$]*)/gu),
      ...[...tous(NOMS_CITES[langage]), ...(langage === 'node' ? tous(EXTRAIT) : [])].flatMap(
        (noms) => noms.split(/[^\w$]+/u).filter((nom) => nom && !/^(?:as|import|from)$/u.test(nom))
      )
    ]
  }
}

/** Au moindre appel inconnu, ce code attend peut-être un autre programme, ou dort. */
function peutAttendre(langage: Langage, brut: string, voisinsLus = false): boolean {
  if (CITE_UN_MINUTEUR.test(brut) || attendDehors(brut)) return true
  if (langage === 'powershell') return powershellPeutAttendre(brut)
  if (FOURNI_QUI_ATTEND[langage]?.test(brut)) return true
  let code = brut
  if (langage === 'node') {
    // Les modules : un voisin déjà lu, ou un module de Node ; ses fonctions se jugent ensuite.
    for (const [, module] of brut.matchAll(IMPORT_NODE)) {
      const lu = voisinsLus && module.startsWith('.')
      if (!lu && !CONNUS.node.has(module.replace(/^node:|\/promises$/gu, ''))) return true
    }
    // `process.on('message')` : son parent lui parlera.
    if (/['"`]message['"`]/u.test(brut)) return true
    if ([...brut.matchAll(MEMBRE_CITE)].some(([, nom]) => !CONNUS.node.has(nom))) return true
    if (/\b(?:import|require)\(\s*[^'"\s)]|\bexport\s[^;\n]*\bfrom\b/u.test(brut)) return true
    code = brut.replace(IMPORT_NODE, (tout) => tout.replace(/(?:\brequire\(|\bimport\().*$/u, '('))
  }
  // Ce qu'un voisin lu exporte est défini dans le code lu.
  if (voisinsLus) code = code.replace(/\{[^{}]*\}\s*from\s*['"]\.[^'"]*['"]/gu, '')
  if (langage === 'python') code = code.replace(/\\\r?\n/gu, ' ')
  if (langage === 'node' || langage === 'python') {
    // `'a.txt'` n'est pas un appel. Sans parenthèse dans le motif, il ne peut pas en cacher un.
    code = code.replace(/'[\w./\\ -]*'|"[\w./\\ -]*"/gu, "''")
    if (APPEL_ANONYME.test(code)) return true
  }
  // Un second `acquire()` sans argument ne finit jamais ; avec un argument, il a peut-être un délai.
  if (langage === 'python' && /\bacquire\((?!\))/u.test(code)) return true
  if (langage === 'perl' && /->|&\w|::/u.test(code)) return true
  const ici = new Set(
    [...code.matchAll(DEFINIS_ICI[langage])].flatMap(([, ...noms]) => noms.filter(Boolean))
  )
  const { nus, membres } = nomsAppeles(langage, code)
  const connu = (nom: string): boolean => CONNUS[langage].has(nom)
  return !membres.every(connu) || !nus.every((nom) => connu(nom) || ici.has(nom))
}

const CODE_DANS_LA_LIGNE: Record<Langage, RegExp> = {
  powershell: /^-c(?:ommand)?$/iu,
  python: /^-\w*c$/u,
  node: /^(?:-e|-p|-pe|--eval|--print)$/u,
  perl: /^-\w*[eE]$/u
}

type Source =
  | { ou: 'fichier'; chemin: string }
  /** Le programme arrive par l'entrée (`python - <<EOF`). */
  | { ou: 'entree' | 'sans-pause' | 'lanceur' | 'inconnue' }
  | { ou: 'ligne'; code: string }

/** Le code écrit après son option (`-c`, `-e`), tel qu'il est reçu : Windows retire les guillemets non échappés. */
function codeDeLaLigne(langage: Langage, commande: string): string {
  const option = [...commande.matchAll(/"[^"]*"|\S+/gu)]
    .slice(1)
    .find(([mot]) => CODE_DANS_LA_LIGNE[langage].test(mot))!
  return commande
    .slice(option.index + option[0].length)
    .trim()
    .replace(
      /(\\*)"/gu,
      (_, barres: string) => '\\'.repeat(barres.length >> 1) + (barres.length % 2 ? '"' : '')
    )
}

function sourceDe(langage: Langage, commande: string): Source {
  const [, ...suite] = mots(commande)
  const scripts = suite.filter((m) => EST_UN_SCRIPT[langage].test(m))
  const drapeau = suite.findIndex((m) => CODE_DANS_LA_LIGNE[langage].test(m))
  if (langage === 'powershell') {
    const decode = decoder(commande)
    if (decode !== commande) return { ou: 'ligne', code: decode }
    if (scripts.length > 1) return { ou: 'inconnue' }
    if (scripts[0]) return { ou: 'fichier', chemin: scripts[0] }
    // Sans commande, ou `-Command -` : elle lui est dictée.
    return drapeau >= 0 && suite.at(-1) !== '-'
      ? { ou: 'ligne', code: codeDeLaLigne(langage, commande) }
      : { ou: 'inconnue' }
  }
  const premier = scripts[0]
  // Après le script, `-p 3000` est une option du script.
  if (drapeau >= 0 && (!premier || drapeau < suite.indexOf(premier))) {
    return { ou: 'ligne', code: codeDeLaLigne(langage, commande) }
  }
  if (suite.length === 0 || suite.includes('-')) return { ou: 'entree' }
  if (!premier) return { ou: 'inconnue' }
  if (!INSTALLE.test(premier)) return { ou: 'fichier', chemin: premier }
  if (LANCEUR.test(premier)) return { ou: 'lanceur' }
  if (OUTIL_SANS_PAUSE.test(premier)) {
    return { ou: attendDehors(commande) ? 'inconnue' : 'sans-pause' }
  }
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
  const source = sourceDe(langage, commande)
  if (source.ou === 'sans-pause') return undefined
  if (source.ou === 'inconnue') return { illisible: true }
  if (source.ou === 'lanceur') return { lanceur: true }
  if (source.ou === 'ligne') {
    return peutAttendre(langage, source.code) ? { illisible: true } : undefined
  }
  let script: string
  if (source.ou === 'fichier') script = source.chemin
  else {
    const redirige = /(?<!<)<\s*"?([^\s"<>|&;]+)/u.exec(nom.replace(/<\s*\/dev\/null/gu, ''))?.[1]
    if (!redirige) {
      // Le suivi garde 2 000 caractères de la commande : au-delà, la pause a pu être coupée.
      const dictes = [...nom.matchAll(/<<-?\s*['"]?(\w+)['"]?[^\n]*\n([\s\S]*?)\n\s*\1(?!\w)/gu)]
      const lu = dictes.length === 1 && nom.length < 2_000 && !peutAttendre(langage, dictes[0][2])
      return {
        ...(/<<|\|/u.test(nom) ? { texte: nom } : {}),
        ...(lu ? {} : { illisible: true })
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
      !lu.complet ||
      CITE_UN_MINUTEUR.test(commande) ||
      attendDehors(commande) ||
      peutAttendre(langage, lu.texte, true)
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
