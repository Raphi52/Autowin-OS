/**
 * PETITE TV DU BUREAU CACHE (2026-09-13). Quand un agent travaille dans un bureau Windows
 * cache (scripts/hdesk-lancer.ps1), le fil montre ce qui s'y passe, en lecture seule.
 *
 * - Bureaux VIVANTS : enumeres par le processus de capture (`list`). Un bureau ferme disparait de
 *   la liste — c'est la seule verite de « ferme », le registre peut etre perime.
 * - Lien TRAVAIL <-> BUREAU : %LOCALAPPDATA%/autowin-hdesk/<id>.json (hors depot : les agents
 *   tournent dans des copies de travail) ecrit par hdesk-lancer.ps1
 *   (-Travail, -Conversation).
 * - Processus de capture OUVERT (scripts/hdesk-tv.ps1) : compile le C# une fois. S'il meurt, repli
 *   sur hdesk-observe.ps1 par image. Il s'arrete apres INACTIVITE_MS sans demande (TV fermee,
 *   fil quitte) et a la sortie de l'app.
 */
import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, mkdtempSync } from 'node:fs'
import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { supprimerArbre, supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { empreinteConnue } from '../store/worktree-manager-empreintes'

/**
 * Racine des scripts de capture. Installée, l'app vit dans `app.asar`, que PowerShell ne sait pas
 * ouvrir : electron-builder.yml extrait les scripts (asarUnpack) dans `app.asar.unpacked`. Sans cette
 * substitution, la TV marche en dev et ne voit AUCUN bureau une fois installée (mesure 2026-09-13 :
 * instance packagée, bureau caché vivant, panneau absent). Même parade que resolveOutlookScriptPath.
 */
export function racineScriptsHorsArchive(appPath: string): string {
  return join(
    appPath
      .split(/[\\/]/)
      .map((s) => (s === 'app.asar' ? 'app.asar.unpacked' : s))
      .join(sep)
  )
}

export const ID_BUREAU = /^[a-zA-Z0-9_-]+$/
export const INACTIVITE_MS = 8000

export interface EntreeRegistre {
  id: string
  travail?: string
  conversationId?: string
  pid?: number
  lanceLe?: string
}

export interface BureauTv {
  id: string
  travail: string
  conversationId?: string
  lanceLe?: string
}

export type ImageTv =
  | { statut: 'ok'; id: string; dataUrl: string; width: number; height: number }
  | { statut: 'uni'; id: string; dataUrl: string }
  | { statut: 'ferme'; id: string }
  | { statut: 'erreur'; id: string; message: string }

export function lireRegistre(dossier: string): EntreeRegistre[] {
  if (!existsSync(dossier)) return []
  const entrees: EntreeRegistre[] = []
  for (const nom of readdirSync(dossier)) {
    if (!nom.endsWith('.json')) continue
    try {
      const fiche = ficheLisible(readFileSync(join(dossier, nom), 'utf8'))
      if (fiche) entrees.push(fiche)
    } catch {
      // Fichier illisible : ignore, le bureau reste listable sans libelle.
    }
  }
  return entrees
}

function ficheLisible(texte: string): EntreeRegistre | undefined {
  const brut = JSON.parse(texte.replace(/^\uFEFF/, ''))
  return typeof brut?.id === 'string' && ID_BUREAU.test(brut.id) ? brut : undefined
}

/**
 * `lireRegistre` sans tenir la fenetre : le fil et la vue relisent les fiches tant qu'un agent
 * travaille dans un bureau. Memes fiches, dans le meme ordre ; dossier absent = aucune.
 */
export async function lireRegistreHorsFil(dossier: string): Promise<EntreeRegistre[]> {
  const noms = await readdir(dossier).catch(() => [] as string[])
  const fiches = await Promise.all(
    noms
      .filter((nom) => nom.endsWith('.json'))
      .map((nom) =>
        readFile(join(dossier, nom), 'utf8')
          .then(ficheLisible)
          .catch(() => undefined)
      )
  )
  return fiches.filter((fiche) => fiche !== undefined)
}

/** Le processus existe-t-il encore ? `kill(pid, 0)` n'envoie rien : il ne fait que sonder. */
export function processusVivant(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    // EPERM : il existe mais appartient a un autre utilisateur.
    return (e as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Ticks .NET (100 ns depuis l'an 1) de l'epoque Unix : origine des dates de la sonde Windows. */
const TICKS_EPOQUE_UNIX = 621_355_968_000_000_000n
/** Meme marge que hdesk-lancer.ps1 et hdesk-fermer.ps1 (« ne avant lanceLe + 5 s »). */
const MARGE_INSCRIPTION_MS = 5_000

/** Instant de naissance (ms Unix) lu dans une empreinte Windows `ticks|chemin`, sinon null. */
function naissanceEmpreinte(empreinte: string): number | null {
  const ticks = /^(\d+)\|/.exec(empreinte)?.[1]
  if (!ticks) return null
  const valeur = BigInt(ticks)
  // Une empreinte Linux (tops d'horloge depuis l'amorcage) n'est pas une date : illisible.
  return valeur < TICKS_EPOQUE_UNIX ? null : Number((valeur - TICKS_EPOQUE_UNIX) / 10_000n)
}

/**
 * L'APPLICATION DU BUREAU VIT-ELLE ENCORE ?
 *
 * Un numero de processus vivant ne suffit pas : Windows reattribue les numeros, et la TV restait
 * « en direct » sur un bureau vide des qu'un autre programme heritait du numero. Les scripts
 * appliquaient deja la bonne regle (hdesk-lancer.ps1, hdesk-fermer.ps1 : ne avant `lanceLe` + 5 s) ;
 * l'app ne la connaissait pas. La fiche est ecrite APRES la fenetre de l'application, donc
 * l'application d'origine est nee avant `lanceLe` ; un heritier du numero nait apres sa mort.
 *
 * L'empreinte vient de la sonde PARTAGEE avec les copies de travail (`empreinteConnue`) : elle ne
 * bloque JAMAIS le fil principal. Pas encore lue (`null`) = on garde, le passage suivant de la
 * liste tranche. Mort prouvee (`undefined`) = bureau fini, comme avant. Ce qui ne se lit pas (fiche
 * sans date, empreinte non Windows) reste vivant : jamais un bureau vivant cache a tort.
 * Pas de comparaison de chemin : `executable` est l'argument du lanceur, pas forcement un chemin
 * complet (« notepad »), et un chemin different ferait disparaitre un bureau bien vivant.
 */
export function applicationDuBureauVivante(
  fiche: EntreeRegistre,
  empreinte: (pid: number) => string | null | undefined = empreinteConnue
): boolean {
  if (typeof fiche.pid !== 'number') return true
  const lue = empreinte(fiche.pid)
  if (lue === undefined) return false
  if (lue === null) return true
  const ne = naissanceEmpreinte(lue)
  const inscrit = Date.parse(fiche.lanceLe ?? '')
  if (ne === null || !Number.isFinite(inscrit)) return true
  return ne <= inscrit + MARGE_INSCRIPTION_MS
}

/**
 * Bureaux a montrer dans un fil : les VIVANTS relies a CE fil, plus recent d'abord.
 */
export function fusionnerBureaux(
  vivants: readonly string[],
  registre: readonly EntreeRegistre[],
  conversationId?: string,
  pidVivant: (pid: number, fiche: EntreeRegistre) => boolean = (_pid, fiche) =>
    applicationDuBureauVivante(fiche)
): BureauTv[] {
  const parId = new Map(registre.map((e) => [e.id, e]))
  const tous: BureauTv[] = vivants
    .filter((id) => ID_BUREAU.test(id))
    // APP MORTE = BUREAU FINI (2026-09-24) : le bureau Windows survit a son application
    // (le capteur en tient une poignee), donc la TV restait « en direct » sur un Bloc-notes tue.
    .filter((id) => {
      const fiche = parId.get(id)
      return typeof fiche?.pid !== 'number' || pidVivant(fiche.pid, fiche)
    })
    .map((id) => {
      const e = parId.get(id)
      return {
        id,
        travail: e?.travail?.trim() || 'travail non relié',
        ...(e?.conversationId ? { conversationId: e.conversationId } : {}),
        ...(e?.lanceLe ? { lanceLe: e.lanceLe } : {})
      }
    })
    .sort((a, b) => (b.lanceLe ?? '').localeCompare(a.lanceLe ?? ''))
  // Seuls les bureaux de CE fil : un bureau non relie (reste de test, autre fil) devenait un onglet
  // anonyme « travail non relie » (mesure 2026-09-13 : 6 onglets orphelins). Le lanceur exige
  // desormais -Travail et -Conversation, donc un bureau d'agent ne peut plus naitre non relie.
  return conversationId ? tous.filter((b) => b.conversationId === conversationId) : []
}

/** Coin haut-gauche de la capture dans l'ecran du bureau cache (pixels physiques). */
export interface OrigineCapture {
  x: number
  y: number
}

/**
 * Origine lue dans une reponse `shot` de scripts/hdesk-tv.ps1. Absente (repli hdesk-observe.ps1,
 * capture plein ecran) ou illisible : (0,0), l'image commence au coin de l'ecran.
 */
export function origineCapture(reponse: Record<string, unknown>): OrigineCapture {
  const lire = (v: unknown): number =>
    typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0
  return { x: lire(reponse.origineX), y: lire(reponse.origineY) }
}

/**
 * CLIC DANS UNE IMAGE RECADREE (2026-10-16) : « Action refusée : Aucune fenetre en
 * (362,144) dans ce bureau ». La TV et la vue « Bureaux cachés » montrent une capture recadree autour
 * des fenetres, et le renderer rend le point en pixels de CETTE image ; hdesk-act.ps1 attend des
 * pixels de l'ECRAN du bureau. On ajoute donc l'origine du recadrage. Des coordonnees invalides
 * passent telles quelles : c'est argumentsAct qui les refuse, avec son message.
 */
export function pointEcran(g: GesteTv, origine: OrigineCapture | undefined): GesteTv {
  // Négatif = invalide aussi : -1 + origine 7 donnait 6, un clic valide à un point jamais visé.
  // Sans point (frappe vers le focus clavier) : rien à convertir.
  const x = g?.x
  const y = g?.y
  if (!origine || x === undefined || y === undefined) return g
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return g
  return { ...g, x: x + origine.x, y: y + origine.y }
}

/** Traduit une reponse `shot` en etat de TV. Bureau introuvable = ferme pendant qu'on regarde. */
export function interpreterCapture(
  id: string,
  reponse: { erreur?: string; uni?: boolean; width?: number; height?: number },
  lirePng: () => Buffer
): ImageTv {
  if (reponse.erreur) {
    if (/introuvable/i.test(reponse.erreur)) return { statut: 'ferme', id }
    return { statut: 'erreur', id, message: reponse.erreur }
  }
  const dataUrl = `data:image/png;base64,${lirePng().toString('base64')}`
  if (reponse.uni) return { statut: 'uni', id, dataUrl }
  return { statut: 'ok', id, dataUrl, width: reponse.width ?? 0, height: reponse.height ?? 0 }
}

type Reponse = Record<string, unknown> & { erreur?: string }

export const PREFIXE_DOSSIER = 'autowin-hdesk-tv-'

/**
 * Une app tuee (arret du dev server) ne passe jamais par detruire() : son dossier temporaire reste.
 * Mesure 2026-09-15 : 20 dossiers autowin-hdesk-tv-* orphelins dans %TEMP%. Purge au demarrage, sans
 * tenir la fenetre (12 s de gel mesurees sur %TEMP%). `garde` : le dossier du capteur qui demarre.
 */
export async function purgerDossiersOrphelins(racine: string, garde?: string): Promise<number> {
  let n = 0
  try {
    for (const nom of await readdir(racine)) {
      if (!nom.startsWith(PREFIXE_DOSSIER) || join(racine, nom) === garde) continue
      await supprimerArbreAsync(join(racine, nom))
      n++
    }
  } catch {
    // Dossier temporaire illisible : rien a purger.
  }
  return n
}

/**
 * EFFACE LES RESTES D'UN BUREAU FERME : sa fiche `<id>.json` et son dossier `webview2/<id>` (pose par
 * hdesk-lancer.ps1). Le lanceur rend la main avant la fermeture de l'app : seule la liste des bureaux
 * VIVANTS sait qu'il est parti. Mesure 2026-09-15 : 39 fiches mortes dans %LOCALAPPDATA%/autowin-hdesk.
 * N'appeler qu'avec une liste REELLEMENT obtenue : une liste vide par erreur effacerait tout. `fiches`
 * se lit AVANT de demander cette liste : un bureau ouvert entre les deux n'y est pas, sa fiche reste.
 */
export async function purgerBureauxFermes(
  dossier: string,
  vivants: readonly string[],
  fiches: readonly EntreeRegistre[]
): Promise<string[]> {
  const enVie = new Set(vivants)
  const effaces: string[] = []
  for (const e of fiches) {
    if (enVie.has(e.id)) continue
    try {
      await supprimerArbreAsync(join(dossier, 'webview2', e.id))
      await rm(join(dossier, `${e.id}.json`), { force: true })
      effaces.push(e.id)
    } catch {
      // Fichier encore tenu par un processus qui se termine : repris au prochain passage.
    }
  }
  // JOURNAL DES GESTES et LECTURES GARDÉES (repères de scripts/hdesk-arbre.cs, avec les noms des
  // éléments lus) : partent avec leur bureau, qu'il ait une fiche ou non (ui-capture-*).
  for (const nom of await readdir(dossier).catch(() => [] as string[])) {
    const m = /^([a-zA-Z0-9_-]+)\.(?:gestes\.jsonl|lectures\.txt)$/.exec(nom)
    if (!m || enVie.has(m[1])) continue
    try {
      await rm(join(dossier, nom), { force: true })
    } catch {
      // Tenu à l'instant par un geste qui écrit : repris au prochain passage.
    }
  }
  return effaces
}

/** Liste brute des bureaux vivants : une ERREUR n'est jamais une liste vide (elle purgerait tout). */
export type ListeVivants = { ok: true; vivants: string[] } | { ok: false; message: string }

/** Lance le processus de capture. Les TESTS en passent un faux (lancement lent, aucun lancement). */
export type LanceurCapture = (
  commande: string,
  args: readonly string[],
  options: { windowsHide: boolean }
) => ChildProcessWithoutNullStreams

export interface OptionsCapteur {
  lancer?: LanceurCapture
  inactiviteMs?: number
}

export class CapteurHdesk {
  private proc: ChildProcessWithoutNullStreams | null = null
  private tampon = ''
  private attente: Array<(r: Reponse) => void> = []
  private file: Promise<unknown> = Promise.resolve()
  private minuterie: NodeJS.Timeout | null = null
  private readonly dossierImages: string
  /** Origine du recadrage de la derniere image rendue, par bureau. */
  private readonly origines = new Map<string, OrigineCapture>()

  private readonly lancer: LanceurCapture
  private readonly inactiviteMs: number

  constructor(
    private readonly racine: string,
    private readonly registre = join(process.env.LOCALAPPDATA ?? tmpdir(), 'autowin-hdesk'),
    options: OptionsCapteur = {}
  ) {
    this.lancer = options.lancer ?? ((c, a, o) => spawn(c, [...a], o))
    this.inactiviteMs = options.inactiviteMs ?? INACTIVITE_MS
    this.dossierImages = mkdtempSync(join(tmpdir(), PREFIXE_DOSSIER))
    void purgerDossiersOrphelins(tmpdir(), this.dossierImages)
  }

  async bureaux(conversationId?: string): Promise<BureauTv[]> {
    // fix-ok: cause mesurée 2026-10-22 — sans cette garde, un fil sans fiche lance PowerShell (test « aucune fiche » : 1 lancement au lieu de 0)
    // AUCUNE FICHE POUR CE FIL = AUCUN POWERSHELL (2026-10-22) : `fusionnerBureaux` ne
    // rend que les bureaux dont la fiche porte ce fil ; sans fiche, la liste ne pouvait QUE finir vide,
    // et chaque fil ouvert relançait le processus de capture pour rien. La purge des fiches fermées
    // attend la prochaine vraie liste (un fil qui a un bureau, ou la vue « Bureaux cachés »).
    if (!conversationId) return []
    const fiches = await lireRegistreHorsFil(this.registre)
    if (!fiches.some((e) => e.conversationId === conversationId)) return []
    const r = await this.demander('list')
    // UNE ERREUR N'EST PAS UNE LISTE VIDE (2026-11-21) : le guet du fil lit une liste vide comme
    // « tous ses bureaux fermés » et retire 1 au chiffre rouge par bureau. Il espace la lecture
    // suivante sur une erreur, mais seulement si elle remonte.
    if (typeof r.erreur === 'string') throw new Error(r.erreur)
    if (!Array.isArray(r.bureaux)) throw new Error('Liste des bureaux illisible.')
    const vivants = r.bureaux.map(String)
    await purgerBureauxFermes(this.registre, vivants, fiches)
    return fusionnerBureaux(vivants, await lireRegistreHorsFil(this.registre), conversationId)
  }

  /**
   * TOUS les bureaux vivants, sans filtre par fil — pour la vue « Bureaux cachés » (scout
   * n°7). Passe par CE processus déjà ouvert : la vue lançait un PowerShell neuf à chaque tour de
   * liste (0,92 s mesurées, toutes les 4 s). Purge au passage les fiches des bureaux fermés (n°13),
   * comme `bureaux()`, mais seulement sur une liste réellement obtenue.
   */
  async listeVivants(): Promise<ListeVivants> {
    const fiches = await lireRegistreHorsFil(this.registre)
    let r: Reponse
    try {
      r = await this.demander('list')
    } catch (e) {
      return { ok: false, message: `Processus de capture sans réponse (${(e as Error).message})` }
    }
    if (typeof r.erreur === 'string') return { ok: false, message: r.erreur }
    if (!Array.isArray(r.bureaux)) return { ok: false, message: 'Liste des bureaux illisible.' }
    const vivants = r.bureaux.map(String)
    await purgerBureauxFermes(this.registre, vivants, fiches)
    return { ok: true, vivants }
  }

  async image(id: string): Promise<ImageTv> {
    if (!ID_BUREAU.test(id))
      return { statut: 'erreur', id, message: 'Identifiant de bureau invalide.' }
    // Recree si une AUTRE instance d'Autowin l'a purge comme orphelin a son demarrage.
    await mkdir(this.dossierImages, { recursive: true })
    const png = join(this.dossierImages, `${id}.png`)
    let r: Reponse
    try {
      r = await this.demander(`shot ${id} ${png}`)
    } catch {
      r = await this.observerParScript(id, png)
    }
    try {
      const lue = r.erreur ? undefined : await readFile(png)
      const img = interpreterCapture(id, r, () => lue ?? Buffer.alloc(0))
      // L'origine suit la DERNIERE image rendue de ce bureau : c'est elle que l'utilisateur voit et clique.
      if (img.statut === 'ok' || img.statut === 'uni') this.origines.set(id, origineCapture(r))
      else if (img.statut === 'ferme') this.origines.delete(id)
      return img
    } catch (e) {
      return { statut: 'erreur', id, message: e instanceof Error ? e.message : String(e) }
    } finally {
      // L'IMAGE PART EN MEMOIRE (dataUrl) : le fichier ne sert plus des la lecture. Demande
      // (2026-09-15) : « les screenshots pris faut qu'ils soient nettoyes direct ».
      await rm(png, { force: true })
    }
  }

  /**
   * Geste pose sur l'image de ce bureau -> geste en pixels de son ecran. Limite assumee : si une
   * capture plus recente a deplace l'origine dans l'instant entre l'affichage et le clic (fenetre
   * ouverte au-dessus ou a gauche des autres), le clic suit la plus recente.
   */
  versEcran(g: GesteTv): GesteTv {
    return pointEcran(g, typeof g?.id === 'string' ? this.origines.get(g.id) : undefined)
  }

  /** Origine de la dernière image rendue de ce bureau ; inconnue = jamais capturé, ou fermé. */
  origine(id: string): OrigineCapture | undefined {
    return this.origines.get(id)
  }

  arreter(): void {
    if (this.minuterie) clearTimeout(this.minuterie)
    this.minuterie = null
    const p = this.proc
    this.proc = null
    for (const r of this.attente.splice(0)) r({ erreur: 'Processus de capture arrete.' })
    if (p && !p.killed) {
      p.stdin.end()
      p.kill()
    }
  }

  detruire(): void {
    this.arreter()
    supprimerArbre(this.dossierImages)
  }

  private demander(commande: string): Promise<Reponse> {
    const suite = this.file.then(() => this.envoyer(commande))
    this.file = suite.catch(() => undefined)
    return suite
  }

  private envoyer(commande: string): Promise<Reponse> {
    // fix-ok: cause mesurée 2026-10-22 — rearmer() avant demarrer() : lancement figé 300 ms pour 100 ms d’inactivité → « Processus de capture arrete. » (test rouge)
    // MINUTEUR ARMÉ APRÈS LE LANCEMENT (2026-10-22) : `spawn` est synchrone. Disque lent du
    // 21/10 : il a figé l'app ~20 s, le minuteur de 8 s armé AVANT était expiré au retour, le processus
    // tué avant sa première réponse, relancé 500 ms plus tard — 6 lancements, 120,2 s figées.
    const p = this.demarrer()
    // fix-ok: cause mesurée 2026-11-13 — gels.jsonl : 17 `spawn powershell.exe` jusqu'à 20 s, chacun relancé 8,5 à 8,8 s après le précédent ; le minuteur d'inactivité tuait le script encore en démarrage, sa demande en attente (test « démarrage plus lent » rouge)
    // UNE DEMANDE EN ATTENTE N'EST PAS DE L'INACTIVITÉ : le minuteur ne court qu'entre deux
    // demandes. Un script lent à se dire prêt reste borné par `delai` (15 s), pas par les 8 s
    // d'inactivité ; sinon il meurt avant sa première réponse, et la demande suivante le relance.
    this.suspendreInactivite()
    return new Promise<Reponse>((resolve, reject) => {
      const delai = setTimeout(() => {
        this.arreter()
        reject(new Error('Capture sans reponse.'))
      }, 15000)
      this.attente.push((r) => {
        clearTimeout(delai)
        if (this.proc === p && this.attente.length === 0) this.rearmer()
        if (r.erreur === 'Processus de capture arrete.') reject(new Error(r.erreur))
        else resolve(r)
      })
      p.stdin.write(`${commande}\n`)
    })
  }

  private demarrer(): ChildProcessWithoutNullStreams {
    if (this.proc) return this.proc
    const p = this.lancer(
      'powershell.exe',
      [
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        join(this.racine, 'scripts', 'hdesk-tv.ps1')
      ],
      { windowsHide: true }
    )
    this.proc = p
    this.tampon = ''
    let pret = false
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (morceau: string) => {
      this.tampon += morceau
      let i: number
      while ((i = this.tampon.indexOf('\n')) >= 0) {
        const ligne = this.tampon.slice(0, i).trim()
        this.tampon = this.tampon.slice(i + 1)
        if (!ligne) continue
        let r: Reponse
        try {
          r = JSON.parse(ligne)
        } catch {
          continue
        }
        // fix-ok: src/main/bureau/hdesk-tv.ts doit sauter la ligne pret : scripts/hdesk-tv.ps1 emet {"pret":true} au demarrage ; sans ce saut, cette ligne repond a la 1re demande et tout se decale d'un cran (mesure 2026-09-13 : saut retire -> test bureau reel rouge, exit 1)
        if (!pret && r.pret === true) {
          pret = true
          continue
        }
        this.attente.shift()?.(r)
      }
    })
    p.on('exit', () => {
      if (this.proc === p) this.arreter()
    })
    p.on('error', () => {
      if (this.proc === p) this.arreter()
    })
    return p
  }

  private rearmer(): void {
    this.suspendreInactivite()
    this.minuterie = setTimeout(() => this.arreter(), this.inactiviteMs)
  }

  private suspendreInactivite(): void {
    if (this.minuterie) clearTimeout(this.minuterie)
    this.minuterie = null
  }

  /** Repli : une capture = un hdesk-observe.ps1 (plus lent, meme resultat). */
  private observerParScript(id: string, png: string): Promise<Reponse> {
    return new Promise((resolve) => {
      execFile(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          join(this.racine, 'scripts', 'hdesk-observe.ps1'),
          '-InstanceId',
          id,
          '-Output',
          png
        ],
        { windowsHide: true, timeout: 20000 },
        (_err, stdout, stderr) => {
          try {
            const r = JSON.parse(String(stdout).trim())
            resolve({ uni: r.uni, width: r.width, height: r.height })
          } catch {
            resolve({ erreur: String(stderr).trim() || 'Capture impossible.' })
          }
        }
      )
    })
  }
}

/**
 * TV INTERACTIVE (2026-10-01) : « switcher vers les hdesk pour interagir avec ce qui s'y
 * passe ». Un geste de l'utilisateur dans la TV = un appel de scripts/hdesk-act.ps1 (messages fenêtre,
 * jamais la vraie souris ni le vrai clavier). Le script fait toujours un clic, puis la frappe éventuelle.
 */
export interface GesteTv {
  id: string
  /**
   * Point du clic, en pixels de l'écran du bureau. Absents ENSEMBLE avec `sansClic` : la frappe part
   * vers le focus clavier (« appuie, puis tape sans recliquer » ne donne pas de point).
   */
  x?: number
  y?: number
  texte?: string
  entree?: boolean
  /** Touche nommée (liste TOUCHES_TV), crans de molette (+ = haut), frappe sans reclic. */
  touche?: string
  molette?: number
  sansClic?: boolean
}

/** Touches reconnues par scripts/hdesk-act.cs (dictionnaire Touches) — garder les deux listes alignées. */
export const TOUCHES_TV = [
  'Tab',
  'Echap',
  'Retour',
  'Entree',
  'Suppr',
  'Haut',
  'Bas',
  'Gauche',
  'Droite',
  'Debut',
  'Fin',
  'PageHaut',
  'PageBas',
  'CtrlA',
  'CtrlC',
  'CtrlV',
  'CtrlX',
  'CtrlZ'
] as const

/** Arguments PowerShell d'un geste ; lève si l'identifiant ou les coordonnées sont invalides. */
/** hdesk-act.cs range x et y sur 16 bits (lParam) : au-delà, le clic partirait AILLEURS. */
export const COORDONNEE_MAX = 32767
/** Frappe bornée : un texte énorme bloquerait le geste jusqu'au délai de 20 s. */
export const FRAPPE_MAX = 1000
/** Remplissage d'un champ (`valeur`) : une seule opération d'accessibilité, d'où une borne plus large. */
export const VALEUR_MAX = 5000

/**
 * `registre` : dossier du journal des gestes (`<id>.gestes.jsonl`) ; absent = celui du script
 * (%LOCALAPPDATA%/autowin-hdesk, le même que CapteurHdesk). Les TESTS passent un dossier temporaire.
 */
export function argumentsAct(racine: string, g: GesteTv, registre?: string): string[] {
  if (typeof g?.id !== 'string' || !ID_BUREAU.test(g.id))
    throw new Error('Identifiant de bureau invalide.')
  const versLeFocus = g.x === undefined && g.y === undefined
  if (versLeFocus) {
    if (g.sansClic !== true || g.molette !== undefined)
      throw new Error('Sans x/y, seule une frappe sans clic part (vers le focus clavier).')
  } else {
    if (
      g.x === undefined ||
      g.y === undefined ||
      !Number.isFinite(g.x) ||
      !Number.isFinite(g.y) ||
      g.x < 0 ||
      g.y < 0
    )
      throw new Error('Coordonnées invalides.')
    if (g.x > COORDONNEE_MAX || g.y > COORDONNEE_MAX)
      throw new Error(`Coordonnées hors bornes (${COORDONNEE_MAX} au plus).`)
  }
  if (typeof g.texte === 'string' && g.texte.length > FRAPPE_MAX)
    throw new Error(`Texte trop long (${FRAPPE_MAX} caractères au plus).`)
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(racine, 'scripts', 'hdesk-act.ps1'),
    '-InstanceId',
    g.id
  ]
  if (g.x !== undefined && g.y !== undefined)
    args.push('-X', String(Math.round(g.x)), '-Y', String(Math.round(g.y)))
  // Le texte part sur l'entrée standard (`texteDuGeste`), jamais dans la ligne de commande : celle-ci
  // se lit depuis tout processus du poste (Gestionnaire des tâches, WMI), et un code de connexion y
  // passait en clair.
  if (typeof g.texte === 'string' && g.texte) args.push('-TexteEntree')
  if (g.entree === true) args.push('-Entree')
  if (g.touche !== undefined) {
    if (!(TOUCHES_TV as readonly string[]).includes(g.touche)) throw new Error('Touche inconnue.')
    args.push('-Touche', g.touche)
  }
  if (g.molette !== undefined) {
    if (!Number.isInteger(g.molette) || g.molette === 0 || Math.abs(g.molette) > 20)
      throw new Error('Molette invalide.')
    args.push('-Molette', String(g.molette))
  }
  if (g.sansClic === true) args.push('-SansClic')
  if (typeof registre === 'string' && registre) args.push('-Registre', registre)
  return args
}

export type ActionHdesk = {
  instanceId?: string
  x?: number
  y?: number
  cible?: string
  messages?: unknown
  /** Appui par nom : l'élément visé et le moyen employé (`clic` ou `accessibilite:…`). */
  element?: unknown
  appui?: string
  /** Appui par élément : ce qui a changé dans sa fenêtre après le geste (scripts/hdesk-arbre.cs, EtatApres). */
  apres?: ApresGeste
  arrive?: ArriveeGeste
  /** Le refaire à l'identique ne peut rien doubler (remplir, sélectionner) ; faux pour un appui ou un clic. */
  refaisable?: boolean
}
/**
 * Le geste a-t-il atteint l'application (scripts/hdesk-act.ps1) : `oui` (son effet se lit dans `apres` ou
 * sur une capture), `non` (refusé avant tout envoi), `incertain` (coupé en route, il a pu porter).
 */
export type ArriveeGeste = 'oui' | 'non' | 'incertain'
export interface ApresGeste {
  changement?: boolean
  attenteMs?: number
  /** État de l'élément après le geste, ou « disparu » / « inconnu ». */
  element?: unknown
  changements?: string[]
  fenetres?: string[]
}
/**
 * `code` : celui d'un refus d'appui par élément (« [PERIME] … », scripts/hdesk-arbre.cs) — PERIME,
 * INVALIDE, INTROUVABLE, AMBIGU, INACTIF, HORS_ECRAN, REFUSE, SANS_ARBRE.
 */
export type ResultatGeste = { ok: true; action?: ActionHdesk } | RefusGeste
export interface RefusGeste {
  ok: false
  message: string
  code?: string
  arrive?: ArriveeGeste
  refaisable?: boolean
}

/**
 * Refus de hdesk-act.ps1 : son message (stderr), code entre crochets en tête s'il y en a un, et ce que
 * dit sa ligne JSON de stdout (`out`) — le geste est-il parti, peut-il être refait.
 */
export function refusAct(message: string, out = ''): RefusGeste {
  const m = /^\[([A-Z_]+)\]\s*/.exec(message)
  const refus: RefusGeste = m
    ? { ok: false, message: message.slice(m[0].length), code: m[1] }
    : { ok: false, message }
  const ligne = derniereLigneJson(String(out || ''))
  if (ligne?.arrive === 'oui' || ligne?.arrive === 'non' || ligne?.arrive === 'incertain')
    refus.arrive = ligne.arrive
  if (typeof ligne?.refaisable === 'boolean') refus.refaisable = ligne.refaisable
  return refus
}

// hdesk-act.ps1 ecrit son JSON {instanceId,x,y,cible,messages,arrive,refaisable} sur la derniere ligne JSON de stdout.
export function resultatAct(out: string): ResultatGeste {
  const action = derniereLigneJson(String(out || ''))
  return action ? { ok: true, action: action as ActionHdesk } : { ok: true }
}

/**
 * APPUI PAR ÉLÉMENT : `element` = repère `@<lecture>:e<n>` (refusé si l'élément a changé depuis la
 * lecture), identifiant, nom ou libellé d'un élément de l'arbre d'accessibilité du bureau
 * (scripts/hdesk-arbre.cs). `origine` : celle de l'image que l'agent regarde, pour que les positions
 * citées dans un refus soient en pixels de SON image. `valeur` : REMPLIT le champ au lieu d'appuyer
 * (vide = le vider).
 */
export interface GesteElement {
  id: string
  element: string
  origine?: OrigineCapture
  valeur?: string
}

/** Longueur maximale d'un `element` : au-delà, ce n'est plus un nom d'élément. */
export const ELEMENT_MAX = 200

export function estGesteElement(g: GesteTv | GesteElement): g is GesteElement {
  return typeof (g as GesteElement)?.element === 'string'
}

/** Arguments PowerShell d'un appui par nom ; lève si l'identifiant ou l'élément est invalide. */
export function argumentsElement(racine: string, g: GesteElement, registre?: string): string[] {
  if (typeof g?.id !== 'string' || !ID_BUREAU.test(g.id))
    throw new Error('Identifiant de bureau invalide.')
  const element = typeof g.element === 'string' ? g.element.trim() : ''
  if (!element) throw new Error('Élément vide.')
  if (element.length > ELEMENT_MAX)
    throw new Error(`Élément trop long (${ELEMENT_MAX} caractères au plus).`)
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(racine, 'scripts', 'hdesk-act.ps1'),
    '-InstanceId',
    g.id,
    // Valeur COLLÉE au paramètre : séparée, un nom qui commence par un tiret (« — », « -x ») est lu par
    // PowerShell comme un nom de paramètre — « — » seul sortait en code 2, sans message (mesure du
    // 2026-11-26, sur un écran qui compte 19 éléments nommés « — »).
    `-Element:${element}`
  ]
  const o = g.origine
  if (o && Number.isInteger(o.x) && Number.isInteger(o.y) && o.x >= 0 && o.y >= 0)
    args.push(
      '-OrigineX',
      String(Math.min(o.x, COORDONNEE_MAX)),
      '-OrigineY',
      String(Math.min(o.y, COORDONNEE_MAX))
    )
  if (g.valeur !== undefined) {
    if (typeof g.valeur !== 'string') throw new Error('Valeur invalide : un texte est attendu.')
    if (g.valeur.length > VALEUR_MAX)
      throw new Error(`Valeur trop longue (${VALEUR_MAX} caractères au plus).`)
    // La valeur part sur l'entrée standard, comme la frappe (`texteDuGeste`).
    args.push('-Remplir', '-TexteEntree')
  }
  if (typeof registre === 'string' && registre) args.push('-Registre', registre)
  return args
}

/** Texte que le geste envoie sur l'entrée standard de hdesk-act.ps1 (`-TexteEntree`), s'il en a un. */
export function texteDuGeste(g: GesteTv | GesteElement): string | undefined {
  if (estGesteElement(g)) return typeof g.valeur === 'string' ? g.valeur : undefined
  return typeof g.texte === 'string' && g.texte ? g.texte : undefined
}

export function agirHdesk(
  racine: string,
  g: GesteTv | GesteElement,
  registre?: string
): Promise<ResultatGeste> {
  let args: string[]
  try {
    args = estGesteElement(g)
      ? argumentsElement(racine, g, registre)
      : argumentsAct(racine, g, registre)
  } catch (e) {
    // Refusé avant le script : rien n'est parti.
    return Promise.resolve({
      ok: false,
      message: (e as Error).message,
      arrive: 'non',
      refaisable: true
    })
  }
  const texte = texteDuGeste(g)
  return new Promise((resolve) => {
    const enfant = execFile(
      'powershell.exe',
      args,
      { windowsHide: true, timeout: 20000 },
      (err, out, errOut) => {
        if (!err) {
          resolve(resultatAct(String(out)))
          return
        }
        const refus = refusAct(String(errOut || err.message).trim(), String(out ?? ''))
        // Script coupé à son délai : il a pu envoyer le geste avant, le refaire pourrait le doubler.
        if (err.killed && !refus.arrive) {
          refus.arrive = 'incertain'
          refus.refaisable = false
        }
        resolve(refus)
      }
    )
    // Entrée standard fermée dans tous les cas : sans texte, le script ne la lit pas. Un processus
    // déjà mort à l'écriture (EPIPE) est rapporté par le rappel ci-dessus.
    enfant.stdin?.on('error', () => {})
    enfant.stdin?.end(texte ?? '', 'utf8')
  })
}

/**
 * BASCULE DE L'ECRAN REEL (option) : scripts/hdesk-basculer.ps1 porte lui-meme les trois
 * sorties (fenetre « Revenir », Échap, minuterie). Lance DETACHE : un arret ou un
 * plantage d'Autowin ne doit jamais laisser l'utilisateur sur le bureau cache.
 *
 * PAS DE `spawn(..., { detached: true })` (2026-10-16) : Windows PowerShell 5.1 lance en
 * DETACHED_PROCESS sort en ~0,1 s avec le code 0 SANS executer sa commande (mesure : `-Command "exit 7"`
 * rend 0 detache, 7 attache ; le journal « Windows PowerShell » n'avait jamais vu demarrer
 * hdesk-basculer.ps1). Le bouton rendait pourtant ok d'avance : echec muet. Le script part donc par
 * scripts/lancer-detache.ps1 (Win32_Process.Create via WMI : console cachee, hors du Job d'Autowin,
 * il survit a un plantage de l'app), et l'app ATTEND son verdict dans un fichier d'etat (-Statut).
 */
export const BASCULE_MAX_SECONDES = 120
/** Lancement WMI + compilation du C# du script + attente de sa fenetre « Revenir » (15 s max cote script). */
export const BASCULE_ATTENTE_MS = 30_000
const BASCULE_SONDE_MS = 200

/**
 * FERMER L'APP D'UN BUREAU CACHE (lot 1 du RUN outils-agent-1-2-4-6-7) : scripts/hdesk-fermer.ps1
 * ferme PAR BUREAU, jamais par nom, et refuse le bureau d'une autre conversation. Codes du script :
 * 0 ferme / deja ferme · 1 entree invalide · 2 aucun bureau a ce nom · 5 autre conversation · 6 survivants.
 */
export type DemandeFermeture = {
  id: string
  /** Attente de la fermeture douce (WM_CLOSE) avant l'arret force, 1 a 30 s. Defaut du script : 5. */
  delaiDouxSecondes?: number
} & (
  | { conversationId: string; sansFiche?: false }
  /**
   * BUREAU SANS FICHE : `-SansFiche` du script, reserve a la vue « Bureaux caches », sur le
   * geste de l'utilisateur. Jamais de fil : le script refuse ce mode des qu'une fiche existe.
   * L'outil agent `bureau_cache_fermer` ne construit jamais cette forme.
   */
  | { sansFiche: true; conversationId?: undefined }
)

export interface ResultatFermeture {
  /** Le script a rendu 0 : plus rien ne vit dans ce bureau (ou rien n'y vivait deja). */
  ok: boolean
  code: number | null
  id?: string
  ferme?: boolean
  dejaFerme?: boolean
  fermesDoucement?: number[]
  forces?: number[]
  survivants?: number[]
  epargnes?: Array<{ pid: number; motif: string }>
  ficheRetiree?: boolean
  /** Le script a ferme en mode « sans fiche ». */
  sansFiche?: boolean
  conversationOccupante?: string
  erreur?: string
}

/** Arguments PowerShell de la fermeture ; leve si une entree est invalide (rien n'est lance). */
export function argumentsFermer(racine: string, d: DemandeFermeture): string[] {
  if (typeof d?.id !== 'string' || !ID_BUREAU.test(d.id))
    throw new Error('Identifiant de bureau invalide.')
  const sansFiche = d.sansFiche === true
  if (sansFiche && d.conversationId !== undefined)
    throw new Error(
      'Fermeture sans fiche : aucun fil ne doit etre passe (le script le refuserait).'
    )
  if (!sansFiche && (typeof d.conversationId !== 'string' || !ID_BUREAU.test(d.conversationId)))
    throw new Error('Conversation invalide : impossible de savoir quels bureaux sont les tiens.')
  const args = [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(racine, 'scripts', 'hdesk-fermer.ps1'),
    '-Id',
    d.id,
    ...(sansFiche ? ['-SansFiche'] : ['-Conversation', d.conversationId as string])
  ]
  if (d.delaiDouxSecondes !== undefined) {
    if (
      !Number.isInteger(d.delaiDouxSecondes) ||
      d.delaiDouxSecondes < 1 ||
      d.delaiDouxSecondes > 30
    )
      throw new Error('Delai doux invalide : un entier de 1 a 30 secondes.')
    args.push('-DelaiDouxSecondes', String(d.delaiDouxSecondes))
  }
  return args
}

/** Lit la DERNIERE ligne JSON de la sortie du script ; le code de sortie fait foi pour `ok`. */
export function resultatFermeture(out: string, code: number | null): ResultatFermeture {
  for (const l of String(out || '')
    .split(/\r?\n/)
    .reverse()) {
    const t = l.trim()
    if (!t.startsWith('{')) continue
    try {
      return { ...(JSON.parse(t) as Omit<ResultatFermeture, 'ok' | 'code'>), ok: code === 0, code }
    } catch {
      /* ligne non JSON : on continue */
    }
  }
  return {
    ok: false,
    code,
    erreur: `hdesk-fermer.ps1 n'a rendu aucun resultat lisible (code ${code}).`
  }
}

export function fermerHdesk(racine: string, d: DemandeFermeture): Promise<ResultatFermeture> {
  let args: string[]
  try {
    args = argumentsFermer(racine, d)
  } catch (e) {
    return Promise.resolve({ ok: false, code: null, erreur: (e as Error).message })
  }
  return new Promise((resolve) => {
    // 60 s : delai doux (30 s max) + arret force (3 s) + enumeration des processus, avec marge.
    execFile('powershell.exe', args, { windowsHide: true, timeout: 60_000 }, (err, out) => {
      const code = err
        ? typeof (err as { code?: unknown }).code === 'number'
          ? (err as { code: number }).code
          : null
        : 0
      resolve(resultatFermeture(String(out), code))
    })
  })
}

/**
 * Fermeture de FIN DE RUN (dependance `fermerBureauCache` de l'orchestrateur) : PowerShell n'est lance
 * que si le bureau a une fiche au registre. La plupart des runs n'ouvrent aucune app ; lancer un
 * PowerShell par run pour lire « aucun bureau a ce nom » (code 2) serait du bruit. `undefined` = rien
 * a fermer.
 */
export function fermerBureauCacheSiOuvert(
  racine: string,
  d: DemandeFermeture,
  registre = join(process.env.LOCALAPPDATA ?? tmpdir(), 'autowin-hdesk'),
  fermer: (racine: string, d: DemandeFermeture) => Promise<ResultatFermeture> = fermerHdesk
): Promise<ResultatFermeture | undefined> {
  if (typeof d?.id !== 'string' || !ID_BUREAU.test(d.id)) return Promise.resolve(undefined)
  if (!existsSync(join(registre, `${d.id}.json`))) return Promise.resolve(undefined)
  return fermer(racine, d)
}

export function argumentsBascule(
  racine: string,
  id: string,
  maxSecondes = BASCULE_MAX_SECONDES
): string[] {
  if (typeof id !== 'string' || !ID_BUREAU.test(id))
    throw new Error('Identifiant de bureau invalide.')
  const max = Math.min(600, Math.max(5, Math.round(Number(maxSecondes) || BASCULE_MAX_SECONDES)))
  return [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-File',
    join(racine, 'scripts', 'hdesk-basculer.ps1'),
    '-InstanceId',
    id,
    '-MaxSecondes',
    String(max)
  ]
}

export type ResultatBascule = { ok: true } | { ok: false; message: string }

/** Ce que la bascule demande au systeme ; injectable pour les tests. */
export interface DependancesBascule {
  /** Lance powershell.exe (attache, fenetre cachee) et rend son code et sa sortie standard. */
  executer: (args: string[]) => Promise<{ code: number | null; sortie: string }>
  /** Contenu du fichier d'etat, ou null tant qu'il n'existe pas. */
  lire: (chemin: string) => string | null
  supprimer: (chemin: string) => void
  attendre: (ms: number) => Promise<void>
  maintenant: () => number
  fichierStatut: (id: string) => string
}

export function dependancesBascule(): DependancesBascule {
  return {
    executer: (args) =>
      new Promise((resolve) => {
        execFile('powershell.exe', args, { windowsHide: true, timeout: 30_000 }, (err, out) => {
          const code = err
            ? typeof (err as { code?: unknown }).code === 'number'
              ? (err as { code: number }).code
              : null
            : 0
          resolve({ code, sortie: String(out ?? '') })
        })
      }),
    lire: (chemin) => {
      if (!existsSync(chemin)) return null
      try {
        return readFileSync(chemin, 'utf8')
      } catch {
        // Fichier tenu a l'instant par le script qui l'ecrit : la sonde suivante (200 ms) le relira,
        // et l'attente reste bornee par BASCULE_ATTENTE_MS.
        return null
      }
    },
    supprimer: (chemin) => rmSync(chemin, { force: true }),
    attendre: (ms) => new Promise((r) => setTimeout(r, ms)),
    maintenant: () => Date.now(),
    fichierStatut: (id) => join(tmpdir(), `autowin-bascule-${id}-${process.pid}-${Date.now()}.json`)
  }
}

/** Ligne de commande Windows : un argument vide ou a espace est entoure de guillemets (un chemin Windows n'en contient jamais). */
function ligneDeCommande(exe: string, args: readonly string[]): string {
  return [exe, ...args].map((a) => (a === '' || /\s/.test(a) ? `"${a}"` : a)).join(' ')
}

const chainePowerShell = (s: string): string => `'${s.replace(/'/g, "''")}'`

/**
 * Arguments PowerShell qui font lancer hdesk-basculer.ps1 par lancer-detache.ps1. -EncodedCommand :
 * aucun guillemet imbrique n'a a survivre a deux lignes de commande successives. Leve si l'id est invalide.
 */
export function argumentsLancementBascule(
  racine: string,
  id: string,
  statut: string,
  maxSecondes = BASCULE_MAX_SECONDES
): string[] {
  const commande = ligneDeCommande('powershell.exe', [
    ...argumentsBascule(racine, id, maxSecondes),
    '-Statut',
    statut
  ])
  const ps =
    `& ${chainePowerShell(join(racine, 'scripts', 'lancer-detache.ps1'))}` +
    ` -Commande ${chainePowerShell(commande)} -Dossier ${chainePowerShell(racine)}`
  return [
    '-NoProfile',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(ps, 'utf16le').toString('base64')
  ]
}

/** Derniere ligne JSON d'une sortie PowerShell, ou null. */
function derniereLigneJson(sortie: string): Record<string, unknown> | null {
  for (const l of sortie.split(/\r?\n/).reverse()) {
    const t = l.trim()
    if (!t.startsWith('{')) continue
    try {
      return JSON.parse(t) as Record<string, unknown>
    } catch {
      /* ligne non JSON : on continue */
    }
  }
  return null
}

/** Verdict du fichier d'etat ; null tant qu'il est absent ou en cours d'ecriture (JSON incomplet). */
function verdictBascule(texte: string | null): ResultatBascule | null {
  // Un BOM eventuel tombe avec le trim() de chaque ligne (U+FEFF est un blanc pour JavaScript).
  const j = texte ? derniereLigneJson(texte) : null
  if (j?.etat === 'bascule') return { ok: true }
  if (j?.etat === 'erreur') {
    const message =
      typeof j.message === 'string' && j.message.trim() ? j.message.trim() : 'erreur sans message.'
    return { ok: false, message }
  }
  return null
}

/**
 * Bascule l'ecran reel sur le bureau cache `id` et ne rend { ok: true } qu'une fois l'ecran REELLEMENT
 * bascule ; sinon le message d'erreur du script (affiche par la TV : « Bascule refusée : … »).
 */
export async function basculerHdesk(
  racine: string,
  id: string,
  deps: DependancesBascule = dependancesBascule(),
  attenteMs = BASCULE_ATTENTE_MS
): Promise<ResultatBascule> {
  let statut: string
  let args: string[]
  try {
    argumentsBascule(racine, id)
    statut = deps.fichierStatut(id)
    args = argumentsLancementBascule(racine, id, statut)
  } catch (e) {
    return { ok: false, message: (e as Error).message }
  }
  deps.supprimer(statut)
  const lancement = await deps.executer(args)
  const lance = derniereLigneJson(lancement.sortie)
  if (typeof lance?.pid !== 'number') {
    const cause =
      typeof lance?.erreur === 'string'
        ? lance.erreur
        : `lancer-detache.ps1 a rendu le code ${lancement.code}`
    return { ok: false, message: `le script de bascule n'a pas pu être lancé (${cause}).` }
  }
  const fin = deps.maintenant() + attenteMs
  for (;;) {
    const verdict = verdictBascule(deps.lire(statut))
    if (verdict) {
      deps.supprimer(statut)
      return verdict
    }
    if (deps.maintenant() >= fin) break
    await deps.attendre(BASCULE_SONDE_MS)
  }
  deps.supprimer(statut)
  return {
    ok: false,
    message: `le script de bascule (processus ${lance.pid}) n'a donné aucune nouvelle en ${Math.round(attenteMs / 1000)} s.`
  }
}
