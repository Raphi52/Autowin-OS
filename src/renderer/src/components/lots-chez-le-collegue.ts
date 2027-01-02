import type { EtatDuLotPartage, FilDeLIndex } from '../../../shared/fils-partages'
import type { Langue } from '../../../shared/langue'
import type { EtatDuLot, LotDuPlan, PlanDeLots } from '../../../shared/plan-de-lots'
import type { LienDeLot } from './chat-view-outils'
import type { Conv } from './chat-view-types'
import { grouperParJour, type VueDesFils } from './vue-des-fils'
import {
  groupesVisibles,
  grouperConversations,
  ordonnerGroupes,
  type ConversationGroup
} from './conversation-groups'
import type { EtatDuSegment, SigneSuperConv } from './signe-super-conv'
import type { OngletSuperConv } from './SuperConvMosaique'

/**
 * LES LOTS D'UN COLLÈGUE RANGÉS SOUS LEUR FIL CHEF, COMME DANS MA LISTE (`lots-dans-la-liste.ts`).
 *
 * Demande de l'utilisateur (2026-12-10) : « quand je suis chez le collègue les lots prennent toute la
 * liste, faut les réassembler comme les lots de ma liste ». Son index dit de chaque fil de lot son
 * chef, son rang et le total (`FilDeLIndex.lot`). Même règle que chez moi : un lot dont le chef est
 * dans la liste n'a pas de ligne, son chef mène à lui ; une recherche montre tout, lots compris.
 */

/** Les lots de chaque chef présent dans la liste, par rang. */
export function lotsDesChefs(fils: readonly FilDeLIndex[]): ReadonlyMap<string, FilDeLIndex[]> {
  const presents = new Set(fils.map((f) => f.conversationId))
  const lots = new Map<string, FilDeLIndex[]>()
  for (const f of fils)
    if (f.lot && presents.has(f.lot.chef)) {
      const deCeChef = lots.get(f.lot.chef) ?? []
      deCeChef.push(f)
      lots.set(f.lot.chef, deCeChef)
    }
  for (const deCeChef of lots.values()) deCeChef.sort((a, b) => a.lot!.rang - b.lot!.rang)
  return lots
}

/**
 * Un fil d'un collègue au format de MES fils, pour la ligne de ma liste (`LigneConversation`). Son
 * index ne dit pas qui a écrit le dernier message : la perle d'un fil seul est celle d'un fil
 * terminé. Celle d'un lot suit l'état que son partage dit, comme le segment de sa jauge (un lot en
 * cours se dit par `occupe`, à la ligne).
 */
export function convDuFilDuCollegue(f: FilDeLIndex): Conv {
  const etat = f.lot?.etat
  return {
    id: f.conversationId,
    title: f.titre || f.conversationId,
    provider: '',
    messageCount: f.nbMessages,
    updatedAt: Date.parse(f.derniereActivite) || 0,
    ...(etat === 'echec' ? { lastAssistantStatus: 'failed' as const } : {}),
    ...(etat === 'arret' ? { lastAssistantStatus: 'interrupted' as const } : {}),
    ...(etat === 'question' ? { lastAssistantAsksUser: true } : {})
  }
}

/** Un fil d'un collègue, tel que les groupes de ma liste le rangent (`conversation-groups.ts`). */
export interface EntreeDuCollegue {
  id: string
  /** Son projet le groupe, sous le nom qu'il porte chez lui. */
  categorie: string
  /** La forme que `rangerSousLeurChef` lit, comme un résultat de recherche de ma liste. */
  hit: { conversation: Conv }
  fil: FilDeLIndex
}

/** Quand son fil a bougé pour la dernière fois ; 0 si son index ne le dit pas. */
export const dateDuFil = (f: FilDeLIndex): number => Date.parse(f.derniereActivite) || 0

/**
 * La vue de sa liste. Son index ne dit l'état que de ses lots (`convDuFilDuCollegue`) : classer ses
 * fils par état les rangerait tous au même endroit, à tort, et il ne dit rien de ses quêtes. Ces deux vues
 * lui laissent donc « Projet ».
 */
export function vueChezLeCollegue(vue: VueDesFils): Exclude<VueDesFils, 'etat' | 'quetes'> {
  return vue === 'jour' ? 'jour' : 'projet'
}

/**
 * Les groupes de sa liste, ceux de la mienne : par jour, ou un groupe par projet, le plus récent
 * d'abord. `fils` : ceux qui ont une ligne (`lignesDuCollegue`). Une recherche déplie tout, comme
 * dans ma liste.
 */
export function groupesDuCollegue(
  fils: readonly FilDeLIndex[],
  replis: Readonly<Record<string, boolean>>,
  recherche: boolean,
  langue: Langue,
  vue: VueDesFils,
  jourCourant: number
): ConversationGroup<EntreeDuCollegue>[] {
  const entrees = [...fils]
    .sort((a, b) => dateDuFil(b) - dateDuFil(a))
    .map((fil) => {
      const conversation = convDuFilDuCollegue(fil)
      return {
        id: fil.conversationId,
        categorie: fil.projet.libelle || fil.projet.cle,
        hit: { conversation },
        fil
      }
    })
  if (vueChezLeCollegue(vue) === 'jour')
    return grouperParJour(entrees, (e) => dateDuFil(e.fil), jourCourant, langue)
  return ordonnerGroupes(
    groupesVisibles(grouperConversations(entrees, undefined, langue), recherche ? {} : replis),
    (groupe) => dateDuFil(groupe.items[0].fil),
    'desc'
  )
}

/** Ses lots vers leur chef présent, au format de mes liens (`liensDesPlans`) : la recherche les range sous lui. */
export function liensDuCollegue(fils: readonly FilDeLIndex[]): Map<string, LienDeLot> {
  const presents = new Set(fils.map((f) => f.conversationId))
  const liens = new Map<string, LienDeLot>()
  for (const f of fils)
    if (f.lot && presents.has(f.lot.chef) && f.lot.chef !== f.conversationId)
      liens.set(f.conversationId, {
        chef: f.lot.chef,
        rang: f.lot.rang,
        total: f.lot.total,
        onglet: true,
        ...(f.lot.etat === 'fini' ? { fait: true as const } : {})
      })
  return liens
}

/** Les fils qui ont une ligne : tous pendant une recherche, sinon sans les lots rangés sous un chef. */
export function lignesDuCollegue(fils: readonly FilDeLIndex[], recherche: boolean): FilDeLIndex[] {
  if (recherche) return [...fils]
  const presents = new Set(fils.map((f) => f.conversationId))
  return fils.filter((f) => !f.lot || !presents.has(f.lot.chef))
}

/**
 * Le titre d'un lot sans son rang de tête (« Lot 2/3 — … ») : la ligne affiche déjà le rang, il ne
 * s'écrit pas deux fois. Un titre renommé sans ce préfixe reste tel quel.
 */
export function titreSansRang(titre: string): string {
  return titre.replace(/^(?:Lot|Batch)\s+\d+\s*\/\s*\d+\s*[—–-]\s*/i, '') || titre
}

/** L'état d'un lot dans le plan, d'après le segment que son partage dit (`etatPartageDuLot`, à l'envers). */
const ETAT_DU_SEGMENT: Record<EtatDuLotPartage, EtatDuLot> = {
  fini: 'fait',
  cours: 'en-cours',
  question: 'attend-chef',
  echec: 'echec',
  arret: 'interrompu',
  afaire: 'a-faire'
}

/** Ce que le fil ouvert chez un collègue montre de son plan, dans MA vue du plan (`BandeauSuperConv`). */
export interface PlanChezLeCollegue {
  plan: PlanDeLots
  /** Le chef ouvert, ou le rang du lot ouvert. */
  onglet: OngletSuperConv
  /** Les fils de ses lots qui attendent sa réponse : leur ligne porte l'animation de question. */
  questions: ReadonlySet<string>
}

/**
 * Le plan que montre le fil ouvert chez le collègue, au format de MES plans, ou `null`. Son index ne
 * dit de chaque lot que son rang, son total et son état : le reste du plan (demandes, heures, tours)
 * ne quitte pas son poste. Un lot par rang : un rang sans fil reste « à faire », comme le segment
 * de sa jauge. Le total est le plus grand qu'un lot connaisse : chaque lot a noté celui du plan à
 * sa création, et un plan qui grandit laisse ses premiers lots sur un total plus petit (« Lot 1/17 »
 * d'un plan de 48).
 */
export function planDuCollegue(
  fils: readonly FilDeLIndex[],
  conversationId: string | null
): PlanChezLeCollegue | null {
  if (!conversationId) return null
  const ouvert = fils.find((f) => f.conversationId === conversationId)
  const chefId = ouvert?.lot?.chef ?? conversationId
  const chef = fils.find((f) => f.conversationId === chefId)
  const lesSiens = lotsDesChefs(fils).get(chefId)
  if (!chef || !lesSiens?.length) return null
  const total = Math.max(lesSiens.length, ...lesSiens.map((l) => l.lot?.total ?? 0))
  const parRang = new Map(lesSiens.map((l) => [l.lot?.rang, l]))
  const lots: LotDuPlan[] = []
  const questions = new Set<string>()
  for (let rang = 1; rang <= total; rang += 1) {
    const f = parRang.get(rang)
    const etat = ETAT_DU_SEGMENT[f?.lot?.etat ?? 'afaire']
    if (f && etat === 'attend-chef') questions.add(f.conversationId)
    lots.push({
      rang,
      titre: f ? titreSansRang(f.titre) || f.conversationId : '',
      demande: '',
      fichiers: [],
      etat,
      ...(f ? { fil: f.conversationId } : {})
    })
  }
  return {
    plan: {
      id: `collegue:${chefId}`,
      chef: chefId,
      cle: '',
      titre: chef.titre,
      parallele: 1,
      // Ses tours ne sont pas partagés : le bandeau les écrit « — » (`chezUnCollegue`).
      toursLances: 0,
      // Le statut ne règle ici que l'attente d'un lot « à faire » : jamais « en cours », sinon
      // cette attente se tirerait du parallélisme de 1 posé ici, qui n'est pas celui de son plan.
      statut: lots.every((l) => l.etat === 'fait') ? 'termine' : 'interrompu',
      avertissements: [],
      creeLe: 0,
      lots
    },
    onglet: ouvert?.lot?.chef === chefId ? ouvert.lot.rang : 'chef',
    questions
  }
}

/**
 * Le signe du fil chef d'un collègue, celui de mes fils chefs (`signe-super-conv.ts`) : un segment
 * par rang du plan, coloré par l'état que son Autowin dépose ou que son fil laisse lire (« à faire »
 * sans état ni fil), le compte des finis, et le premier lot qui attend sa réponse. Même total que
 * le plan ouvert : le plus grand connu.
 */
export function signeDuChef(lots: readonly FilDeLIndex[]): SigneSuperConv {
  const total = Math.max(lots.length, ...lots.map((l) => l.lot?.total ?? 0))
  const parRang = new Map(lots.map((l) => [l.lot?.rang, l]))
  const segments: EtatDuSegment[] = []
  let question: SigneSuperConv['question']
  for (let rang = 1; rang <= total; rang += 1) {
    const lot = parRang.get(rang)
    const etat = lot?.lot?.etat ?? 'afaire'
    segments.push(etat)
    if (etat === 'question' && !question && lot) question = { rang, fil: lot.conversationId }
  }
  return {
    segments,
    finis: segments.filter((etat) => etat === 'fini').length,
    total,
    ...(question ? { question } : {})
  }
}
