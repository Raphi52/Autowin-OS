/**
 * LES FILS PARTAGÉS ENTRE POSTES — formats communs (plan « Vue Équipe », lot 1).
 *
 * Demande : une vue « Équipe » pour lire les fils des collègues et écrire dans leur Autowin, par le
 * dossier partagé du Board. Chaque poste écrit SEULEMENT dans `<dossier du Board>\<son compte>\` :
 *  - `fils\index.json` (`IndexDesFils`) et `fils\<conversationId>.json` (`FilPartage`) ;
 *  - `envois\<compte destinataire>\<id>.json` (`DemandeEntrePostes`) ;
 *  - `reponses\<compte expéditeur>\<id>.json` (`ReponseEntrePostes`).
 *
 * Tout ce qui est relu sur le partage est une DONNÉE, jamais une source sûre : chaque champ est
 * contrôlé (type, longueur, nombre), ce qui ne passe pas est écarté, et rien n'y est exécuté. Une
 * demande, elle, ne part jamais sans l'accord de son destinataire (décision du plan).
 *
 * Fonctions PURES, sans accès disque : partagées par le processus principal et la vue.
 */
import { nomDuPosteLisible } from './board-nom-du-poste'
import { objetOuNull as objet } from './is-record'
import type { EtatDuLot } from './plan-de-lots'

export const FORMAT_DES_FILS = 'autowin-fils/1'
export const FORMAT_DES_DEMANDES = 'autowin-demande/1'
export const FORMAT_DES_REPONSES = 'autowin-reponse/1'

/** Sous `<dossier du Board>\<compte>\` : les fils recopiés, les demandes envoyées, les réponses. */
export const DOSSIER_DES_FILS = 'fils'
export const FICHIER_INDEX_DES_FILS = 'index.json'
export const DOSSIER_DES_ENVOIS = 'envois'
export const DOSSIER_DES_REPONSES = 'reponses'

/** Les fils recopiés : touchés depuis 14 jours, 200 au plus, leurs 200 derniers messages. */
export const JOURS_DES_FILS_PARTAGES = 14
export const FILS_PARTAGES_MAX = 200
export const MESSAGES_PAR_FIL_MAX = 200
/** Un rang ou un total de lots au-delà ne décrit aucun plan réel : le rangement est écarté. */
export const LOTS_PAR_PLAN_MAX = 999
/** Un message plus long est coupé : c'est une lecture, pas une archive. */
export const TEXTE_DE_MESSAGE_MAX = 20_000
/** Une demande plus longue est REFUSÉE, jamais coupée : elle deviendrait une autre consigne. */
export const TEXTE_DE_DEMANDE_MAX = 20_000
export const TITRE_DE_FIL_MAX = 400
export const CLE_DE_PROJET_MAX = 1_000
export const LIBELLE_DE_PROJET_MAX = 400
/** Au-delà, le fichier n'est ni écrit en entier (messages anciens retirés) ni relu. */
export const TAILLE_MAX_D_UN_FIL = 2 * 1024 * 1024
export const TAILLE_MAX_DE_L_INDEX = 1024 * 1024
export const TAILLE_MAX_D_UNE_DEMANDE = 64 * 1024
/**
 * L'âge au-delà duquel un quota partagé ne s'affiche plus : la fenêtre courte (5 h) peut s'être
 * vidée puis rechargée entre-temps, et un poste éteint ne le redépose plus.
 */
export const DUREE_DU_QUOTA_MS = 5 * 3_600_000

// ———————————————————————————————————————————————————————————————— les formats

/** Le poste qui a écrit le fichier, tel qu'il se nomme : son dossier seul dit d'où il vient. */
export interface PosteDuPartage {
  compte: string
  nom: string
}

/** Le projet d'un fil : la clé des projets partagés du Board, et son libellé. */
export interface ProjetDuFilPartage {
  cle: string
  libelle: string
}

/**
 * Le quota Claude d'un poste, tel que la barre sous sa saisie le montre (`quotaDuReleve`) : ce qu'il
 * lui reste. Il part dans son `fils\index.json` : avant d'écrire chez un collègue, on voit s'il lui
 * reste de quoi faire travailler son agent.
 */
export interface QuotaDuPoste {
  /** Ce qui reste, de 0 à 100. */
  restant: number
  /** La fenêtre mesurée, sous le nom que lui donne le fournisseur (« 5 h », « 7 j »). */
  fenetre: string
  /** ISO 8601 : quand la fenêtre se recharge, si le fournisseur le dit. */
  recharge?: string
  /** ISO 8601 : quand il a été mesuré. */
  mesureA: string
}

export interface MessagePartage {
  id: string
  role: 'user' | 'assistant'
  /** Le texte seul : ni sortie d'outil, ni pièce jointe. */
  texte: string
  /** ISO 8601. */
  date: string
}

/**
 * Ce que rend « Importer chez moi » (menu ⋮ du fil d'un collègue, canal `os:fil-collegue:importer`) :
 * le fil créé dans MA liste, à ouvrir, et combien de ses messages partagés il a repris.
 */
export type ResultatCopieDUnFil =
  { ok: true; id: string; titre: string; messages: number } | { ok: false; raison: string }

/** `fils\<conversationId>.json` : un fil recopié. */
export interface FilPartage {
  format: typeof FORMAT_DES_FILS
  conversationId: string
  titre: string
  projet: ProjetDuFilPartage
  poste: PosteDuPartage
  enregistreA: string
  /** Du plus ancien au plus récent ; les 200 derniers au plus. */
  messages: MessagePartage[]
}

/** Une ligne de `fils\index.json` : de quoi lister un fil sans l'ouvrir. */
/**
 * Un fil qui est le lot d'un plan de lots : son fil chef, son rang et le nombre de lots du plan. La
 * liste d'un collègue range ainsi ses lots sous leur chef, comme la mienne (`lots-dans-la-liste.ts`).
 */
export interface LotDuFilPartage {
  chef: string
  rang: number
  total: number
  /** Où en est le lot : un segment de la jauge de son chef, comme dans ma liste. */
  etat?: EtatDuLotPartage
}

/** Les états d'un segment de la jauge d'un fil chef (`signe-super-conv.ts`), mêmes noms. */
export const ETATS_DE_LOT_PARTAGES = [
  'fini',
  'cours',
  'question',
  'echec',
  'arret',
  'afaire'
] as const
export type EtatDuLotPartage = (typeof ETATS_DE_LOT_PARTAGES)[number]

const SEGMENT_DE_L_ETAT_DU_LOT: Record<EtatDuLot, EtatDuLotPartage> = {
  fait: 'fini',
  // Tour fini, pas encore reçu par le chef : son fil est « terminé » dans ma liste, donc fini.
  'a-recevoir': 'fini',
  'attend-publication': 'fini',
  'en-cours': 'cours',
  'attend-chef': 'question',
  echec: 'echec',
  interrompu: 'arret',
  'a-faire': 'afaire'
}

/** Le segment que montre un lot dans la jauge de son chef, d'après son état dans le plan. */
export const etatPartageDuLot = (etat: EtatDuLot): EtatDuLotPartage =>
  SEGMENT_DE_L_ETAT_DU_LOT[etat]

export interface FilDeLIndex {
  conversationId: string
  titre: string
  projet: ProjetDuFilPartage
  /** ISO 8601 : la dernière modification du fil. */
  derniereActivite: string
  /** Le nombre de messages recopiés dans le fichier du fil. */
  nbMessages: number
  /** Le fil est un lot d'un plan : où il se range. */
  lot?: LotDuFilPartage
}

/** `fils\index.json`. `coupe` : le poste a coupé « Partager mes fils », la liste est vide. */
export interface IndexDesFils {
  format: typeof FORMAT_DES_FILS
  poste: PosteDuPartage
  enregistreA: string
  coupe?: true
  /** Le quota que la barre du poste montre ; jamais dans un index coupé. */
  quota?: QuotaDuPoste
  /** Le plus récent d'abord. */
  fils: FilDeLIndex[]
}

/** Où une demande doit partir chez son destinataire : un fil existant, ou un fil neuf d'un projet. */
export type CibleDeLaDemande = { conversationId: string } | { nouveauFil: { projet: string } }

/** `envois\<compte destinataire>\<id>.json`, écrit dans le sous-dossier de l'EXPÉDITEUR. */
export interface DemandeEntrePostes {
  format: typeof FORMAT_DES_DEMANDES
  id: string
  /** Ce que l'expéditeur dit de lui : son dossier seul le prouve. */
  de: PosteDuPartage
  /** Le compte du destinataire. */
  a: string
  /** ISO 8601. */
  creeA: string
  texte: string
  cible: CibleDeLaDemande
}

/** `reponses\<compte expéditeur>\<id>.json`, écrit dans le sous-dossier du DESTINATAIRE. */
export interface ReponseEntrePostes {
  format: typeof FORMAT_DES_REPONSES
  /** L'id de la demande à laquelle elle répond. */
  id: string
  statut: 'acceptee' | 'refusee'
  /** Le fil où la demande acceptée est partie. */
  conversationId?: string
  /** ISO 8601 : quand la réponse a été donnée. */
  a: string
}

// ———————————————————————————————————————————————————————————————— ce que la vue reçoit

/** L'écriture de MES fils sur le partage : l'interrupteur, le dernier passage, le dernier échec. */
export interface EtatDuPartageDesFils {
  /** « Partager mes fils » : actif par défaut. */
  actif: boolean
  /** Le dossier `fils` de ce poste, `null` = aucun dossier du Board choisi. */
  dossier: string | null
  dernier?: { a: number; fils: number }
  /** Le dernier échec (partage injoignable, droits…), effacé au prochain passage réussi. */
  erreur?: string
}

/** Les fils d'un collègue, lus dans son `fils\index.json`. */
export interface FilsDUnCollegue {
  /** Le nom de son sous-dossier : seul il dit d'où viennent les fichiers. */
  compte: string
  /** Le nom qu'il s'est choisi, sinon son compte. */
  nom: string
  enregistreA?: string
  /** Il a coupé « Partager mes fils ». */
  coupe?: true
  /** Son quota, tel qu'il l'a déposé (à juger par `quotaEncoreValable`). */
  quota?: QuotaDuPoste
  fils: FilDeLIndex[]
  /** Son index est illisible (format inconnu, trop gros, droits) : `fils` est vide. */
  erreur?: string
}

export interface FilsDesCollegues {
  collegues: FilsDUnCollegue[]
  /** Le dossier du Board injoignable : `collegues` est vide. */
  erreur?: string
  /** L'état de l'écriture de MES fils. */
  partage: EtatDuPartageDesFils
  /** Mon quota, le même que celui qui part sur le partage. */
  quota?: QuotaDuPoste
}

// ———————————————————————————————————————————————————————————————— la relecture défensive

/** Caractères de contrôle et marques de direction (qui retournent un texte affiché) : retirés. */
// eslint-disable-next-line no-control-regex
const INVISIBLES = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f‪-‮⁦-⁩]/g
/** Noms que Windows réserve à des périphériques : jamais un nom de fichier. */
const NOM_RESERVE = /^(con|prn|aux|nul|com\d|lpt\d)$/i
/** `conv-2439`, un UUID, `message-conv-12-3` : jamais de séparateur de chemin ni de point en tête. */
const IDENTIFIANT = /^[\w-][\w.-]{0,119}$/
/** Un compte Windows : lettres, chiffres, point, tiret, espace, arobase ; jamais de séparateur. */
const COMPTE = /^[\p{L}\p{N}_. @-]{1,100}$/u

/** Une chaîne bornée, sans invisible ; `null` = pas une chaîne. Coupée avec « … » au-delà de `max`. */
function texte(v: unknown, max: number): string | null {
  if (typeof v !== 'string') return null
  const propre = v.replace(INVISIBLES, '')
  return propre.length > max ? `${propre.slice(0, max - 1)}…` : propre
}

/** Un texte d'une ligne (titre, libellé) : les retours et tabulations deviennent une espace. */
function ligne(v: unknown, max: number): string | null {
  const t = texte(v, max)
  return t === null ? null : t.replace(/\s+/g, ' ').trim()
}

function date(v: unknown): string | null {
  const t = texte(v, 40)
  return t && Number.isFinite(Date.parse(t)) ? t : null
}

/** Un identifiant qui peut nommer un fichier sans en sortir (`<id>.json`), ou `null`. */
export function identifiantLisible(v: unknown): string | null {
  if (typeof v !== 'string' || !IDENTIFIANT.test(v)) return null
  return NOM_RESERVE.test(v) ? null : v
}

/** Un compte Windows qui peut nommer un sous-dossier du partage sans en sortir, ou `null`. */
export function compteLisible(v: unknown): string | null {
  if (typeof v !== 'string' || !COMPTE.test(v)) return null
  if (v.trim() !== v || /^\.+$/.test(v) || v.endsWith('.')) return null
  return NOM_RESERVE.test(v) ? null : v
}

function poste(v: unknown): PosteDuPartage | null {
  const o = objet(v)
  const compte = o && compteLisible(o.compte)
  if (!o || !compte) return null
  return { compte, nom: nomDuPosteLisible(o.nom) ?? compte }
}

function projet(v: unknown): ProjetDuFilPartage | null {
  const o = objet(v)
  if (!o || typeof o.cle !== 'string' || o.cle.length > CLE_DE_PROJET_MAX) return null
  const cle = ligne(o.cle, CLE_DE_PROJET_MAX)
  const libelle = ligne(o.libelle, LIBELLE_DE_PROJET_MAX)
  return cle && libelle ? { cle, libelle } : null
}

function messageLu(v: unknown): MessagePartage | null {
  const o = objet(v)
  if (!o) return null
  const id = identifiantLisible(o.id)
  const role = o.role === 'user' || o.role === 'assistant' ? o.role : null
  const t = texte(o.texte, TEXTE_DE_MESSAGE_MAX)
  const d = date(o.date)
  if (!id || !role || !t?.trim() || !d) return null
  return { id, role, texte: t, date: d }
}

/** Le quota d'un index, ou `undefined` : un quota illisible est écarté seul, l'index reste. */
export function quotaLisible(v: unknown): QuotaDuPoste | undefined {
  const o = objet(v)
  if (!o || typeof o.restant !== 'number' || !Number.isFinite(o.restant)) return undefined
  const fenetre = ligne(o.fenetre, 20)
  const mesureA = date(o.mesureA)
  const recharge = o.recharge === undefined ? undefined : date(o.recharge)
  if (!fenetre || !mesureA || recharge === null) return undefined
  return {
    restant: Math.round(Math.min(100, Math.max(0, o.restant))),
    fenetre,
    ...(recharge ? { recharge } : {}),
    mesureA
  }
}

/**
 * Un quota encore vrai : mesuré il y a moins de 5 h (`DUREE_DU_QUOTA_MS`), sans recharge passée depuis.
 * Sinon le chiffre décrit une fenêtre déjà finie (poste éteint, Autowin fermé) et tromperait.
 */
export function quotaEncoreValable(
  q: QuotaDuPoste | undefined,
  maintenant: number
): q is QuotaDuPoste {
  if (!q) return false
  if (!(maintenant - Date.parse(q.mesureA) < DUREE_DU_QUOTA_MS)) return false
  return !q.recharge || Date.parse(q.recharge) > maintenant
}

/** Le contenu d'un fichier JSON du partage, ou `null` (texte non JSON). */
function json(contenu: unknown): Record<string, unknown> | null {
  if (typeof contenu !== 'string') return objet(contenu)
  try {
    return objet(JSON.parse(contenu))
  } catch {
    return null
  }
}

/**
 * Un fil recopié (texte de `fils\<id>.json`, ou objet déjà lu), ou `null` s'il n'en est pas un.
 * Les messages illisibles ou en double sont écartés un à un ; 200 derniers au plus.
 */
export function filLisible(contenu: unknown): FilPartage | null {
  const o = json(contenu)
  if (!o || o.format !== FORMAT_DES_FILS || !Array.isArray(o.messages)) return null
  const conversationId = identifiantLisible(o.conversationId)
  const titre = ligne(o.titre, TITRE_DE_FIL_MAX)
  const p = projet(o.projet)
  const qui = poste(o.poste)
  const enregistreA = date(o.enregistreA)
  if (!conversationId || titre === null || !p || !qui || !enregistreA) return null
  const vus = new Set<string>()
  const messages: MessagePartage[] = []
  for (const brut of o.messages.slice(-MESSAGES_PAR_FIL_MAX)) {
    const m = messageLu(brut)
    if (!m || vus.has(m.id)) continue
    vus.add(m.id)
    messages.push(m)
  }
  return {
    format: FORMAT_DES_FILS,
    conversationId,
    titre,
    projet: p,
    poste: qui,
    enregistreA,
    messages
  }
}

function filDeLIndexLu(v: unknown): FilDeLIndex | null {
  const o = objet(v)
  if (!o) return null
  const conversationId = identifiantLisible(o.conversationId)
  const titre = ligne(o.titre, TITRE_DE_FIL_MAX)
  const p = projet(o.projet)
  const derniereActivite = date(o.derniereActivite)
  const n = o.nbMessages
  if (!conversationId || titre === null || !p || !derniereActivite) return null
  if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MESSAGES_PAR_FIL_MAX)
    return null
  const lot = lotLu(o.lot, conversationId)
  return {
    conversationId,
    titre,
    projet: p,
    derniereActivite,
    nbMessages: n,
    ...(lot ? { lot } : {})
  }
}

/** Le rangement d'un lot, ou `undefined` : illisible, il est écarté seul et le fil reste à plat. */
export function lotLu(v: unknown, conversationId: string): LotDuFilPartage | undefined {
  const o = objet(v)
  const chef = o && identifiantLisible(o.chef)
  const entier = (x: unknown): x is number =>
    typeof x === 'number' && Number.isInteger(x) && x >= 1 && x <= LOTS_PAR_PLAN_MAX
  if (!o || !chef || chef === conversationId || !entier(o.rang) || !entier(o.total))
    return undefined
  if (o.rang > o.total) return undefined
  // Un état inconnu (version plus récente, ou piégé) part seul : le lot reste rangé.
  const etat = ETATS_DE_LOT_PARTAGES.find((e) => e === o.etat)
  return { chef, rang: o.rang, total: o.total, ...(etat ? { etat } : {}) }
}

/**
 * L'index des fils d'un poste (texte de `fils\index.json`, ou objet déjà lu), ou `null`. Les lignes
 * illisibles ou en double sont écartées une à une ; 200 au plus.
 */
export function indexLisible(contenu: unknown): IndexDesFils | null {
  const o = json(contenu)
  if (!o || o.format !== FORMAT_DES_FILS || !Array.isArray(o.fils)) return null
  const qui = poste(o.poste)
  const enregistreA = date(o.enregistreA)
  if (!qui || !enregistreA) return null
  const vus = new Set<string>()
  const fils: FilDeLIndex[] = []
  for (const brut of o.fils.slice(0, FILS_PARTAGES_MAX)) {
    const f = filDeLIndexLu(brut)
    if (!f || vus.has(f.conversationId)) continue
    vus.add(f.conversationId)
    fils.push(f)
  }
  return {
    format: FORMAT_DES_FILS,
    poste: qui,
    enregistreA,
    ...(o.coupe === true
      ? { coupe: true as const, fils: [] }
      : { ...avecQuota(quotaLisible(o.quota)), fils })
  }
}

const avecQuota = (quota: QuotaDuPoste | undefined): { quota?: QuotaDuPoste } =>
  quota ? { quota } : {}

function cibleLue(v: unknown): CibleDeLaDemande | null {
  const o = objet(v)
  if (!o) return null
  const nouveau = objet(o.nouveauFil)
  // Les deux à la fois : la demande ne dit pas où partir, elle est refusée.
  if ('conversationId' in o && nouveau) return null
  if ('conversationId' in o) {
    const conversationId = identifiantLisible(o.conversationId)
    return conversationId ? { conversationId } : null
  }
  if (!nouveau || typeof nouveau.projet !== 'string') return null
  if (nouveau.projet.length > CLE_DE_PROJET_MAX) return null
  const p = ligne(nouveau.projet, CLE_DE_PROJET_MAX)
  return p ? { nouveauFil: { projet: p } } : null
}

/**
 * Une demande d'un collègue, ou `null`. Tout ou rien : elle peut lancer un tour chez son
 * destinataire, un champ illisible ou un texte trop long la refuse entière, jamais coupée.
 */
export function demandeLisible(contenu: unknown): DemandeEntrePostes | null {
  const o = json(contenu)
  if (!o || o.format !== FORMAT_DES_DEMANDES) return null
  const id = identifiantLisible(o.id)
  const de = poste(o.de)
  const a = compteLisible(o.a)
  const creeA = date(o.creeA)
  const cible = cibleLue(o.cible)
  if (!id || !de || !a || !creeA || !cible) return null
  if (typeof o.texte !== 'string' || o.texte.length > TEXTE_DE_DEMANDE_MAX) return null
  const t = texte(o.texte, TEXTE_DE_DEMANDE_MAX)
  if (!t?.trim()) return null
  return { format: FORMAT_DES_DEMANDES, id, de, a, creeA, texte: t, cible }
}

/** La réponse d'un collègue à une demande, ou `null`. Tout ou rien, comme la demande. */
export function reponseLisible(contenu: unknown): ReponseEntrePostes | null {
  const o = json(contenu)
  if (!o || o.format !== FORMAT_DES_REPONSES) return null
  const id = identifiantLisible(o.id)
  const statut = o.statut === 'acceptee' || o.statut === 'refusee' ? o.statut : null
  const a = date(o.a)
  if (!id || !statut || !a) return null
  if (o.conversationId === undefined) return { format: FORMAT_DES_REPONSES, id, statut, a }
  const conversationId = identifiantLisible(o.conversationId)
  if (!conversationId) return null
  return { format: FORMAT_DES_REPONSES, id, statut, conversationId, a }
}
