import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
  statSync
} from 'node:fs'
import { appendFile, mkdir, open, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import {
  fusionnerGestes,
  gestesDuTexte,
  type GestesDesTours,
  type GestesDuTour
} from '../../shared/gestes-agent'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * Journal de TOUR (append-only, une ligne JSON par événement) — socle de la survie niveau 2 :
 * la sortie d'un run vit dans un FICHIER, pas seulement dans un pipe mémoire. L'app peut donc
 * REJOUER au démarrage ce qui a été produit pendant qu'elle était fermée, et repérer les tours
 * restés inachevés (aucun `done`/`cancelled` écrit).
 *
 * Robustesse assumée : un crash en pleine écriture laisse une ligne tronquée → la relecture IGNORE
 * les lignes illisibles au lieu d'échouer (sinon un octet corrompu perdrait tout le tour).
 */

export interface TurnJournalEvent {
  /** Type d'événement (delta, command, result, done, cancelled…). */
  kind: string
  [key: string]: unknown
}

export interface UnfinishedTurn {
  conversationId: string
  turnId: string
  events: number
  updatedAt: number
}

/**
 * Événements qui CLÔTURENT un tour : leur présence signifie « rien à reprendre ».
 *
 * `failed` est le vocabulaire du STORE (`applyTurnEvent`), `error` celui du flux d'événements du
 * pilote. Les deux doivent figurer ici : un tour échoué dont le journal porte `failed` restait sinon
 * « inachevé » à jamais et la reprise automatique le rejouait à chaque démarrage — un tour ZOMBIE
 * (constaté en réel le 2026-07-29 sur une erreur d'API répétée).
 */
const TERMINAL_KINDS = new Set(['done', 'cancelled', 'error', 'failed'])

/**
 * FENÊTRE DE CONSERVATION UNIQUE des journaux — 7 jours.
 *
 * Elle vit ICI parce que c'est le journal de tour qui CITE les autres fichiers (il porte le lien vers
 * la sortie brute du CLI). Les sorties brutes partaient à 3 jours (`journal-gc.ts`) : du 4e au 7e jour,
 * un tour restait lisible en renvoyant vers un fichier déjà supprimé — une trace qui promet une preuve
 * disparue. Une seule durée décide donc des deux purges, et c'est la PLUS LONGUE qui gagne : la
 * supprimer plus tôt ne libérerait que quelques Mo au prix du diagnostic de la semaine écoulée.
 */
export const JOURNAL_RETENTION_MS = 7 * 24 * 3_600_000

/** Nom de fichier sûr (un id de conversation/tour ne doit jamais s'échapper du dossier). */
function safeSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9._-]/g, '_')
  if (!cleaned || cleaned === '.' || cleaned === '..') throw new Error('identifiant de journal invalide')
  return cleaned.slice(0, 120)
}

export function turnJournalPath(root: string, conversationId: string, turnId: string): string {
  return join(root, safeSegment(conversationId), `${safeSegment(turnId)}.jsonl`)
}

/**
 * ÉCRITURE PAR LOTS — un tour de chat, ce sont ~300 deltas ; un `mkdirSync` + un `appendFileSync`
 * SYNCHRONES par delta bloquaient le process MAIN autant de fois, pendant le streaming.
 *
 * Deux économies :
 *  - plus aucun appel synchrone : le dossier se crée hors du fil, avec chaque lot ;
 *  - les événements NON terminaux s'accumulent dans un tampon vidé par lots (`FLUSH_EVERY`) ou par un
 *    délai court (`FLUSH_DELAY_MS`) ; un événement terminal (`done`/`error`/`cancelled`/`failed`)
 *    part aussitôt, tampon + événement d'un seul coup.
 *
 * Le prix assumé, en cas de mort brutale du process, est décrit avec l'écriture hors du fil, plus bas.
 */
const FLUSH_EVERY = 64
const FLUSH_DELAY_MS = 250
const ensuredDirs = new Set<string>()
const pending = new Map<string, string[]>()
const timers = new Map<string, ReturnType<typeof setTimeout>>()

/**
 * HORS DU FIL PRINCIPAL — pourquoi l'écriture courante est ASYNCHRONE.
 *
 * Mesure du 2026-09-09 (`gels.jsonl`, 15:38:48 → 15:39:14) : TROIS `appendFileSync` de journal ont
 * bloqué 10 003, 10 007 et 10 004 ms d'affilée sur des fichiers de quelques Ko. Le volume n'y était
 * pour rien, le SSD non plus (420 ms au pire sur 675 relevés) : l'appel attendait au-dessus du disque, et comme
 * l'écriture vivait sur le fil qui dessine l'interface, l'app est restée figée ~26 s, jusqu'à la
 * fermeture forcée. Une telle attente ne doit pas pouvoir geler l'interface : l'écriture courante
 * part donc sur le pool d'I/O de Node.
 *
 * La CLÔTURE d'un tour (`done`/`error`/`cancelled`/`failed`) part elle aussi hors du fil, AUSSITÔT,
 * sans attendre le lot (2026-11-28) : écrite en bloquant, elle a figé la fenêtre 1,6 s le 25/11 à
 * 20:03 (`gels.jsonl`, `appendFileSync` appelé par `appendTurnEvent` à la clôture). Une clôture en
 * route est déjà une clôture pour tous les lecteurs de ce processus : `readTurnJournal`, les
 * inventaires (`toursEnMemoireSeulement`, et la relecture complète quand la queue du disque ne la
 * montre pas encore) et le refus des doublons recollent la mémoire. Seul reste SYNCHRONE l'arrêt de
 * l'app (`flushAllTurnJournals`, appelé dans `before-quit`, qui est synchrone) : il pose tout ce qui
 * n'est pas encore sur le disque, clôtures comprises.
 *
 * Les INVENTAIRES ne vident plus les tampons (2026-11-05 : 90 s de fenêtre figée en une
 * matinée, `appendFileSync` appelé par `flushAllTurnJournals` depuis chaque inventaire) : ils
 * recollent la mémoire, et le ménage saute un journal en cours d'écriture.
 *
 * ORDRE et COMPLÉTUDE : une seule boucle d'écriture par journal (`chaines`), qui pose toujours la
 * TÊTE de `enVol` ; les lignes y restent lisibles tant qu'elles ne sont pas sur le disque —
 * `readTurnJournal` recolle disque + en vol + tampon, donc une relecture ne rend jamais un tour
 * tronqué. Une écriture refusée garde ses lignes en tête : la suivante les pose d'abord, dans l'ordre.
 *
 * Le prix assumé : une mort BRUTALE du process (pas une fermeture, qui vide tout) perd ce qui n'est
 * pas encore posé, quelques millisecondes en temps normal, la durée du mur quand le disque cale —
 * clôture comprise : le tour repasse alors « inachevé » au démarrage suivant, qui le reprend.
 */
const enVol = new Map<string, string[]>()
const chaines = new Map<string, Promise<void>>()

function ensureDir(dir: string): void {
  // Un dossier effacé sous nos pieds (GC, test) doit être recréé : la mémoire n'est pas une preuve.
  if (ensuredDirs.has(dir) && existsSync(dir)) return
  mkdirSync(dir, { recursive: true })
  ensuredDirs.add(dir)
}

/** Retire le délai de vidage armé sur ce journal (rien à faire s'il n'y en a pas). */
function annulerDelai(path: string): void {
  const timer = timers.get(path)
  if (timer !== undefined) {
    clearTimeout(timer)
    timers.delete(path)
  }
}

/** Sort le tampon du journal (rend [] s'il est vide) — le délai armé est annulé. */
function prendreTampon(path: string): string[] {
  annulerDelai(path)
  const lines = pending.get(path)
  if (!lines || lines.length === 0) return []
  pending.delete(path)
  return lines
}

/**
 * Écrit le tampon SANS bloquer le fil principal. Les lignes passent en `enVol` (donc toujours
 * relisibles) et n'en sortent qu'une fois posées sur le disque. Aucun appel synchrone, dossier
 * compris : un `existsSync` ou un `mkdirSync` attendrait le même disque que l'écriture.
 */
function flushPathAsync(path: string): void {
  const lines = prendreTampon(path)
  // Ajoutées à la file EN PLACE : la boucle en route reconnaît sa file pour n'en retirer que son lot.
  const file = enVol.get(path)
  if (file) file.push(...lines)
  else if (lines.length > 0) enVol.set(path, [...lines])
  // Une boucle déjà en route posera, à sa prochaine passe, les lignes qui viennent d'arriver. La
  // boucle part au tour de micro-tâches suivant, jamais dans cet appel : elle est inscrite avant
  // de pouvoir se retirer.
  if (chaines.has(path) || !enVol.get(path)?.length) return
  chaines.set(
    path,
    Promise.resolve().then(() => poserLaFile(path))
  )
}

/** Pose la file d'un journal, lot après lot, jusqu'à ce qu'elle soit vide ou refusée. */
async function poserLaFile(path: string): Promise<void> {
  for (let file = enVol.get(path); file && file.length > 0; file = enVol.get(path)) {
    const lot = file.length
    try {
      await mkdir(dirname(path), { recursive: true })
      await appendFile(path, file.slice(0, lot).join(''), 'utf8')
    } catch {
      // Échec d'écriture : les lignes RESTENT en tête de `enVol`, relisibles ; la prochaine écriture
      // de ce journal les pose d'abord, et l'arrêt de l'app en synchrone. Se taire, jamais perdre.
      break
    }
    // L'arrêt a pu reprendre ces lignes pendant l'écriture : on ne retire que de la file posée.
    if (enVol.get(path) === file) {
      file.splice(0, lot)
      if (file.length === 0) enVol.delete(path)
    }
  }
  chaines.delete(path)
}

/**
 * Écrit le journal TOUT DE SUITE, en bloquant — réservé à l'arrêt de l'app. Une ligne dont
 * l'écriture était déjà en route peut alors être posée deux fois : un doublon, préféré à une clôture
 * perdue (même choix que `flushConversationFileTraces`).
 */
function flushPathSync(path: string): void {
  const restant = enVol.get(path) ?? []
  const lines = [...restant, ...prendreTampon(path)]
  if (lines.length === 0) return
  enVol.delete(path)
  ensureDir(dirname(path))
  appendFileSync(path, lines.join(''), 'utf8')
}

/** Vide le tampon d'un journal sur disque, en bloquant (rien à faire s'il est vide). */
export function flushTurnJournal(root: string, conversationId: string, turnId: string): void {
  flushPathSync(turnJournalPath(root, conversationId, turnId))
}

/** Vide TOUS les tampons (arrêt de l'app : rien ne doit rester en mémoire). */
export function flushAllTurnJournals(): void {
  const chemins = new Set([...pending.keys(), ...enVol.keys()])
  for (const path of chemins) flushPathSync(path)
}

/**
 * Attend que les écritures en vol soient posées sur le disque.
 * Sert aux TESTS et à tout appelant qui doit constater le fichier — pas au chemin de production,
 * dont tout l'intérêt est justement de ne pas attendre.
 */
export async function attendreEcrituresJournal(): Promise<void> {
  while (chaines.size > 0 || prelectures.size > 0) {
    await Promise.all([...chaines.values(), ...prelectures.values()])
  }
}

/**
 * Signature d'une clôture : ce qui la rend DISCERNABLE d'une autre (l'horodatage, lui, change à
 * chaque tentative et ne doit pas servir à distinguer deux fois le même refus).
 */
function signatureCloture(event: TurnJournalEvent): string {
  const { at: _at, ...reste } = event
  return JSON.stringify(reste)
}

/**
 * LES CLÔTURES DÉJÀ SUR LE DISQUE, CONNUES SANS RELIRE (2026-11-05).
 *
 * `clotureDejaEcrite` relisait le journal ENTIER en bloquant avant chaque clôture : 37 s de fenêtre
 * figée en 15 appels, la matinée du 05/11 (`gels.jsonl`, `turn-journal.ts:231`). Au premier événement
 * d'un journal, ce processus le PRÉLIT hors du fil (`prelireClotures`) et retient ses clôtures ; il y
 * ajoute celles qu'il pose lui-même. Un tour dure bien plus que cette lecture : à sa clôture, le
 * doublon se juge en mémoire. Prélecture pas encore rentrée (clôture sans événement avant, ou en plein
 * mur) : la relecture bloquante d'avant reste le filet, le doublon est toujours refusé.
 */
const cloturesSurDisque = new Map<string, Set<string>>()
const cloturesPosees = new Map<string, Set<string>>()
const prelectures = new Map<string, Promise<void>>()
/** Au-delà, les plus anciennes sont oubliées : leur clôture repassera simplement par le filet. */
const CLOTURES_CONNUES_MAX = 2_000

function retenir(table: Map<string, Set<string>>, path: string, signatures: Set<string>): void {
  const deja = table.get(path)
  if (deja) for (const signature of signatures) deja.add(signature)
  else table.set(path, signatures)
  if (table.size > CLOTURES_CONNUES_MAX) {
    const plusAncien = table.keys().next().value
    if (plusAncien !== undefined) table.delete(plusAncien)
  }
}

/** Un journal supprimé repart de zéro : ses anciennes clôtures ne doivent plus refuser la suivante. */
function oublierClotures(path: string): void {
  cloturesSurDisque.delete(path)
  cloturesPosees.delete(path)
}

function signaturesDesClotures(lignes: readonly string[]): Set<string> {
  const signatures = new Set<string>()
  for (const ligne of lignes) {
    const nette = ligne.trim()
    if (!nette) continue
    try {
      const parsed = JSON.parse(nette) as TurnJournalEvent
      if (parsed && typeof parsed.kind === 'string' && TERMINAL_KINDS.has(parsed.kind)) {
        signatures.add(signatureCloture(parsed))
      }
    } catch {
      /* ligne tronquée : elle ne prouve aucune clôture */
    }
  }
  return signatures
}

function prelireClotures(path: string): void {
  if (cloturesSurDisque.has(path) || prelectures.has(path)) return
  const lecture = readFile(path, 'utf8')
    .then(
      (texte) => signaturesDesClotures(texte.split('\n')),
      (erreur: NodeJS.ErrnoException) => (erreur.code === 'ENOENT' ? new Set<string>() : undefined)
    )
    .then((signatures) => {
      // Une lecture ratée autrement qu'un fichier absent ne prouve rien : le filet reste armé.
      if (signatures) retenir(cloturesSurDisque, path, signatures)
    })
    .finally(() => {
      prelectures.delete(path)
    })
  prelectures.set(path, lecture)
}

/** Vrai si ce tour porte DÉJÀ une clôture identique (même type, même erreur). */
function clotureDejaEcrite(path: string, event: TurnJournalEvent): boolean {
  const signature = signatureCloture(event)
  const memoire = [...(enVol.get(path) ?? []), ...(pending.get(path) ?? [])].slice(0, -1)
  const connues = cloturesSurDisque.get(path)
  if (connues) {
    return (
      connues.has(signature) ||
      Boolean(cloturesPosees.get(path)?.has(signature)) ||
      signaturesDesClotures(memoire).has(signature)
    )
  }
  const surDisque = existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []
  for (const ligne of [...surDisque, ...memoire]) {
    const trimmed = ligne.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as TurnJournalEvent
      if (!parsed || typeof parsed.kind !== 'string') continue
      if (!TERMINAL_KINDS.has(parsed.kind)) continue
      if (signatureCloture(parsed) === signature) return true
    } catch {
      /* ligne tronquée : elle ne prouve aucune clôture */
    }
  }
  return false
}

/** Append d'un événement (crée l'arborescence au besoin, écrit par LOTS). */
export function appendTurnEvent(
  root: string,
  conversationId: string,
  turnId: string,
  event: TurnJournalEvent
): void {
  const path = turnJournalPath(root, conversationId, turnId)
  const lines = pending.get(path) ?? []
  /*
   * HORODATAGE AU POINT DE PASSAGE UNIQUE. Les émetteurs de fin de tour (`failed`, `resumed`
   * via orchestrate-turn-persistence / run-pilot-chat) ne posent pas `at` : mesuré le 2026-09-12
   * sur 1 381 journaux, 1 036 `failed` sur 1 099 et 1 094 `resumed` sur 1 223 étaient indatables,
   * donc impossibles à replacer dans la chronologie du fil. On complète ici plutôt que chez chaque
   * appelant ; un `at` déjà fourni (tests, rejeu) est respecté tel quel.
   */
  const horodate = typeof event.at === 'number' ? event : { ...event, at: Date.now() }
  lines.push(`${JSON.stringify(horodate)}\n`)
  pending.set(path, lines)
  if (!TERMINAL_KINDS.has(event.kind)) prelireClotures(path)
  if (TERMINAL_KINDS.has(event.kind)) {
    // CLÔTURE IDEMPOTENTE. Le contrat en tête de ce fichier dit « un événement terminal par tour » ;
    // dans les faits un refus de reprise annoncé DÉFINITIF revenait à chaque démarrage et réécrivait
    // le MÊME `failed` (92 fois dans un seul journal, mesuré le 2026-09-12). Une clôture identique
    // déjà présente n'apporte aucune information : on la refuse au lieu de l'empiler.
    if (clotureDejaEcrite(path, horodate)) {
      // Un tampon vide laissé en place ferait passer ce journal pour « en cours d'écriture » : le
      // ménage ne le supprimerait plus.
      lines.pop()
      if (lines.length === 0) pending.delete(path)
      if (process.env.VITEST || process.env.NODE_ENV === 'test') {
        throw new Error(
          `journal de tour : clôture « ${event.kind} » déjà écrite pour ce tour, seconde écriture refusée`
        )
      }
      return
    }
    // Clôture du tour : elle part TOUT DE SUITE, derrière l'écriture en route, sans tenir le fil.
    flushPathAsync(path)
    retenir(cloturesPosees, path, new Set([signatureCloture(horodate)]))
    return
  }
  if (lines.length >= FLUSH_EVERY) {
    flushPathAsync(path)
    return
  }
  if (!timers.has(path)) {
    const timer = setTimeout(() => flushPathAsync(path), FLUSH_DELAY_MS)
    timer.unref?.()
    timers.set(path, timer)
  }
}

/** Relit un journal ; ignore les lignes illisibles (tronquées par un crash). */
export function readTurnJournal(
  root: string,
  conversationId: string,
  turnId: string
): TurnJournalEvent[] {
  const path = turnJournalPath(root, conversationId, turnId)
  // Un tampon non encore vidé, et une ligne encore EN VOL vers le disque, font PARTIE du journal :
  // les omettre rendrait un tour tronqué à la reprise — le seul coût que le lotissement n'a pas le
  // droit d'avoir. On recolle donc disque + en vol + tampon, sans forcer d'écriture bloquante.
  const memoire = [...(enVol.get(path) ?? []), ...(pending.get(path) ?? [])]
  const surDisque = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (!surDisque && memoire.length === 0) return []
  const out: TurnJournalEvent[] = []
  for (const line of [...surDisque.split('\n'), ...memoire]) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as TurnJournalEvent
      if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') out.push(parsed)
    } catch {
      // ligne tronquée/corrompue → on saute, le reste du tour reste exploitable
    }
  }
  return out
}

/** Un tour est TERMINÉ si son journal contient un événement terminal. */
export function isTurnFinished(events: readonly TurnJournalEvent[]): boolean {
  return events.some((event) => TERMINAL_KINDS.has(event.kind))
}

/**
 * Tours restés INACHEVÉS (à rejouer/reprendre au démarrage), les plus récents d'abord.
 * Racine absente → [] (aucun journal, comportement historique).
 */
/** Taille du bloc de queue relu : un événement terminal est court, quelques Ko suffisent. */
const QUEUE_OCTETS = 8_192

/**
 * Le tour est-il TERMINÉ, sans lire tout son journal ? `undefined` = indéterminé, il faut le lire.
 *
 * Mesure du 2026-09-05 (`gels.jsonl`) : l'inventaire des tours inachevés a bloqué l'application
 * 2124 ms, dont 1730 ms dans 946 `readFileSync` — un journal ENTIER ouvert et analysé ligne à ligne
 * par tour, pour n'en retenir qu'une poignée. Or un événement terminal vide le tampon
 * AUSSITÔT, derrière ce qui est en route (voir `TERMINAL_KINDS` dans `appendTurnEvent`) : il est donc
 * en FIN de fichier une fois posé ; tant qu'il est en route, la relecture complète le trouve en mémoire.
 *
 * On relit ce seul bloc final. La première ligne du bloc est jetée quand elle peut être coupée par
 * la troncature de lecture — juger sur une ligne incomplète serait deviner. Et toute incertitude
 * (fichier vide, queue illisible, aucun événement exploitable) rend `undefined` : on retombe alors
 * sur la lecture complète, jamais sur une conclusion optimiste. Un tour déclaré terminé à tort ne
 * serait plus jamais repris — c'est exactement la perte que la survie niveau 2 doit empêcher.
 */
/*
 * fix-ok: 2026-09-17 18:59, `ipc:runs:unfinishedTurns` 1,48 s dont 986 `openSync` (1 218 ms) — la
 * queue de chaque journal TERMINÉ était rouverte à chaque appel. Un terminé reste terminé tant que
 * le fichier ne bouge pas : on retient ce verdict (et lui seul) avec la taille et la date vues.
 */
const termineConnus = new Map<string, { taille: number; mtimeMs: number }>()

function journalTermineParLaQueue(path: string): boolean | undefined {
  let fd: number | undefined
  try {
    const etat = statSync(path)
    const taille = etat.size
    if (taille === 0) return undefined
    const connu = termineConnus.get(path)
    if (connu && connu.taille === taille && connu.mtimeMs === etat.mtimeMs) return true
    fd = openSync(path, 'r')
    const debut = Math.max(0, taille - QUEUE_OCTETS)
    const tampon = Buffer.allocUnsafe(taille - debut)
    const lus = readSync(fd, tampon, 0, tampon.length, debut)
    const lignes = tampon.subarray(0, lus).toString('utf8').split('\n')
    // Le bloc commence au milieu du fichier : sa première ligne est peut-être coupée en deux.
    if (debut > 0) lignes.shift()
    let vuUnEvenement = false
    for (const ligne of lignes) {
      const nette = ligne.trim()
      if (!nette) continue
      try {
        const evenement = JSON.parse(nette) as TurnJournalEvent
        if (!evenement || typeof evenement.kind !== 'string') continue
        vuUnEvenement = true
        if (TERMINAL_KINDS.has(evenement.kind)) {
          termineConnus.set(path, { taille, mtimeMs: etat.mtimeMs })
          return true
        }
      } catch {
        // Ligne tronquée par un crash : la queue ne conclut plus rien de fiable.
        return undefined
      }
    }
    // Des événements lisibles jusqu'au bout, aucun terminal : le tour est bien en vol.
    return vuUnEvenement && debut === 0 ? false : undefined
  } catch {
    return undefined
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        /* fermeture best-effort : un descripteur déjà clos ne doit rien casser */
      }
    }
  }
}

/** Les journaux qui ont encore des lignes en mémoire ou une écriture en vol, en chemins résolus. */
function journauxEnCoursDEcriture(): Set<string> {
  return new Set(
    [...pending.keys(), ...enVol.keys(), ...chaines.keys()].map((path) => resolve(path))
  )
}

/**
 * Les tours qui n'ont encore AUCUN fichier, seulement des lignes en mémoire. Avant, chaque
 * inventaire vidait tous les tampons en bloquant pour que le disque les montre ; il les lit ici.
 * `vus` = chemins résolus déjà trouvés sur le disque : leurs lignes en mémoire y sont déjà recollées.
 */
function toursEnMemoireSeulement(root: string, vus: ReadonlySet<string>): UnfinishedTurn[] {
  const racine = resolve(root)
  const out: UnfinishedTurn[] = []
  for (const path of new Set([...enVol.keys(), ...pending.keys()])) {
    const absolu = resolve(path)
    if (vus.has(absolu)) continue
    const morceaux = relative(racine, absolu).split(sep)
    if (morceaux.length !== 2 || morceaux[0] === '..' || !morceaux[1].endsWith('.jsonl')) continue
    const events: TurnJournalEvent[] = []
    for (const ligne of [...(enVol.get(path) ?? []), ...(pending.get(path) ?? [])]) {
      try {
        const parsed = JSON.parse(ligne) as TurnJournalEvent
        if (parsed && typeof parsed.kind === 'string') events.push(parsed)
      } catch {
        /* ligne illisible : ignorée, comme à la relecture */
      }
    }
    if (events.length === 0 || isTurnFinished(events)) continue
    out.push({
      conversationId: morceaux[0],
      turnId: morceaux[1].slice(0, -'.jsonl'.length),
      events: events.length,
      updatedAt: Date.now()
    })
  }
  return out
}

export function listUnfinishedTurns(root: string): UnfinishedTurn[] {
  // Un tour qui n'existe encore qu'en mémoire est recollé à la fin, sans vider les tampons en
  // bloquant : un tour en vol reste visible, donc repris.
  const found: UnfinishedTurn[] = []
  const vus = new Set<string>()
  for (const conversationId of existsSync(root) ? readdirSync(root) : []) {
    const dir = join(root, conversationId)
    let entries: string[]
    try {
      if (!statSync(dir).isDirectory()) continue
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const file of entries) {
      if (!file.endsWith('.jsonl')) continue
      vus.add(resolve(dir, file))
      const turnId = file.slice(0, -'.jsonl'.length)
      // La FIN du journal suffit presque toujours à trancher, et elle coûte un bloc au lieu du
      // fichier entier. Les tours terminés — l'immense majorité — ne sont donc plus jamais ouverts
      // en entier ; seuls les tours réellement en vol, ou les queues douteuses, sont relus.
      if (journalTermineParLaQueue(join(dir, file)) === true) continue
      const events = readTurnJournal(root, conversationId, turnId)
      if (events.length === 0 || isTurnFinished(events)) continue
      found.push({
        conversationId,
        turnId,
        events: events.length,
        updatedAt: statSync(join(dir, file)).mtimeMs
      })
    }
  }
  found.push(...toursEnMemoireSeulement(root, vus))
  return found.sort((a, b) => b.updatedAt - a.updatedAt)
}

/*
 * INVENTAIRE NON BLOQUANT, pour le canal IPC de démarrage.
 *
 * fix-ok: 2026-09-17 18:59, `ipc:runs:unfinishedTurns` 1,48 s à l'ouverture dont 986 `openSync` —
 * la mémoire `termineConnus` est vide au premier appel, donc la version synchrone rouvre encore
 * chaque journal. Même logique, mêmes verdicts, mais toutes les E/S passent par `fs/promises` :
 * la fenêtre n'est plus figée pendant le parcours. Les tampons ne sont plus vidés en bloquant
 * Un tour en vol pas encore sur disque est recollé depuis la mémoire.
 */
async function journalTermineParLaQueueAsync(path: string): Promise<boolean | undefined> {
  let fichier: Awaited<ReturnType<typeof open>> | undefined
  try {
    const etat = await stat(path)
    const taille = etat.size
    if (taille === 0) return undefined
    const connu = termineConnus.get(path)
    if (connu && connu.taille === taille && connu.mtimeMs === etat.mtimeMs) return true
    fichier = await open(path, 'r')
    const debut = Math.max(0, taille - QUEUE_OCTETS)
    const tampon = Buffer.allocUnsafe(taille - debut)
    const { bytesRead } = await fichier.read(tampon, 0, tampon.length, debut)
    const lignes = tampon.subarray(0, bytesRead).toString('utf8').split('\n')
    if (debut > 0) lignes.shift()
    let vuUnEvenement = false
    for (const ligne of lignes) {
      const nette = ligne.trim()
      if (!nette) continue
      try {
        const evenement = JSON.parse(nette) as TurnJournalEvent
        if (!evenement || typeof evenement.kind !== 'string') continue
        vuUnEvenement = true
        if (TERMINAL_KINDS.has(evenement.kind)) {
          termineConnus.set(path, { taille, mtimeMs: etat.mtimeMs })
          return true
        }
      } catch {
        return undefined
      }
    }
    return vuUnEvenement && debut === 0 ? false : undefined
  } catch {
    return undefined
  } finally {
    await fichier?.close().catch(() => undefined)
  }
}

async function readTurnJournalAsync(path: string): Promise<TurnJournalEvent[]> {
  const memoire = [...(enVol.get(path) ?? []), ...(pending.get(path) ?? [])]
  const surDisque = await readFile(path, 'utf8').catch(() => '')
  const out: TurnJournalEvent[] = []
  for (const line of [...surDisque.split('\n'), ...memoire]) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as TurnJournalEvent
      if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') out.push(parsed)
    } catch {
      // ligne tronquée/corrompue → on saute, comme `readTurnJournal`
    }
  }
  return out
}

/**
 * GESTES PROPRES DE L'AGENT, POUR TOUTES LES DEMANDES D'UNE CONVERSATION, EN UN APPEL.
 *
 * Le fil des demandes (onglet Graph) affiche ces gestes sur CHAQUE ligne. Les lire depuis l'écran
 * coûterait un journal entier copié par demande, à chaque rafraîchissement (chaque seconde en
 * direct). On résume ici : un `stat` par journal, et seul un fichier dont la date ou la taille a
 * bougé est relu et décodé. Les lignes encore en tampon mémoire (la demande en cours) s'ajoutent
 * sans passer par le cache, puisqu'elles ne sont pas encore sur disque.
 */
const CACHE_GESTES_MAX = 4_000
const cacheGestes = new Map<string, { mtimeMs: number; taille: number; gestes: GestesDuTour }>()

export async function resumerGestesDesTours(
  root: string,
  conversationId: string
): Promise<GestesDesTours> {
  const dossier = join(root, safeSegment(conversationId))
  let fichiers: string[]
  try {
    fichiers = (await readdir(dossier)).filter((nom) => nom.endsWith('.jsonl'))
  } catch {
    // Dossier absent : aucun journal SUR DISQUE. Le dossier n'est créé qu'à la première écriture,
    // donc une demande qui démarre n'a encore que des lignes en mémoire, comptées plus bas.
    fichiers = []
  }
  const resultat: GestesDesTours = {}
  for (const fichier of fichiers) {
    const chemin = join(dossier, fichier)
    let gestes: GestesDuTour | undefined
    try {
      const info = await stat(chemin)
      const enCache = cacheGestes.get(chemin)
      if (enCache && enCache.mtimeMs === info.mtimeMs && enCache.taille === info.size) {
        gestes = enCache.gestes
      } else {
        gestes = gestesDuTexte(await readFile(chemin, 'utf8'))
        cacheGestes.delete(chemin)
        cacheGestes.set(chemin, { mtimeMs: info.mtimeMs, taille: info.size, gestes })
        if (cacheGestes.size > CACHE_GESTES_MAX) {
          const plusAncien = cacheGestes.keys().next().value
          if (plusAncien !== undefined) cacheGestes.delete(plusAncien)
        }
      }
    } catch {
      continue
    }
    const memoire = [...(enVol.get(chemin) ?? []), ...(pending.get(chemin) ?? [])]
    if (memoire.length > 0) gestes = fusionnerGestes(gestes, gestesDuTexte(memoire.join('\n')))
    if (Object.keys(gestes).length > 0) resultat[fichier.slice(0, -'.jsonl'.length)] = gestes
  }
  // Une demande qui vient de démarrer peut n'avoir encore QUE des lignes en mémoire, aucun fichier.
  // `join(dossier, '')` ne finit PAS par un séparateur : le nom gardait un « \ » de tête et la
  // demande en cours était écartée. Le préfixe se prend sur un vrai chemin de fichier du dossier.
  const prefixe = join(dossier, 'x').slice(0, -1)
  for (const chemin of new Set([...enVol.keys(), ...pending.keys()])) {
    if (!chemin.startsWith(prefixe) || !chemin.endsWith('.jsonl')) continue
    const fichier = chemin.slice(prefixe.length)
    if (fichiers.includes(fichier) || fichier.includes('/') || fichier.includes('\\')) continue
    const gestes = gestesDuTexte(
      [...(enVol.get(chemin) ?? []), ...(pending.get(chemin) ?? [])].join('\n')
    )
    if (Object.keys(gestes).length > 0) resultat[fichier.slice(0, -'.jsonl'.length)] = gestes
  }
  return resultat
}

/** Version non bloquante de `readTurnJournal` : mêmes tampons mémoire recollés au disque. */
export function readTurnJournalByIdAsync(
  root: string,
  conversationId: string,
  turnId: string
): Promise<TurnJournalEvent[]> {
  return readTurnJournalAsync(turnJournalPath(root, conversationId, turnId))
}

/** Version non bloquante de `listUnfinishedTurns` : même résultat, aucune E/S synchrone. */
export async function listUnfinishedTurnsAsync(root: string): Promise<UnfinishedTurn[]> {
  let conversations: string[]
  try {
    conversations = await readdir(root)
  } catch {
    conversations = []
  }
  const found: UnfinishedTurn[] = []
  const vus = new Set<string>()
  for (const conversationId of conversations) {
    const dir = join(root, conversationId)
    let entries: string[]
    try {
      if (!(await stat(dir)).isDirectory()) continue
      entries = await readdir(dir)
    } catch {
      continue
    }
    for (const file of entries) {
      if (!file.endsWith('.jsonl')) continue
      const path = join(dir, file)
      vus.add(resolve(path))
      if ((await journalTermineParLaQueueAsync(path)) === true) continue
      const events = await readTurnJournalAsync(path)
      if (events.length === 0 || isTurnFinished(events)) continue
      let updatedAt: number
      try {
        updatedAt = (await stat(path)).mtimeMs
      } catch {
        continue
      }
      found.push({
        conversationId,
        turnId: file.slice(0, -'.jsonl'.length),
        events: events.length,
        updatedAt
      })
    }
  }
  found.push(...toursEnMemoireSeulement(root, vus))
  return found.sort((a, b) => b.updatedAt - a.updatedAt)
}

/**
 * GC : supprime les journaux TERMINÉS plus vieux que `maxAgeMs` (défaut 7 j). Ne touche jamais un
 * tour inachevé (c'est précisément ce qu'on veut pouvoir reprendre). Renvoie le nombre supprimé.
 */
/*
 * REPRISE DU MENAGE, par racine de journaux.
 *
 * fix-ok: 25 gels « ipc:runs:unfinishedTurns (sync) » / 69 s — la cause mesuree est un scan complet
 * (462 dossiers, 1 376 fichiers, 141 Mo) execute en entier, en synchrone, a chaque ouverture. La
 * passe est desormais BORNEE ; sans curseur, une passe bornee repasserait indefiniment sur les memes
 * fichiers et ne solderait jamais l'arriere. La position est la derniere entree traitee, en ordre
 * stable ; une passe qui va au bout remet le curseur a zero.
 */
const curseursMenage = new Map<string, string>()

/** Bornes d'une passe de menage : au-dela, la passe s'arrete et reprendra la ou elle en etait. */
export interface BornesMenage {
  maxSuppressions?: number
  budgetMs?: number
}

export function pruneFinishedTurnJournals(
  root: string,
  maxAgeMs = JOURNAL_RETENTION_MS,
  now = Date.now(),
  bornes: BornesMenage = {}
): number {
  // Un journal qui a encore des lignes en mémoire ou une écriture en vol est en cours d'écriture : le
  // ménage le saute, au lieu de vider tous les tampons en bloquant avant.
  if (!existsSync(root)) return 0
  const enCours = journauxEnCoursDEcriture()
  const maxSuppressions = bornes.maxSuppressions ?? 200
  const echeance = Date.now() + (bornes.budgetMs ?? 150)
  const cleRacine = resolve(root)
  const reprise = curseursMenage.get(cleRacine) ?? ''
  let removed = 0
  let derniereEntree = ''
  let interrompue = false
  for (const conversationId of readdirSync(root).sort()) {
    if (interrompue) break
    const dir = join(root, conversationId)
    try {
      if (!statSync(dir).isDirectory()) continue
    } catch {
      continue
    }
    for (const file of readdirSync(dir).sort()) {
      if (!file.endsWith('.jsonl')) continue
      const position = `${conversationId}/${file}`
      if (position <= reprise) continue
      if (removed >= maxSuppressions || Date.now() > echeance) {
        interrompue = true
        break
      }
      derniereEntree = position
      const path = join(dir, file)
      const turnId = file.slice(0, -'.jsonl'.length)
      // L'ÂGE d'abord : c'est un statSync, alors que la lecture (flush + readFileSync + JSON.parse
      // ligne à ligne) coûte tout le fichier. Un journal frais n'est JAMAIS ouvert — il ne peut de
      // toute façon pas être supprimé.
      let stale: boolean
      try {
        stale = now - statSync(path).mtimeMs > maxAgeMs
      } catch {
        continue
      }
      if (!stale || enCours.has(resolve(path))) continue
      const events = readTurnJournal(root, conversationId, turnId)
      if (isTurnFinished(events)) {
        rmSync(path)
        oublierClotures(path)
        removed += 1
      }
    }
  }
  curseursMenage.set(cleRacine, interrompue ? derniereEntree : '')
  return removed
}

/**
 * Rend les tours INACHEVES tout de suite, et ne differe QUE le menage.
 *
 * Le canal `runs:unfinishedTurns` faisait le contraire : ~2,8 s de fenetre figee par ouverture, 69 s
 * cumulees sur 25 gels. Un tour en vol pas encore sur disque est recollé depuis la memoire
 * Jamais vide en bloquant. La verite rendue prime, le GC attend.
 * Le menage differe ne doit jamais jeter : hors du handler, un throw ne serait plus capture.
 */
export function listUnfinishedTurnsPuisMenage(
  root: string,
  options: {
    menage?: () => void
    planifier?: (tache: () => void) => void
  } = {}
): UnfinishedTurn[] {
  const liste = listUnfinishedTurns(root)
  planifierMenage(root, options)
  return liste
}

/** Variante NON bloquante pour le canal IPC de démarrage (cf. `listUnfinishedTurnsAsync`). */
export async function listUnfinishedTurnsPuisMenageAsync(
  root: string,
  options: {
    menage?: () => void
    planifier?: (tache: () => void) => void
  } = {}
): Promise<UnfinishedTurn[]> {
  const liste = await listUnfinishedTurnsAsync(root)
  planifierMenage(root, options)
  return liste
}

function planifierMenage(
  root: string,
  options: { menage?: () => void; planifier?: (tache: () => void) => void }
): void {
  const menage = options.menage ?? ((): void => void pruneFinishedTurnJournals(root))
  const planifier = options.planifier ?? ((tache: () => void): void => void setImmediate(tache))
  planifier(() => {
    try {
      menage()
    } catch {
      /* GC best-effort : jamais au prix du demarrage */
    }
  })
}

/**
 * Supprime TOUS les journaux de tour d'une conversation — appelé quand la conversation elle-même
 * disparaît. Sans cela, un dossier par conversation supprimée restait indéfiniment sur le disque :
 * le GC par âge (`pruneFinishedTurnJournals`) ne descend jamais jusqu'à retirer le dossier vide,
 * et un tour INACHEVÉ d'une conversation supprimée n'aurait de toute façon plus rien à reprendre.
 */
export function removeConversationTurnJournals(root: string, conversationId: string): boolean {
  const dir = join(root, safeSegment(conversationId))
  if (!existsSync(dir)) return false
  supprimerArbre(dir)
  const prefixe = resolve(dir) + sep
  for (const path of [...cloturesSurDisque.keys(), ...cloturesPosees.keys()]) {
    if (resolve(path).startsWith(prefixe)) oublierClotures(path)
  }
  return true
}

/**
 * Tous les tours JOURNALISÉS d'une conversation, du plus ancien au plus récent.
 *
 * Ajouté pour le dossier de preuve `/kaizen` : `readTurnJournal` exige un identifiant de tour, donc
 * aucune vue dérivée ne pouvait dire « montre-moi les derniers tours de cette conversation ».
 * Lecture seule stricte : aucun fichier créé, un dossier absent rend une liste vide.
 */
export function listConversationTurnIds(root: string, conversationId: string): string[] {
  try {
    const dir = join(root, safeSegment(conversationId))
    if (!existsSync(dir)) return []
    return readdirSync(dir)
      .filter((name) => name.endsWith('.jsonl'))
      .map((name) => ({ id: name.slice(0, -'.jsonl'.length), at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => a.at - b.at)
      .map(({ id }) => id)
  } catch {
    return []
  }
}

/** Les `maxTurns` DERNIERS tours d'une conversation, avec leurs événements. */
export function readConversationTurnJournals(
  root: string,
  conversationId: string,
  maxTurns = 3
): Array<{ turnId: string; events: TurnJournalEvent[] }> {
  return listConversationTurnIds(root, conversationId)
    .slice(-Math.max(0, maxTurns))
    .map((turnId) => ({ turnId, events: readTurnJournal(root, conversationId, turnId) }))
}
