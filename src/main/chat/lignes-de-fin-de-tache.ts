// Les deux petites lignes qui ferment « ✅ Fait » : ce que grow a ajouté, ce que la tâche a coûté.
// Écrites par l'app et non demandées au modèle : elles sont mesurées, toujours au même endroit, et
// ne coûtent aucun appel.
import { markdownCodeLineProtection } from '../../shared/orchestration-outcome'
import { defautDeCloture, rangsDeLaCloture } from '../../shared/rubriques-de-cloture'
import { AUCUN_AJOUT } from './grow-avant-travail'
import { CONTEXTE_LONG, TOUR_LONG_MIN, dollars } from './rendement-fin-de-tache'

/** Une « petite ligne » : au-delà, l'ajout de grow se coupe au mot. */
const LONGUEUR_MAX = 160

export interface MesureDuTour {
  usd: number
  minutes: number
  contexte: number
  /** Un travail lancé à part a son propre coût, absent de `usd`. */
  executionLancee: boolean
}

export function ligneDeRendement(mesure: MesureDuTour): string {
  const { usd, minutes, contexte, executionLancee } = mesure
  const alertes = [
    ...(minutes > TOUR_LONG_MIN ? [`plus de ${TOUR_LONG_MIN} min`] : []),
    ...(contexte >= CONTEXTE_LONG ? ['fil très long, chaque tour le relit'] : [])
  ]
  return `Rendement — ${[
    // Zéro veut dire « non mesuré » par ce modèle IA, jamais « gratuit ».
    usd > 0
      ? `${dollars(usd)}${executionLancee ? ' hors exécution lancée' : ''}`
      : 'coût non mesuré',
    minutes < 1 ? 'moins d’une minute' : `${Math.round(minutes)} min`,
    ...(alertes.length ? [`à surveiller : ${alertes.join(', ')}`] : [])
  ].join(' · ')}`
}

/** `retenu` : ce que le balayage a gardé pour cette demande ; absent, grow n'a pas joué. */
export function ligneDeGrow(retenu: string | undefined): string | undefined {
  if (!retenu) return undefined
  if (AUCUN_AJOUT.test(retenu)) return 'Grow — aucun ajout'
  const ajout = retenu.replace(/\s+/gu, ' ').trim()
  if (ajout.length <= LONGUEUR_MAX) return `Grow — ajout : ${ajout}`
  return `Grow — ajout : ${ajout.slice(0, LONGUEUR_MAX).replace(/\s+\S*$/u, '')}…`
}

const PUCE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?/u
/** La ligne que la skill grow fait écrire au modèle, et elle seule : une phrase sur grow reste en place. */
const GROW_DU_MODELE = /^[`*_]*Grow[`*_]*\s*(?:[—–-]|:)[\s*_]*(?:ajout\s*:|aucun)/iu
const RENDEMENT_DE_L_APP = /^Rendement — (?:\d+,\d\d \$|coût non mesuré)/u

/**
 * Place les lignes à la fin de « ✅ Fait ». La ligne grow du modèle, où qu'il l'ait mise, y est
 * déplacée : écrite après le travail, elle en sait plus que le bilan. Sans vraie clôture (question,
 * format libre), le texte est rendu tel quel.
 */
export function placerLesLignesDeFin(
  texte: string,
  lignes: { grow?: string; rendement?: string }
): string {
  if ((!lignes.grow && !lignes.rendement) || defautDeCloture(texte)) return texte
  const toutes = texte.split('\n')
  const codees = markdownCodeLineProtection([texte])[0]
  let growDuModele: string | undefined
  const gardees = toutes.filter((ligne, rang) => {
    if (codees.has(rang + 1)) return true
    const nue = ligne.replace(PUCE, '').trim()
    if (GROW_DU_MODELE.test(nue)) {
      growDuModele = nue
      return false
    }
    return !RENDEMENT_DE_L_APP.test(nue)
  })
  const rangs = rangsDeLaCloture(gardees, markdownCodeLineProtection([gardees.join('\n')])[0])
  if (!rangs) return texte
  const [fait, maintenant] = rangs
  let fin = maintenant
  while (fin > fait + 1 && !gardees[fin - 1].trim()) fin--
  const numeros = gardees
    .slice(fait + 1, fin)
    .flatMap((ligne) => /^(\d+)[.)]\s/u.exec(ligne)?.[1] ?? [])
    .map(Number)
  const suivant = numeros.length ? Math.max(...numeros) + 1 : undefined
  const ajouts = [growDuModele ?? lignes.grow, lignes.rendement]
    .filter((ligne): ligne is string => Boolean(ligne))
    .map((ligne, rang) => `${suivant ? `${suivant + rang}.` : '-'} ${ligne}`)
  return [...gardees.slice(0, fin), ...ajouts, '', ...gardees.slice(maintenant)].join('\n')
}
