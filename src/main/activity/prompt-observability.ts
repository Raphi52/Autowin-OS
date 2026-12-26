import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { appendFile, readdir, readFile } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join, sep } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import type { Message, Usage } from '../providers/types'
import type { PipelinePhase } from '../skills/skill-pipeline'
import type { TokenUsage } from '../../shared/token-usage'
import { remplacerContenuJoint } from './pieces-jointes-journal'

export interface PromptCallRecord {
  id: string
  /** Récupération Brain effectivement disponible au moment de construire cet appel. */
  brainTraceId?: string
  ts: string
  conversationId: string
  turnId: string
  iteration: number
  actor: string
  /** Phase d'execution reelle ; absente uniquement sur les anciens journaux. */
  phase?: PipelinePhase
  provider: string
  /** Modele demande a l'adaptateur, alias compris. */
  model?: string
  /** Modele concret rapporte par le provider apres execution. */
  resolvedModel?: string
  transport: string
  boundary: string
  limitation: string
  system?: string
  /**
   * Empreinte du prompt systeme, quand il est range a part (voir `dossierDesSystemes`).
   * Un enregistrement porte SOIT `system`, SOIT `systemRef` — `loadPromptCalls` rend toujours
   * `system` rempli, pour qu'aucun lecteur n'ait a connaitre ce rangement.
   */
  systemRef?: string
  /** F6 — décomposition du `system` en blocs nommés (skill/discipline/style/capacités/contexte). */
  systemBlocks?: { name: string; chars: number }[]
  /**
   * Décomposition du contexte poussé côté USER en blocs nommés (mémoire de session, mémoire
   * causale, empreinte du dépôt, savoir Brain, contexte collecté…). Ajouté le 2026-08-31 : ces
   * injections-là étaient concaténées dans le message utilisateur, donc indiscernables de ce que
   * l'humain avait écrit — l'Observatory les montrait sans jamais pouvoir les nommer.
   */
  contextBlocks?: { name: string; chars: number }[]
  messages: Message[]
  options: Record<string, unknown>
  response: string
  status?: 'completed' | 'failed'
  error?: string
  usage?: Usage
  durationMs?: number
  sessionId?: string
}

export function promptObservabilityRoot(): string {
  return join(ensureAutowinAppData(), 'prompt-observability')
}

function fileFor(conversationId: string, root: string): string {
  return join(root, `${conversationId.replace(/[^a-zA-Z0-9_-]/g, '_')}.jsonl`)
}

/**
 * LE PROMPT SYSTEME NE SE RECOPIE PLUS A CHAQUE APPEL.
 *
 * Mesure du 2026-09-12 sur les 25 plus gros journaux de ce poste : 2 487 appels, 213,6 Mo, dont
 * 136,7 Mo — 64 % — pour le SEUL champ `system`… qui ne compte que 44 versions DISTINCTES. Le
 * dossier entier pese 572 Mo. Ce poids se paie deux fois : a l'ecriture de chaque appel, et a chaque
 * lecture d'un journal.
 *
 * On range donc chaque version UNE fois, sous son empreinte, et l'appel ne garde qu'une reference.
 * Rien n'est perdu : `loadPromptCalls` reconstitue `system` a la lecture, donc aucun lecteur
 * existant ne change. Les enregistrements deja ecrits, qui portent `system` en clair, restent lus
 * tels quels — la migration est nulle.
 */
export function dossierDesSystemes(root: string): string {
  return join(root, 'systems')
}

/**
 * En dessous de cette taille, deduplicater coute plus cher que de recopier : un fichier de plus
 * sur le disque et une lecture de plus a la relecture, pour quelques centaines d'octets gagnes.
 */
const TAILLE_MINIMALE_DEDUPLICATION = 4096

/**
 * Les prompts systeme deja poses sur le disque pendant cette session — evite un `existsSync` par
 * appel. La cle porte le DOSSIER autant que l'empreinte : deux racines differentes (la vraie et
 * celle d'un test, ou deux profils) ne partagent pas leurs fichiers, et une memoire indexee sur la
 * seule empreinte ferait croire a la seconde qu'un fichier qu'elle n'a jamais ecrit existe.
 */
const systemesPoses = new Set<string>()

const cleDeSysteme = (root: string, empreinte: string): string => `${root}::${empreinte}`

/**
 * Range le prompt systeme a part et rend son empreinte — ou `undefined` s'il ne vaut pas la peine.
 *
 * Best-effort ASSUME : si l'ecriture echoue, on rend `undefined` et l'appelant recopie le prompt en
 * clair comme avant. Une trace d'observation ne doit jamais faire echouer un tour.
 */
function rangerLeSysteme(systeme: string, root: string): string | undefined {
  if (systeme.length < TAILLE_MINIMALE_DEDUPLICATION) return undefined
  try {
    const empreinte = createHash('sha256').update(systeme, 'utf8').digest('hex').slice(0, 32)
    if (systemesPoses.has(cleDeSysteme(root, empreinte))) return empreinte
    const dossier = dossierDesSystemes(root)
    const chemin = join(dossier, `${empreinte}.txt`)
    if (!existsSync(chemin)) {
      if (!existsSync(dossier)) mkdirSync(dossier, { recursive: true })
      writeFileSync(chemin, systeme, 'utf8')
    }
    systemesPoses.add(cleDeSysteme(root, empreinte))
    return empreinte
  } catch {
    return undefined
  }
}

/** Prompts systeme deja relus — 2 487 appels ne partagent que 44 versions : on ne les relit pas 2 487 fois. */
const systemesRelus = new Map<string, string>()

/**
 * Rend l'enregistrement AVEC son `system` en clair, qu'il soit range a part ou non.
 *
 * Une empreinte dont le fichier a disparu ne fait pas disparaitre l'appel : on garde la reference
 * VISIBLE plutot que de mentir par un prompt vide.
 */
function rehydraterLeSysteme(record: PromptCallRecord, root: string): PromptCallRecord {
  if (record.system !== undefined || !record.systemRef) return record
  const cle = cleDeSysteme(root, record.systemRef)
  const memoire = systemesRelus.get(cle)
  if (memoire !== undefined) return { ...record, system: memoire }
  try {
    const chemin = join(dossierDesSystemes(root), `${record.systemRef}.txt`)
    if (!existsSync(chemin)) return record
    const systeme = readFileSync(chemin, 'utf8')
    systemesRelus.set(cle, systeme)
    return { ...record, system: systeme }
  } catch {
    return record
  }
}

/**
 * Le chemin du journal d'une conversation, SANS le lire.
 *
 * Exposé pour la migration des traces au démarrage : elle a besoin de savoir si ce journal a bougé,
 * question à laquelle un `statSync` répond — là où l'ouvrir coûtait, sur ce poste, 1347 ms pour 283
 * conversations (mesure du 2026-09-05, `gels.jsonl`).
 */
export function cheminPromptCalls(
  conversationId: string,
  root = promptObservabilityRoot()
): string {
  return fileFor(conversationId, root)
}

const WINDOWS_1252_BYTES = new Map<string, number>([
  ['\u20ac', 0x80],
  ['\u201a', 0x82],
  ['\u0192', 0x83],
  ['\u201e', 0x84],
  ['\u2026', 0x85],
  ['\u2020', 0x86],
  ['\u2021', 0x87],
  ['\u02c6', 0x88],
  ['\u2030', 0x89],
  ['\u0160', 0x8a],
  ['\u2039', 0x8b],
  ['\u0152', 0x8c],
  ['\u017d', 0x8e],
  ['\u2018', 0x91],
  ['\u2019', 0x92],
  ['\u201c', 0x93],
  ['\u201d', 0x94],
  ['\u2022', 0x95],
  ['\u2013', 0x96],
  ['\u2014', 0x97],
  ['\u02dc', 0x98],
  ['\u2122', 0x99],
  ['\u0161', 0x9a],
  ['\u203a', 0x9b],
  ['\u0153', 0x9c],
  ['\u017e', 0x9e],
  ['\u0178', 0x9f]
])

function mojibakeScore(value: string): number {
  return (value.match(/(?:Ã.|Â.|â..|ð...)/g) ?? []).length
}

/**
 * Exportée pour le démarrage d'une étape (`orchestration-observability.ts`), qui écrit le prompt DÈS
 * le départ : le même texte que l'appel écrit à la fin, sinon le détail l'afficherait deux fois.
 */
export function restoreMisdecodedUtf8(value: string): string {
  const initialScore = mojibakeScore(value)
  if (initialScore === 0) return value

  const bytes: number[] = []
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0
    const byte = codePoint <= 0xff ? codePoint : WINDOWS_1252_BYTES.get(character)
    if (byte === undefined) return value
    bytes.push(byte)
  }

  try {
    const restored = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes))
    return mojibakeScore(restored) < initialScore ? restored : value
  } catch {
    return value
  }
}

function restoreObservedValue<T>(value: T): T {
  if (typeof value === 'string') return restoreMisdecodedUtf8(value) as T
  if (Array.isArray(value)) return value.map(restoreObservedValue) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, restoreObservedValue(entry)])
    ) as T
  }
  return value
}

/**
 * HORS DU FIL PRINCIPAL — pourquoi l'ecriture d'un appel modele est ASYNCHRONE.
 *
 * Un enregistrement porte le prompt systeme ENTIER, tous les messages et la reponse : mesure du
 * 2026-09-12 sur ce poste, 565 Mo de journaux, et jusqu'a 112 ko pour UNE ligne (`conv-439.jsonl`,
 * 16,8 Mo pour 150 appels). Ce bloc partait en `appendFileSync` sur le fil qui dessine l'interface,
 * a chaque appel modele. `gels.jsonl` porte 549 gels en cause « entree-sortie bloquante »,
 * 2 257 s cumulees, pic a 53 594 ms — la plus grosse famille de gels de l'app.
 *
 * Meme remede que le journal de tour (`src/main/runs/turn-journal.ts`, migre le 2026-09-09 apres un
 * gel de 26 s) : l'ecriture courante part sur le pool d'I/O de Node, les lignes soumises restent
 * LISIBLES en memoire (`enVol`) tant qu'elles ne sont pas sur le disque, et une seule ecriture est
 * en vol par fichier (`chaines`) pour garder l'ORDRE.
 *
 * Ce qui reste SYNCHRONE : l'arret de l'app (`flushAllPromptCalls`, appele dans `before-quit`).
 * Le prix assume : une mort BRUTALE du process peut perdre les derniers appels non encore poses —
 * une trace d'observation, jamais une donnee de conversation.
 */
const enVol = new Map<string, string[]>()
const chaines = new Map<string, Promise<void>>()

function retirerEnVol(path: string, ligne: string): void {
  const reste = (enVol.get(path) ?? []).filter((_, index, all) => index !== all.indexOf(ligne))
  if (reste.length === 0) enVol.delete(path)
  else enVol.set(path, reste)
}

function ecrireAsync(path: string, root: string, ligne: string): void {
  enVol.set(path, [...(enVol.get(path) ?? []), ligne])
  const precedent = chaines.get(path) ?? Promise.resolve()
  const suite: Promise<void> = precedent
    .then(async () => {
      // Le tampon a pu etre vide par une suppression de conversation entre-temps : ne rien recreer.
      if (!(enVol.get(path) ?? []).includes(ligne)) return
      if (!existsSync(root)) mkdirSync(root, { recursive: true })
      await appendFile(path, ligne, 'utf8')
      retirerEnVol(path, ligne)
    })
    .catch(() => {
      // Echec d'ecriture : la ligne RESTE en memoire pour rester relisible, et l'arret la reprendra.
    })
    .finally(() => {
      if (chaines.get(path) === suite) chaines.delete(path)
    })
  chaines.set(path, suite)
}

/** Pose sur le disque, en BLOQUANT, tout ce qui n'y est pas encore — reserve a l'arret de l'app. */
export function flushAllPromptCalls(): void {
  for (const [path, lignes] of [...enVol.entries()]) {
    enVol.delete(path)
    if (lignes.length === 0) continue
    try {
      const dir = path.slice(0, Math.max(0, path.lastIndexOf(sep)))
      if (dir && !existsSync(dir)) mkdirSync(dir, { recursive: true })
      appendFileSync(path, lignes.join(''), 'utf8')
    } catch {
      // Arret en cours : une trace d'observation perdue ne doit pas empecher la fermeture.
    }
  }
}

/**
 * Attend que les ecritures en vol soient posees sur le disque.
 * Sert aux TESTS et a tout appelant qui doit constater le fichier — pas au chemin de production,
 * dont tout l'interet est justement de ne pas attendre.
 */
export async function attendreEcrituresPromptCalls(): Promise<void> {
  while (chaines.size > 0) await Promise.all([...chaines.values()])
}

export function appendPromptCall(
  call: Omit<PromptCallRecord, 'id' | 'ts'>,
  root = promptObservabilityRoot(),
  now: () => number = Date.now,
  makeId: () => string = randomUUID
): PromptCallRecord {
  const record: PromptCallRecord = {
    ...restoreObservedValue(call),
    id: makeId(),
    ts: new Date(now()).toISOString()
  }
  /*
   * SUR LE DISQUE, le prompt systeme part sous forme d'EMPREINTE (voir `rangerLeSysteme`) : 64 %
   * des 572 Mo de journaux n'etaient que 44 prompts recopies 2 487 fois. L'objet RENDU a l'appelant,
   * lui, garde son `system` en clair — l'observabilite en direct ne change pas d'un iota.
   */
  const empreinteSysteme = record.system ? rangerLeSysteme(record.system, root) : undefined
  const aEcrire: PromptCallRecord = empreinteSysteme
    ? { ...record, system: undefined, systemRef: empreinteSysteme }
    : record
  ecrireAsync(fileFor(call.conversationId, root), root, `${JSON.stringify(aEcrire, remplacerContenuJoint)}\n`)
  return record
}

/** Les appels d'un fil avec leur prompt systeme ; pour leur seul cout, voir `lireAppelsSansBloquer`. */
export function loadPromptCalls(
  conversationId: string,
  root = promptObservabilityRoot()
): PromptCallRecord[] {
  try {
    const path = fileFor(conversationId, root)
    // Une ligne encore EN VOL vers le disque fait PARTIE du journal : l'omettre rendrait
    // l'Observatory aveugle sur l'appel qui vient d'avoir lieu.
    const memoire = (enVol.get(path) ?? []).join('')
    const surDisque = existsSync(path) ? readFileSync(path, 'utf8') : ''
    if (!surDisque && !memoire) return []
    const appels = appelsDuJournal(`${surDisque}${memoire}`)
    // Le prompt systeme range a part est RECONSTITUE ici : aucun lecteur (Observatory, trace
    // d'appel, contexte kaizen) n'a a connaitre ce rangement.
    return appels.map((appel) => rehydraterLeSysteme(appel, root))
  } catch {
    return []
  }
}

/** Les appels d'un journal ; une ligne abimee est ignoree. */
function appelsDuJournal(texte: string): PromptCallRecord[] {
  return texte
    .split(/\r?\n/)
    .filter(Boolean)
    .flatMap((ligne) => {
      try {
        return [JSON.parse(ligne) as PromptCallRecord]
      } catch {
        return []
      }
    })
}

/**
 * Les appels d'un fil (ou de tous, sans identifiant), sans leur prompt systeme, lus SANS TENIR LA
 * FENETRE : c'est la lecture du cout, faite a chaque fil ouvert et a chaque fin de tour. Synchrone, elle
 * a fige l'app 334 s en deux jours (`gels.jsonl`, pire 213 s) : quand le disque ne repond plus, tout ce
 * qui attend sur ce fil attend avec lui.
 */
export async function lireAppelsSansBloquer(
  conversationId?: string,
  root = promptObservabilityRoot()
): Promise<PromptCallRecord[]> {
  if (conversationId === undefined) return lireTousLesAppels(root)
  try {
    const path = fileFor(conversationId, root)
    // La memoire se lit AVANT le disque : une ligne qui atterrit pendant la lecture serait sinon
    // perdue. Elle peut alors sortir des deux, d'ou le tri par identifiant.
    const memoire = (enVol.get(path) ?? []).join('')
    const vus = new Set<string>()
    return [...(await lireLeJournal(path)), ...appelsDuJournal(memoire)].filter(
      ({ id }) => !vus.has(id) && Boolean(vus.add(id))
    )
  } catch {
    return []
  }
}

/** Au-delà, l'analyse d'un journal rend la main à la fenêtre avant la ligne suivante. */
const TRANCHE_ANALYSE_MS = 12
const SAUT_DE_LIGNE = 0x0a

/**
 * Le journal sur le disque, ligne par ligne, en rendant la main. Les journaux d'avant
 * `remplacerContenuJoint` portent encore les images recopiées (150 Mo pour un fil, dont 99 % de
 * base64) : elles sont remplacées ici par leur mention, sinon l'envoi à l'écran figerait à son tour.
 */
async function lireLeJournal(path: string): Promise<PromptCallRecord[]> {
  const octets = await readFile(path).catch(() => null)
  if (!octets) return []
  const appels: PromptCallRecord[] = []
  let reprise = performance.now()
  for (let debut = 0; debut < octets.length;) {
    const saut = octets.indexOf(SAUT_DE_LIGNE, debut)
    const fin = saut === -1 ? octets.length : saut
    for (const appel of appelsDuJournal(octets.toString('utf8', debut, fin)))
      appels.push(sansContenuJoint(appel))
    debut = fin + 1
    if (performance.now() - reprise > TRANCHE_ANALYSE_MS) {
      await new Promise<void>((resolve) => setImmediate(resolve))
      reprise = performance.now()
    }
  }
  return appels
}

function sansContenuJoint(appel: PromptCallRecord): PromptCallRecord {
  for (const message of appel.messages ?? [])
    for (const piece of message.attachments ?? [])
      piece.content = remplacerContenuJoint.call(piece, 'content', piece.content) as string
  return appel
}

/** Les appels d'un fil AVEC leur prompt système, pour l'écran : ni lecture ni analyse bloquante. */
export async function lireAppelsCompletsSansBloquer(
  conversationId: string,
  root = promptObservabilityRoot()
): Promise<PromptCallRecord[]> {
  const appels = await lireAppelsSansBloquer(conversationId, root)
  const manquants = new Set(
    appels.flatMap(({ system, systemRef }) =>
      system === undefined && systemRef && !systemesRelus.has(cleDeSysteme(root, systemRef))
        ? [systemRef]
        : []
    )
  )
  await Promise.all(
    [...manquants].map(async (ref) => {
      const texte = await readFile(join(dossierDesSystemes(root), `${ref}.txt`), 'utf8').catch(
        () => undefined
      )
      if (texte !== undefined) systemesRelus.set(cleDeSysteme(root, ref), texte)
    })
  )
  return appels.map((appel) => {
    if (appel.system !== undefined || !appel.systemRef) return appel
    const system = systemesRelus.get(cleDeSysteme(root, appel.systemRef))
    // Prompt introuvable : la référence reste visible, comme dans `rehydraterLeSysteme`.
    return system === undefined ? appel : { ...appel, system }
  })
}

async function lireTousLesAppels(root: string): Promise<PromptCallRecord[]> {
  const tous: PromptCallRecord[] = []
  // L'un apres l'autre : pres de 1 900 journaux ouverts d'un coup satureraient les fils d'E/S de Node.
  for (const name of nomsDesJournaux(await readdir(root).catch(() => []), root))
    tous.push(...(await lireAppelsSansBloquer(name.slice(0, -'.jsonl'.length), root)))
  return tous.sort((a, b) => b.ts.localeCompare(a.ts))
}

/** Les journaux du dossier, plus ceux dont la premiere ligne est encore en vol vers le disque. */
function nomsDesJournaux(surDisque: readonly string[], root: string): string[] {
  const enMemoire = [...enVol.keys()]
    .filter((path) => path.startsWith(root))
    .map((path) => path.slice(path.lastIndexOf(sep) + 1))
  return [...new Set([...surDisque, ...enMemoire])].filter((name) => name.endsWith('.jsonl'))
}

export function deletePromptCalls(
  conversationId: string,
  root = promptObservabilityRoot()
): boolean {
  const path = fileFor(conversationId, root)
  // Ce qui n'est pas encore pose sur le disque doit disparaitre AUSSI : sinon la conversation
  // supprimee reapparaitrait, soit a la relecture, soit quand l'ecriture en vol atterrirait.
  const avaitDuTampon = (enVol.get(path) ?? []).length > 0
  enVol.delete(path)
  if (!existsSync(path)) return avaitDuTampon
  rmSync(path)
  return true
}

/** Ligne de coût agrégée pour un acteur (rôle) ou un modèle. */
export interface CostBreakdownRow extends TokenUsage {
  key: string
  calls: number
  costUsd: number
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /**
   * Tokens ÉCRITS dans le cache — un SOUS-ENSEMBLE de `inputTokens`, comme la lecture. Propagé
   * parce que sans lui le verdict de cache accuse une écriture de cache d'être une réécriture de
   * contexte : le premier appel d'une longue conversation INVESTIT, il ne gaspille pas. Resserré
   * en obligatoire ici : cet agrégat le calcule toujours.
   */
  cacheCreationTokens: number
  /** Part du contexte RELUE plutôt que réécrite : proche de 0 ⇒ le cache ne sert pas. */
  cacheHitRatio: number
  /** Temps cumule des appels de cette ligne. 0 = aucune source ne l'a enregistre, jamais devine. */
  durationMs: number
  /** Appels executes dont le fournisseur n'expose pas de prix fiable. */
  unpricedCalls: number
  /**
   * Sous-ensemble de `unpricedCalls` dont les tokens ont ete RECUPERES aupres du CLI et tarifes au
   * tarif public (`activity/cli-usage-recovery.ts`). `unpricedCalls - estimatedCalls` = ce qui reste
   * vraiment sans aucun chiffre.
   */
  estimatedCalls: number
  /** Montant ESTIME de ces appels. Absent = rien n'a pu etre recupere ni tarife. */
  estimatedUsd?: number
}

/**
 * Echantillon de cout NORMALISE, quelle que soit sa source.
 *
 * Necessaire car le cout d'une conversation vit dans DEUX journaux : `prompt-observability` (les
 * appels traces finement) et le journal d'activite (`kind: 'exec'`, ou atterrissent les sous-agents).
 * Mesure du 2026-07-28 : le breakdown base sur les seuls prompt-calls annonçait 2,83 $
 * alors que la conversation avait coute ~20,70 $ — les deux appels dominants (10,90 $ et 5,72 $)
 * n'existaient que dans l'activite. Une mesure de cout incomplete est pire qu'aucune mesure : elle
 * fait prendre des decisions fausses avec l'air d'etre fondee.
 */
export interface CostSample extends TokenUsage {
  actor: string
  provider: string
  costUsd: number
  /** Distingue un vrai 0 $ d'un prix absent. */
  costKnown: boolean
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  /** Tokens ECRITS dans le cache (sous-ensemble de l'entree). 0 quand la source l'ignore. */
  cacheCreationTokens: number
  /** Duree de l'appel ; 0 quand la source ne la connait pas. */
  durationMs: number
  callId?: string
  /**
   * Montant reconstitue au tarif public a partir des tokens RELUS aupres du CLI, pour un appel dont
   * le provider n'a jamais rendu de prix (`activity/cli-usage-recovery.ts`). Reste distinct de
   * `costUsd` : une estimation ne se melange pas a une depense rapportee.
   */
  estimatedUsd?: number
}

function sampleFromCall(call: PromptCallRecord): CostSample {
  return {
    actor: call.actor || '(inconnu)',
    provider: call.provider || '(inconnu)',
    ...(call.resolvedModel || call.model ? { model: call.resolvedModel ?? call.model } : {}),
    costUsd: call.usage?.costUsd ?? 0,
    costKnown: Number.isFinite(call.usage?.costUsd),
    inputTokens: call.usage?.inputTokens ?? 0,
    outputTokens: call.usage?.outputTokens ?? 0,
    cacheReadTokens: call.usage?.cacheReadTokens ?? 0,
    cacheCreationTokens: call.usage?.cacheCreationTokens ?? 0,
    durationMs: typeof call.durationMs === 'number' && call.durationMs > 0 ? call.durationMs : 0,
    callId: call.id
  }
}

/** Entree d'activite minimale exploitable pour le cout (sous-ensemble de ConvActivityEntry). */
interface ActivityCostEntry {
  kind?: string
  label?: string
  provider?: string
  model?: string
  costUsd?: number
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  /** Jamais enregistre par le journal d'activite a ce jour : reste 0 sur ces lignes. */
  cacheCreationTokens?: number
  durationMs?: number
  usageCallId?: string
}

/**
 * Role porte par une entree d'activite. Le `kind` DECIDE, jamais le `label` seul : sur une entree
 * `chat`, `label` contient le TEXTE du message de l'utilisateur — s'y fier faisait apparaitre
 * « reprend pardon » comme un acteur dans la repartition (constate sur les donnees reelles).
 * Seul le kind `exec` porte un role exploitable dans son label ('subagent'/'orchestrator').
 */
function activityActor(entry: ActivityCostEntry): string {
  switch (entry.kind) {
    case 'exec':
      return entry.label || 'subagent'
    case 'judge':
      return 'judge'
    case 'conversation-route':
      return 'router'
    case 'chat':
      return 'orchestrator'
    default:
      return entry.kind || '(inconnu)'
  }
}

function sampleFromActivity(entry: ActivityCostEntry): CostSample {
  return {
    actor: activityActor(entry),
    provider: entry.provider || '(inconnu)',
    ...(entry.model ? { model: entry.model } : {}),
    costUsd: entry.costUsd ?? 0,
    costKnown: Number.isFinite(entry.costUsd),
    inputTokens: entry.inputTokens ?? 0,
    outputTokens: entry.outputTokens ?? 0,
    cacheReadTokens: entry.cacheReadTokens ?? 0,
    cacheCreationTokens: entry.cacheCreationTokens ?? 0,
    durationMs: typeof entry.durationMs === 'number' && entry.durationMs > 0 ? entry.durationMs : 0,
    ...(entry.usageCallId ? { callId: entry.usageCallId } : {})
  }
}

/**
 * Cle d'APPARIEMENT entre les deux journaux. Le cout est la SEULE grandeur sur laquelle ils
 * s'accordent exactement.
 *
 * Constate a l'ecran le 2026-07-29 : le journal portait 16 appels / 11,00 $ et l'indicateur affichait
 * 32 appels / 21,99 $ — le double, tout compte deux fois. L'ancienne empreinte
 * `modele|cout|tokensSortie` echouait sur DEUX de ses trois composants : l'activite n'ecrit AUCUN
 * modele (`undefined`), et les deux journaux ne comptent pas les tokens de sortie pareil (1444 contre
 * 1436 sur le meme appel — l'activite inclut vraisemblablement le raisonnement). Le cout, lui, etait
 * identique au dix-millionieme (0,571592999... des deux cotes).
 */
function costMatchKey(sample: CostSample): string {
  return `${sample.provider}|${sample.costUsd.toFixed(6)}`
}

/** Un echantillon sans cout NI tokens de sortie n'apporte rien a une repartition de cout. */
function hasSpend(sample: CostSample): boolean {
  return (
    sample.costUsd !== 0 ||
    sample.inputTokens !== 0 ||
    sample.outputTokens !== 0 ||
    sample.cacheReadTokens !== 0 ||
    Boolean(sample.callId)
  )
}

/**
 * Reconcilie les deux journaux en une seule liste, SANS double comptage et SANS perte.
 *
 * APPARIEMENT UN-POUR-UN, pas un `Set` d'empreintes : chaque entree d'activite consomme AU PLUS un
 * prompt-call de meme cout. C'est ce qui distingue « le meme appel vu deux fois » (a compter une
 * fois) de « deux appels distincts au meme cout » (a compter deux fois) — un dedoublonnage par
 * ensemble ecrasait le second cas et SOUS-comptait. Les prompt-calls sont la source preferee : eux
 * seuls portent le `cacheReadTokens` et le modele. Une entree d'activite non appariee est CONSERVEE :
 * les sous-agents les plus couteux n'existent que la (mesure : 2,83 $ vus contre ~20,70 $ reels).
 */
export function costSamplesFrom(
  calls: readonly PromptCallRecord[],
  activity: readonly ActivityCostEntry[] = []
): CostSample[] {
  const samples = calls.map(sampleFromCall).filter(hasSpend)
  const hasCanonicalCalls = samples.length > 0
  const canonicalIds = new Set(samples.flatMap((sample) => (sample.callId ? [sample.callId] : [])))
  const seenActivityIds = new Set<string>()
  // Multiset des prompt-calls encore appariables, par cle de cout. Les indices permettent aussi
  // d'enrichir une trace d'echec sans usage lorsque le provider rend ses vrais compteurs plus tard.
  const unmatched = new Map<string, number[]>()
  for (const [index, sample] of samples.entries()) {
    const key = costMatchKey(sample)
    const indices = unmatched.get(key) ?? []
    indices.push(index)
    unmatched.set(key, indices)
  }
  for (const entry of activity) {
    if (entry.usageCallId) {
      if (canonicalIds.has(entry.usageCallId) || seenActivityIds.has(entry.usageCallId)) continue
      seenActivityIds.add(entry.usageCallId)
    }
    // `chat` est un cumul de tour, pas un appel atomique. Des appels fins presents font foi.
    if (entry.kind === 'chat' && hasCanonicalCalls) continue
    const sample = sampleFromActivity(entry)
    if (!hasSpend(sample)) continue
    const key = costMatchKey(sample)
    const candidates = unmatched.get(key) ?? []
    const canonicalIndex = candidates.shift()
    if (canonicalIndex !== undefined) {
      const canonical = samples[canonicalIndex]
      // Timeout: la trace canonique existe deja mais ne connait aucun token. Le règlement tardif
      // porte la mesure réelle; la jeter au nom du dedoublonnage produirait « 1 appel, 0 token ».
      if (
        canonical.inputTokens === 0 &&
        canonical.outputTokens === 0 &&
        canonical.cacheReadTokens === 0 &&
        (sample.inputTokens > 0 || sample.outputTokens > 0 || sample.cacheReadTokens > 0)
      ) {
        samples[canonicalIndex] = {
          ...canonical,
          inputTokens: sample.inputTokens,
          outputTokens: sample.outputTokens,
          cacheReadTokens: sample.cacheReadTokens,
          costUsd: sample.costUsd,
          costKnown: sample.costKnown,
          durationMs: Math.max(canonical.durationMs, sample.durationMs)
        }
      }
      continue
    }
    samples.push(sample)
  }
  return samples
}

/** Ce qu'un appel non tarife a laisse dans le transcript du CLI (`cli-usage-recovery.ts`). */
interface RecoveredUsageLike {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheCreationTokens: number
  estimatedUsd?: number
}

/**
 * Verse dans les echantillons les valeurs RECUPEREES aupres du CLI pour les appels qu'il n'a pas
 * tarifes (tues par le watchdog avant leur event `result`). C'est ce qui remplace « + non expose »
 * par un montant a l'ecran.
 *
 * DEUX gardes, parce qu'une mesure de cout fausse est pire qu'une mesure absente :
 * - un echantillon DEJA tarife par le provider n'est jamais touche (`costKnown`) ;
 * - un echantillon qui porte deja des tokens (reglement tardif du journal d'activite) garde les
 *   siens : les additionner compterait le meme tour deux fois.
 */
export function applyRecoveredUsage(
  samples: readonly CostSample[],
  recovered: ReadonlyMap<string, RecoveredUsageLike>
): CostSample[] {
  if (recovered.size === 0) return [...samples]
  return samples.map((sample) => {
    if (sample.costKnown || !sample.callId) return sample
    const usage = recovered.get(sample.callId)
    if (!usage) return sample
    const dejaMesure =
      sample.inputTokens !== 0 || sample.outputTokens !== 0 || sample.cacheReadTokens !== 0
    return {
      ...sample,
      ...(dejaMesure
        ? {}
        : {
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            cacheReadTokens: usage.cacheReadTokens,
            cacheCreationTokens: usage.cacheCreationTokens
          }),
      ...(usage.estimatedUsd !== undefined && !dejaMesure
        ? { estimatedUsd: usage.estimatedUsd }
        : {})
    }
  })
}

/** Repartition du cout a partir d'echantillons NORMALISES (les deux journaux reunis). */
export function summarizeCostSamples(
  samples: readonly CostSample[],
  dimension: 'actor' | 'model' | 'provider' = 'actor'
): CostBreakdownRow[] {
  const rows = new Map<string, CostBreakdownRow>()
  for (const sample of samples) {
    const key = (dimension === 'actor' ? sample.actor : sample[dimension]) || '(inconnu)'
    const row = rows.get(key) ?? {
      key,
      calls: 0,
      costUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      cacheHitRatio: 0,
      durationMs: 0,
      unpricedCalls: 0,
      estimatedCalls: 0
    }
    row.calls += 1
    // Modele et provider ne sont portes par la ligne que s'ils sont UNANIMES parmi ses appels :
    // une ligne qui melange deux modeles n'a pas de tarif, et en choisir un serait inventer.
    if (row.calls === 1) {
      if (sample.model) row.model = sample.model
      if (sample.provider) row.provider = sample.provider
    } else {
      if (row.model !== sample.model) delete row.model
      if (row.provider !== sample.provider) delete row.provider
    }
    row.costUsd += sample.costUsd
    row.inputTokens += sample.inputTokens
    row.outputTokens += sample.outputTokens
    row.cacheReadTokens += sample.cacheReadTokens
    row.cacheCreationTokens += sample.cacheCreationTokens
    row.durationMs += sample.durationMs
    if (!sample.costKnown) row.unpricedCalls += 1
    if (!sample.costKnown && sample.estimatedUsd !== undefined) {
      row.estimatedCalls += 1
      row.estimatedUsd = (row.estimatedUsd ?? 0) + sample.estimatedUsd
    }
    rows.set(key, row)
  }
  for (const row of rows.values()) {
    row.cacheHitRatio = row.inputTokens > 0 ? Math.min(1, row.cacheReadTokens / row.inputTokens) : 0
  }
  return [...rows.values()].sort((a, b) => b.costUsd - a.costUsd)
}
