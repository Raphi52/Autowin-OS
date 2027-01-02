import { listeDeLots, normaliserChemin } from './plan-de-lots-contrats'

/**
 * UN MAUVAIS DÉCOUPAGE SE VOIT AU DÉPÔT, pas dix heures plus tard.
 *
 * La durée d'un plan est celle de sa chaîne la plus longue, et un lot trop gros au milieu de cette chaîne
 * retient tous les suivants. Ces alertes préviennent le chef sans rien refuser : une chaîne ou un gros
 * lot peut être voulu. Les seuils viennent des plans réels : en dessous, les plans finis sans attente
 * notable déclencheraient aussi, et une alerte qui sonne toujours n'est plus lue.
 */
const CHAINE_LONGUE = 5
const LOT_TROP_GROS = 15
const FICHIER_TRES_PARTAGE = 4
const FICHIERS_CITES = 4

export interface LotADecouper {
  rang: number
  fichiers: readonly string[]
  apres?: readonly number[]
  branche?: string
}

/** Les rangs de la plus longue suite de lots qui s'attendent ; un prérequis absent de la liste est déjà fait. */
export function chaineLaPlusLongue(lots: readonly LotADecouper[]): number[] {
  const parRang = new Map(lots.map((l) => [l.rang, l]))
  const connues = new Map<number, number[]>()
  const jusquA = (lot: LotADecouper): number[] => {
    const connue = connues.get(lot.rang)
    if (connue) return connue
    let avant: number[] = []
    for (const r of lot.apres ?? []) {
      const attendu = parRang.get(r)
      const chaine = attendu ? jusquA(attendu) : []
      if (chaine.length > avant.length) avant = chaine
    }
    const chaine = [...avant, lot.rang]
    connues.set(lot.rang, chaine)
    return chaine
  }
  return lots.map(jusquA).reduce((a, b) => (b.length > a.length ? b : a), [])
}

function fichiersTresPartages(lots: readonly LotADecouper[]): [string, number[]][] {
  const parFichier = new Map<string, { ecrit: string; rangs: number[] }>()
  for (const lot of lots) {
    // Un lot à branche ne rejoint pas les autres dans main : il ne croise personne.
    if (lot.branche) continue
    for (const [cle, ecrit] of new Map(lot.fichiers.map((f) => [normaliserChemin(f), f]))) {
      const vu = parFichier.get(cle)
      if (vu) vu.rangs.push(lot.rang)
      else parFichier.set(cle, { ecrit, rangs: [lot.rang] })
    }
  }
  return [...parFichier.values()]
    .filter(({ rangs }) => rangs.length >= FICHIER_TRES_PARTAGE)
    .sort((a, b) => b.rangs.length - a.rangs.length)
    .map(({ ecrit, rangs }) => [ecrit, rangs])
}

/** Ce que le chef doit savoir du découpage avant que les lots n'avancent ; vide quand il est sain. */
export function alertesDeDecoupage(lots: readonly LotADecouper[]): string[] {
  const alertes: string[] = []
  const chaine = chaineLaPlusLongue(lots)
  if (chaine.length >= CHAINE_LONGUE)
    alertes.push(
      `chaîne la plus longue : ${chaine.length} lots à la suite (${chaine.join(' → ')}) ; le plan durera au moins leur somme, même avec des places libres.`
    )
  const gros = lots.filter((l) => l.fichiers.length >= LOT_TROP_GROS)
  if (gros.length)
    alertes.push(
      `lots trop gros : ${gros.map((l) => `lot ${l.rang} (${l.fichiers.length} fichiers)`).join(', ')} ; coupe-les, surtout s’ils en font attendre d’autres.`
    )
  const partages = fichiersTresPartages(lots)
  if (partages.length) {
    const cites = partages
      .slice(0, FICHIERS_CITES)
      .map(([fichier, rangs]) => `${fichier} (${listeDeLots(rangs)})`)
    const reste = partages.length - cites.length
    alertes.push(
      `fichiers très partagés : ${cites.join(' ; ')}${reste ? ` ; et ${reste} autre(s)` : ''} ; les conflits d’entrée y sont probables, sépare-les en modules ou confie-les à un seul lot.`
    )
  }
  return alertes
}
