import { useCallback, useRef } from 'react'
import type { SelectionAPlanifier } from '../../../shared/plan-de-lots'
import { langueCourante } from '../langue'
import { traduireChatDecisions } from '../textes-ecrans/chat-decisions'
import type { ChoisirPistes, IssuePlanDeSelection } from './CandidatsPickPanel'
import { candidatDemande, signatureTour } from './chat-auto-mode'
import { avancementDuFil, type DernierRenduDuChat } from './chat-view-boucle-auto'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import { texteDErreur, type EnvoiPrepare, type Envoyer } from './chat-view-envoi-etapes'
import { optionsDeSuiteAuto } from './chat-view-mode-auto'
import type { SendOptions } from './chat-view-types'
import { useRappelStable } from './dernier-rendu'
import {
  panneauDuDernierTour,
  planDeLaSaisie,
  redigerPromptsDuPlan,
  selectionAPlanifier,
  selectionAutoDepuisScout,
  type LotDeLancement
} from './veille-candidats-message'

/** CHOISIR UNE SUITE OU DES CANDIDATS : du clic (ou de « 1 et 12 » tapé) jusqu'au départ du travail. */

type ChoixCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeId'
  | 'activeRef'
  | 'autoActif'
  | 'autoEtatsRef'
  | 'busy'
  | 'depotPresent'
  | 'enqueueMessage'
  | 'gardeChaine'
  | 'journaliserSaisie'
  | 'liveMessagesRef'
  | 'nextQueueEntryIdRef'
  | 'setAppNotice'
  | 'setDirectiveReceipt'
  | 'setDraftInput'
> & {
  dernierRendu: React.RefObject<DernierRenduDuChat>
  filsAvecLotsRef: React.RefObject<Set<string>>
  /** Le choix cliqué pendant un tour l'oriente, comme un message tapé. */
  orienter: (prompt: string, options?: SendOptions) => void
  send: Envoyer
}

type ChoixDuFil = {
  pickSuggestion: ChoisirPistes
  planSelection: (selection: SelectionAPlanifier) => Promise<IssuePlanDeSelection>
  doitAutoLancerCandidats: (cle: string, dernier: boolean, fini: boolean) => boolean
}

/** Un lot en file se VOIT : son reçu « Lot suivant » part avec lui quand la file le relâche
 * (`retirerRecusEnAttente`). Ids distincts du reçu et de l'entrée de file, comme `submitBtw`. */
function mettreUnLotEnFile(ctx: ChoixCtx, id: string, text: string, options?: SendOptions): void {
  const recu = { id: ctx.nextQueueEntryIdRef.current++, text }
  ctx.setDirectiveReceipt(id, recu, 'attente', undefined, { attenteMotif: 'lot' })
  ctx.enqueueMessage(id, text, undefined, undefined, {
    lot: true,
    ...(options?.suiteDuModeAuto && { suiteDuModeAuto: true })
  })
  ctx.filsAvecLotsRef.current.add(id)
}

/**
 * Un choix cliqué se comporte comme un message TAPÉ, tour en cours ou non.
 *
 * DÉFAUT VÉCU le 22/08 : `ask` ne SUSPEND pas le tour — le pilote enchaîne son
 * itération suivante sans attendre la réponse. Le bloc reste donc affiché pendant que la
 * conversation est occupée, et le clic partait dans `send()`, qui sort EN SILENCE sur `busy` :
 * ni file, ni reçu, ni message. « Je clique dans le bloc ask, il se passe rien » — littéralement.
 * Le composer traite déjà ce cas (`submitBtw`, parité claude.exe) ; c'est le même geste, donc le
 * même chemin, y compris son repli en file si l'injection est refusée.
 *
 * LES LOTS D'UNE SÉLECTION SCOUT (`suite`) : le panneau découpe la sélection en lots courts, qui
 * passent par la FILE du fil — un lot par tour, chacun sa paire question/réponse, jamais deux runs
 * en même temps sur le dépôt. Pendant un tour, TOUS attendent sa fin : un lot injecté dans le run
 * en cours deviendrait une consigne de ce run, pas son propre travail. Stop rend la file au
 * composer, comme pour tout message en attente.
 */
function choisir(ctx: ChoixCtx, ...[prompt, suite, origine]: Parameters<ChoisirPistes>): void {
  const id = ctx.activeRef.current
  const lots = id && suite ? suite : []
  const options = origine ? optionsDeSuiteAuto() : undefined
  if (ctx.busy && lots.length === 0) return ctx.orienter(prompt, options)
  if (!ctx.busy) void ctx.send(prompt, options)
  if (!id) return
  for (const texte of ctx.busy ? [prompt, ...lots] : lots)
    mettreUnLotEnFile(ctx, id, texte, options)
}

/**
 * UNE SÉLECTION EN PLUSIEURS LOTS PART EN SUPER CONVERSATION (2026-10-30). Depuis le
 * 22/10, 4 sélections ont prévu 12 lots dans la file du fil (`choisir`) : 4 sont partis, jamais un
 * lot 2. Cette file vit dans la vue : Stop, un redémarrage ou un remontage l'effacent sans trace.
 * Le plan, lui, est sur disque (`plans-de-lots-app.ts`), lance ensemble tous les lots prêts et se reprend.
 * `repli` : la file du fil reste la voie d'un fil qui ne peut pas mener de plan (le fil d'un lot).
 */
async function lancerLePlan(
  ctx: ChoixCtx,
  selection: SelectionAPlanifier
): Promise<IssuePlanDeSelection> {
  const id = ctx.activeRef.current
  if (!id || typeof window.api?.plansDeLots !== 'function')
    return { ok: false, erreur: '', repli: true }
  // Comme un envoi à la main : ce tour est traité, le mode auto n'enchaîne pas par-dessus le plan.
  const signature = signatureTour(ctx.liveMessagesRef.current.get(id) ?? [])
  if (signature !== null) avancementDuFil(ctx, id).tour = signature
  try {
    const reponse = await window.api.plansDeLots(
      'lancer-selection',
      id,
      undefined,
      undefined,
      selection
    )
    // En cas de repli, chaque envoi journalise déjà son lot avec la même origine.
    if (reponse.ok && selection.origine)
      ctx.journaliserSaisie(id, selection.titre, 'message', selection.origine)
    return reponse.ok ? { ok: true } : reponse
  } catch (erreur) {
    return { ok: false, erreur: texteDErreur(erreur) }
  }
}

/** Le plan que dit la saisie (« 1 et 12 »), lu sous le panneau du fil ; `null` : un message ordinaire. */
export function planTapeSousLePanneau(
  { liveMessagesRef }: Pick<ToursEtEnvoiCtx, 'liveMessagesRef'>,
  envoi: Pick<EnvoiPrepare, 'sourceConversationId' | 'outgoingAttachments'>,
  value: string
): { conversationId: string; plan: readonly LotDeLancement[] } | null {
  const conversationId = envoi.sourceConversationId
  if (!conversationId || envoi.outgoingAttachments.length > 0) return null
  const plan = planDeLaSaisie(value, liveMessagesRef.current.get(conversationId) ?? [])
  return plan && { conversationId, plan }
}

/**
 * « 1 et 12 » TAPÉ SOUS LE PANNEAU VAUT LE CLIC. Un lot part en message, comme le
 * bouton ; plusieurs lots partent en plan. Plan refusé : le texte reste dans la saisie, le refus se
 * lit dans le bandeau, rien ne part en silence.
 */
export async function lancerPlanTape(
  ctx: Pick<ToursEtEnvoiCtx, 'setAppNotice' | 'setDraftInput'> & { send: Envoyer } & Pick<
      ChoixDuFil,
      'pickSuggestion' | 'planSelection'
    >,
  plan: readonly LotDeLancement[],
  cleSaisie: string
): Promise<void> {
  const [premier, ...suite] = redigerPromptsDuPlan(plan)
  if (premier === undefined) return
  if (suite.length === 0) {
    await ctx.send(premier)
    return
  }
  const issue = await ctx.planSelection(selectionAPlanifier(plan))
  const dire = (cle: 'candidats.planLance' | 'candidats.planRefuse', valeurs: object): void =>
    ctx.setAppNotice({ text: traduireChatDecisions(cle, langueCourante(), { ...valeurs }) })
  if (issue.ok) {
    ctx.setDraftInput(cleSaisie, '')
    return dire('candidats.planLance', { n: plan.length })
  }
  if (!issue.repli) return dire('candidats.planRefuse', { erreur: issue.erreur })
  ctx.setDraftInput(cleSaisie, '')
  ctx.pickSuggestion(premier, suite)
}

/** La SEULE ligne que la personne a demandé de traiter et publier, lue sur le tour affiché. */
function candidatMandate(
  ctx: Pick<ChoixCtx, 'autoEtatsRef' | 'depotPresent' | 'dernierRendu' | 'gardeChaine'>,
  activeId: string
): boolean {
  const { messages: fil, brouillonPresent } = ctx.dernierRendu.current
  const panneau = panneauDuDernierTour(fil)
  if (!panneau) return false
  const selection = selectionAutoDepuisScout(panneau.candidats, panneau.texteScout)
  if (selection?.size !== 1) return false
  const titre = panneau.candidats[[...selection][0]]?.titre
  if (!titre) return false
  const etat = ctx.autoEtatsRef.current.get(activeId)
  return candidatDemande(
    {
      actif: true,
      occupe: false,
      fil,
      depotPresent: ctx.depotPresent,
      dernierTourTraite: etat?.tour ?? null,
      dernierPromptEnvoye: etat?.prompt ?? null,
      brouillonPresent,
      ...ctx.gardeChaine(activeId)
    },
    titre
  )
}

/**
 * LE CLIC AUTOMATIQUE SUR LES CANDIDATS — mode auto seulement, et UNE SEULE FOIS par message.
 *
 * La sélection précochée guide la lecture. Seul un mandat humain sur la ligne exacte peut
 * déclencher le bouton. Une réouverture ne doit jamais relancer le travail déjà engagé.
 */
function useClicAutoDesCandidats(ctx: ChoixCtx): ChoixDuFil['doitAutoLancerCandidats'] {
  const { activeId, autoActif, autoEtatsRef, depotPresent, dernierRendu, gardeChaine } = ctx
  const autoCandidatsRef = useRef<Map<string, 'en-cours' | 'lance'>>(new Map())
  return useCallback(
    (cle: string, dernier: boolean, fini: boolean): boolean => {
      const etat = autoCandidatsRef.current.get(cle)
      if (etat === 'lance') return false
      if (!fini) {
        // Le message S'ECRIT sous nos yeux : on le marque seulement, on ne repond pas encore. Sans
        // cette marque, la premiere reponse (« non », le message n'est pas fini) etait memorisee
        // definitivement et le clic auto ne partait JAMAIS sur un vrai tour en direct.
        if (dernier && autoActif) autoCandidatsRef.current.set(cle, 'en-cours')
        return false
      }
      // VU S'ECRIRE ICI, sinon rien. C'est ce qui distingue un tour qui vient de se terminer d'une
      // conversation ROUVERTE dont le dernier message etait deja termine — relancer celui-la
      // repayait un workflow deja paye.
      if (!autoActif || !dernier || !activeId || etat !== 'en-cours') return false
      const entrees = { autoEtatsRef, depotPresent, dernierRendu, gardeChaine }
      if (!candidatMandate(entrees, activeId)) return false
      autoCandidatsRef.current.set(cle, 'lance')
      return true
    },
    [autoActif, activeId, autoEtatsRef, depotPresent, dernierRendu, gardeChaine]
  )
}

export function useChoixDesCandidats(ctx: ChoixCtx): ChoixDuFil {
  return {
    pickSuggestion: useRappelStable((...args: Parameters<ChoisirPistes>) => choisir(ctx, ...args)),
    planSelection: useRappelStable((selection: SelectionAPlanifier) =>
      lancerLePlan(ctx, selection)
    ),
    doitAutoLancerCandidats: useClicAutoDesCandidats(ctx)
  }
}
