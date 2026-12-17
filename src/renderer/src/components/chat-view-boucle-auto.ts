import { useEffect, useEffectEvent } from 'react'
import { noterArretChaine } from './arrets-chaine-persistes'
import {
  attenteFichierAReprendre,
  deciderRelanceAuto,
  dernierTourEstUnScout,
  premierPassageLaisseSortirLeTour,
  quotaHebdoClaude,
  signatureTour,
  type DecisionAuto
} from './chat-auto-mode'
import type { ToursEtEnvoiCtx } from './chat-view-envoi'
import type { Envoyer } from './chat-view-envoi-etapes'
import {
  avisAttenteAuto,
  optionsDeSuiteAuto,
  programmerAttenteAuto,
  type AttenteAuto
} from './chat-view-mode-auto'
import type { Msg } from './chat-view-types'

/**
 * LA BOUCLE DU MODE AUTO — elle applique les décisions de `chat-auto-mode.ts`, jamais d'autres.
 * Fil affiché, fil en arrière-plan, attente qui sonne et reprise au démarrage passent tous par ici :
 * le même tour doit donner le même envoi, qu'on le regarde ou non.
 */

/** Ce qu'un minuteur relit AU MOMENT où il sonne : jamais une valeur capturée à la programmation. */
export type DernierRenduDuChat = Pick<
  ToursEtEnvoiCtx,
  'activeId' | 'autoArmePour' | 'brouillonPresent' | 'messages'
> & { send: Envoyer }

export type BoucleAutoCtx = Pick<
  ToursEtEnvoiCtx,
  | 'activeId'
  | 'annulerRelanceProgrammee'
  | 'autoActif'
  | 'autoAllumageManuelRef'
  | 'autoArmePour'
  | 'autoConvs'
  | 'autoDiffereesRef'
  | 'autoEssaisRef'
  | 'autoEtatsRef'
  | 'autoFilAmorceRef'
  | 'autoProgrammeesRef'
  | 'autoRepriseApresRedemarrageRef'
  | 'autoSuiviesRef'
  | 'autoTic'
  | 'brouillonPresent'
  | 'busy'
  | 'busyConversations'
  | 'busyConversationsRef'
  | 'convsRef'
  | 'depotPresent'
  | 'desarmerAuto'
  | 'gardeChaine'
  | 'liveMessagesRef'
  | 'messages'
  | 'queueRef'
  | 'setAppNotice'
  | 'setArretsAuto'
  | 'setAutoTic'
> & { send: Envoyer; dernierRendu: React.RefObject<DernierRenduDuChat> }

/** L'avancement de la boucle pour CE fil — créé à la demande, jamais partagé entre fils. */
export function avancementDuFil(
  { autoEtatsRef }: Pick<ToursEtEnvoiCtx, 'autoEtatsRef'>,
  conversationId: string
): { tour: string | null; prompt: string | null } {
  const connu = autoEtatsRef.current.get(conversationId)
  if (connu) return connu
  const neuf = { tour: null, prompt: null }
  autoEtatsRef.current.set(conversationId, neuf)
  return neuf
}

export function arreterPourCeFil(
  ctx: Pick<BoucleAutoCtx, 'autoEssaisRef' | 'autoSuiviesRef' | 'desarmerAuto' | 'setArretsAuto'>,
  id: string,
  decision: Extract<DecisionAuto, { action: 'arreter' }>
): void {
  ctx.autoEssaisRef.current.delete(id)
  ctx.autoSuiviesRef.current.delete(id)
  ctx.desarmerAuto(id)
  if (decision.raison === 'quota-hebdo' || decision.raison === 'tours-auto-max')
    noterArretChaine(window.localStorage, id, decision.message)
  ctx.setArretsAuto((courant) => ({ ...courant, [id]: decision.message }))
}

/** Une autorisation peut changer pendant la lecture du fichier ou de l'autre fil. Rejouer
 * la décision avec les données actuelles, sans compter deux fois cette même attente. */
function attenteToujoursValide(ctx: BoucleAutoCtx, id: string, attente: AttenteAuto): boolean {
  const rendu = ctx.dernierRendu.current
  const affiche = id === rendu.activeId
  const fil = affiche ? rendu.messages : (ctx.liveMessagesRef.current.get(id) ?? [])
  if (
    !rendu.autoArmePour(id) ||
    ctx.busyConversationsRef.current.has(id) ||
    ctx.queueRef.current.get(id)?.length ||
    signatureTour(fil) !== attente.signature
  )
    return false
  const decision = deciderRelanceAuto({
    actif: true,
    occupe: false,
    fil,
    depotPresent: ctx.depotPresent,
    dernierTourTraite: null,
    dernierPromptEnvoye: avancementDuFil(ctx, id).prompt,
    brouillonPresent: affiche && rendu.brouillonPresent,
    relancesDifferees: Math.max(0, (ctx.autoDiffereesRef.current.get(id) ?? 0) - 1),
    ...ctx.gardeChaine(id)
  })
  if (decision.action === 'arreter') arreterPourCeFil(ctx, id, decision)
  return (
    decision.action === 'programmer' &&
    decision.texte === attente.texte &&
    decision.fichier === attente.fichier &&
    decision.filAttendu === attente.filAttendu
  )
}

export function programmerRelanceAuto(ctx: BoucleAutoCtx, id: string, attente: AttenteAuto): void {
  ctx.annulerRelanceProgrammee(id)
  const etat = avancementDuFil(ctx, id)
  etat.tour = attente.signature
  ctx.autoDiffereesRef.current.set(id, (ctx.autoDiffereesRef.current.get(id) ?? 0) + 1)
  programmerAttenteAuto({
    id,
    attente,
    registre: ctx.autoProgrammeesRef.current,
    dossier: () => ctx.convsRef.current.find((c) => c.id === id)?.projectPath?.trim() || undefined,
    toujoursValide: () => attenteToujoursValide(ctx, id, attente),
    signaler: (text) => ctx.setAppNotice({ text }),
    envoyer: () => {
      etat.prompt = attente.texte
      ctx.autoSuiviesRef.current.add(id)
      void ctx.dernierRendu.current.send(attente.texte, optionsDeSuiteAuto(id))
    }
  })
}

/** Le dernier fragment peut arriver après la fin du tour. Seuls les fils en
 * arrière-plan ont besoin d'un nouveau passage, la vue réagit déjà au texte. */
function attendreDernierFragment(ctx: BoucleAutoCtx, id: string): void {
  const essais = (ctx.autoEssaisRef.current.get(id) ?? 0) + 1
  if (essais > 5) return
  ctx.autoEssaisRef.current.set(id, essais)
  ctx.autoSuiviesRef.current.add(id)
  window.setTimeout(() => ctx.setAutoTic((t) => t + 1), 400)
}

function appliquerDecisionAuto(ctx: BoucleAutoCtx, id: string, fil: Msg[], affiche: boolean): void {
  const etat = avancementDuFil(ctx, id)
  const decision = deciderRelanceAuto({
    depotPresent: ctx.depotPresent,
    actif: true,
    occupe: affiche && ctx.busy,
    fil,
    dernierTourTraite: etat.tour,
    dernierPromptEnvoye: etat.prompt,
    brouillonPresent: affiche && ctx.brouillonPresent,
    relancesDifferees: ctx.autoDiffereesRef.current.get(id) ?? 0,
    ...ctx.gardeChaine(id)
  })
  if (decision.action === 'attendre') {
    if (!affiche && (decision.raison === 'aucun-prompt' || decision.raison === 'aucune-reponse'))
      attendreDernierFragment(ctx, id)
    return
  }
  if (decision.action === 'arreter') return arreterPourCeFil(ctx, id, decision)
  ctx.autoEssaisRef.current.delete(id)
  if (decision.action === 'programmer') {
    programmerRelanceAuto(ctx, id, decision)
    if (affiche) ctx.setAppNotice({ text: avisAttenteAuto(decision) })
    return
  }
  ctx.autoDiffereesRef.current.delete(id)
  etat.tour = decision.signature
  etat.prompt = decision.texte
  void ctx.send(decision.texte, optionsDeSuiteAuto(affiche ? undefined : id))
}

/**
 * PREMIER PASSAGE DANS CE FIL : on prend le tour déjà là comme point de départ, sans l'envoyer.
 *
 * Défaut vécu le 2026-09-02 (« quand je change de conversation ça enlève le mode auto ») : la
 * dernière réponse d'un fil qu'on rouvre peut dater de la veille. La relancer dépenserait un
 * tour que personne n'a demandé. Tant qu'aucune réponse n'est chargée (signature nulle), on ne
 * fige rien — sinon le fil encore en cours de chargement passerait pour un fil déjà traité.
 * Rend `false` quand il faut attendre ce chargement.
 */
function amorcerLeFil(ctx: BoucleAutoCtx, activeId: string): boolean {
  if (ctx.autoFilAmorceRef.current === activeId) return true
  const etat = avancementDuFil(ctx, activeId)
  const signatureArrivee = signatureTour(ctx.messages)
  if (signatureArrivee === null) return false
  ctx.autoFilAmorceRef.current = activeId
  // ALLUMAGE MANUEL : l'utilisateur clique EN VOYANT la suite proposée — c'est sa demande de
  // l'envoyer. On ne fige donc pas ce tour, on le laisse passer la porte de décision.
  const allumageManuel = premierPassageLaisseSortirLeTour({
    allumageManuel: ctx.autoAllumageManuelRef.current,
    repriseApresRedemarrage: ctx.autoRepriseApresRedemarrageRef.current,
    // ATTENTE DE FICHIER (2026-09-26) : un redémarrage tuait sa surveillance et ce gel la
    // rendait définitive, ∞ affiché allumé. Déjà surveillée (fil rouvert) → on ne la relance pas.
    attenteFichier:
      !ctx.autoProgrammeesRef.current.has(activeId) &&
      attenteFichierAReprendre({
        depotPresent: ctx.depotPresent,
        actif: true,
        occupe: ctx.busy,
        fil: ctx.messages,
        brouillonPresent: ctx.brouillonPresent,
        tourEstUnScout: dernierTourEstUnScout(ctx.messages),
        relancesDifferees: ctx.autoDiffereesRef.current.get(activeId) ?? 0
      }) !== null
  })
  ctx.autoAllumageManuelRef.current = false
  ctx.autoRepriseApresRedemarrageRef.current = false
  // Un retour sur un fil déjà traité ne doit pas recréer une attente consommée.
  if (!allumageManuel) etat.tour = signatureArrivee
  else if (etat.tour !== signatureArrivee) etat.tour = null
  return true
}

function avancerLaBoucleDuFilAffiche(ctx: BoucleAutoCtx): void {
  const { activeId } = ctx
  if (!ctx.autoActif || !activeId) return
  if (amorcerLeFil(ctx, activeId)) appliquerDecisionAuto(ctx, activeId, ctx.messages, true)
}

/**
 * LES AUTRES FILS — la boucle ne doit pas s'arrêter parce qu'on regarde ailleurs.
 *
 * Mesure du 2026-09-02 (journaux de tours) : un fil a fini son tour à 11:53:59 pendant que
 * un fil était à l'écran depuis 11:53:17. La suite proposée n'est jamais partie, et au retour
 * dans le fil la règle du premier passage marquait ce tour comme « déjà traité » — donc il ne
 * pouvait PLUS jamais repartir. La chaîne mourait en silence.
 *
 * La borne qui protège l'argent reste entière : on n'enchaîne QUE les fils dont on a vu le tour
 * tourner pendant que l'interrupteur était armé. Une vieille réponse d'un fil qu'on rouvre n'est
 * jamais relancée — c'est un tour que personne n'a demandé.
 */
function enchainerLesFilsNonAffiches(ctx: BoucleAutoCtx): void {
  const { autoArmePour, autoSuiviesRef, busyConversations } = ctx
  if (ctx.autoConvs.size === 0) return
  for (const id of busyConversations) if (autoArmePour(id)) autoSuiviesRef.current.add(id)
  for (const id of [...autoSuiviesRef.current]) {
    if (busyConversations.has(id)) continue
    autoSuiviesRef.current.delete(id)
    if (!autoArmePour(id)) continue
    // Le fil affiché a son propre effet, qui sait en plus respecter un brouillon en cours.
    if (id === ctx.activeId) continue
    // Sa file passe d'abord (lots suivants d'une sélection scout) : le mode auto
    // reprendra sur la fin de tour du dernier message en attente.
    if ((ctx.queueRef.current.get(id)?.length ?? 0) > 0) continue
    appliquerDecisionAuto(ctx, id, ctx.liveMessagesRef.current.get(id) ?? [], false)
  }
}

/**
 * RELEVÉ DU QUOTA HEBDOMADAIRE CLAUDE pour le garde-fou ∞ : à l'ouverture, à chaque fin de tour et
 * toutes les 60 s — AVANT tout allumage de ∞, sinon le premier tour partirait quota inconnu. Coût
 * nul : l'indicateur de quotas relève déjà toutes les 60 s et le main garde 60 s en cache.
 * Un relevé en échec laisse la dernière valeur connue ; jamais relevé = inconnu, seul le compte de
 * tours peut alors arrêter la chaîne.
 */
function useReleveDuQuota({
  busyConversations,
  quotaHebdoRef,
  setQuotaHebdoConnu
}: Pick<ToursEtEnvoiCtx, 'busyConversations' | 'quotaHebdoRef' | 'setQuotaHebdoConnu'>): void {
  useEffect(() => {
    if (typeof window.api?.modelQuotas !== 'function') return
    let vivant = true
    const relever = (): void => {
      void Promise.resolve(window.api.modelQuotas())
        .then((snapshot) => {
          const pct = quotaHebdoClaude(snapshot)
          if (vivant && pct !== null) {
            quotaHebdoRef.current = pct
            setQuotaHebdoConnu(true)
          }
        })
        .catch(() => undefined)
    }
    relever()
    const minuteur = window.setInterval(relever, 60_000)
    return () => {
      vivant = false
      window.clearInterval(minuteur)
    }
    // Ref (`useRef`) et setter (`useState`) de ChatView.tsx : stables, ils ne relancent rien.
  }, [busyConversations, quotaHebdoRef, setQuotaHebdoConnu])
}

/**
 * Les effets de la boucle, dans leur ordre : fil affiché, relevé du quota, autres fils. Leur corps
 * passe par `useEffectEvent` : un envoi automatique coûte un tour payant, l'effet ne se relance que
 * sur ses déclencheurs, jamais sur un rendu de plus.
 */
export function useBoucleAuto(
  ctx: BoucleAutoCtx & Pick<ToursEtEnvoiCtx, 'quotaHebdoRef' | 'setQuotaHebdoConnu'>
): void {
  const { activeId, autoActif, autoArmePour, autoConvs, autoTic, brouillonPresent, busy } = ctx
  const { busyConversations, messages } = ctx
  const avancer = useEffectEvent(() => avancerLaBoucleDuFilAffiche(ctx))
  useEffect(() => {
    avancer()
  }, [autoActif, activeId, busy, messages, brouillonPresent])
  useReleveDuQuota(ctx)
  const enchainer = useEffectEvent(() => enchainerLesFilsNonAffiches(ctx))
  useEffect(() => {
    enchainer()
  }, [autoConvs, autoArmePour, activeId, busyConversations, autoTic])
}

/**
 * Bascule du mode auto sur une conversation NOMMEE : le chat plein passe le fil affiche, la
 * mosaique passe l'id de SA fenetre (chaque fenetre a donc son propre bouton infini).
 * À l'allumage, l'anti-doublon et l'anti-boucle repartent de zéro.
 */
export function basculerModeAutoPour(
  ctx: Pick<
    ToursEtEnvoiCtx,
    | 'autoAllumageManuelRef'
    | 'autoArmePour'
    | 'autoEssaisRef'
    | 'autoEtatsRef'
    | 'autoFilAmorceRef'
    | 'autoSuiviesRef'
    | 'desarmerAuto'
    | 'effacerArretAuto'
    | 'setAutoConvs'
    | 'setAutoNouveauFil'
  >,
  cible: string | null
): void {
  // FIL PAS ENCORE CREE : rien a armer, on garde l'intention pour la creation.
  if (!cible) {
    ctx.setAutoNouveauFil((precedent) => !precedent)
    return
  }
  if (ctx.autoArmePour(cible)) {
    ctx.autoAllumageManuelRef.current = false
    ctx.autoSuiviesRef.current.delete(cible)
    ctx.autoEssaisRef.current.delete(cible)
    ctx.desarmerAuto(cible)
    return
  }
  ctx.autoEtatsRef.current.delete(cible)
  ctx.autoSuiviesRef.current.delete(cible)
  ctx.autoEssaisRef.current.delete(cible)
  // À l'allumage, le fil courant est amorcé par la boucle elle-même — mais le tour SOUS LES YEUX
  // est justement celui que ce clic demande d'enchaîner, pas un vieux tour rouvert.
  ctx.autoFilAmorceRef.current = null
  ctx.autoAllumageManuelRef.current = true
  // Rallumer = repartir : l'ancien arrêt de ce fil ne décrit plus rien.
  ctx.effacerArretAuto(cible)
  ctx.setAutoConvs((precedent) => new Set(precedent).add(cible))
}
