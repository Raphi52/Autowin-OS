import type { Conversation, Msg } from '../store/conversations'
import { deterministicMessageId } from '../store/conversations'
import {
  LIBELLE_STATUT,
  type EtatDuLot,
  type LotDuPlan,
  type PlanDeLots,
  type StatutDuPlan
} from '../../shared/plan-de-lots'

/**
 * PAQUET D'EXPORT D'UN FIL — passer un fil, son plan de lots et l'avancement de chaque lot à un
 * collègue, qui l'importe dans SON Autowin et reprend là où on s'est arrêté (demande du 2026-12-04).
 *
 * Un plan de lots vit en morceaux : le fil chef, un fil par lot, et le plan lui-même (états, décisions,
 * manques notés à la réception) dans `plans-de-lots.json`. Le paquet les réunit en UN fichier. Le
 * code, lui, ne voyage pas : les lots le publient dans le dépôt git, que le collègue récupère par son
 * distant ; le paquet note le commit atteint pour que l'import dise s'il manque chez lui.
 *
 * Ce module est PUR (aucun disque, aucun store) : `src/main/ipc/export-de-fil.ts` l'alimente et
 * écrit le résultat. Les trois pièges d'un fil transporté sur un autre poste, traités ici :
 *  1. les IDENTIFIANTS : un `conv-NNN` du paquet existe déjà chez le collègue et y désigne autre
 *     chose. Chaque fil reçoit un id neuf de SON store, et chaque mention d'un fil du paquet est
 *     réécrite (messages, plan, décisions) — sinon le chef écrirait, par `ecrire_a_un_fil`, à un fil
 *     étranger ;
 *  2. le DOSSIER : `D:\MonDepot` peut s'appeler autrement chez lui ; tout chemin sous le dossier
 *     d'origine est rebasé sur le sien. La copie de travail d'un fil (`copieDuFil`) reste sur le poste
 *     d'origine : le fil revient au dossier, et en recevra une neuve à son premier tour ;
 *  3. ce qui TOURNAIT : un lot en cours n'a pas d'agent chez le collègue. Le plan arrive interrompu,
 *     rien ne part tout seul (ni dépense, ni écriture) avant son clic « Reprendre ».
 */

export const FORMAT_DU_PAQUET = 'autowin-fil-exporte'
export const VERSION_DU_PAQUET = 1
/** Extension du fichier écrit (contenu : JSON compressé gzip). */
export const EXTENSION_DU_PAQUET = 'autowin-fil'

export interface DepotDuPaquet {
  /** Le dossier de travail du fil sur le poste d'export. */
  chemin: string
  /** Le commit où en était ce dossier à l'export : le collègue doit l'avoir pour reprendre. */
  commit?: string
  branche?: string
  distants: Array<{ nom: string; url: string }>
}

export interface PaquetDeFil {
  format: typeof FORMAT_DU_PAQUET
  version: typeof VERSION_DU_PAQUET
  exporteLe: number
  /** Le compte Windows du poste d'export : « importé du poste de … ». */
  poste: string
  /** Le fil choisi à l'export : celui que l'import ouvre. */
  depart: string
  dossier?: DepotDuPaquet
  conversations: Conversation[]
  plans: PlanDeLots[]
  /** Dépense mesurée de chaque fil sur le poste d'export (USD). */
  depenses: Record<string, number>
}

/** Les états d'un lot dont le travail n'est pas encore dans le dépôt partagé. */
const ETATS_NON_PUBLIES: ReadonlySet<EtatDuLot> = new Set(['en-cours', 'attend-publication'])

/**
 * Ce que l'export emporte pour le fil `id` : s'il mène un plan, ou s'il en est un lot, le plan
 * ENTIER (chef et tous les fils de lots déjà ouverts) ; sinon le fil seul. Le plan retenu est celui
 * que le fil montre (`CoordinateurDesPlans.planDuFil`) : son plan de chef le plus récent non
 * remplacé, sinon le plan dont il fait un lot.
 */
export function membresDuPaquet(
  id: string,
  plans: readonly PlanDeLots[]
): { plan?: PlanDeLots; fils: string[] } {
  const recents = [...plans].reverse()
  const plan =
    recents.find((p) => p.chef === id && p.statut !== 'remplace') ??
    recents.find((p) => p.lots.some((l) => l.fil === id))
  if (!plan) return { fils: [id] }
  const fils = [plan.chef, ...plan.lots.map((l) => l.fil).filter((f): f is string => Boolean(f))]
  return { plan, fils: [...new Set(fils)] }
}

/** Les lots dont le travail reste sur le poste d'export (pas encore publié dans le dépôt). */
export function lotsNonPublies(plan: PlanDeLots | undefined): LotDuPlan[] {
  return plan ? plan.lots.filter((l) => ETATS_NON_PUBLIES.has(l.etat)) : []
}

export function construirePaquet(p: {
  depart: string
  conversations: readonly Conversation[]
  plan?: PlanDeLots
  dossier?: DepotDuPaquet
  depenses: Record<string, number>
  poste: string
  maintenant: number
}): PaquetDeFil {
  return {
    format: FORMAT_DU_PAQUET,
    version: VERSION_DU_PAQUET,
    exporteLe: p.maintenant,
    poste: p.poste,
    depart: p.depart,
    ...(p.dossier ? { dossier: p.dossier } : {}),
    conversations: [...p.conversations],
    plans: p.plan ? [p.plan] : [],
    depenses: p.depenses
  }
}

const objet = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v)

/**
 * Relit un paquet venu d'ailleurs. Seule la FORME est vérifiée ici ; chaque fil repasse ensuite par
 * le validateur du disque, chaque plan par celui du coordinateur, avant d'entrer dans l'app.
 */
export function lirePaquet(
  brut: unknown
): { ok: true; paquet: PaquetDeFil } | { ok: false; erreur: string } {
  if (!objet(brut) || brut.format !== FORMAT_DU_PAQUET)
    return { ok: false, erreur: 'ce fichier n’est pas un fil exporté par Autowin.' }
  if (brut.version !== VERSION_DU_PAQUET)
    return {
      ok: false,
      erreur: `fil exporté par une autre version d’Autowin (format ${String(brut.version)}, attendu ${VERSION_DU_PAQUET}) : mets ton Autowin à jour.`
    }
  const { conversations, plans, depart, depenses } = brut
  if (!Array.isArray(conversations) || !conversations.length || !conversations.every(objet))
    return { ok: false, erreur: 'paquet sans fil lisible.' }
  if (!conversations.every((c) => typeof c.id === 'string' && Array.isArray(c.messages)))
    return { ok: false, erreur: 'un fil du paquet est abîmé (identifiant ou messages manquants).' }
  if (!Array.isArray(plans) || !plans.every(objet))
    return { ok: false, erreur: 'plans du paquet illisibles.' }
  if (typeof depart !== 'string' || !conversations.some((c) => c.id === depart))
    return { ok: false, erreur: 'le fil de départ manque au paquet.' }
  if (new Set(conversations.map((c) => c.id)).size !== conversations.length)
    return { ok: false, erreur: 'le paquet contient deux fois le même fil.' }
  return {
    ok: true,
    paquet: {
      ...(brut as unknown as PaquetDeFil),
      depenses: objet(depenses) ? (depenses as Record<string, number>) : {}
    }
  }
}

/**
 * Réécrit chaque mention d'un fil du paquet par son nouvel id, en UNE passe : un id neuf égal à un
 * ancien id du paquet n'est donc jamais réécrit une seconde fois.
 */
export function remplacerLesIds(texte: string, ids: ReadonlyMap<string, string>): string {
  return texte.replace(/\bconv-\d+\b/g, (id) => ids.get(id) ?? id)
}

const avecIdsRemplaces = <T>(valeur: T, ids: ReadonlyMap<string, string>): T =>
  JSON.parse(remplacerLesIds(JSON.stringify(valeur), ids)) as T

const normaliser = (chemin: string): string => chemin.replace(/[\\/]+/g, '\\').replace(/\\$/, '')

/** `chemin` rebasé de `ancien` vers `nouveau` s'il est dessous (casse ignorée : Windows) ; sinon undefined. */
export function rebaser(chemin: string, ancien: string, nouveau: string): string | undefined {
  const c = normaliser(chemin)
  const a = normaliser(ancien)
  if (c.toLowerCase() === a.toLowerCase()) return normaliser(nouveau)
  if (!c.toLowerCase().startsWith(`${a.toLowerCase()}\\`)) return undefined
  return `${normaliser(nouveau)}${c.slice(a.length)}`
}

const DANS_LES_DONNEES_DE_L_APP = /[\\/]\.autowin-data[\\/]/i

/** Le dossier où le fil travaillera chez le collègue. */
function dossierImporte(
  c: Conversation,
  depot: DepotDuPaquet | undefined,
  dossierLocal: string | undefined
): string | undefined {
  const copie = c.copieDuFil
  let base = copie && c.projectPath === copie.chemin ? copie.dossierAvant : c.projectPath
  // Une copie de travail de l'app d'origine n'existe pas ici : le fil revient au dossier du paquet.
  if (base && DANS_LES_DONNEES_DE_L_APP.test(base)) base = depot?.chemin
  if (!base) return undefined
  if (!depot || !dossierLocal) return base
  return rebaser(base, depot.chemin, dossierLocal) ?? base
}

function messagesImportes(source: Msg[], id: string): Msg[] {
  const neufs = new Map<string, string>()
  source.forEach((m, i) => {
    if (m.messageId) neufs.set(m.messageId, deterministicMessageId(id, i))
  })
  return source.map((m, i) => {
    // Le journal du tour est resté sur le poste d'origine : aucun lien vers un autre fil d'ici.
    const { turnConversationId: _proprietaire, parentMessageId, ...reste } = m
    const parent = parentMessageId ? neufs.get(parentMessageId) : undefined
    return {
      ...reste,
      messageId: deterministicMessageId(id, i),
      ...(parent ? { parentMessageId: parent } : {}),
      // Un tour qui s'écrivait à l'export n'a pas d'agent ici.
      ...(m.status === 'streaming' ? { status: 'interrupted' as const } : {})
    }
  })
}

/** Ce qui tournait, ou attendait seulement « Reprendre » : le plan arrive interrompu. */
const STATUTS_VIVANTS: ReadonlySet<StatutDuPlan> = new Set(['en-cours', 'interrompu'])
/**
 * Arrêté ou suspendu par le quota : le statut reste (« Reprendre » l'accepte, et dit ce que
 * l'utilisateur d'origine avait décidé), mais sa raison parlait de lots qui n'ont aucun agent ici.
 */
const STATUTS_EN_ATTENTE: ReadonlySet<StatutDuPlan> = new Set(['arrete', 'suspendu-quota'])

const date = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

function planImporte(
  source: PlanDeLots,
  paquet: PaquetDeFil,
  ids: ReadonlyMap<string, string>,
  id: string
): PlanDeLots {
  const plan = avecIdsRemplaces(source, ids)
  const filsIci = new Set(ids.values())
  const filsSource = new Set(source.lots.map((l) => l.fil).filter((f): f is string => Boolean(f)))
  let lotsUsd = source.depenseAvantImport?.lotsUsd ?? 0
  for (const fil of filsSource) lotsUsd += paquet.depenses[fil] ?? 0
  const chefUsd = (source.depenseAvantImport?.chefUsd ?? 0) + (paquet.depenses[source.chef] ?? 0)
  const origine = `importé du poste de ${paquet.poste} (export du ${date(paquet.exporteLe)})`
  const suite =
    'vérifie que ton dossier a le code du plan, puis reprends-le avec le bouton « Reprendre ».'
  return {
    ...plan,
    id,
    // Rien ne part tout seul ici : le collègue vérifie son dossier, puis clique « Reprendre ».
    ...(STATUTS_VIVANTS.has(plan.statut)
      ? { statut: 'interrompu' as const, raison: `${origine} : ${suite}` }
      : STATUTS_EN_ATTENTE.has(plan.statut)
        ? { raison: `${origine}, où il était ${LIBELLE_STATUT[plan.statut]} : ${suite}` }
        : {}),
    lots: plan.lots.map((l): LotDuPlan => {
      const { repriseEnFile: _file, ...reste } = l
      const lot: LotDuPlan = { ...reste, fil: l.fil && filsIci.has(l.fil) ? l.fil : undefined }
      if (!ETATS_NON_PUBLIES.has(l.etat)) return lot
      return {
        ...lot,
        etat: 'interrompu',
        tour: undefined,
        raison: `en cours sur le poste de ${paquet.poste} à l’export : son travail non publié y est resté ; « Reprendre » le relance dans son fil.`
      }
    }),
    ...(lotsUsd > 0 || chefUsd > 0 ? { depenseAvantImport: { lotsUsd, chefUsd } } : {})
  }
}

/**
 * Prépare le contenu du paquet pour CE poste. `ids` : ancien id → id neuf déjà réservé par le store
 * d'ici, pour CHAQUE fil du paquet. `dossierLocal` : le dossier du dépôt chez le collègue (absent :
 * les chemins restent ceux du paquet). `planIdLibre` rend l'id du plan, ou un autre s'il est déjà pris.
 */
export function preparerImport(
  paquet: PaquetDeFil,
  o: {
    ids: ReadonlyMap<string, string>
    dossierLocal?: string
    maintenant: number
    planIdLibre: (id: string) => string
  }
): { conversations: Conversation[]; plans: PlanDeLots[] } {
  const conversations = paquet.conversations.map((source): Conversation => {
    const id = o.ids.get(source.id)
    if (!id) throw new Error(`aucun id réservé pour ${source.id}`)
    const projectPath = dossierImporte(source, paquet.dossier, o.dossierLocal)
    const messages = messagesImportes(avecIdsRemplaces(source.messages, o.ids), id)
    // Repris : ce que l'utilisateur voit et a choisi. Laissés : ce qui ne vaut que sur le poste
    // d'origine (compte Claude, copie de travail, RUN.md locaux, filiations vers des fils absents).
    return {
      schemaVersion: 3,
      id,
      title: remplacerLesIds(source.title, o.ids),
      ...(source.origineTitre ? { origineTitre: source.origineTitre } : {}),
      provider: source.provider,
      messages,
      ...(projectPath ? { projectPath } : {}),
      ...(source.categorie ? { categorie: source.categorie } : {}),
      ...(source.surlignee ? { surlignee: true } : {}),
      ...(source.prive ? { prive: true } : {}),
      ...(source.modeleChoisi ? { modeleChoisi: source.modeleChoisi } : {}),
      ...(source.uiGenerative ? { uiGenerative: true } : {}),
      createdAt: source.createdAt,
      updatedAt: o.maintenant
    }
  })
  const plans = paquet.plans.map((p) => planImporte(p, paquet, o.ids, o.planIdLibre(p.id)))
  return { conversations, plans }
}
