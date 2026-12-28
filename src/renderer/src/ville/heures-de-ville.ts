/**
 * LES HEURES DE LA VILLE — où poser chaque demande du jour sur une frise, à l'heure de son dernier signe
 * de vie. La frise ne montre que les heures où il s'est passé quelque chose.
 */
import type { DemandeDeVille } from '../../../shared/ville'

export interface RepereDHeure {
  cle: string
  moment: number
  /** Sa place dans la largeur, de 0 à 1. */
  part: number
  /** Son étage : deux demandes trop proches s'empilent plutôt que de se cacher. */
  etage: number
}
export interface FriseDesHeures {
  graduations: { moment: number; part: number }[]
  reperes: RepereDHeure[]
}

export const ETAGES = 3
/** La place d'un repère, et celle d'une heure écrite, en pixels. */
const PAS_REPERE = 16
const PAS_GRADUATION = 62
const MINUTE = 60_000
const PAS_EN_MINUTES = [10, 15, 30, 60, 120, 180, 240, 360, 720] as const
/** Un travail fini après minuit reste sur la frise de son jour ; plus tard, il se pose au bout. */
const HEURES_MAX = 30

/** Quand cette demande a bougé pour la dernière fois : maintenant si elle travaille, son début faute de mieux. */
export function dernierSigneDe(d: DemandeDeVille, maintenant: number): number | undefined {
  return d.statut === 'en-cours' ? maintenant : (d.dernierSigne ?? d.debut)
}

export function friseDesHeures(
  signes: readonly { cle: string; moment: number }[],
  /** Un instant du jour montré. */
  jour: number,
  largeur: number
): FriseDesHeures {
  if (!signes.length || largeur <= 0) return { graduations: [], reperes: [] }
  const j = new Date(jour)
  const aMinuit = (minutes: number): number =>
    new Date(j.getFullYear(), j.getMonth(), j.getDate(), 0, minutes).getTime()
  const [minuit, bout] = [aMinuit(0), aMinuit(HEURES_MAX * 60)]
  const borner = (m: number): number => Math.max(minuit, Math.min(bout, m))
  const tries = [...signes].sort((a, b) => a.moment - b.moment)
  const heure = 60 * MINUTE
  const debut = minuit + Math.floor((borner(tries[0].moment) - minuit) / heure) * heure
  const dernier = borner(tries[tries.length - 1].moment)
  const fin = Math.max(debut + heure, minuit + Math.ceil((dernier - minuit) / heure) * heure)
  const part = (m: number): number => (m - debut) / (fin - debut)

  const pas =
    PAS_EN_MINUTES.find((p) => (p * MINUTE * largeur) / (fin - debut) >= PAS_GRADUATION) ?? 720
  const graduations: FriseDesHeures['graduations'] = []
  for (let m = 0; aMinuit(m) <= fin; m += pas) {
    const moment = aMinuit(m)
    if (moment >= debut) graduations.push({ moment, part: part(moment) })
  }

  const occupes = new Array<number>(ETAGES).fill(-Infinity)
  const reperes = tries.map(({ cle, moment }): RepereDHeure => {
    const ici = part(borner(moment))
    const x = ici * largeur
    const libre = occupes.findIndex((dernierX) => x - dernierX >= PAS_REPERE)
    // Plus de place : l'étage dont le dernier repère est le plus loin, pour en cacher le moins.
    const etage = libre >= 0 ? libre : occupes.indexOf(Math.min(...occupes))
    occupes[etage] = x
    return { cle, moment, part: ici, etage }
  })
  return { graduations, reperes }
}
