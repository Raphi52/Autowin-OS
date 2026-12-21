/**
 * LE COLLÈGUE CHOISI DANS LA LISTE DES FILS DU CHAT : le menu au-dessus de la recherche
 * (`chat-view-panneau-liste.tsx`, `ChoixDuCollegue.tsx`) choisit de qui la liste montre les fils, « Moi » ou un collègue qui
 * partage les siens dans le dossier du Board. Un de ses fils cliqué, ou « Nouveau fil chez <nom> »,
 * devient la SÉLECTION COLLÈGUE, que la colonne principale du chat lit pour l'afficher.
 *
 * Un état de module, lu par `useSyncExternalStore` : la liste et la colonne principale sont deux
 * branches de ChatView, et cet état n'a pas à relancer tout le chat à chaque relecture du partage.
 * ChatView ne se démonte jamais (vue gardée cachée) : l'état vit autant que la fenêtre.
 *
 * Ce qui vient du partage est une DONNÉE d'un autre poste (`../../../shared/fils-partages`) : cet
 * état la transporte, il ne la rend jamais.
 */
import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react'
import type { FilsDesCollegues } from '../../../shared/fils-partages'
import { messageDErreur } from './equipe-demandes'

/** Le partage se relit toutes les 10 s tant que la liste est à l'écran : assez pour suivre un fil. */
export const RELECTURE_DES_COLLEGUES_MS = 10_000

/** Le fil d'un collègue ouvert depuis la liste, ou le fil neuf à écrire chez lui. */
export type SelectionCollegue =
  | { compte: string; conversationId: string; nouveau: false }
  | { compte: string; conversationId: null; nouveau: true }

export interface EtatDuCollegueChoisi {
  /** La dernière lecture réussie du partage ; `null` = pas encore lu, ou preload sans le canal. */
  donnees: FilsDesCollegues | null
  /** L'heure de cette lecture (ms) : les quotas lus se jugent à elle, jamais à l'heure du rendu. */
  luA: number | null
  /** La dernière lecture ratée, effacée par la suivante réussie ; la précédente reste affichée. */
  erreur: string | null
  /** Le compte choisi dans le menu ; `null` = « Moi ». */
  compte: string | null
  /** Le fil (ou le fil neuf) du collègue à montrer dans la colonne principale ; `null` = aucun. */
  selection: SelectionCollegue | null
}

const ETAT_DE_DEPART: EtatDuCollegueChoisi = {
  donnees: null,
  luA: null,
  erreur: null,
  compte: null,
  selection: null
}

let etat = ETAT_DE_DEPART
const abonnes = new Set<() => void>()

function poser(changement: Partial<EtatDuCollegueChoisi>): void {
  etat = { ...etat, ...changement }
  for (const prevenir of abonnes) prevenir()
}

function abonner(prevenir: () => void): () => void {
  abonnes.add(prevenir)
  return () => abonnes.delete(prevenir)
}

const lireEtat = (): EtatDuCollegueChoisi => etat

/** L'état courant ; le composant se redessine à chaque changement. */
export function useCollegueChoisi(): EtatDuCollegueChoisi {
  return useSyncExternalStore(abonner, lireEtat, lireEtat)
}

/** L'état courant hors d'un composant : l'Accueil y lit la dernière lecture du partage. */
export function lireCollegueChoisi(): EtatDuCollegueChoisi {
  return etat
}

/**
 * Choisit de qui la liste montre les fils (`null` = « Moi »). Le fil ouvert d'un AUTRE compte se
 * referme : la colonne principale ne montre jamais un fil absent de la liste.
 */
export function choisirCollegue(compte: string | null): void {
  poser({ compte, selection: etat.selection?.compte === compte ? etat.selection : null })
}

/** Ouvre un fil du collègue, ou son fil neuf ; le collègue devient celui de la liste. */
export function ouvrirChezLeCollegue(selection: SelectionCollegue): void {
  poser({ compte: selection.compte, selection })
}

/** Revient à l'état de départ : le module survit d'un test à l'autre. */
export function reinitialiserCollegueChoisi(): void {
  poser(ETAT_DE_DEPART)
}

/**
 * `true` tant que l'élément est à l'écran. La vue du chat cachée (`display: none` sur son
 * emplacement) en sort la liste, sans que ChatView ait à le dire. Sans IntersectionObserver
 * (rendu de test), l'élément est réputé affiché.
 */
export function useAfficheALEcran(ref: RefObject<Element | null>): boolean {
  const [affiche, setAffiche] = useState(true)
  useEffect(() => {
    const element = ref.current
    if (!element || typeof IntersectionObserver === 'undefined') return
    const observateur = new IntersectionObserver((entrees) => {
      const derniere = entrees.at(-1)
      if (derniere) setAffiche(derniere.isIntersecting)
    })
    observateur.observe(element)
    return () => observateur.disconnect()
  }, [ref])
  return affiche
}

/**
 * Lit le partage une fois et pose ce qui en revient, pour la liste comme pour la colonne principale.
 * Rend la lecture, ou `null` : canal absent (preload d'avant redémarrage), échec, ou `garder()` faux
 * au retour (l'appelant ne veut plus de cette réponse ; rien n'est posé).
 */
export async function lireLesFilsDesCollegues(
  garder: () => boolean = () => true
): Promise<FilsDesCollegues | null> {
  const lire = typeof window === 'undefined' ? undefined : window.api?.filsDesCollegues
  if (typeof lire !== 'function') return null
  try {
    const lu = await lire()
    if (!garder()) return null
    if (!lu || !Array.isArray(lu.collegues)) throw new Error('réponse illisible')
    poser({ donnees: lu, luA: Date.now(), erreur: null })
    return lu
  } catch (e) {
    if (garder()) poser({ erreur: messageDErreur(e) })
    return null
  }
}

/**
 * Le compte, tel que le partage l'écrit, du collègue qui partage le fil `conversationId` ; `null` si
 * ce fil n'est pas dans son index (fil privé, projet non partagé, « Partager mes fils » coupé). Le
 * poste vient de sa présence dans le Quartier : même sous-dossier du Board, comparé sans la casse
 * comme Windows ; c'est le compte du partage que la colonne principale attend, à l'identique.
 */
export function compteQuiPartageLeFil(
  donnees: FilsDesCollegues | null,
  poste: string,
  conversationId: string
): string | null {
  const cle = poste.trim().toLowerCase()
  const collegue = donnees?.collegues.find(
    (c) => c.compte.toLowerCase() === cle && c.fils.some((f) => f.conversationId === conversationId)
  )
  return collegue?.compte ?? null
}

/**
 * Relit le partage tout de suite puis toutes les 10 s, tant que `affiche` ; rien sans le canal
 * `filsDesCollegues` (preload d'avant redémarrage). Une lecture lente n'en empile pas d'autres.
 */
export function useRelectureDesCollegues(affiche: boolean): void {
  useEffect(() => {
    if (!affiche || typeof window.api?.filsDesCollegues !== 'function') return
    let vivant = true
    let enCours = false
    const relire = async (): Promise<void> => {
      if (enCours) return
      enCours = true
      try {
        await lireLesFilsDesCollegues(() => vivant)
      } finally {
        enCours = false
      }
    }
    void relire()
    const minuterie = setInterval(() => void relire(), RELECTURE_DES_COLLEGUES_MS)
    return () => {
      vivant = false
      clearInterval(minuterie)
    }
  }, [affiche])
}
