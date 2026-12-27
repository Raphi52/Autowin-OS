import {
  appendFileSync,
  close as fermerDescripteurAsync,
  closeSync,
  existsSync,
  fstatSync,
  mkdirSync,
  open as ouvrirDescripteur,
  openSync,
  readSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  writeSync
} from 'node:fs'
import {
  mkdir as mkdirAsync,
  open as ouvrirAsync,
  stat as statAsync,
  unlink as unlinkAsync
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { assertTraceEvent, type TraceEventV1 } from './trace-event'
import { remplacerContenuJoint } from './pieces-jointes-journal'

type TraceEventSink = (event: TraceEventV1) => void

let installedTraceEventSink: TraceEventSink | undefined
// Tous les producteurs de trace d'Autowin vivent dans le meme main Electron. Ce registre partage
// l'allocation entre instances de TraceStore ; le journal disque reste l'autorite au redemarrage.
const allocatedSequences = new Map<string, number>()
/*
 * PLAGE RESERVEE SUR DISQUE, par conversation (meme cle que `allocatedSequences`).
 *
 * fix-ok: 62 gels « .conv-N.sequence » / 198 s de fenetre figee — la cause mesuree est une prise de
 * verrou + lecture + ecriture SYNCHRONES du compteur par EVENEMENT trace. Le compteur n'est plus
 * retouche qu'une fois par lot : on ecrit d'abord la BORNE HAUTE de la plage, puis on distribue les
 * numeros de cette plage en memoire. L'ecriture precede toujours la distribution, donc un arret
 * brutal fait repartir APRES la plage : le fichier reste une borne basse fiable, jamais un numero
 * deja servi ne peut etre rejoue.
 */
const reservedSequences = new Map<string, number>()
const SEQUENCE_RESERVATION_LOT = 64
let compteurEcrituresSequence = 0

/** Ecritures reelles du fichier compteur, exposees pour la garde de complexite (comme sequenceScanBytes). */
export function ecrituresCompteurSequence(): number {
  return compteurEcrituresSequence
}
const sequenceLockWaitBuffer = new Int32Array(new SharedArrayBuffer(4))
const SEQUENCE_LOCK_TIMEOUT_MS = 2_000
/*
 * DUREE AU-DELA DE LAQUELLE UN VERROU EST TENU POUR MORT.
 *
 * Etait 30 000 ms. Or la section critique protegee ici est une lecture puis une ecriture d'un
 * compteur de quelques octets : elle dure des MICROsecondes, et son acquisition a de toute facon un
 * budget de SEQUENCE_LOCK_TIMEOUT_MS. Un verrou encore present apres un budget entier d'acquisition
 * n'est donc pas « detenu » : son proprietaire est mort (processus tue, run interrompu) et le
 * fichier est un cadavre. Les 30 s d'origine faisaient payer ce cadavre au thread MAIN, qui attend
 * ici par Atomics.wait — mesure du 2026-08-31 (gels.jsonl) : sept gels de 25 a 44 s, tous classes
 * 'entree-sortie-bloquante' avec operation 'inconnu', c'est-a-dire boucle d'evenements tenue sans
 * consommer de CPU : la signature exacte de cette attente. Le seuil doit en outre rester STRICTEMENT SOUS le budget
 * d'acquisition : a egalite, le cadavre n'est reclame qu'a l'instant ou le budget expire, donc
 * l'appel jette au lieu d'aboutir. 500 ms laisse trois ordres de grandeur de marge sur une section
 * critique qui dure des microsecondes.
 */
const STALE_SEQUENCE_LOCK_MS = 500

/** Descripteurs de trace gardes ouverts simultanement — voir descripteurOuvert(). */
const DESCRIPTEURS_MAX = 32

/**
 * Conversations gardees en cache de relecture, par mode de lecture — meme borne, meme raison que
 * DESCRIPTEURS_MAX : le dossier d'activite de l'utilisateur compte 1 472 conversations, un cache
 * non borne garderait TOUS leurs evenements parses en memoire pour la duree de la session.
 */
const CACHE_RELECTURE_MAX = 32

/**
 * Une trace que personne n'a relue depuis ce delai quitte la memoire ; le fichier la rend au besoin.
 * Sans cela, un fil ouvert une fois gardait la sienne (74 Mo sur disque pour le plus gros) toute la session.
 */
export const RELECTURE_INUTILISEE_MS = 30 * 60_000

/** En dessous, partager un texte couterait plus de comptabilite qu'il ne rend de memoire. */
const TEXTE_A_PARTAGER_MIN = 1_024

/**
 * Fenêtre de QUEUE lue pour retrouver le dernier numéro d'événement (voir `warmSequenceCursor`).
 *
 * 64 Ko : trois ordres de grandeur au-dessus d'une ligne d'événement typique (quelques centaines
 * d'octets), donc la fenêtre contient toujours plusieurs lignes complètes, et quatre ordres de
 * grandeur sous les 18 Mo qu'on lisait avant.
 */
const TAILLE_FENETRE_QUEUE = 64 * 1024

/**
 * Gele un evenement rendu par la relecture en cache.
 *
 * `[...events]` copie la LISTE, pas les evenements : sans ce gel, un appelant qui touche un champ
 * pollue silencieusement toutes les lectures suivantes de tous les appelants. Le gel transforme ce
 * faux vert en TypeError immediate, a l'endroit de la faute.
 */
/**
 * Allege un evenement relu : les pieces jointes binaires ecrites avant leur filtre s'en vont, et chaque
 * long texte deja vu dans cette trace est remplace par son premier exemplaire.
 */
function allegerCharges(event: TraceEventV1, textes: Map<string, string>): TraceEventV1 {
  for (const charge of event.payloads) {
    if (typeof charge.content !== 'string') continue
    const contenu = remplacerContenuJoint.call(charge, 'content', charge.content) as string
    if (contenu.length < TEXTE_A_PARTAGER_MIN) {
      charge.content = contenu
      continue
    }
    const connu = textes.get(contenu)
    if (connu === undefined) textes.set(contenu, contenu)
    charge.content = connu ?? contenu
  }
  return event
}

function gelerProfond<T>(valeur: T): T {
  if (valeur === null || typeof valeur !== 'object' || Object.isFrozen(valeur)) return valeur
  for (const enfant of Object.values(valeur as Record<string, unknown>)) gelerProfond(enfant)
  return Object.freeze(valeur)
}

/**
 * NOMME l'attente, pour que le detecteur de gel cesse de rendre 'inconnu'.
 *
 * instrumenterEntreesSortiesDuMain (src/main/gel/gel-main.ts) ne patche que node:fs et
 * node:child_process : Atomics.wait lui est invisible. Sans cette declaration, le plus gros gel du
 * journal reste anonyme — l'instrument prouve le gel sans jamais nommer le coupable. La liaison est
 * best-effort et sans import : la trace ne doit jamais dependre du detecteur.
 */
function declarerAttenteVerrou(): () => void {
  try {
    const gel = (globalThis as { __autowinGel__?: { ouvrirOperation?: (n: string) => () => void } })
      .__autowinGel__
    return gel?.ouvrirOperation?.('trace:attente-verrou-sequence') ?? ((): void => {})
  } catch {
    return (): void => {}
  }
}

function withSequenceLock<T>(root: string, conversationId: string, action: () => T): T {
  mkdirSync(root, { recursive: true })
  const lockPath = join(root, `.${conversationId}.sequence.lock`)
  const deadline = Date.now() + SEQUENCE_LOCK_TIMEOUT_MS
  let descriptor: number | undefined
  let fermerDeclaration: (() => void) | undefined
  try {
    while (descriptor === undefined) {
      try {
        descriptor = openSync(lockPath, 'wx')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        fermerDeclaration ??= declarerAttenteVerrou()
        try {
          if (Date.now() - statSync(lockPath).mtimeMs > STALE_SEQUENCE_LOCK_MS) {
            rmSync(lockPath, { force: true })
            continue
          }
        } catch (statError) {
          if ((statError as NodeJS.ErrnoException).code === 'ENOENT') continue
          throw statError
        }
        if (Date.now() >= deadline)
          throw new Error('allocation de sequence verrouillee trop longtemps')
        Atomics.wait(sequenceLockWaitBuffer, 0, 0, 2)
      }
    }
  } finally {
    fermerDeclaration?.()
  }
  try {
    return action()
  } finally {
    closeSync(descriptor)
    rmSync(lockPath, { force: true })
  }
}

/** Ce qui est deja lu d'une trace : jusqu'a quel octet, et les evenements qui en sortent. */
interface CurseurDeLecture {
  offset: number
  mtimeMs: number
  ligne: number
  events: TraceEventV1[]
  /** Un seul exemplaire de chaque long texte : la meme consigne de 75 Ko revient a chaque appel. */
  textes: Map<string, string>
}

/** D'ou reprendre la lecture : le fichier raccourci, ou reecrit a taille egale, se relit en entier. */
function repriseDeLecture(
  precedent: CurseurDeLecture | undefined,
  stats: { size: number; mtimeMs: number }
): CurseurDeLecture {
  return precedent &&
    stats.size >= precedent.offset &&
    (stats.size > precedent.offset || stats.mtimeMs === precedent.mtimeMs)
    ? precedent
    : { offset: 0, mtimeMs: 0, ligne: 0, events: [], textes: new Map() }
}

/** `fs.open` en promesse : un descripteur NUMÉRIQUE, comme `openSync` (jamais un FileHandle, que le
 *  ramasse-miettes refermerait derrière un `closeSync` déjà fait sur le même numéro). */
const ouvrirDescripteurAsync = promisify(ouvrirDescripteur)

/**
 * Referme un descripteur SANS tenir la boucle d'evenements. Mesure (`gels.jsonl` 2026-10-11 20:30) :
 * 4 415 ms de fenetre figee sur UN `closeSync`, celui du plus ancien descripteur evince par
 * `descripteurOuvert` — sous Windows la fermeture d'un fichier ecrit peut attendre le disque (et
 * l'analyse antivirus faite a la fermeture). Le numero n'est plus reference nulle part avant l'appel,
 * et il ne peut pas etre reattribue avant que la fermeture ait eu lieu : aucun double usage possible.
 */
function fermerSansBloquer(descriptor: number): void {
  fermerDescripteurAsync(descriptor, () => {
    // Un descripteur deja ferme (ou un fichier disparu) ne doit rien faire echouer.
  })
}

/** Installe une sortie best-effort globale pour les vues dérivées/exporteurs, jamais pour la durabilité. */
export function installTraceEventSink(sink: TraceEventSink): () => void {
  const previous = installedTraceEventSink
  installedTraceEventSink = sink
  return () => {
    if (installedTraceEventSink === sink) installedTraceEventSink = previous
  }
}

export class TraceStore {
  private readonly ids = new Map<string, Set<string>>()
  private readonly descriptors = new Map<string, number>()
  /** Ouvertures lancees par `preparerEcriture`, pas encore abouties : conversation -> jeton. */
  private readonly ouverturesEnCours = new Map<string, number>()
  /** Jetons d'ouvertures annulees par `deleteConversation` : le fichier qu'elles ont pu recreer part. */
  private readonly ouverturesSupprimees = new Set<number>()
  private dernierJetonOuverture = 0
  private readonly lastSequences = new Map<string, number>()
  private readonly sequenceCursors = new Map<
    string,
    { offset: number; mtimeMs: number; lastSequence: number }
  >()
  private scannedSequenceBytes = 0
  /**
   * Ce que CE store a ecrit en dernier dans le compteur de chaque conversation, avec l'empreinte du
   * fichier juste apres. Tant que l'empreinte tient, relire le fichier rendrait exactement `value`.
   */
  private readonly counterFingerprints = new Map<
    string,
    { size: bigint; mtimeNs: bigint; value: number }
  >()
  /** Nombre de lectures REELLES du compteur — sonde de cout, lue par les tests. */
  counterReads = 0
  private readonly readCursorsStrict = new Map<string, CurseurDeLecture>()
  private readonly readCursorsVue = new Map<string, CurseurDeLecture>()
  private readonly derniereRelecture = new Map<string, number>()
  private menagePrevu: ReturnType<typeof setTimeout> | undefined
  private scannedReadBytes = 0

  constructor(private readonly root: string) {}

  private path(conversationId: string): string {
    if (!/^[a-zA-Z0-9_-]+$/.test(conversationId)) throw new Error('conversationId invalide')
    return join(this.root, `${conversationId}.jsonl`)
  }

  private sequenceKey(conversationId: string): string {
    return `${resolve(this.root)}\0${conversationId}`
  }

  /**
   * LA LECTURE DU COMPTEUR EST LE COUT, pas le verrou — mesure dans gels.jsonl (2026-09-12) :
   * 62 gels nommant un fichier `.conv-N.sequence`, 198 s cumulees, jusqu'a 3,5 s pour LIRE quelques
   * octets (.conv-489.sequence : 15 gels, 52 s). Chaque evenement trace relisait ce fichier alors
   * que, neuf fois sur dix, le dernier a l'avoir ecrit etait CE processus, une ligne plus haut.
   *
   * On ne relit donc que si le fichier a BOUGE depuis notre propre ecriture (taille + date de
   * modification, une empreinte que `statSync` rend sans lire le contenu). Le verrou, lui, est
   * conserve INTACT : il reste la seule garantie entre PROCESSUS, et c'est sous sa protection que
   * cette comparaison est faite — un autre processus ne peut pas ecrire entre le stat et le notre.
   *
   * Ce qui n'est PAS fait, et pourquoi : reserver un BLOC de numeros en memoire. `append` refuse une
   * sequence non monotone (`sequence non monotone: x <= y`) ; deux processus qui consommeraient
   * chacun leur bloc en parallele s'ecriraient donc mutuellement en faute des le premier entrelacement.
   */
  private reserveSequence(conversationId: string, candidate: number): number {
    const key = this.sequenceKey(conversationId)
    const counterPath = join(this.root, `.${conversationId}.sequence`)
    const voulue = Math.max(candidate, (allocatedSequences.get(key) ?? -1) + 1)
    // Chemin CHAUD : le numero tient dans la plage deja reservee sur disque — aucun verrou, aucun fs.
    if (voulue <= (reservedSequences.get(key) ?? -1)) {
      allocatedSequences.set(key, voulue)
      return voulue
    }
    return withSequenceLock(this.root, conversationId, () => {
      let persisted = -1
      try {
        // Empreinte en NANOsecondes (`bigint: true`) : en millisecondes, une ecriture etrangere
        // tombant dans la meme milliseconde que la notre, avec le meme nombre de chiffres, serait
        // prise pour la notre — et deux processus recevraient le meme numero.
        const stats = statSync(counterPath, { bigint: true })
        const connu = this.counterFingerprints.get(conversationId)
        if (
          connu &&
          connu.size === stats.size &&
          connu.mtimeNs === stats.mtimeNs &&
          connu.value >= 0
        ) {
          persisted = connu.value
        } else {
          this.counterReads += 1
          const parsed = Number.parseInt(readFileSync(counterPath, 'utf8').trim(), 10)
          if (Number.isSafeInteger(parsed) && parsed >= 0) persisted = parsed
        }
      } catch (error) {
        // Compteur absent = premiere allocation. Toute autre panne remonte.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        this.counterFingerprints.delete(conversationId)
      }
      const sequence = Math.max(voulue, persisted + 1, (allocatedSequences.get(key) ?? -1) + 1)
      const borneHaute = sequence + SEQUENCE_RESERVATION_LOT - 1
      // ECRITE AVANT d'etre distribuee : un autre processus, ou ce processus apres un crash, lira
      // cette borne et repartira au-dela. L'inverse rejouerait des numeros deja servis.
      writeFileSync(counterPath, String(borneHaute), 'utf8')
      compteurEcrituresSequence += 1
      reservedSequences.set(key, borneHaute)
      allocatedSequences.set(key, sequence)
      try {
        const apres = statSync(counterPath, { bigint: true })
        this.counterFingerprints.set(conversationId, {
          size: apres.size,
          mtimeNs: apres.mtimeNs,
          value: sequence
        })
      } catch {
        // Sans empreinte, la prochaine allocation relira le compteur : on perd l'optimisation,
        // jamais la justesse.
        this.counterFingerprints.delete(conversationId)
      }
      return sequence
    })
  }

  /**
   * Le descripteur d'ecriture de la conversation, avec un cache BORNE.
   *
   * Defaut : le cache etait non borne et rien ne refermait jamais un descripteur hors
   * `deleteConversation`. Une session longue qui trace beaucoup de conversations (1 472 fichiers
   * dans le dossier d'activite sur l'installation de l'utilisateur) gardait donc autant de handles
   * ouverts — jusqu'a la limite de l'OS, qui se manifeste par un EMFILE tardif et sans rapport
   * apparent avec la trace. Une trace est un flux d'APPENDS : seules les dernieres conversations
   * ecrivent, le cache n'a aucune raison de croitre sans fin. Le plus ancien descripteur est referme
   * quand la borne est franchie ; le rouvrir plus tard ne coute qu'un `openSync`.
   */
  private descripteurOuvert(conversationId: string): number {
    const existant = this.descriptors.get(conversationId)
    if (existant !== undefined) {
      // Re-insere pour marquer l'usage recent : Map preserve l'ordre d'insertion.
      this.descriptors.delete(conversationId)
      this.descriptors.set(conversationId, existant)
      return existant
    }
    // Repli BLOQUANT : seulement si `preparerEcriture` n'a pas ete appelee, ou n'a pas encore abouti.
    // Le dossier n'est cree qu'ici, pour ouvrir — plus a chaque evenement comme avant.
    mkdirSync(this.root, { recursive: true })
    const descriptor = openSync(this.path(conversationId), 'a')
    this.retenirDescripteur(conversationId, descriptor)
    return descriptor
  }

  /** Garde le descripteur en cache ; le plus ancien au-dela de la borne est referme sans bloquer. */
  private retenirDescripteur(conversationId: string, descriptor: number): void {
    this.descriptors.set(conversationId, descriptor)
    while (this.descriptors.size > DESCRIPTEURS_MAX) {
      const [plusAncien, handle] = this.descriptors.entries().next().value as [string, number]
      this.descriptors.delete(plusAncien)
      fermerSansBloquer(handle)
    }
  }

  /**
   * OUVRE EN AVANCE, SANS TENIR LA BOUCLE D'EVENEMENTS, le journal ou `append` va ecrire.
   *
   * Mesure (`gels.jsonl` 2026-10-11 20:30, disque D: mecanique sature) : 9 991 ms de fenetre figee
   * sur UN `openSync …/conv-253.jsonl`, l'ouverture faite par `descripteurOuvert` au premier
   * `append` d'un tour de chat (`run-pilot-chat.ts`), puis 4 415 ms sur la fermeture du descripteur
   * evince. `append` reste SYNCHRONE — un evenement rendu est sur le disque, et tout le monde (autres
   * instances, autres processus, tests) en depend — donc l'ouverture ne peut pas devenir asynchrone
   * DANS `append`. Elle part donc plus tot : le tour de chat connait sa conversation des son debut,
   * et n'ecrit son premier evenement qu'apres une reponse du modele, des secondes plus tard.
   *
   * Si `append` arrive avant la fin de l'ouverture, il retombe sur l'ouverture bloquante d'avant ; le
   * descripteur arrive ensuite en double et il est referme sans bloquer. Echec d'ouverture = rien :
   * `append` rouvrira lui-meme et levera, comme avant. Rend une promesse qui ne rejette jamais.
   */
  preparerEcriture(conversationId: string): Promise<void> {
    let path: string
    try {
      path = this.path(conversationId)
    } catch {
      return Promise.resolve() // identifiant invalide : `append` le refusera lui-meme
    }
    if (this.descriptors.has(conversationId) || this.ouverturesEnCours.has(conversationId)) {
      return Promise.resolve()
    }
    const jeton = ++this.dernierJetonOuverture
    this.ouverturesEnCours.set(conversationId, jeton)
    return (async () => {
      let descriptor: number | undefined
      try {
        await mkdirAsync(this.root, { recursive: true })
        descriptor = await ouvrirDescripteurAsync(path, 'a')
      } catch {
        // Ouverture impossible : `append` rouvrira lui-meme, et levera s'il le faut.
      }
      // Toujours la notre ? `fermer` et `deleteConversation` retirent l'entree pour l'annuler.
      const encoreAttendue = this.ouverturesEnCours.get(conversationId) === jeton
      if (encoreAttendue) this.ouverturesEnCours.delete(conversationId)
      const supprimee = this.ouverturesSupprimees.delete(jeton)
      if (descriptor === undefined) return
      if (encoreAttendue && !this.descriptors.has(conversationId)) {
        this.retenirDescripteur(conversationId, descriptor)
        return
      }
      // Arrivee trop tard (repli deja ouvert, store referme, conversation supprimee) : on la rend.
      fermerSansBloquer(descriptor)
      if (supprimee) await this.retirerFichierRecreeVide(path)
    })()
  }

  /**
   * Une ouverture en mode ajout CREE le fichier : arrivee apres `deleteConversation`, elle a pu
   * ressusciter un journal vide. Seul un fichier VIDE part — un fichier ecrit entre-temps n'est pas
   * le notre a effacer.
   */
  private async retirerFichierRecreeVide(path: string): Promise<void> {
    try {
      if ((await statAsync(path)).size === 0) await unlinkAsync(path)
    } catch {
      // Deja absent, ou encore tenu : rien a rendre.
    }
  }

  append(event: TraceEventV1): this {
    assertTraceEvent(event)
    const existing = this.ids.has(event.conversationId)
      ? undefined
      : this.readConversation(event.conversationId)
    const seen = this.ids.get(event.conversationId) ?? new Set(existing!.map((x) => x.id))
    if (seen.has(event.id)) throw new Error(`événement dupliqué: ${event.id}`)
    const lastSequence =
      this.lastSequences.get(event.conversationId) ??
      (existing?.length ? existing[existing.length - 1].sequence : -1)
    if (event.sequence <= lastSequence)
      throw new Error(`sequence non monotone: ${event.sequence} <= ${lastSequence}`)
    if (event.parentId && !seen.has(event.parentId))
      throw new Error(`parent causal introuvable: ${event.parentId}`)
    const descriptor = this.descripteurOuvert(event.conversationId)
    // Jamais le base64 d'une piece jointe : 20 Mo par ligne ont fait planter l'ouverture.
    const ligne = `${JSON.stringify(event, remplacerContenuJoint)}\n`
    const ecrits = writeSync(descriptor, ligne, undefined, 'utf8')
    // fix-ok: `append` n'avançait pas le curseur de `nextSequence` : chaque événement
    // rouvrait le journal pour relire sa propre ligne (test borne-warmup rouge sur ef5762bf).
    if (ecrits === Buffer.byteLength(ligne, 'utf8'))
      this.avancerCurseurApresEcriture(event.conversationId, descriptor, ecrits, event.sequence)
    seen.add(event.id)
    this.ids.set(event.conversationId, seen)
    this.lastSequences.set(event.conversationId, event.sequence)
    const allocationKey = this.sequenceKey(event.conversationId)
    allocatedSequences.set(
      allocationKey,
      Math.max(allocatedSequences.get(allocationKey) ?? -1, event.sequence)
    )
    try {
      installedTraceEventSink?.(structuredClone(event))
    } catch {
      // Une projection ou une télémétrie optionnelle ne devient jamais une dépendance du run.
    }
    return this
  }

  /**
   * LE CURSEUR DE `nextSequence` SUIT NOS PROPRES ÉCRITURES. Gels résolus avec la carte
   * de la compilation du 2026-10-22 07:10 : `openSync` du journal (`nextSequence`, appelé par
   * `rebaseTraceSequence`), 8,9 s puis 1,0 s de fenêtre figée. `append` écrivait sans avancer ce
   * curseur : l'appel suivant voyait le fichier grandir et le ROUVRAIT pour relire la ligne qu'il
   * venait d'écrire — une ouverture de fichier par événement tracé, bloquante sur un disque saturé.
   *
   * `fstatSync` lit l'empreinte sur le descripteur DÉJÀ ouvert, sans rouvrir le chemin. On n'avance
   * que si la taille vaut exactement « curseur + notre ligne » : une ligne d'un autre processus,
   * écrite entre-temps, laisse le curseur en place et sera relue, comme avant.
   */
  private avancerCurseurApresEcriture(
    conversationId: string,
    descriptor: number,
    octets: number,
    sequence: number
  ): void {
    const curseur = this.sequenceCursors.get(conversationId)
    if (!curseur) return
    try {
      const stats = fstatSync(descriptor)
      if (stats.size !== curseur.offset + octets) return
      this.sequenceCursors.set(conversationId, {
        offset: stats.size,
        mtimeMs: stats.mtimeMs,
        lastSequence: Math.max(curseur.lastSequence, sequence)
      })
    } catch {
      // Empreinte illisible : le curseur reste en place, la relecture d'avant sert de repli.
    }
  }

  /*
   * RELECTURE INCREMENTALE — correction du gel « entree-sortie-bloquante » qui GRANDIT.
   *
   * PROUVE : chaque appel relisait et reparsait le fichier ENTIER, de facon synchrone, sur le
   * thread qui tient la fenetre — sur conv-54.jsonl (5,6 Mo) un appel coute 25 a 128 ms, et il
   * existe 12 sites d'appel dans le main (orchestration-observability.ts x3, orchestration-
   * outcome-trace.ts, tool-usage.ts, autowin-kaizen-context.ts, index.ts x6), tous par requete.
   * NON PROUVE : que cette repetition explique A ELLE SEULE les gels de 1,4 s -> 4,4 s de
   * gels.jsonl. La frequence d'appel reelle par tour n'a pas ete instrumentee, et une autre cause
   * documentee dans ce fichier (verrou de sequence orphelin) couvre les pics de 25 a 44 s. Ce que
   * la correction supprime avec certitude : un cout de relecture proportionnel a la taille du
   * journal, mesure 25 ms -> <= 0,2 ms sur le vrai fichier. Une trace est un flux d'APPENDS : seuls les octets
   * ajoutes depuis la derniere lecture ont besoin d'etre parses. Le fichier reste l'autorite —
   * fichier disparu, raccourci ou reecrit a taille egale = relecture complete.
   */
  private lireIncremental(conversationId: string, strict: boolean): TraceEventV1[] {
    const cache = strict ? this.readCursorsStrict : this.readCursorsVue
    const path = this.path(conversationId)
    this.noterRelecture(conversationId)
    if (!existsSync(path)) {
      cache.delete(conversationId)
      return []
    }
    const stats = statSync(path)
    const reprise = repriseDeLecture(cache.get(conversationId), stats)

    if (reprise.offset > 0 && stats.size === reprise.offset) {
      // Re-insere pour marquer l'usage recent : Map preserve l'ordre d'insertion (eviction LRU).
      cache.delete(conversationId)
      cache.set(conversationId, reprise)
      return [...reprise.events].sort((a, b) => a.sequence - b.sequence)
    }

    const suffixe = this.lireSuffixe(path, reprise.offset, stats.size)
    return this.integrerSuffixe(conversationId, strict, reprise, stats.mtimeMs, suffixe)
  }

  /**
   * LIT LA TRACE D'UN FIL HORS DU FIL DE LA FENETRE, pour que la lecture synchrone qui suit n'ait plus
   * rien a ouvrir : elle garde sa verification (taille, date) et ne relit que ce qui s'est ecrit entre
   * les deux. Prepare aussi le prochain numero (`nextSequence`). A attendre par tout appelant
   * asynchrone. Ne rejette jamais : absente ou corrompue, la trace est jugee par la lecture d'apres.
   */
  async lireDAvance(conversationId: string): Promise<void> {
    try {
      const path = this.path(conversationId)
      this.noterRelecture(conversationId)
      const stats = await statAsync(path)
      const precedent = this.readCursorsStrict.get(conversationId)
      const reprise = repriseDeLecture(precedent, stats)
      if (stats.size > reprise.offset) {
        const suffixe = await this.lireSuffixeSansBloquer(path, reprise.offset, stats.size)
        // Une lecture synchrone est passee pendant l'attente : la sienne est plus fraiche.
        if (this.readCursorsStrict.get(conversationId) !== precedent) return
        this.integrerSuffixe(conversationId, true, reprise, stats.mtimeMs, suffixe)
      }
      const lu = this.readCursorsStrict.get(conversationId)
      const curseur = this.sequenceCursors.get(conversationId)
      if (!lu || (curseur && curseur.offset >= lu.offset)) return
      this.sequenceCursors.set(conversationId, {
        offset: lu.offset,
        mtimeMs: lu.mtimeMs,
        lastSequence: lu.events.reduce((max, e) => Math.max(max, e.sequence), -1)
      })
    } catch {
      // La lecture synchrone qui suit rendra le meme verdict, avec son erreur.
    }
  }

  /** Conversations dont la trace est tenue en memoire — sonde, lue par les tests. */
  get tracesEnMemoire(): number {
    return new Set([...this.readCursorsStrict.keys(), ...this.readCursorsVue.keys()]).size
  }

  private noterRelecture(conversationId: string): void {
    this.derniereRelecture.set(conversationId, Date.now())
    this.prevoirMenage(RELECTURE_INUTILISEE_MS)
  }

  /**
   * Un seul minuteur, qui n'empeche pas le processus de finir et s'arrete quand rien n'est tenu. Il ne
   * connait le store que par une reference faible : un store ouvert le temps d'un comptage
   * (`tool-usage.ts`) doit partir aussitot, avec ses traces.
   */
  private prevoirMenage(delai: number): void {
    if (this.menagePrevu) return
    const store = new WeakRef(this)
    this.menagePrevu = setTimeout(() => store.deref()?.oublierLesInutilisees(), delai)
    this.menagePrevu.unref()
  }

  private oublierLesInutilisees(): void {
    this.menagePrevu = undefined
    const limite = Date.now() - RELECTURE_INUTILISEE_MS
    let plusAncienne = Infinity
    for (const [id, quand] of this.derniereRelecture) {
      if (quand > limite) {
        plusAncienne = Math.min(plusAncienne, quand)
        continue
      }
      this.derniereRelecture.delete(id)
      this.readCursorsStrict.delete(id)
      this.readCursorsVue.delete(id)
    }
    if (plusAncienne !== Infinity) this.prevoirMenage(plusAncienne - limite)
  }

  /** Ajoute au cache de relecture les lignes d'un suffixe, et rend toute la trace. */
  private integrerSuffixe(
    conversationId: string,
    strict: boolean,
    reprise: CurseurDeLecture,
    mtimeMs: number,
    suffixe: Buffer
  ): TraceEventV1[] {
    const cache = strict ? this.readCursorsStrict : this.readCursorsVue
    const completeBytes = suffixe.lastIndexOf(0x0a) + 1
    const lignesCompletes = suffixe.subarray(0, completeBytes).toString('utf8').split('\n')
    const reste = suffixe.subarray(completeBytes).toString('utf8')
    if (lignesCompletes.length && lignesCompletes[lignesCompletes.length - 1] === '')
      lignesCompletes.pop()

    const events = [...reprise.events]
    let offset = reprise.offset
    let ligne = reprise.ligne
    const { textes } = reprise
    for (const [rang, brute] of lignesCompletes.entries()) {
      const derniereDuFichier = !reste && rang === lignesCompletes.length - 1
      const consommes = Buffer.byteLength(brute, 'utf8') + 1
      const texte = brute.endsWith('\r') ? brute.slice(0, -1) : brute
      if (!texte) {
        offset += consommes
        ligne += 1
        continue
      }
      const event = this.parseLigne(texte, conversationId, ligne + 1, strict, derniereDuFichier)
      if (event === 'tolere') break
      if (event) events.push(gelerProfond(allegerCharges(event, textes)))
      offset += consommes
      ligne += 1
    }
    if (reste) {
      const texte = reste.endsWith('\r') ? reste.slice(0, -1) : reste
      const event = texte ? this.parseLigne(texte, conversationId, ligne + 1, strict, true) : null
      if (event && event !== 'tolere') events.push(gelerProfond(allegerCharges(event, textes)))
    }

    cache.delete(conversationId)
    cache.set(conversationId, { offset, mtimeMs, ligne, events, textes })
    while (cache.size > CACHE_RELECTURE_MAX) cache.delete(cache.keys().next().value as string)
    return [...events].sort((a, b) => a.sequence - b.sequence)
  }

  /** Parse une ligne ; rend `'tolere'` pour une derniere ligne tronquee, `null` pour une entree ignoree. */
  private parseLigne(
    texte: string,
    conversationId: string,
    numeroLigne: number,
    strict: boolean,
    derniereDuFichier: boolean
  ): TraceEventV1 | null | 'tolere' {
    try {
      const event = assertTraceEvent(JSON.parse(texte) as TraceEventV1)
      return event.conversationId === conversationId ? event : null
    } catch (error) {
      if (!strict) return null
      if (derniereDuFichier && error instanceof SyntaxError) return 'tolere'
      throw new Error(`trace corrompue ligne ${numeroLigne}`, { cause: error })
    }
  }

  private lireSuffixe(path: string, offset: number, size: number): Buffer {
    const longueur = Math.max(0, size - offset)
    const tampon = Buffer.allocUnsafe(longueur)
    if (longueur === 0) return tampon
    const descriptor = openSync(path, 'r')
    let lus = 0
    try {
      while (lus < longueur) {
        const read = readSync(descriptor, tampon, lus, longueur - lus, offset + lus)
        if (read === 0) break
        lus += read
      }
    } finally {
      closeSync(descriptor)
    }
    this.scannedReadBytes += lus
    return tampon.subarray(0, lus)
  }

  /** `lireSuffixe` sans tenir la boucle d'evenements. */
  private async lireSuffixeSansBloquer(
    path: string,
    offset: number,
    size: number
  ): Promise<Buffer> {
    const tampon = Buffer.allocUnsafe(size - offset)
    const fichier = await ouvrirAsync(path, 'r')
    let lus = 0
    try {
      while (lus < tampon.length) {
        const { bytesRead } = await fichier.read(tampon, lus, tampon.length - lus, offset + lus)
        if (bytesRead === 0) break
        lus += bytesRead
      }
    } finally {
      await fichier.close()
    }
    this.scannedReadBytes += lus
    return tampon.subarray(0, lus)
  }

  readConversation(conversationId: string): TraceEventV1[] {
    return this.lireIncremental(conversationId, true)
  }

  /** Lecture reservee aux vues derivees : ignore chaque entree invalide sans masquer la corruption canonique. */
  readConversationBestEffort(conversationId: string): TraceEventV1[] {
    return this.lireIncremental(conversationId, false)
  }

  nextSequence(conversationId: string): number {
    const path = this.path(conversationId)
    if (!existsSync(path)) {
      this.sequenceCursors.set(conversationId, { offset: 0, mtimeMs: 0, lastSequence: -1 })
      this.lastSequences.delete(conversationId)
      return this.reserveSequence(conversationId, 0)
    }

    const stats = statSync(path)
    const cursor = this.sequenceCursors.get(conversationId)
    if (!cursor)
      return this.reserveSequence(
        conversationId,
        this.warmSequenceCursor(conversationId, path, stats.mtimeMs)
      )

    if (stats.size === cursor.offset && stats.mtimeMs === cursor.mtimeMs) {
      return this.reserveSequence(
        conversationId,
        Math.max(cursor.lastSequence, this.lastSequences.get(conversationId) ?? -1) + 1
      )
    }
    if (stats.size < cursor.offset || stats.size === cursor.offset) {
      return this.reserveSequence(
        conversationId,
        this.warmSequenceCursor(conversationId, path, stats.mtimeMs)
      )
    }

    const suffix = Buffer.allocUnsafe(stats.size - cursor.offset)
    const descriptor = openSync(path, 'r')
    let bytesRead = 0
    try {
      while (bytesRead < suffix.length) {
        const read = readSync(
          descriptor,
          suffix,
          bytesRead,
          suffix.length - bytesRead,
          cursor.offset + bytesRead
        )
        if (read === 0) break
        bytesRead += read
      }
    } finally {
      closeSync(descriptor)
    }
    const availableSuffix = suffix.subarray(0, bytesRead)
    this.scannedSequenceBytes += bytesRead
    const completeBytes = availableSuffix.lastIndexOf(0x0a) + 1
    const lastSequence = this.scanSequenceLines(
      conversationId,
      availableSuffix.subarray(0, completeBytes),
      cursor.lastSequence
    )
    const nextCursor = {
      offset: cursor.offset + completeBytes,
      mtimeMs: stats.mtimeMs,
      lastSequence
    }
    this.sequenceCursors.set(conversationId, nextCursor)
    this.lastSequences.set(conversationId, lastSequence)
    return this.reserveSequence(conversationId, lastSequence + 1)
  }

  /** Octets réellement inspectés par les relectures de conversation, exposés pour la garde de complexité. */
  get readScanBytes(): number {
    return this.scannedReadBytes
  }

  /** Octets réellement inspectés par `nextSequence`, exposés pour la garde de complexité. */
  get sequenceScanBytes(): number {
    return this.scannedSequenceBytes
  }

  /**
   * QUEUE DE FICHIER LUE, PAS LE FICHIER ENTIER.
   *
   * Le défaut, mesuré le 2026-09-12 : cette fonction faisait `readFileSync` sur la trace COMPLÈTE
   * au tout premier événement d'une conversation — 18 Mo, et 3,2 s pour 83 lectures
   * à l'ouverture d'une trace, sur le fil qui dessine l'interface. Or elle ne cherche qu'UNE
   * chose : le plus grand numéro d'événement déjà écrit.
   *
   * Pourquoi la queue SUFFIT : `append` refuse tout événement dont le numéro n'est pas strictement
   * supérieur au précédent (« sequence non monotone »). Le plus grand numéro est donc sur la
   * DERNIÈRE ligne complète du fichier — inutile de relire le début.
   *
   * Et si la fenêtre ne contient aucune ligne complète (un seul événement plus gros qu'elle), on
   * l'ÉLARGIT jusqu'à en trouver une, au pire jusqu'au fichier entier : on préfère relire beaucoup
   * une fois plutôt que rendre un numéro faux — un numéro faux casserait la trace.
   */
  private warmSequenceCursor(conversationId: string, path: string, mtimeMs: number): number {
    const taille = statSync(path).size
    let fenetre = TAILLE_FENETRE_QUEUE
    let debut = 0
    let tampon = Buffer.alloc(0)
    let dernierSaut = -1

    let completes = Buffer.alloc(0)
    const descriptor = openSync(path, 'r')
    try {
      for (;;) {
        debut = Math.max(0, taille - fenetre)
        const longueur = taille - debut
        const lu = Buffer.allocUnsafe(longueur)
        let lus = 0
        while (lus < longueur) {
          const read = readSync(descriptor, lu, lus, longueur - lus, debut + lus)
          if (read === 0) break
          lus += read
        }
        this.scannedSequenceBytes += lus
        tampon = lu.subarray(0, lus)
        dernierSaut = tampon.lastIndexOf(0x0a)
        // Une fenêtre qui ne commence pas au début du fichier coupe une ligne en deux : on repart
        // après le premier saut de ligne, sinon on lirait un demi-JSON.
        const premiereLigne = debut === 0 ? 0 : tampon.indexOf(0x0a) + 1
        completes =
          dernierSaut >= premiereLigne && premiereLigne >= 0
            ? tampon.subarray(premiereLigne, dernierSaut + 1)
            : Buffer.alloc(0)
        // AUCUNE ligne complète dans la fenêtre : elle tombe au milieu d'un événement géant. On
        // élargit — un numéro faux serait bien plus cher qu'une lecture de plus.
        if (completes.length > 0 || debut === 0) break
        fenetre *= 8
      }
    } finally {
      closeSync(descriptor)
    }
    const lastSequence = this.scanSequenceLines(conversationId, completes, -1)
    this.sequenceCursors.set(conversationId, {
      // Décalage compté depuis le DÉBUT du fichier : c'est lui qui rend les lectures suivantes
      // incrémentales, la fenêtre ne change rien à son sens.
      offset: dernierSaut >= 0 ? debut + dernierSaut + 1 : 0,
      mtimeMs,
      lastSequence
    })
    this.lastSequences.set(conversationId, lastSequence)
    return lastSequence + 1
  }

  private scanSequenceLines(
    conversationId: string,
    content: Buffer,
    initialSequence: number
  ): number {
    let lastSequence = initialSequence
    for (const line of content.toString('utf8').split(/\r?\n/)) {
      if (!line) continue
      try {
        const event = assertTraceEvent(JSON.parse(line) as TraceEventV1)
        if (event.conversationId === conversationId) {
          lastSequence = Math.max(lastSequence, event.sequence)
        }
      } catch (error) {
        throw new Error('trace corrompue pendant allocation de sequence', { cause: error })
      }
    }
    return lastSequence
  }

  exportConversation(conversationId: string): TraceEventV1[] {
    return this.readConversation(conversationId)
  }
  importConversation(events: TraceEventV1[]): this {
    for (const event of events) this.append(event)
    return this
  }
  /**
   * Relache tous les descripteurs d'ecriture gardes par `descripteurOuvert`. Une ecriture suivante
   * rouvre simplement le sien. A appeler par qui a CREE le store pour un usage borne : sous Windows,
   * un fichier encore ouvert ne s'efface qu'« en attente », et son dossier ne se supprime plus
   * (EPERM a la suppression des dossiers de test).
   */
  fermer(): void {
    for (const descriptor of this.descriptors.values()) closeSync(descriptor)
    this.descriptors.clear()
    // Une ouverture anticipee encore en vol se refermera d'elle-meme a son arrivee.
    this.ouverturesEnCours.clear()
  }

  deleteConversation(conversationId: string): boolean {
    const path = this.path(conversationId)
    // Annuler AVANT de tester l'existence : une ouverture anticipee en vol creerait le fichier.
    const ouvertureEnVol = this.ouverturesEnCours.get(conversationId)
    if (ouvertureEnVol !== undefined) {
      this.ouverturesEnCours.delete(conversationId)
      this.ouverturesSupprimees.add(ouvertureEnVol)
    }
    if (!existsSync(path)) return false
    const descriptor = this.descriptors.get(conversationId)
    if (descriptor !== undefined) {
      closeSync(descriptor)
      this.descriptors.delete(conversationId)
    }
    rmSync(path)
    this.ids.delete(conversationId)
    this.lastSequences.delete(conversationId)
    this.sequenceCursors.delete(conversationId)
    this.readCursorsStrict.delete(conversationId)
    this.readCursorsVue.delete(conversationId)
    this.derniereRelecture.delete(conversationId)
    allocatedSequences.delete(this.sequenceKey(conversationId))
    reservedSequences.delete(this.sequenceKey(conversationId))
    rmSync(join(this.root, `.${conversationId}.sequence`), { force: true })
    return true
  }
  appendRawForRecoveryTest(line: string): void {
    mkdirSync(this.root, { recursive: true })
    appendFileSync(this.path('conv-1'), line, 'utf8')
  }
}

/**
 * Resynchronise un producteur qui a pu attendre pendant qu'un run imbrique écrivait dans la même
 * conversation. La séquence proposée reste valable si aucun autre producteur ne l'a dépassée.
 */
export function rebaseTraceSequence(
  store: TraceStore,
  conversationId: string,
  proposedSequence: number
): number {
  return Math.max(proposedSequence, store.nextSequence(conversationId))
}
