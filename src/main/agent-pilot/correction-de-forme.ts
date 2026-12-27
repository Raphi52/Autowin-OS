// Défauts de forme d'une réponse finale que l'app sait réparer SEULE : page HTML laissée ouverte,
// chemin relatif d'un fichier qui existe. Chacun rappelait le modèle, 30 s et une réponse réécrite
// pour un caractère ou un préfixe. Ce qui n'est pas certain reste aux relances (`relances-du-tour.ts`).
import { ensureAutowinAppData } from '../app/app-data'
import { nativeSkills } from '../app/native-registry'
import { formatStrictDemande, refermerLaPageHtml } from '../chat/chat-turn-messages'
import { growActivee, retenuParGrow } from '../chat/grow-avant-travail'
import { ligneDeGrow, ligneDeRendement, placerLesLignesDeFin } from '../chat/lignes-de-fin-de-tache'
import { annonceDuPassage } from '../chat/rendement-fin-de-tache'
import {
  adressesSurDisque,
  cheminsRelatifsCites,
  ecrireLesCheminsEnEntier
} from '../fichiers/chemins-complets'
import { depotPrincipalSurDisque } from '../git/depot-git'
import type { ContexteDuTour } from './contexte-du-tour'
import type { IterationDuTour } from './iteration-du-tour'

/** La mise en forme de l'app s'applique : surface de chat, et aucun format imposé par l'utilisateur. */
export function formeLibre(
  tour: Pick<ContexteDuTour, 'exigerExperienceSoignee' | 'latestUserMessage'>
): boolean {
  return tour.exigerExperienceSoignee && !formatStrictDemande(tour.latestUserMessage)
}

/**
 * Le dossier du projet d'abord : la copie de travail d'un fil disparaît après lui, et l'utilisateur
 * ouvre le projet. Un fichier neuf n'existe encore que dans la copie : son adresse y est vraie.
 */
function dossiersDesChemins(dossier: string): string[] {
  if (!dossier) return []
  const principal = depotPrincipalSurDisque(dossier)
  return principal && principal !== dossier ? [principal, dossier] : [dossier]
}

/** Les deux lignes de fin de ce tour ; une skill éteinte (Réglages › Skills) retire la sienne. */
async function lignesDeFin(tour: ContexteDuTour): Promise<{ grow?: string; rendement?: string }> {
  const { usage, debutDuTourMs, orchestrationLanceeCeTour } = tour.etat
  return {
    grow: growActivee() ? ligneDeGrow(retenuParGrow(tour.conversationId)) : undefined,
    rendement:
      nativeSkills().find((s) => s.id === 'rendement')?.enabled !== false
        ? ligneDeRendement(
            {
              usd: usage.costUsd,
              minutes: (Date.now() - debutDuTourMs) / 60_000,
              contexte: usage.derniereEntree ?? 0,
              executionLancee: orchestrationLanceeCeTour
            },
            // Un tour de fond n'est lu par personne sur le moment : l'annonce attend une vraie réponse.
            tour.sendLimits?.tourDeFond
              ? undefined
              : await annonceDuPassage(ensureAutowinAppData(), tour.conversationId).catch(
                  (error) => {
                    console.warn('[rendement] résultat du passage illisible :', error)
                    return undefined
                  }
                )
          )
        : undefined
  }
}

/**
 * Répare la réponse affichée et rend son texte : `texte` = la parole de l'appel, `reponse` = la partie
 * affichée après le dernier geste, seule qu'une réécriture peut encore remplacer. Les lignes de fin ne
 * sont pas dans `reponse` : les contrôles y jugent le modèle, pas ce que l'app écrit.
 */
export async function corrigerLaForme(
  tour: ContexteDuTour,
  iter: IterationDuTour,
  spoken: string
): Promise<{ texte: string; reponse: string }> {
  const affichee = iter.reponseAffichee().trim()
  const debut = affichee && spoken.endsWith(affichee) ? spoken.length - affichee.length : 0
  const reponse = spoken.slice(debut)
  // Appel muet, ou rien d'affiché depuis le dernier geste : il n'y a rien à réécrire sur place.
  if (!spoken || !affichee || !formeLibre(tour)) return { texte: spoken, reponse }
  const fin = await lignesDeFin(tour)
  const chemins = cheminsRelatifsCites(placerLesLignesDeFin(affichee, fin))
  const adresses = chemins.length
    ? await adressesSurDisque(chemins, dossiersDesChemins(tour.workspaceDuTour))
    : new Map<string, string>()
  const corriger = (texte: string): string =>
    ecrireLesCheminsEnEntier(refermerLaPageHtml(texte), adresses)
  const completer = (texte: string): string => corriger(placerLesLignesDeFin(texte, fin))
  iter.corrigerSurPlace(completer)
  const texte = spoken.slice(0, debut) + completer(reponse)
  tour.etat.visibleTextThisTurn = texte
  return { texte, reponse: corriger(reponse) }
}
