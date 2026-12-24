import { listeDeLots, normaliserChemin, type LotDuPlan } from './plan-de-lots-contrats'

/**
 * UN LOT N'EN ATTEND UN AUTRE QUE POUR SON RÉSULTAT.
 *
 * Quand chaque lot écrit dans sa copie, un fichier commun ne se perd plus : git réunit les deux travaux,
 * et deux lots qui ont changé les mêmes lignes passent par la réparation automatique de l'envoi. Les
 * chefs rangeaient pourtant ces lots en file, « ils touchent les mêmes fichiers ». Relevé du 2026-12-24
 * sur 50 plans : 265 attentes sur 630 reliaient des lots aux fichiers communs, un plan de 31 lots
 * comptait 27 étapes, et 1,2 lot tournait à la fois pour 20 permis.
 *
 * Un refus au dépôt, et pas un avertissement : le plan part aussitôt déposé, il serait lu trop tard.
 */

/** En dessous, un motif ne dit pas quel résultat est attendu (« ordre », « même fichier »). */
export const MOTIF_APRES_MIN = 20
export const MOTIF_APRES_MAX = 300

type LotSitue = Pick<LotDuPlan, 'rang' | 'fichiers' | 'apres' | 'motifApres' | 'branche'>

/** Les fichiers ou dossiers que les deux lots annoncent, écrits comme `a` les a annoncés. */
export function fichiersCommuns(
  a: Pick<LotDuPlan, 'fichiers'>,
  b: Pick<LotDuPlan, 'fichiers'>
): string[] {
  const deB = new Set(b.fichiers.map(normaliserChemin))
  return a.fichiers.filter((f) => deB.has(normaliserChemin(f)))
}

/**
 * Le refus qui nomme toutes les attentes sans motif entre lots aux fichiers communs, ou `undefined`.
 * `dejaLa` : les lots de rang inférieur ou égal sont déjà dans le plan, leur ordre n'est plus en question.
 */
export function refusDAttenteSansMotif(lots: readonly LotSitue[], dejaLa = 0): string | undefined {
  const parRang = new Map(lots.map((l) => [l.rang, l]))
  const communs = new Set<string>()
  const attentes: string[] = []
  for (const lot of lots) {
    // Un lot à branche nomme déjà ce dont il part : sa `base`.
    if (lot.rang <= dejaLa || lot.motifApres || lot.branche) continue
    const rangs = (lot.apres ?? []).filter((r) => {
      const attendu = parRang.get(r)
      const partages = attendu ? fichiersCommuns(lot, attendu) : []
      partages.forEach((f) => communs.add(f))
      return partages.length > 0
    })
    if (rangs.length) attentes.push(`lot ${lot.rang} après ${rangs.join(', ')}`)
  }
  if (!attentes.length) return undefined
  const cites = [...communs]
  const fichiers = cites.slice(0, 4).join(', ') + (cites.length > 4 ? '…' : '')
  return (
    `attente sans motif entre lots aux fichiers communs (${fichiers}) : ${attentes.join(' ; ')}. ` +
    'Chaque lot travaille dans sa copie et git réunit les changements : un fichier commun n’est pas une raison d’attendre. ' +
    'Retire « apres » pour qu’ils partent ensemble, ou écris dans le lot « motifApres » : ' +
    `ce qu’il prend au RÉSULTAT du lot attendu (${MOTIF_APRES_MIN} à ${MOTIF_APRES_MAX} caractères). Rien n’est parti.`
  )
}

/** Ce que le fil d'un lot doit savoir de ceux qui modifient les mêmes fichiers en même temps que lui. */
export function consigneDesVoisins(lot: LotDuPlan, lots: readonly LotDuPlan[]): string | undefined {
  const voisins = lots.filter(
    (l) => l.rang !== lot.rang && (l.etat === 'a-faire' || l.etat === 'en-cours')
  )
  const parFichiers = new Map<string, number[]>()
  for (const voisin of voisins) {
    const communs = fichiersCommuns(lot, voisin).join(', ')
    if (communs) parFichiers.set(communs, [...(parFichiers.get(communs) ?? []), voisin.rang])
  }
  if (!parFichiers.size) return undefined
  const qui = [...parFichiers].map(([fichiers, rangs]) => {
    const liste = listeDeLots(rangs)
    return `${liste.charAt(0).toUpperCase()}${liste.slice(1)} ${rangs.length > 1 ? 'modifient' : 'modifie'} aussi ${fichiers}.`
  })
  return (
    `${qui.join(' ')} Chacun écrit dans sa copie et git réunit ensuite : ne change que les lignes de ta part, ` +
    'ne reformate pas ces fichiers et ne déplace pas ce qui n’est pas à toi. Du code neuf va de préférence dans un fichier neuf.'
  )
}
