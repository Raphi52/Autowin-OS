import {
  appendFileSync,
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  readdirSync
} from 'node:fs'
import { appendFile, mkdir } from 'node:fs/promises'
import { basename, join } from 'node:path'

/**
 * Ledger d'activité des agents IN-APP — append-only JSONL, un fichier par jour
 * (`trace-YYYY-MM-DD.jsonl`). Chaque commande bus / événement pilote / étape
 * d'orchestration y laisse une ligne pour le diagnostic durable des actions in-app.
 */

export interface TraceEvent {
  ts: string
  source: 'bus' | 'pilot' | 'orchestrate'
  name: string
  detail?: string
  ok?: boolean
  /**
   * Charge STRUCTUREE, quand l'evenement doit se compter et non se lire.
   *
   * `detail` est une chaine libre plafonnee : parfaite pour un humain, inutilisable pour une
   * mesure. Cadrage du 2026-08-22 : trois tentatives de repartir les causes de refus d'integration
   * ont echoue faute d'un champ sur lequel comparer — on grepait de la prose, et les occurrences
   * trouvees etaient du CODE SOURCE cite par des agents. Un champ egalable ferme cette porte.
   */
  data?: Record<string, string | number | boolean | string[]>
}

/** Nom canonique de l'evenement « une integration a ete refusee ». */
export const REFUS_INTEGRATION = 'integration-refusee'

/** Au-dela, la liste gonfle le ledger sans rien apprendre — le TOTAL, lui, reste exact. */
const REFUS_FICHIERS_MAX = 20

/**
 * Construit l'evenement de refus d'integration. Fonction PURE : elle ne sait pas ecrire, donc elle
 * se teste sans disque et le meme evenement peut partir vers un autre puits demain.
 */
export function evenementRefusIntegration(refus: {
  cause: string
  agentId: string
  files: readonly string[]
  /**
   * Rang de la tentative. Le coordinateur reessaie jusqu'a 6 fois : sans ce champ, compter les
   * evenements donnerait la CHURN des reessais et non le nombre de runs touches — l'exacte
   * confusion qui a invalide trois mesures le 2026-08-22. Avec lui : incidents = `agentId`
   * distincts, churn = evenements. Defaut 1, jamais absent : un champ parfois la oblige le
   * consommateur a deviner.
   */
  tentative?: number
  detail?: string
}): Omit<TraceEvent, 'ts'> {
  return {
    source: 'orchestrate',
    name: REFUS_INTEGRATION,
    // Un refus n'est JAMAIS un succes : sans ce faux, un comptage naif le rangerait avec les
    // integrations reussies.
    ok: false,
    ...(refus.detail ? { detail: refus.detail } : {}),
    data: {
      cause: refus.cause,
      agentId: refus.agentId,
      files: refus.files.slice(0, REFUS_FICHIERS_MAX),
      filesTotal: refus.files.length,
      tentative: refus.tentative ?? 1
    }
  }
}

const DETAIL_CAP = 200

/** Saut de ligne SANS sequence d'echappement : cinq fois dans cette session un `\n` injecte est
 * devenu un vrai retour a la ligne et a casse la source. On ne se repose plus sur l'echappement. */
const SAUT_DE_LIGNE = String.fromCharCode(10)

/**
 * Budget d'octets par evenement demande, pour lire la QUEUE du fichier au lieu de son integralite.
 *
 * Candidat du scout interne du 2026-08-19 (score 86), confirme par son juge (« ledger entier dans
 * ledger.ts:59 ») : `recent(n)` chargeait le fichier ENTIER pour n'en garder que les n dernieres
 * lignes. Sur une journee chargee, le diagnostic devenait la chose la plus couteuse de la session.
 *
 * 1 Ko par evenement est large : un evenement plafonne a 200 caracteres de detail en pese ~300.
 */
const OCTETS_PAR_EVENEMENT = 1_024
const OCTETS_MIN = 8_192
const OCTETS_MAX = 4_000_000

/** Etat de sante du tracage — un ledger muet se lit comme un ledger vide, donc comme « rien ». */
interface SanteLedger {
  ecrituresEchouees: number
  lecturesEchouees: number
  lignesCorrompues: number
  octetsLus: number
  derniereErreur?: string
  enBonneSante: boolean
}

/**
 * Lit les `octets` derniers octets d'un fichier, en UTF-8, sans jamais le charger en entier.
 *
 * Ce n'est PAS `readBoundedUtf8FileWithin` : celui-la lit le DEBUT d'un fichier Behaviour, avec ses
 * controles de racine et de lien. Ici on veut la FIN d'un journal append-only. Deux faits differents,
 * deux lecteurs — mais un seul par fait.
 *
 * La premiere ligne est jetee des que la fenetre ne commence pas au debut du fichier : elle est
 * coupee en son milieu, et une moitie de JSON compterait comme une ligne corrompue alors qu'elle est
 * intacte sur le disque.
 */
function queueUtf8(chemin: string, octets: number): { texte: string; lus: number } {
  const fd = openSync(chemin, 'r')
  try {
    const taille = fstatSync(fd).size
    const longueur = Math.min(taille, octets)
    const depart = taille - longueur
    const tampon = Buffer.allocUnsafe(longueur)
    let lus = 0
    while (lus < longueur) {
      const n = readSync(fd, tampon, lus, longueur - lus, depart + lus)
      if (n <= 0) break
      lus += n
    }
    let texte = tampon.subarray(0, lus).toString('utf8')
    if (depart > 0) {
      const saut = texte.indexOf(SAUT_DE_LIGNE)
      texte = saut < 0 ? '' : texte.slice(saut + 1)
    }
    return { texte, lus }
  } finally {
    closeSync(fd)
  }
}

export class TraceLedger {
  constructor(private readonly dir: string) {}

  // Compteurs de sante. Le tracage ne doit jamais casser l'action tracee, mais son echec ne doit
  // pas non plus etre invisible : candidat du scout interne (score 65), « erreurs de ledger
  // silencieuses ». Dossier absent, disque plein, permission refusee, ligne corrompue — tout etait
  // avale, donc un tracage totalement mort se lisait comme un tracage vide.
  private ecrituresEchouees = 0
  private lecturesEchouees = 0
  private lignesCorrompues = 0
  private octetsLus = 0
  private derniereErreur?: string

  /** Etat du tracage, lisible sans jamais jeter. `enBonneSante` est faux des le premier incident. */
  sante(): SanteLedger {
    return {
      ecrituresEchouees: this.ecrituresEchouees,
      lecturesEchouees: this.lecturesEchouees,
      lignesCorrompues: this.lignesCorrompues,
      octetsLus: this.octetsLus,
      ...(this.derniereErreur ? { derniereErreur: this.derniereErreur } : {}),
      enBonneSante:
        this.ecrituresEchouees === 0 && this.lecturesEchouees === 0 && this.lignesCorrompues === 0
    }
  }

  private noter(erreur: unknown): string {
    const texte = erreur instanceof Error ? erreur.message : String(erreur)
    this.derniereErreur = texte.slice(0, DETAIL_CAP)
    return this.derniereErreur
  }

  private fileFor(date: Date): string {
    const d = date.toISOString().slice(0, 10)
    return join(this.dir, `trace-${d}.jsonl`)
  }

  /*
   * HORS DU FIL PRINCIPAL (2026-11-28). `gels.jsonl`, 27/11 12:40 : un `appendFileSync` de ce journal a
   * figé la fenêtre 3,4 s, appelé par `bus.trace` (src/main/index.ts) à CHAQUE commande du bus. La
   * ligne part donc sur le pool d'E/S de Node, sans aucun appel synchrone, dossier compris. Ce que
   * l'écriture bloquante donnait sans y penser, gardé ici :
   *  - l'ORDRE : une seule boucle d'écriture par fichier (`ecritures`), qui pose toujours la tête
   *    de sa file ;
   *  - la RELECTURE : les lignes pas encore posées (`enAttente`) font partie du journal (`recent`) ;
   *  - le COMPTE des échecs : chaque événement que le disque refuse compte UN échec, et n'est pas
   *    réessayé, comme avant ;
   *  - l'ARRÊT de l'app : `flushSync`, dans `before-quit`, pose en bloquant ce qui attend encore.
   * Prix assumé : une mort BRUTALE du processus perd les lignes pas encore posées.
   */
  /** Lignes pas encore posées, par fichier, dans l'ordre. `flushSync` remplace la file qu'il pose. */
  private readonly enAttente = new Map<string, string[]>()
  private readonly ecritures = new Map<string, Promise<void>>()

  append(e: Omit<TraceEvent, 'ts'>): void {
    let ligne: string
    try {
      const ev: TraceEvent = {
        ts: new Date().toISOString(),
        source: e.source,
        name: e.name,
        detail: e.detail ? e.detail.slice(0, DETAIL_CAP) : undefined,
        ok: e.ok,
        ...(e.data ? { data: e.data } : {})
      }
      ligne = `${JSON.stringify(ev)}\n`
    } catch (erreur) {
      // Le tracage ne doit JAMAIS casser l'action tracee — mais son echec est desormais COMPTE.
      this.ecrituresEchouees += 1
      this.noter(erreur)
      return
    }
    const fichier = this.fileFor(new Date())
    const file = this.enAttente.get(fichier)
    if (file) file.push(ligne)
    else this.enAttente.set(fichier, [ligne])
    // Une boucle déjà en route posera, à sa prochaine passe, la ligne qui vient d'arriver.
    if (!this.ecritures.has(fichier)) {
      this.ecritures.set(
        fichier,
        Promise.resolve().then(() => this.poserLaFile(fichier))
      )
    }
  }

  /** Pose la file d'un fichier, lot après lot, jusqu'à ce qu'elle soit vide. Ne jette jamais. */
  private async poserLaFile(fichier: string): Promise<void> {
    for (let file = this.enAttente.get(fichier); file && file.length > 0;) {
      const lot = file.length
      try {
        await mkdir(this.dir, { recursive: true })
        await appendFile(fichier, file.slice(0, lot).join(''), 'utf8')
      } catch (erreur) {
        this.ecrituresEchouees += lot
        this.noter(erreur)
      }
      // `flushSync` a pu poser cette file pendant l'écriture : on ne retire que de la file écrite.
      if (this.enAttente.get(fichier) === file) {
        file.splice(0, lot)
        if (file.length === 0) this.enAttente.delete(fichier)
      }
      file = this.enAttente.get(fichier)
    }
    this.ecritures.delete(fichier)
  }

  /**
   * Pose en BLOQUANT ce qui n'est pas encore sur le disque — réservé à l'arrêt de l'app. Une ligne
   * dont l'écriture était déjà en route peut alors être posée deux fois : un doublon, préféré à une
   * trace perdue (même choix que `flushConversationFileTraces`). Ne jette jamais.
   */
  flushSync(): void {
    for (const [fichier, lignes] of [...this.enAttente]) {
      this.enAttente.delete(fichier)
      try {
        mkdirSync(this.dir, { recursive: true })
        appendFileSync(fichier, lignes.join(''), 'utf8')
      } catch (erreur) {
        this.ecrituresEchouees += lignes.length
        this.noter(erreur)
      }
    }
  }

  /** Attend que les lignes en route soient posées. Pour les TESTS : la production n'attend jamais. */
  async attendreEcritures(): Promise<void> {
    while (this.ecritures.size > 0) await Promise.all([...this.ecritures.values()])
  }

  /** Derniers n événements (fichiers du plus récent au plus ancien), lignes en route comprises. */
  recent(n = 300): TraceEvent[] {
    const enRoute = new Map(
      [...this.enAttente].map(([fichier, lignes]) => [basename(fichier), lignes] as const)
    )
    const surDisque = new Set<string>()
    try {
      for (const f of readdirSync(this.dir)) {
        if (f.startsWith('trace-') && f.endsWith('.jsonl')) surDisque.add(f)
      }
    } catch (erreur) {
      // Un dossier pas encore créé par la première écriture en route n'est pas une lecture ratée.
      const absent = (erreur as NodeJS.ErrnoException).code === 'ENOENT'
      if (!absent || enRoute.size === 0) {
        this.lecturesEchouees += 1
        this.noter(erreur)
        return []
      }
    }
    const files = [...new Set([...surDisque, ...enRoute.keys()])].sort().reverse()
    const out: TraceEvent[] = []
    for (const f of files) {
      if (out.length >= n) break
      try {
        // QUEUE seulement : le budget suit ce qu'il reste a remplir, borne haut et bas.
        const budget = Math.min(
          OCTETS_MAX,
          Math.max(OCTETS_MIN, (n - out.length) * OCTETS_PAR_EVENEMENT)
        )
        const { texte, lus } = surDisque.has(f)
          ? queueUtf8(join(this.dir, f), budget)
          : { texte: '', lus: 0 }
        this.octetsLus += lus
        // Une ligne qui vient d'atterrir est sur le disque ET encore en file : comptée une fois.
        const memoire = (enRoute.get(f) ?? []).filter((ligne) => !texte.includes(ligne))
        const lines = [...texte.trimEnd().split(SAUT_DE_LIGNE), ...memoire].reverse()
        for (const line of lines) {
          if (out.length >= n) break
          if (!line.trim()) continue
          try {
            out.push(JSON.parse(line) as TraceEvent)
          } catch (erreur) {
            this.lignesCorrompues += 1
            this.noter(erreur)
          }
        }
      } catch (erreur) {
        this.lecturesEchouees += 1
        this.noter(erreur)
      }
    }
    return out // du plus récent au plus ancien
  }
}
