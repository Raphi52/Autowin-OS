import { readFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, resolve } from 'node:path'
import type { Attente, AttenteReconnue } from './verdict-attente'

/**
 * CE QU'UN INTERPRÈTE EXÉCUTE : la pause d'un `attendre.ps1` ne se lit ni dans sa ligne de commande,
 * ni dans ses mesures, seulement dans son fichier.
 *
 * Un script qu'on ne peut pas lire est dit `illisible` : son silence ne prouve rien.
 */

export interface Programme {
  texte?: string
  illisible?: boolean
}
/** Par numéro de processus. */
export type Programmes = Map<number, Programme>

type Langage = 'powershell' | 'python' | 'node'

function langageDe(nom: string): Langage | undefined {
  if (/^(?:powershell|pwsh)\.exe$/u.test(nom)) return 'powershell'
  if (/^(?:python[\d.]*|py)\.exe$/u.test(nom)) return 'python'
  return /^(?:node|bun|deno)\.exe$/u.test(nom) ? 'node' : undefined
}

const BOUCLE = /\b(?:while|until|for|foreach|do)\b/iu
/** La durée n'est retenue que si elle est écrite en clair et entière : `60 * 5` ne vaut pas 60. */
const NOMBRE = String.raw`\s*(?:([\d_.]+(?:e\d+)?)(?=\s*[),]))?`
const PAUSES: Record<Langage, RegExp> = {
  powershell: /\bStart-Sleep\b(?:\s+-(m\w*|s\w*))?(?:\s+([\d.]+)(?![\w.]|\s*[*+]))?/giu,
  python: new RegExp(String.raw`\b(?:time\.|asyncio\.)?sleep\(${NOMBRE}`, 'gu'),
  // Un `setTimeout` nu est souvent un garde-fou, pas une pause : seul celui qu'on attend compte.
  node: new RegExp(
    String.raw`\bAtomics\.wait\(|\bsetInterval\(|\bnew Promise(?:<[^>]*>)?\([^;]{0,120}?\bsetTimeout\(\s*[\w.]+\s*,${NOMBRE}|\bawait\s+(?:\w+\.)?(?:setTimeout|sleep|delay)\(${NOMBRE}`,
    'gu'
  )
}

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
  if (pauses.length === 0) return null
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
  node: /\.[mc]?[jt]sx?$/iu
}
const INSTALLE = /[\\/](?:node_modules|site-packages)[\\/]/iu
const LANCE_UN_AUTRE_SCRIPT = /[\\/](?:tsx|ts-node|vite-node|jiti)[\\/]/iu

/** `entree` : le programme arrive par l'entrée (`python - <<EOF`). */
function scriptLance(langage: Langage, commande: string): string | 'entree' | undefined {
  const [, ...suite] = mots(langage === 'powershell' ? decoder(commande) : commande)
  if (langage !== 'powershell') {
    // Le code écrit dans la ligne se lit déjà dans la ligne.
    if (suite.some((m) => /^(?:-c|-e|-p|-pe|--eval|--print)$/u.test(m))) return undefined
    if (suite.length === 0 || suite.includes('-')) return 'entree'
    if (suite.includes('-m')) return undefined
  }
  const scripts = suite.filter((m) => EST_UN_SCRIPT[langage].test(m))
  // Un outil installé (vitest, eslint) n'est pas un script de l'agent ; ses arguments non plus.
  if (!scripts[0] || !INSTALLE.test(scripts[0])) return scripts[0]
  return LANCE_UN_AUTRE_SCRIPT.test(scripts[0])
    ? scripts.find((s) => !INSTALLE.test(s) && !s.startsWith('file:'))
    : undefined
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
async function lireAvecImports(chemin: string): Promise<string | undefined> {
  const premier = await lire(chemin)
  if (premier === undefined || !EST_UN_SCRIPT.node.test(chemin)) return premier
  const textes = [premier]
  const vus = new Set([chemin])
  const aLire = [{ chemin, texte: premier }]
  for (let courant = aLire.pop(); courant; courant = aLire.pop()) {
    for (const [, cite] of courant.texte.matchAll(IMPORT_VOISIN)) {
      const voisin = resolve(dirname(courant.chemin), cite)
      const essais = extname(voisin)
        ? [voisin, voisin.replace(/\.js$/u, '.ts')]
        : [`${voisin}.ts`, `${voisin}.js`]
      for (const essai of essais) {
        if (vus.has(essai) || vus.size > IMPORTS_LUS_MAX) continue
        vus.add(essai)
        const texte = await lire(essai)
        if (texte === undefined) continue
        textes.push(texte)
        aLire.push({ chemin: essai, texte })
        break
      }
    }
  }
  return textes.join('\n')
}

/** `/c/x` de Git Bash désigne `C:/x`. */
const cheminWindows = (chemin: string): string => chemin.replace(/^\/([a-z])\//iu, '$1:/')

async function programmeDe(
  langage: Langage,
  commande: string,
  { nom, dossier }: Pick<Attente, 'nom' | 'dossier'>
): Promise<Programme | undefined> {
  let script = scriptLance(langage, commande)
  if (!script) return undefined
  if (script === 'entree') {
    const redirige = /(?<!<)<\s*"?([^\s"<>|&;]+)/u.exec(nom.replace(/<\s*\/dev\/null/gu, ''))?.[1]
    // Le suivi garde 2 000 caractères de la commande : au-delà, la pause a pu être coupée.
    if (!redirige)
      return /<<|\|/u.test(nom) && nom.length < 2_000 ? { texte: nom } : { illisible: true }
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
    const texte = await lireAvecImports(resolve(base, chemin))
    if (texte !== undefined) return { texte }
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
