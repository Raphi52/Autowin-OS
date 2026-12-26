import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  statSync,
  writeFileSync,
  open as ouvrirDescripteur
} from 'node:fs'
import {
  mkdir as mkdirAsync,
  open as ouvrirAsync,
  readFile as readFileAsync,
  stat as statAsync
} from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import {
  contientUneValeur,
  masquerFichierSansEchec,
  motifsDuCoffre,
  type MotifsDeMasquage
} from './masquage-sur-disque'

const SURVIVABLE_EXIT_EVENT_TYPE = 'autowin.survivable-exit'

/**
 * Preuve de fermeture écrite par le relais, hors de stdout/stderr contrôlés par le provider.
 * Un texte de réponse ressemblant au marqueur ne peut donc jamais certifier sa propre réussite.
 */
export function survivableExitPath(journalPath: string): string {
  return `${journalPath}.exit.json`
}

/** Suffixe du fichier qui garde l'adresse des outils directs d'un appel (`chat/outils-directs-repris.ts`). */
export const SUFFIXE_ADRESSE_OUTILS = '.outils.json'

export function adresseOutilsPath(journalPath: string): string {
  return `${journalPath}${SUFFIXE_ADRESSE_OUTILS}`
}

export function survivableExitCode(journalPath: string): number | undefined {
  try {
    return survivableExitCodeFromLine(readFileSync(survivableExitPath(journalPath), 'utf8'))
  } catch {
    return undefined
  }
}

/** Version non bloquante de `survivableExitCode`, pour les inventaires de démarrage. */
export async function survivableExitCodeAsync(journalPath: string): Promise<number | undefined> {
  try {
    return survivableExitCodeFromLine(await readFileAsync(survivableExitPath(journalPath), 'utf8'))
  } catch {
    return undefined
  }
}

/**
 * GUETTE LE REÇU DE SORTIE `.exit.json` SANS JAMAIS TENIR LA BOUCLE D'ÉVÉNEMENTS.
 *
 * Mesure (`gels.jsonl`, 2026-10-10 et 2026-10-11) : 50 gels de la fenêtre en deux jours, jusqu'à
 * 3,1 s chacun, tous en `readFileSync …stdout.jsonl.exit.json` appelé par `survivableExitCode`
 * depuis le guet du relais de `claude.ts` (toutes les 80 ms, PAR appel Claude en cours). Lire un
 * fichier de quelques octets ne coûte rien quand le disque répond ; quand il sature (D: est un
 * disque mécanique, et un `pip install torch` y écrivait des milliers de fichiers), CHAQUE lecture
 * synchrone gèle l'interface pendant toute l'attente du disque.
 *
 * La lecture part donc dans le pool de libuv, et UNE SEULE est en vol à la fois : si le disque
 * rame, le tour suivant est sauté au lieu d'empiler des lectures qui l'engorgent davantage.
 * `surSortie` est appelé au plus une fois. Rend la fonction d'arrêt.
 */
export function guetterSortieCertifiee(
  journalPath: string,
  surSortie: (exitCode: number) => void,
  intervalleMs = 80,
  lire: (journalPath: string) => Promise<number | undefined> = survivableExitCodeAsync
): () => void {
  let arrete = false
  let lectureEnVol = false
  const minuteur = setInterval(() => {
    if (arrete || lectureEnVol) return
    lectureEnVol = true
    void lire(journalPath)
      .then((exitCode) => {
        if (arrete || exitCode === undefined) return
        arrete = true
        clearInterval(minuteur)
        surSortie(exitCode)
      })
      .finally(() => {
        lectureEnVol = false
      })
  }, intervalleMs)
  minuteur.unref?.()
  return () => {
    arrete = true
    clearInterval(minuteur)
  }
}

/** Écriture atomique côté parent/relais non-Windows. */
export function writeSurvivableExit(journalPath: string, exitCode: number): void {
  if (!Number.isSafeInteger(exitCode) || exitCode < 0) throw new Error('code de sortie invalide')
  const path = survivableExitPath(journalPath)
  const temporaryPath = `${path}.${process.pid}.tmp`
  writeFileSync(
    temporaryPath,
    JSON.stringify({ type: SURVIVABLE_EXIT_EVENT_TYPE, exit_code: exitCode }),
    'utf8'
  )
  renameSync(temporaryPath, path)
}

/** Marqueur écrit par le relais APRÈS la fermeture réelle du CLI. */
function survivableExitCodeFromLine(line: string): number | undefined {
  try {
    const value: unknown = JSON.parse(line)
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const event = value as Record<string, unknown>
    return event.type === SURVIVABLE_EXIT_EVENT_TYPE &&
      Number.isSafeInteger(event.exit_code) &&
      (event.exit_code as number) >= 0
      ? (event.exit_code as number)
      : undefined
  } catch {
    return undefined
  }
}

/**
 * Journal de SORTIE BRUTE d'un CLI (survie niveau 2, incr. 3) : au lieu de streamer dans un pipe
 * mémoire — perdu dès que l'app meurt — le process écrit sa stdout dans un FICHIER, et l'app SUIT
 * ce fichier (tail). Conséquences : (a) un CLI spawné détaché continue d'écrire pendant que l'app
 * est fermée, (b) au redémarrage on relit tout ce qui a été produit entre-temps.
 *
 * Le tail est volontairement basé sur un POLL de position (pas fs.watch) : robuste au partage
 * réseau, aux réécritures et aux plateformes où watch est capricieux. Une ligne partielle (écriture
 * en cours) est conservée en tampon jusqu'à réception de son `\n` — jamais parsée à moitié.
 */

export interface StdoutJournalHandle {
  path: string
  /** fd ouvert en append, à passer dans `stdio` du spawn puis à fermer côté parent. */
  fd: number
}

export function stdoutJournalPath(root: string, runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  if (!safe || safe === '.' || safe === '..') throw new Error('identifiant de run invalide')
  return join(root, `${safe}.stdout.jsonl`)
}

/** Stderr reste observable, mais ne doit jamais être confondu avec la réponse du provider. */
function stderrJournalPath(root: string, runId: string): string {
  const safe = runId.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120)
  if (!safe || safe === '.' || safe === '..') throw new Error('identifiant de run invalide')
  return join(root, `${safe}.stderr.log`)
}

/** Ouvre (crée) le journal de sortie d'un run et rend son fd append pour `stdio`. */
export function openStdoutJournal(root: string, runId: string): StdoutJournalHandle {
  mkdirSync(root, { recursive: true })
  const path = stdoutJournalPath(root, runId)
  return { path, fd: openSync(path, 'a') }
}

/** `fs.open` en promesse : rend un descripteur NUMÉRIQUE, sans FileHandle (voir plus bas). */
const ouvrirDescripteurAsync = promisify(ouvrirDescripteur)

/**
 * OUVRE LE JOURNAL D'UN APPEL SANS TENIR LA BOUCLE D'ÉVÉNEMENTS — même contrat que
 * `openStdoutJournal` (dossier créé, fichier ouvert en ajout, fd à passer au `stdio` du spawn puis
 * à fermer par l'appelant).
 *
 * Mesure (`gels.jsonl`, 2026-10-11 14:15) : 9 930 ms de fenêtre figée sur UN SEUL
 * `openSync …/4cfa900f-….stdout.jsonl`, appelé par `send` de `claude.ts` au lancement d'un appel
 * Claude, pendant que le disque D: (mécanique) saturait. Ouvrir un fichier vide ne coûte rien quand
 * le disque répond ; quand il rame, le `openSync` attend avec lui, et la fenêtre aussi.
 *
 * Pourquoi `fs.open` en promesse et pas `fs/promises.open` : ce dernier rend un FileHandle. Un
 * FileHandle que personne ne ferme est fermé au ramassage mémoire — or `claude.ts` ferme ce fd par
 * `closeSync(journal.fd)`. Le ramasse-miettes refermerait alors un NUMÉRO déjà libéré, qui peut
 * entre-temps désigner un autre fichier ouvert. Un descripteur numérique n'a pas ce double.
 */
export async function openStdoutJournalAsync(
  root: string,
  runId: string
): Promise<StdoutJournalHandle> {
  const path = stdoutJournalPath(root, runId) // identifiant refusé AVANT de créer quoi que ce soit
  await mkdirAsync(root, { recursive: true })
  return { path, fd: await ouvrirDescripteurAsync(path, 'a') }
}

export function openStderrJournal(root: string, runId: string): StdoutJournalHandle {
  mkdirSync(root, { recursive: true })
  const path = stderrJournalPath(root, runId)
  return { path, fd: openSync(path, 'a') }
}

export interface TailOptions {
  /** Offset de départ (reprise après redémarrage : on repart d'où on s'était arrêté). */
  from?: number
  /** Intervalle de poll ; borné court pour rester réactif sans brûler le CPU. */
  pollMs?: number
  /** Arrêt : renvoie true quand il n'y a plus rien à attendre (process fini ET fichier lu). */
  isComplete?: () => boolean
  signal?: AbortSignal
}

export interface TailResult {
  /** Offset atteint — à repersister pour une reprise ultérieure. */
  offset: number
  /** Vrai si on s'est arrêté parce que `isComplete`/signal l'a demandé. */
  stopped: boolean
}

/**
 * NOMBRE D'OCTETS QUI FORMENT DES CARACTÈRES UTF-8 COMPLETS au début de `octets`.
 *
 * Le journal est relu pendant que le CLI l'écrit : une lecture peut s'arrêter au milieu d'un « é »
 * (2 octets) ou d'un emoji (4). Décodé seul, ce morceau devenait « � », puis le reste « � » à la
 * lecture suivante — et `tailJournalOnce`, qui recalcule la position depuis le texte décodé, la
 * plaçait au mauvais octet (`stdout-journal.utf8-coupe.test.ts`).
 *
 * Seule une séquence INCOMPLÈTE EN FIN est retenue (au plus 3 octets), pour la lecture suivante :
 * un octet invalide au milieu reste décodé tel quel, il n'attendra jamais de suite.
 */
export function octetsDeCaracteresComplets(octets: Buffer): number {
  const n = octets.length
  for (let recul = 1; recul <= Math.min(4, n); recul++) {
    const octet = octets[n - recul]!
    if ((octet & 0xc0) === 0x80) continue // octet de suite : la tête de séquence est plus haut
    // Longueur annoncée par la tête : 110xxxxx → 2, 1110xxxx → 3, 11110xxx → 4 ; ASCII ou tête
    // invalide → 1 (rien à attendre).
    const annoncee =
      octet >= 0xf8 ? 1 : octet >= 0xf0 ? 4 : octet >= 0xe0 ? 3 : octet >= 0xc0 ? 2 : 1
    return annoncee > recul ? n - recul : n
  }
  return n // que des octets de suite : invalides, le décodeur les rend en « � »
}

/** Décode la partie complète d'une lecture et rend la position juste après elle. */
function morceauDecode(octets: Buffer, offset: number): { text: string; next: number } {
  const complets = octetsDeCaracteresComplets(octets)
  return { text: octets.subarray(0, complets).toString('utf8'), next: offset + complets }
}

/** Lit les octets disponibles depuis `offset` (lecture bornée, sans charger tout le fichier). */
export function readChunkFrom(
  path: string,
  offset: number,
  maxBytes = 1_000_000
): { text: string; next: number } {
  if (!existsSync(path)) return { text: '', next: offset }
  const size = statSync(path).size
  if (size <= offset) return { text: '', next: offset }
  const length = Math.min(size - offset, maxBytes)
  const buffer = Buffer.allocUnsafe(length)
  const fd = openSync(path, 'r')
  try {
    const read = readSync(fd, buffer, 0, length, offset)
    return morceauDecode(buffer.subarray(0, read), offset)
  } finally {
    closeSync(fd)
  }
}

/**
 * Même lecture que `readChunkFrom`, mais sans bloquer le fil principal.
 * fix-ok: gels.jsonl (300 derniers) — 47 gels du process principal venaient de `readChunkFrom`
 * (openSync/readSync) appelé toutes les 120 ms par la boucle de `tailJsonLines`.
 */
export async function readChunkFromAsync(
  path: string,
  offset: number,
  maxBytes = 1_000_000
): Promise<{ text: string; next: number }> {
  let size: number
  try {
    size = (await statAsync(path)).size
  } catch {
    return { text: '', next: offset } // absent = vide, comme readChunkFrom
  }
  if (size <= offset) return { text: '', next: offset }
  const length = Math.min(size - offset, maxBytes)
  const handle = await ouvrirAsync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    return morceauDecode(buffer.subarray(0, bytesRead), offset)
  } finally {
    await handle.close()
  }
}

/**
 * Découpe un flux en LIGNES COMPLÈTES : renvoie les lignes terminées + le reste partiel à garder
 * pour le prochain tour (le CLI peut être interrompu au milieu d'une ligne).
 */
export function splitCompleteLines(buffered: string): { lines: string[]; rest: string } {
  const parts = buffered.split('\n')
  const rest = parts.pop() ?? ''
  return { lines: parts.filter((line) => line.trim().length > 0), rest }
}

/** Les deux noms de la sortie d'erreur rangée à côté d'un journal (relais Windows, lancement survivable). */
function sortiesDErreurDuJournal(path: string): string[] {
  const chemins = [`${path}.stderr.log`]
  if (path.endsWith('.stdout.jsonl')) chemins.push(path.replace(/\.stdout\.jsonl$/, '.stderr.log'))
  return chemins
}

/**
 * Suit le journal et livre chaque ligne complète à `onLine`. S'arrête quand `isComplete()` est vrai
 * (après avoir drainé ce qui restait) ou sur abort. Rend l'offset atteint pour une reprise.
 *
 * C'est aussi là que le journal perd les valeurs du coffre (`masquage-sur-disque.ts`) : c'est le
 * processus de l'agent qui l'écrit, et ce suivi est le seul endroit d'Autowin qui voit passer chacune
 * de ses lignes, pour tous les moteurs. Une ligne qui porte une valeur fait corriger le fichier sur
 * place dès sa lecture, sans changer sa taille ; la sortie d'erreur l'est à la fin de l'appel.
 */
export async function tailJsonLines(
  path: string,
  onLine: (line: string) => void,
  options: TailOptions = {}
): Promise<TailResult> {
  const pollMs = Math.min(Math.max(options.pollMs ?? 120, 20), 500)
  let offset = options.from ?? 0
  let buffered = ''
  // Octet du journal où commence `buffered` : la zone à corriger quand une ligne porte une valeur.
  let debutTampon = offset
  const livrer = async (lines: string[], reste: string): Promise<void> => {
    let motifs: MotifsDeMasquage | undefined
    let aMasquer = false
    for (const line of lines) {
      onLine(line)
      if (aMasquer) continue
      motifs ??= motifsDuCoffre()
      aMasquer = contientUneValeur(line, motifs)
    }
    if (aMasquer && motifs) await masquerFichierSansEchec(path, motifs, debutTampon)
    debutTampon = offset - Buffer.byteLength(reste, 'utf8')
  }
  for (;;) {
    if (options.signal?.aborted) return { offset, stopped: true }
    const { text, next } = await readChunkFromAsync(path, offset)
    offset = next
    if (text) {
      buffered += text
      const { lines, rest } = splitCompleteLines(buffered)
      buffered = rest
      await livrer(lines, rest)
    }
    // Fin : on drainait déjà ci-dessus, donc si le producteur a fini ET qu'il ne reste rien → stop.
    if (options.isComplete?.()) {
      const tailEnd = await readChunkFromAsync(path, offset)
      offset = tailEnd.next
      if (tailEnd.text) {
        const { lines, rest } = splitCompleteLines(buffered + tailEnd.text)
        buffered = rest
        await livrer(lines, rest)
      }
      // Dernière ligne sans `\n` (process tué net).
      if (buffered.trim()) await livrer([buffered.trim()], '')
      const motifs = motifsDuCoffre()
      if (motifs.liste.length > 0) {
        for (const sortie of sortiesDErreurDuJournal(path))
          await masquerFichierSansEchec(sortie, motifs)
      }
      return { offset, stopped: false }
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs)) // sleep-ok: poll borné ≤500ms
  }
}

/** Fragments du flux et comptes de pensée : l'immense majorité des lignes, sans rien à en lire. */
export function estFragmentDeFlux(ligne: string): boolean {
  return (
    ligne.startsWith('{"type":"stream_event"') ||
    ligne.startsWith('{"type":"system","subtype":"thinking_tokens"')
  )
}

/**
 * Lit ce qui est DÉJÀ écrit depuis `from`, JUSQU'AU BOUT, sans attendre la suite.
 *
 * `tailJsonLines` suit un fichier vivant ; au redémarrage on veut l'inverse : rattraper l'existant
 * puis rendre la main. Sépare le rattrapage du suivi, qui n'ont pas la même fin.
 *
 * Il ne lisait qu'UN morceau de 1 Mo : après une nuit de travail (25 Mo), le récapitulatif montrait
 * des gestes vieux de six heures (2026-12-25). Asynchrone, morceau par morceau : lire ces dizaines de
 * Mo d'une traite figerait le démarrage.
 */
export async function tailJournalOnce(
  path: string,
  from: number,
  onLine: (line: string) => void
): Promise<{ offset: number; lines: number }> {
  let offset = from
  let reste = ''
  let total = 0
  let motifs: MotifsDeMasquage | undefined
  let aMasquer = false
  for (;;) {
    const { text, next } = await readChunkFromAsync(path, offset)
    if (next === offset) break
    offset = next
    const { lines, rest } = splitCompleteLines(reste + text)
    reste = rest
    total += lines.length
    for (const line of lines) {
      onLine(line)
      if (aMasquer) continue
      motifs ??= motifsDuCoffre()
      aMasquer = contientUneValeur(line, motifs)
    }
  }
  // Même correction que le suivi (`tailJsonLines`), sans faire attendre ce rattrapage : ces lignes
  // ont été écrites pendant que l'app était fermée, personne ne les a encore nettoyées.
  if (aMasquer && motifs) void masquerFichierSansEchec(path, motifs, from)
  // La ligne partielle n'est PAS consommée : son offset reste devant elle, pour que la prochaine
  // lecture la reprenne entière plutôt que coupée en deux.
  return { offset: offset - Buffer.byteLength(reste, 'utf8'), lines: total }
}
