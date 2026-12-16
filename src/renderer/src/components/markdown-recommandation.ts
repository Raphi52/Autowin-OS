/**
 * Extraction de la RECOMMANDATION, ISOLEE du composant.
 *
 * Un fichier de composants qui exporte AUSSI une fonction casse le rafraichissement a chaud :
 * `vite-plugin-react` refuse le module (« Could not Fast Refresh ») et invalide son PARENT — tout
 * l'arbre React est remonte et l'etat local perdu (mesure du 2026-09-02 dans le journal du serveur
 * de dev). Le `eslint-disable` qui vivait ici faisait taire l'avertissement sans regler le defaut.
 */

import type { AsstMsg, Msg } from './chat-view-types'
import { demandeDuDernierTour, sansAvisDeLApp } from '../../../shared/echange-du-fil'
import { ANCRE_DU_MODE_AUTO } from '../../../shared/envoi-du-mode-auto'
import { normaliserPisteCible } from '../../../shared/scout-cible-lecture'
import { lireRecommandation, texteDesParties } from '../../../shared/recommandation'
import { lireSuites, type LectureSuites } from '../../../shared/prompt-suivant'

/** Rubrique seule, pour les lecteurs Markdown qui n'ont pas besoin du message du bouton. */
export function extractRecommendation(text: string): string | null {
  return lireRecommandation(text).recommandation
}

/** Texte brut (avec la ligne technique du prompt) de la DERNIÈRE réponse de l'agent. */
export function texteDernierAssistant(fil: readonly Msg[]): string | null {
  const dernier = sansAvisDeLApp(fil).findLast((m): m is AsstMsg => m.role === 'assistant')
  if (!dernier) return null
  return texteDesParties(dernier.parts ?? [])
}

/** Seule la réponse courante peut déclencher une suite. Une saisie ultérieure l'annule. */
export function reponseCourante(
  fil: readonly Msg[]
): (AsstMsg & { messageId?: string }) | undefined {
  const dernier = sansAvisDeLApp(fil).at(-1)
  if (dernier?.role !== 'assistant' || dernier.done === false || dernier.error) return undefined
  if (dernier.status && dernier.status !== 'completed') return undefined
  return dernier
}

/** Les anciens fils ne portent que le texte. Les indicateurs d'origine, quand ils existent,
 * peuvent retirer une délégation, jamais en donner une. */
export function estMessageAutomatique(message: Extract<Msg, { role: 'user' }>): boolean {
  const nu = (message.content ?? '').trim()
  return (
    ('automatique' in message && message.automatique === true) ||
    ('origine' in message && message.origine !== undefined && message.origine !== 'utilisateur') ||
    ('systeme' in message && message.systeme === true) ||
    ANCRE_DU_MODE_AUTO.test(nu) ||
    estUneReleve(nu) ||
    /^(?:<relance_automatique>|\[?(?:reprise automatique|relance automatique|r[eé]ponse (?:automatique|(?:du )?syst[eè]me)|syst[eè]me|system)\s*[\]:—]|\[relance\b)/iu.test(
      nu
    )
  )
}

/** Ne jamais déduire une autorisation du texte de l'ancre recopiée par l'agent. */
export function demandeDirecte(filAvecAvis: readonly Msg[]): string {
  const fil = sansAvisDeLApp(filAvecAvis)
  const message = fil.at(-2)
  if (message?.role !== 'user' || message.orientation || estMessageAutomatique(message)) return ''
  const demande = (message.content ?? '').trim()
  // Les anciens messages sans ancre ont perdu leur origine à la relecture. Une proposition
  // du tour précédent répétée mot pour mot est donc ambiguë, même sous le rôle utilisateur.
  const precedent = fil.at(-3)
  if (precedent?.role === 'assistant') {
    const texte = texteDernierAssistant([precedent])
    if (texte && normaliserPisteCible(texte).includes(normaliserPisteCible(demande))) return ''
  }
  return demande
}

/**
 * Debut COMMUN a toutes les versions de la releve. Les fils et `dernierPromptEnvoye` gardent les
 * releves deja envoyees, dont celles au texte d'avant (« …, et attends mon choix. ») :
 * les reconnaitre au texte complet les ferait oublier, et la releve repartirait en double.
 */
const DEBUT_RELEVE =
  'La chaîne de ce fil est terminée. Ne lance aucun chantier : propose-moi avec `ask` 2 à 10 ' +
  'nouvelles cibles concrètes issues de ce qui vient d’être fait'

/** Ce message est-il une releve du mode auto, quelle que soit la version de son texte ? */
export function estUneReleve(texte: string): boolean {
  return texte.trim().startsWith(DEBUT_RELEVE)
}

/** Le message de recherche ne peut pas déléguer lui-même le choix des travaux. */
export const PROMPT_NOUVELLE_CIBLE = DEBUT_RELEVE + '. Présente les choix et attends ma décision.'

/** Les boutons, Tab et le moteur se fondent sur la même réponse achevée et la même demande. */
export function lireSuitesDuFil(filAvecAvis: readonly Msg[], depotPresent = true): LectureSuites {
  const fil = sansAvisDeLApp(filAvecAvis)
  const reponse = reponseCourante(fil)
  return lireSuites(
    reponse ? texteDernierAssistant([reponse]) : null,
    // Le texte reçu, pas `demandeDirecte` : une suite cliquée ou envoyée par le mode auto y serait
    // « inconnue », et une publication que personne n'a demandée reviendrait en ordre de tri.
    demandeDuDernierTour(fil),
    depotPresent
  )
}
