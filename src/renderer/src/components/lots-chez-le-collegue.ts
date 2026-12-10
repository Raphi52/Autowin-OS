import type { FilDeLIndex } from '../../../shared/fils-partages'
import type { EtatDuSegment, SigneSuperConv } from './signe-super-conv'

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

/**
 * Le plan que montre le fil ouvert chez le collègue : son chef, ses lots et son total, ou `null`.
 * Le total est le plus grand qu'un lot connaisse : chaque lot a noté celui du plan à sa création,
 * et un plan qui grandit laisse ses premiers lots sur un total plus petit (« Lot 1/17 » d'un plan
 * de 48).
 */
export function planDuFilDuCollegue(
  fils: readonly FilDeLIndex[],
  conversationId: string | null
): { chef: FilDeLIndex; lots: FilDeLIndex[]; total: number } | null {
  if (!conversationId) return null
  const ouvert = fils.find((f) => f.conversationId === conversationId)
  const chefId = ouvert?.lot?.chef ?? conversationId
  const chef = fils.find((f) => f.conversationId === chefId)
  const lots = lotsDesChefs(fils).get(chefId)
  if (!chef || !lots?.length) return null
  const total = Math.max(lots.length, ...lots.map((l) => l.lot?.total ?? 0))
  return { chef, lots, total }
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
