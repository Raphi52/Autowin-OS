import { useSyncExternalStore } from 'react'
import { ecrireThemeMode, lireThemeMode, THEME_MODE_STORAGE_KEY, type ThemeId } from '../theme-mode'
import { garderApparenceSurLePoste, lireApparenceDuPoste } from './apparence-poste'
import { FONDS } from './fonds'

/**
 * L'APPARENCE CHOISIE : le fond, les panneaux, les icônes et la taille des textes, chacun à part.
 *
 * Le fond et les panneaux forment ensemble un thème : `tableaux-clair` ou `tableaux-sombre`, selon les
 * panneaux voulus. Deux identifiants, et non un seul, parce que toute l'app lit la base d'un thème dans
 * le registre (`theme-mode.ts`) pour choisir ses corrections de lisibilité. Les icônes et la taille des
 * textes, elles, valent sous tous les thèmes.
 *
 * Ce qui est écrit sur la racine du document, et que les feuilles lisent :
 *  - `data-tableau` : le fond (theme-tableaux.palettes.css) ;
 *  - `data-panneaux` : `verre` (theme-tableaux.css), `noir` (theme-tableaux.palettes.css) ou `plein` ;
 *  - `data-icones` : le jeu d'icônes, absent pour celles d'Autowin (apparence.css) ;
 *  - `--taille-texte` : le facteur que `scripts/taille-des-textes.mjs` met sur chaque taille de police.
 */
export const PANNEAUX = ['fond', 'clair', 'sombre', 'verre'] as const
/** `fond` : des panneaux de nuit à la teinte de la peinture ; `sombre` : du noir ; `verre` : clair le jour, sombre la nuit. */
export type Panneaux = (typeof PANNEAUX)[number]

export const JEUX_ICONES = ['autowin', 'vives', 'vitrail', 'trait', 'deux-tons', 'affiche'] as const
export type JeuIcones = (typeof JEUX_ICONES)[number]

/** La taille des textes, en pour cent de la taille normale. */
export const TAILLE = { min: 60, max: 120, pas: 5, normale: 100 } as const

export interface Apparence {
  readonly fond: string
  readonly panneaux: Panneaux
  readonly icones: JeuIcones
  readonly taille: number
}

export interface EtatApparence extends Apparence {
  readonly theme: ThemeId
}

export const APPARENCE_STORAGE_KEY = 'autowin-apparence.v1'

export const APPARENCE_PAR_DEFAUT: Apparence = {
  fond: 'bouquet',
  panneaux: 'fond',
  icones: 'autowin',
  taille: TAILLE.normale
}

const parmi = <T extends string>(liste: readonly T[], valeur: unknown, defaut: T): T =>
  liste.includes(valeur as T) ? (valeur as T) : defaut

const bornerTaille = (valeur: unknown): number =>
  typeof valeur === 'number' && Number.isFinite(valeur)
    ? Math.min(TAILLE.max, Math.max(TAILLE.min, Math.round(valeur / TAILLE.pas) * TAILLE.pas))
    : TAILLE.normale

/** Relit le choix mémorisé. Chaque valeur absente ou abîmée retombe, seule, sur son défaut. */
export function lireApparence(): Apparence {
  let brut: Record<string, unknown> = {}
  try {
    const lu: unknown = JSON.parse(globalThis.localStorage?.getItem(APPARENCE_STORAGE_KEY) ?? '{}')
    if (lu && typeof lu === 'object') brut = lu as Record<string, unknown>
  } catch {
    // Stockage absent ou texte abîmé : les défauts suffisent.
  }
  return {
    fond: FONDS.some((f) => f.code === brut.fond)
      ? (brut.fond as string)
      : APPARENCE_PAR_DEFAUT.fond,
    panneaux: parmi(PANNEAUX, brut.panneaux, APPARENCE_PAR_DEFAUT.panneaux),
    icones: parmi(JEUX_ICONES, brut.icones, APPARENCE_PAR_DEFAUT.icones),
    taille: bornerTaille(brut.taille)
  }
}

export const estThemeTableau = (theme: ThemeId): boolean => theme.startsWith('tableaux-')

/** Le thème que forment un fond et des panneaux. */
export function themeDuFond({ fond, panneaux }: Pick<Apparence, 'fond' | 'panneaux'>): ThemeId {
  if (panneaux === 'clair') return 'tableaux-clair'
  if (panneaux !== 'verre') return 'tableaux-sombre'
  return FONDS.find((f) => f.code === fond)?.nuit ? 'tableaux-sombre' : 'tableaux-clair'
}

/** La peinture à afficher derrière les vues autres que l'Accueil, ou `null` quand il n'y en a pas. */
export function peintureAffichee({ theme, fond }: EtatApparence): string | null {
  return estThemeTableau(theme) && fond !== 'quartier' ? fond : null
}

/** Écrit le choix sur la racine du document. À poser AVANT le thème, qui relit ses couleurs calculées. */
export function poserApparence(apparence: Apparence): void {
  const racine = globalThis.document?.documentElement
  if (!racine) return
  racine.dataset.tableau = apparence.fond
  racine.dataset.panneaux =
    apparence.panneaux === 'verre' ? 'verre' : apparence.panneaux === 'sombre' ? 'noir' : 'plein'
  if (apparence.icones === 'autowin') delete racine.dataset.icones
  else racine.dataset.icones = apparence.icones
  if (apparence.taille === TAILLE.normale) racine.style.removeProperty('--taille-texte')
  else racine.style.setProperty('--taille-texte', String(apparence.taille / 100))
}

let etat: EtatApparence | null = null
let empreinte: string | null = null
const abonnes = new Set<() => void>()

/** Ce que le poste a retenu, tel quel : tant qu'il ne change pas, l'état en mémoire est le bon. */
function empreinteDuStockage(): string {
  try {
    const lire = (cle: string): string => globalThis.localStorage?.getItem(cle) ?? ''
    return `${lire(THEME_MODE_STORAGE_KEY)}\n${lire(APPARENCE_STORAGE_KEY)}`
  } catch {
    return ''
  }
}

/** L'état courant. Relu si le stockage a changé dessous (autre fenêtre, `ecrireThemeMode` direct). */
export function etatApparence(): EtatApparence {
  const actuelle = empreinteDuStockage()
  if (!etat || actuelle !== empreinte) {
    etat = { ...lireApparence(), theme: lireThemeMode() }
    empreinte = actuelle
  }
  return etat
}

function retenir(suivant: EtatApparence): void {
  const { theme, ...apparence } = suivant
  etat = suivant
  try {
    globalThis.localStorage?.setItem(APPARENCE_STORAGE_KEY, JSON.stringify(apparence))
  } catch {
    // Écriture impossible : le choix vaut quand même pour la session en cours.
  }
  poserApparence(apparence)
  ecrireThemeMode(theme)
  empreinte = empreinteDuStockage()
  garderApparenceSurLePoste(suivant)
  for (const prevenir of abonnes) prevenir()
}

/**
 * Au démarrage, avant le premier rendu : remet dans le stockage local ce que garde le fichier du poste.
 * Sans fichier, un choix déjà fait à cette adresse y est repris ; les valeurs par défaut, jamais.
 */
export async function restaurerApparence(): Promise<void> {
  const gardee = await lireApparenceDuPoste()
  if (gardee === undefined) return
  try {
    if (gardee) {
      const { theme, ...apparence } = gardee
      localStorage.setItem(THEME_MODE_STORAGE_KEY, theme)
      localStorage.setItem(APPARENCE_STORAGE_KEY, JSON.stringify(apparence))
    } else if (
      localStorage.getItem(THEME_MODE_STORAGE_KEY) ??
      localStorage.getItem(APPARENCE_STORAGE_KEY)
    )
      garderApparenceSurLePoste(etatApparence())
  } catch {
    // Stockage indisponible : l'interface s'ouvre avec les valeurs par défaut.
  }
}

/** Change un ou plusieurs réglages. Toucher au fond ou aux panneaux met le thème qu'ils forment. */
export function choisirApparence(choix: Partial<Apparence>): void {
  const suivant = { ...etatApparence(), ...choix }
  suivant.taille = bornerTaille(suivant.taille)
  if ('fond' in choix || 'panneaux' in choix) suivant.theme = themeDuFond(suivant)
  retenir(suivant)
}

/**
 * Change de thème depuis la liste. « Tableaux — clair » sur un fond de nuit veut dire des
 * panneaux clairs : sans cet accord, le prochain changement de fond reviendrait au sombre.
 */
export function choisirTheme(theme: ThemeId): void {
  const suivant = { ...etatApparence(), theme }
  if (estThemeTableau(theme) && themeDuFond(suivant) !== theme)
    suivant.panneaux = theme === 'tableaux-clair' ? 'clair' : 'sombre'
  retenir(suivant)
}

export function useApparence(): EtatApparence {
  return useSyncExternalStore(
    (prevenir) => {
      abonnes.add(prevenir)
      return () => abonnes.delete(prevenir)
    },
    etatApparence,
    etatApparence
  )
}

let panneauOuvert = false
const abonnesDuPanneau = new Set<() => void>()

/** Ouvre ou ferme la popup des réglages, d'où que vienne la demande (menu, Settings · Interface). */
export function montrerPanneauApparence(ouvert: boolean): void {
  if (ouvert === panneauOuvert) return
  panneauOuvert = ouvert
  for (const prevenir of abonnesDuPanneau) prevenir()
}

export function usePanneauApparence(): boolean {
  return useSyncExternalStore(
    (prevenir) => {
      abonnesDuPanneau.add(prevenir)
      return () => abonnesDuPanneau.delete(prevenir)
    },
    () => panneauOuvert
  )
}
