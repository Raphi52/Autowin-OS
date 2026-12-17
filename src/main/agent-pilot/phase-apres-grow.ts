// UNE PHASE NOMMÉE QUI FAIT DU TRAVAIL (« /build … », « /frame … ») PASSE PAR GROW AVANT DE PARTIR.
//
// Elle partait au lancement sans qu'aucun modèle lise la demande (`route-directe.ts`) : ni procédure
// grow, ni verrou, puisque les deux se posent à l'assemblage du message. Le tour va donc d'abord au
// modèle, pour le balayage SEUL ; le travail part ensuite. Ce module décide qui passe par là, ce que
// le modèle lit, et garantit le départ : si le modèle finit sans lancer, l'app lance elle-même.
import { growActivee, oublierBilanGrow, bilanGrowAttendu } from '../chat/grow-avant-travail'
import { faitDuTravailParNature } from '../chat/grow-au-debut'
import { estUneRepriseAutomatique } from '../chat/relance-taches-de-fond'
import { estUnPromptDOrdre } from '../../shared/message-ecrit-par-l-app'
import { MOTIF_BILAN_GROW } from '../../shared/garde-grow-avant-travail'
import { estUnMessageDuPlan } from '../../shared/plan-de-lots-messages'
import { CONSIGNE_AVANT_ORCHESTRATE } from '../consignes/chat-pilotage-prompt'
import type { ContexteDuTour } from './contexte-du-tour'
import type { OrderedPilotToken } from './jetons-de-commande'
import type { Relance } from './relances-du-tour'

/** La phase nommée qui attend la fin du balayage. */
export interface PhaseEnAttente {
  /** « build », « frame »… */
  phase: string
  /** La tâche telle que la route directe l'aurait lancée (« /build … »). */
  tache: string
  /** Le bilan oublié a déjà été réclamé : la fois suivante, le travail part sans lui. */
  bilanReclame: boolean
}

/**
 * Cette phase nommée attend-elle grow ? Seulement celle qui fait du travail (`/scout` et `/judge` ne
 * font que lire), tapée par un humain : un lot de plan, un ordre entre fils ou une tâche de fond sont
 * écrits par un agent ou par l'app, dont la demande de départ a déjà eu son balayage. Sans l'outil du
 * bilan, ou grow éteinte, la route directe reste.
 */
export function phaseEnAttenteDeGrow(entree: {
  phase: string | undefined
  tache: string
  demande: string | undefined
  conversationId: string | undefined
  bilanPossible: boolean
  tourDeFond: boolean
}): PhaseEnAttente | undefined {
  const { phase, tache, demande, conversationId, bilanPossible, tourDeFond } = entree
  if (!phase || !conversationId || !bilanPossible || tourDeFond) return undefined
  if (!faitDuTravailParNature(phase)) return undefined
  if (
    estUnMessageDuPlan(demande) ||
    estUnPromptDOrdre(demande) ||
    estUneRepriseAutomatique(demande)
  )
    return undefined
  return growActivee() ? { phase, tache, bilanReclame: false } : undefined
}

/** Remplace le corps de la skill nommée dans le message : c'est le travail lancé ensuite qui la joue. */
export function consignePhaseEnAttente(phase: string): string {
  return (
    `PHASE NOMMÉE « /${phase} » — l'utilisateur l'a tapée : ce travail part dans une tâche séparée, que ` +
    "l'app lance elle-même à la fin de ta réponse. D'ici là tu ne fais QUE grow : le balayage, " +
    '`grow_bilan`, puis la création de ce que tu as retenu. Ne commence pas le travail demandé et ne ' +
    'pose pas de question. Tu as créé un workflow pour lui ? Lance toi-même `orchestrate` avec ' +
    "`workflow`. Sinon termine par une phrase, sans bloc de clôture : ce que grow a ajouté, ou qu'il ne " +
    'manquait rien. ' +
    CONSIGNE_AVANT_ORCHESTRATE +
    ' Le résultat du travail te sera rendu ensuite, et tu concluras à ce moment-là.'
  )
}

/**
 * Le modèle a fini sa réponse sans rien lancer. Bilan rendu : le travail part. Bilan oublié : réclamé une
 * fois, puis le travail part quand même, et le fil le dit — la commande tapée ne se perd jamais.
 */
export function suiteDeLaPhaseEnAttente(
  tour: Pick<ContexteDuTour, 'etat' | 'emit' | 'conversationId'>,
  iteration: number
): { relance: Relance } | { lancement: OrderedPilotToken } | undefined {
  const { etat, emit, conversationId } = tour
  const attente = etat.phaseEnAttente
  if (!attente) return undefined
  if (conversationId && bilanGrowAttendu(conversationId)) {
    if (!attente.bilanReclame) {
      attente.bilanReclame = true
      return { relance: { motif: 'bilan-grow', consignes: [`SYSTÈME: ${MOTIF_BILAN_GROW}`] } }
    }
    oublierBilanGrow(conversationId)
    emit({
      kind: 'provider-status',
      iteration,
      text: `/${attente.phase} : lancé sans le balayage grow, que le modèle n'a pas rendu`
    })
  }
  return { lancement: { kind: 'command', name: 'orchestrate', args: { task: attente.tache } } }
}
