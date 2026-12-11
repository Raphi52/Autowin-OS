/**
 * LE MODÈLE ET LE COMPTE D'UN FIL, CHOISIS DEPUIS LE POSTE D'UN COLLÈGUE.
 *
 * Demande (2026-12-11) : dans le fil d'un collègue, l'en-tête et la fenêtre de quota règlent SON fil,
 * chez lui, sans lui demander. Son Autowin partage le modèle de ses fils et ses comptes
 * (`fils\index.json`) ; le mien dépose mon choix, le sien l'applique. Chaque poste n'écrit QUE dans
 * son sous-dossier `<dossier du Board>\<son compte>\` :
 *  - mon choix pour un fil de Bob va dans `reglages\bob\<conversationId>.json`, un fichier par fil,
 *    réécrit à chaque choix ; chaque champ (modèle, compte) garde sa date ;
 *  - la relève lit `<autre>\reglages\<mon compte>\*.json` et applique chaque champ plus récent que
 *    le dernier appliqué, noté dans le journal local `reglages-recus.json` : un choix n'est appliqué
 *    qu'une fois, même relu après un redémarrage.
 *
 * Tout ce qui est relu sur le partage est une donnée : le sous-dossier où le fichier est lu dit seul
 * d'où il vient, le fil doit être un fil que ce poste partage, et le modèle ou le compte doit exister
 * ici (`appliquerModele` et `appliquerCompte` lèvent sinon) ; rien d'autre n'est changé. Un partage
 * injoignable ne lève jamais : l'échec est gardé, la relève suivante reprend.
 */
import { lstat, mkdir, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DOSSIER_DES_REGLAGES,
  FORMAT_DES_REGLAGES,
  TAILLE_MAX_D_UN_REGLAGE,
  compteLisible,
  identifiantLisible,
  modeleLisible,
  reglageLisible,
  type ChangementDeReglage,
  type ModeleDuFilPartage,
  type ReglageEntrePostes,
  type ResultatDeReglage
} from '../../shared/fils-partages'
import { objetOuNull } from '../../shared/is-record'
import { estUnDossier } from '../fichiers/dossiers'
import { ecrireEntier } from './board-dossier'
import { COLLEGUES_MAX } from './fils-partages'

export const DELAI_DE_RELEVE_DES_REGLAGES_MS = 10_000
/** Au-delà, un choix n'est plus appliqué : son auteur l'a sans doute oublié. */
export const JOURS_DE_VALIDITE_D_UN_REGLAGE = 7
export const FICHIER_DES_REGLAGES_RECUS = 'reglages-recus.json'
/** Une date plus avancée que l'horloge de ce poste d'une heure : elle passerait devant tout choix. */
const AVANCE_MAX_MS = 3_600_000
const JOUR_MS = 86_400_000

export interface ReglagesEntrePostes {
  /** Relève tout de suite, puis toutes les `delaiMs`. À appeler quand tous les fils sont chargés. */
  demarrer: () => void
  arreter: () => void
  /** Une relève maintenant ; rend quand elle est finie (celle en cours, s'il y en a une). */
  relever: () => Promise<void>
  /** Dépose mon choix pour le fil `conversationId` du collègue `compte`. */
  envoyer: (
    compte: unknown,
    conversationId: unknown,
    changement: unknown
  ) => Promise<ResultatDeReglage>
}

export interface DependancesDesReglages {
  /** Le dossier du Board et le sous-dossier de CE poste ; `null` = aucun dossier choisi. */
  ou: () => { dossier: string; poste: string } | null
  /** Le nom choisi par ce poste, écrit dans ses réglages. */
  nom: () => string
  /** Le dossier de données du poste : le journal des réglages appliqués. */
  donnees: string
  /** Le fil est dans mon index partagé : seul un fil qu'un collègue voit peut être réglé par lui. */
  filPartage: (conversationId: string) => boolean
  /** Pose le modèle du fil (`null` = celui de l'application) ; lève s'il est inconnu ici. */
  appliquerModele: (conversationId: string, modele: ModeleDuFilPartage | null) => Promise<void>
  /** Pose le compte Claude du fil (`null` = celui de l'application) ; lève s'il est inconnu ici. */
  appliquerCompte: (conversationId: string, compte: string | null) => void
  /** Un réglage vient d'être appliqué : l'index repart, et le collègue voit son choix pris. */
  applique?: () => void
  maintenant?: () => number
  delaiMs?: number
  planifier?: (fn: () => void, ms: number) => { annuler: () => void }
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const estAbsent = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === 'ENOENT'

/** Le changement que la vue demande, ou `null` : un seul champ, lisible, ou son retour au défaut. */
export function changementLisible(v: unknown): ChangementDeReglage | null {
  const o = objetOuNull(v)
  if (!o) return null
  const cles = Object.keys(o)
  if (cles.length !== 1) return null
  if (cles[0] === 'modele') {
    if (o.modele === null) return { modele: null }
    const modele = modeleLisible(o.modele)
    return modele ? { modele } : null
  }
  if (cles[0] === 'compte') {
    if (o.compte === null) return { compte: null }
    const compte = identifiantLisible(o.compte)
    return compte ? { compte } : null
  }
  return null
}

/** Un champ à appliquer, lu chez un collègue. */
interface AAppliquer {
  cle: string
  compte: string
  conversationId: string
  a: string
  changement: ChangementDeReglage
}

export function creerReglagesEntrePostes(deps: DependancesDesReglages): ReglagesEntrePostes {
  const maintenant = deps.maintenant ?? Date.now
  const delaiMs = deps.delaiMs ?? DELAI_DE_RELEVE_DES_REGLAGES_MS
  const planifier =
    deps.planifier ??
    ((fn: () => void, ms: number): { annuler: () => void } => {
      const t = setTimeout(fn, ms)
      t.unref?.()
      return { annuler: () => clearTimeout(t) }
    })
  const fichierDuJournal = join(deps.donnees, FICHIER_DES_REGLAGES_RECUS)
  /** Par `<compte>/<fil>/<champ>` : la date du dernier choix traité (appliqué ou refusé). */
  let journal: Map<string, string> | null = null
  /** Les fichiers dont tous les champs sont traités, par date et taille : ils ne sont pas relus. */
  const traites = new Map<string, string>()
  let releve: Promise<void> | null = null
  let minuteur: { annuler: () => void } | null = null
  let arrete = false

  const frais = (a: string): boolean => {
    const t = Date.parse(a)
    const n = maintenant()
    return (
      Number.isFinite(t) &&
      n - t <= JOURS_DE_VALIDITE_D_UN_REGLAGE * JOUR_MS &&
      t - n <= AVANCE_MAX_MS
    )
  }

  async function charger(): Promise<Map<string, string>> {
    if (journal) return journal
    const lu = new Map<string, string>()
    try {
      const o = objetOuNull(JSON.parse(await readFile(fichierDuJournal, 'utf8')))
      for (const [cle, a] of Object.entries(o ?? {}))
        if (typeof a === 'string' && Number.isFinite(Date.parse(a))) lu.set(cle, a)
    } catch {
      // Pas encore de journal : aucun réglage traité.
    }
    journal = lu
    return lu
  }

  /** Réécrit le journal, sans les choix trop vieux pour être relus. */
  async function noter(): Promise<void> {
    if (!journal) return
    for (const [cle, a] of journal)
      if (maintenant() - Date.parse(a) > (JOURS_DE_VALIDITE_D_UN_REGLAGE + 1) * JOUR_MS)
        journal.delete(cle)
    await mkdir(deps.donnees, { recursive: true })
    await ecrireEntier(
      fichierDuJournal,
      `${JSON.stringify(Object.fromEntries(journal), null, 2)}\n`
    )
  }

  /** Un réglage d'un fichier du partage, ou `null` : lien, dossier, trop gros, illisible. */
  async function lireUnReglage(
    fichier: string
  ): Promise<{ reglage: ReglageEntrePostes | null; empreinte: string } | null> {
    try {
      // `lstat` : un lien posé sur le partage ne fait pas lire un fichier de ce poste.
      const s = await lstat(fichier)
      const empreinte = `${s.mtimeMs}:${s.size}`
      if (traites.get(fichier) === empreinte) return null
      const reglage =
        s.isFile() && s.size <= TAILLE_MAX_D_UN_REGLAGE
          ? reglageLisible(await readFile(fichier, 'utf8'))
          : null
      return { reglage, empreinte }
    } catch {
      return null
    }
  }

  async function relire(): Promise<void> {
    const ici = deps.ou()
    const moi = ici && compteLisible(ici.poste)
    if (!ici || !moi || !(await estUnDossier(ici.dossier))) return
    const dejaTraites = await charger()
    let entrees
    try {
      entrees = await readdir(ici.dossier, { withFileTypes: true })
    } catch {
      return
    }
    const comptes = entrees
      .filter((e) => e.isDirectory() && e.name.toLowerCase() !== moi.toLowerCase())
      .flatMap((e) => compteLisible(e.name) ?? [])
      .sort((a, b) => a.localeCompare(b))
      .slice(0, COLLEGUES_MAX)
    const aAppliquer: AAppliquer[] = []
    /** Les fichiers dont un champ attend encore (fil pas encore partagé) : relus la fois suivante. */
    const enAttente = new Set<string>()
    const lus = new Map<string, string>()
    for (const compte of comptes) {
      const dossier = join(ici.dossier, compte, DOSSIER_DES_REGLAGES, moi)
      let noms: string[]
      try {
        noms = await readdir(dossier)
      } catch {
        continue
      }
      for (const nom of noms) {
        const conversationId = nom.endsWith('.json')
          ? identifiantLisible(nom.slice(0, -'.json'.length))
          : null
        if (!conversationId) continue
        const fichier = join(dossier, nom)
        const lu = await lireUnReglage(fichier)
        if (!lu) continue
        lus.set(fichier, lu.empreinte)
        const r = lu.reglage
        // Le dossier dit d'où il vient, à qui il va et quel fil il règle : un fichier qui dit autre
        // chose ment.
        if (!r || r.conversationId !== conversationId) continue
        if (r.de.compte.toLowerCase() !== compte.toLowerCase()) continue
        if (r.a.toLowerCase() !== moi.toLowerCase()) continue
        const champs: [string, string, ChangementDeReglage][] = []
        if (r.modele) champs.push(['modele', r.modele.a, { modele: r.modele.valeur }])
        if (r.compte) champs.push(['compte', r.compte.a, { compte: r.compte.valeur }])
        for (const [champ, a, changement] of champs) {
          const cle = `${compte.toLowerCase()}/${conversationId}/${champ}`
          const avant = dejaTraites.get(cle)
          if (!frais(a) || (avant && Date.parse(avant) >= Date.parse(a))) continue
          if (!deps.filPartage(conversationId)) {
            enAttente.add(fichier)
            continue
          }
          aAppliquer.push({ cle, compte, conversationId, a, changement })
        }
      }
    }
    // Le plus ancien d'abord : deux collègues qui règlent le même fil, le dernier choix gagne.
    aAppliquer.sort((x, y) => Date.parse(x.a) - Date.parse(y.a))
    let appliques = 0
    for (const { cle, compte, conversationId, a, changement } of aAppliquer) {
      try {
        if ('modele' in changement) await deps.appliquerModele(conversationId, changement.modele)
        else deps.appliquerCompte(conversationId, changement.compte)
        appliques += 1
        console.info(`[reglages] ${compte} a réglé ${conversationId} :`, JSON.stringify(changement))
      } catch (e) {
        // Refusé (modèle ou compte inconnu ici) : noté quand même, il ne repasse pas à chaque relève.
        console.warn(`[reglages] choix de ${compte} pour ${conversationId} refusé :`, message(e))
      }
      dejaTraites.set(cle, a)
    }
    if (aAppliquer.length > 0) {
      try {
        await noter()
      } catch (e) {
        console.warn('[reglages] journal non écrit :', message(e))
      }
    }
    for (const [fichier, empreinte] of lus)
      if (!enAttente.has(fichier)) traites.set(fichier, empreinte)
    if (appliques > 0) deps.applique?.()
  }

  function relever(): Promise<void> {
    releve ??= relire()
      .catch((e) => console.warn('[reglages] relève impossible :', message(e)))
      .finally(() => {
        releve = null
      })
    return releve
  }

  function battre(): void {
    minuteur?.annuler()
    minuteur = planifier(() => {
      minuteur = null
      if (arrete) return
      void relever().finally(battre)
    }, delaiMs)
  }

  async function envoyer(
    compteBrut: unknown,
    idBrut: unknown,
    changementBrut: unknown
  ): Promise<ResultatDeReglage> {
    const ici = deps.ou()
    const compte = compteLisible(compteBrut)
    const conversationId = identifiantLisible(idBrut)
    const changement = changementLisible(changementBrut)
    if (!ici) return { ok: false, erreur: 'Aucun dossier du Board choisi.' }
    const moi = compteLisible(ici.poste)
    if (!moi || !compte || !conversationId || !changement)
      return { ok: false, erreur: 'Réglage illisible.' }
    if (compte.toLowerCase() === moi.toLowerCase())
      return { ok: false, erreur: 'Ce fil est le tien : règle-le dans ton chat.' }
    const dossier = join(ici.dossier, moi, DOSSIER_DES_REGLAGES, compte)
    const fichier = join(dossier, `${conversationId}.json`)
    try {
      if (!(await estUnDossier(ici.dossier)))
        return { ok: false, erreur: `Dossier introuvable ou injoignable : ${ici.dossier}` }
      // Le fichier d'avant garde l'autre champ : un choix de compte n'efface pas un choix de modèle
      // pas encore lu chez lui.
      let avant: ReglageEntrePostes | null = null
      try {
        avant = reglageLisible(await readFile(fichier, 'utf8'))
      } catch (e) {
        if (!estAbsent(e)) throw e
      }
      const a = new Date(maintenant()).toISOString()
      const reglage: ReglageEntrePostes = {
        format: FORMAT_DES_REGLAGES,
        de: { compte: moi, nom: deps.nom() },
        a: compte,
        conversationId,
        ...(avant?.modele ? { modele: avant.modele } : {}),
        ...(avant?.compte ? { compte: avant.compte } : {}),
        ...('modele' in changement
          ? { modele: { valeur: changement.modele, a } }
          : { compte: { valeur: changement.compte, a } })
      }
      await mkdir(dossier, { recursive: true })
      await ecrireEntier(fichier, `${JSON.stringify(reglage, null, 2)}\n`)
      return { ok: true }
    } catch (e) {
      return { ok: false, erreur: message(e) }
    }
  }

  return {
    demarrer() {
      if (arrete) return
      void relever().finally(battre)
    },
    arreter() {
      arrete = true
      minuteur?.annuler()
      minuteur = null
    },
    relever,
    envoyer
  }
}
