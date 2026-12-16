import {
  lireFichiersEcrits,
  lireTestsDuTerminal,
  reduceChatTurn,
  REASONING_MAX,
  bornerJournalDActions,
  bornerLigneDAction,
  cibleEntiereDe,
  statutComplet,
  type ChatTurnEvent,
  type ChatTurnRuntime,
  type ChatTurnStatus,
  type PersistedChatActionPart,
  type PersistedChatArtifactPart,
  type PersistedChatErrorPart,
  type PersistedChatPart,
  type PersistedChatTextPart,
  type PersistedReponseRemplacee,
  type PipelineChoice,
  type PipelinePrompt,
  type TestDuTerminal
} from '../../../shared/chat-turn'
import { relireBlocsCodex } from '../../../shared/decodage-image-codex'
import { estFichierSource, estTableDeTraduction } from '../../../shared/artifacts'
import { langueCourante } from '../langue'
import { traduireChatFil } from '../textes-ecrans/chat-fil'
import { parseAskDecision, type AskDecision } from './ask-choices'
import { parseScoutSuggestions, type SuggestionGroup } from './scout-suggestions'
import { parseScoutTable, texteAutourDuTableauScout } from './scout-table'
import {
  candidatsDepuisScoutTable,
  extraireCandidatsAffiches,
  texteSansChargeJson,
  type CandidatAffiche
} from './veille-candidats-message'
import type { PilotEventKind } from '../../../shared/pilot-events'
import { SKILL_ALIASES } from '../../../shared/skill-aliases'
import { estArretParStop } from '../../../shared/arret-par-stop'
import { FLUX_LECTURE_RETENUE } from '../../../shared/lecture-retenue'
import {
  AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX,
  authoritativeOrchestrationClosureSpan,
  hasAuthoritativeDeliveredClosingBlock,
  isAuthoritativeOrchestrationClosureLine,
  isDeliveredOrchestrationOutcome,
  markdownCodeContinuationPrefixes,
  markdownCodeLineProtection,
  ORCHESTRATION_ALREADY_ISSUED_REFUSAL,
  reconcileClosedOrchestrationTextParts,
  removeAuthoritativeDeliveredClosingBlock,
  rewriteUnprotectedMarkdownLines,
  type OrchestrationOutcome
} from '../../../shared/orchestration-outcome'

export type ChatActionPart = PersistedChatActionPart
export type { PipelineChoice, PipelinePrompt }
export type ChatArtifactPart = PersistedChatArtifactPart
export type ChatErrorPart = PersistedChatErrorPart
export type ChatTextPart = PersistedChatTextPart & {
  /** Contexte de fence calculé pour le rendu seulement — jamais persisté. */
  markdownContinuationPrefix?: string
  /**
   * Bloc de la ligne « Lecture retenue » (flux `FLUX_LECTURE_RETENUE`) : rendu à part,
   * atténué, sous une étiquette « lecture ». Calculé pour le rendu seulement — jamais persisté.
   */
  lectureRetenue?: true
}
export type ChatPart = PersistedChatPart
type ChatDisplayPart = ChatTextPart | ChatActionPart | ChatArtifactPart | ChatErrorPart
export type ChatActivityBlock = { kind: 'activity'; actions: ChatActionPart[] }
/**
 * PILE D'IMAGES (2026-10-18 : « un moyen de grouper ces blocs car souvent ils
 * s'enchainent »). Deux images ou plus qui se suivent sans texte entre elles ne font plus qu'un
 * bloc ; une image seule reste une capsule ordinaire. Rendu par `ArtifactPile.tsx`.
 */
export type ChatArtifactPileBlock = {
  kind: 'artifact-pile'
  artifacts: ChatArtifactPart['artifact'][]
}
export type ChatSuggestionsBlock = { kind: 'suggestions'; groups: SuggestionGroup[] }
export type ChatCandidatsPickBlock = {
  kind: 'candidats-pick'
  candidats: CandidatAffiche[]
  /** Le texte d'origine du scout : il porte la ligne `CIBLE:`/`CIBLES:` qui pré-coche les cases. */
  texteScout?: string
  /**
   * Vrai pour un TABLEAU de scout : ses pistes vivent dans la mémoire du scout, qui peut noter le
   * motif d'une piste décochée (« Pourquoi pas ? », piste 2). Les candidats de la veille
   * web vivent ailleurs et ont leur propre « Écarter ».
   */
  deTableauScout?: boolean
}
export type ChatAskDecisionBlock = {
  kind: 'ask-decision'
  decision: AskDecision
  /**
   * IDENTITE STABLE de la question, celle de l'action `ask` qui l'a produite.
   *
   * VECU le 2026-08-26 : le bloc etait rendu avec `key={index}` et son verrou « deja repondu »
   * vivait en etat LOCAL. Tout re-groupement du flux (une part de texte qui arrive, un reçu de
   * directive insere) decalait l'index, React demontait/remontait le bloc, et le verrou repartait
   * a zero -- d'ou le spam-clic qui envoyait autant de reponses que de clics.
   */
  askId: string
}
export type ChatRenderBlock =
  | ChatTextPart
  | ChatArtifactPart
  | ChatArtifactPileBlock
  | ChatErrorPart
  | ChatActivityBlock
  | ChatSuggestionsBlock
  | ChatCandidatsPickBlock
  | ChatAskDecisionBlock

export interface HydratedAssistantMessage {
  role: 'assistant'
  turnId?: string
  /**
   * Récapitulatif « Reprise du fil » d'un chantier rattaché au redémarrage, posé SOUS la bulle du
   * tour encore vivant. Ce n'est pas un tour : la recherche de la bulle vivante le traverse
   * (`indexDeLaBulleQuiPorte`).
   */
  repriseDuChantier?: string
  /** Conversation qui possede le journal de ce tour (message copie par un fork). */
  turnConversationId?: string
  parts: ChatPart[]
  status: ChatTurnStatus
  done: boolean
  error?: string
  /**
   * Raisonnement LIVE du modèle pendant qu'il réfléchit — TRANSITOIRE : jamais persisté, jamais
   * mêlé à la réponse. Sert à montrer l'activité durant les secondes précédant le premier mot.
   */
  reasoning?: string
  /**
   * Décodage d'image de la skill look — TRANSITOIRE comme `reasoning` : jamais mêlé à la réponse, il a
   * son propre bloc à côté du raisonnement. Borné comme lui (`REASONING_MAX`) : seule sa fin est gardée.
   */
  lookDecode?: string
  /**
   * Texte EN DIRECT d'un fil en page React (événements `apercu`) : la page qui s'écrit, montrée
   * avant que la réponse arrive en bloc entier. TRANSITOIRE : effacé dès que la réponse arrive
   * (`delta`) ou que le tour finit, jamais persisté, jamais mêlé à la réponse.
   */
  apercu?: string | undefined
  /**
   * COUT DU TOUR tel que le fournisseur l'a rendu dans l'evenement `done` (`usage.costUsd`).
   * Recopie, jamais recalcule : le seul chiffre de reference reste celui du main.
   */
  coutUsd?: number
  /**
   * Signe de vie TECHNIQUE du provider — REMPLACE le precedent, jamais accumule, jamais persiste,
   * jamais melange au bloc « Reflexion ».
   */
  providerStatus?: string
  /**
   * HISTORIQUE des signes de vie du tour — toutes les lignes, dans l'ordre d'arrivee.
   *
   * `providerStatus` ne garde que la DERNIERE : c'est ce qu'il faut sur une ligne d'en-tete, mais
   * pas quand on DEPLIE le bloc « Reflexion » (« ca doit m'ecrire toutes les lignes de reflexion
   * pas seulement la derniere », 2026-09-01). Deplier doit montrer ce que le tour a traverse.
   * Transitoire comme `providerStatus` : jamais persiste.
   */
  providerStatusLog?: string[]
  /**
   * Durée du raisonnement CONSERVÉE par le tour (ms), relue du disque. Le direct ne la porte pas :
   * pendant le tour, la capsule compte elle-même ; ce chiffre sert quand ce compteur n'existe plus.
   */
  reasoningMs?: number
  /**
   * Tests joués par l'agent dans son terminal et leur code de sortie : la carte du fil
   * les compte comme des vérifications. Relus du disque, et reçus EN DIRECT pendant le tour.
   */
  testsDuTerminal?: TestDuTerminal[]
  /**
   * Fichiers du projet écrits par le tour : vide = rien écrit, absent = inconnu. La carte du fil ne
   * dit « rien à vérifier » que sur une liste vide.
   */
  fichiersEcrits?: string[]
  /**
   * Réponses remplacées par une relance, gardées repliées à leur place dans le fil. Hors de `parts` :
   * elles ne comptent ni dans le contenu, ni dans l'historique renvoyé au modèle.
   */
  reponsesRemplacees?: PersistedReponseRemplacee[]
  /**
   * DEBUT DU TOUR (ms epoch) : le zero de la colonne d'heures du rail. Relu du message
   * enregistre (`ts`, pose par le main au debut du tour) ; en direct, pris au premier evenement
   * date. Absent : le rail n'affiche aucune heure.
   */
  debutDuTour?: number
}

export interface StoredAssistantMessage {
  content: string
  runtime?: ChatTurnRuntime
  turnId?: string
  turnConversationId?: string
  parts?: ChatPart[]
  status?: ChatTurnStatus
  error?: string
  /** Raisonnement conservé par le tour : c'est lui qui rend le bloc « Réflexion » relisible. */
  reasoning?: string
  /** Décodage d'image (skill look) conservé par le tour : c'est lui qui rend son bloc relisible. */
  lookDecode?: string
  /** Journal des actions conservé par le tour : c'est lui qui rend le bloc « Actions » relisible. */
  actionsLog?: string[]
  /** Durée du raisonnement (ms) conservée par le tour : le compteur de la capsule après rechargement. */
  reasoningMs?: number
  /** Tests joués au terminal, conservés par le tour : les preuves de la carte après rechargement. */
  testsDuTerminal?: TestDuTerminal[]
  /** Fichiers écrits par le tour, conservés avec lui : vide = rien écrit, absent = inconnu. */
  fichiersEcrits?: string[]
  /** Réponses remplacées par une relance, conservées par le tour : repliées dans le fil après rechargement. */
  reponsesRemplacees?: PersistedReponseRemplacee[]
  /** Heure de debut du tour (ms epoch), posee par le main : le zero du rail. */
  ts?: number
  /** Chantier dont ce message est le récapitulatif « Reprise du fil » (`Msg.repriseDuChantier`). */
  repriseDuChantier?: string
}

export type ConversationStateKey =
  | 'running'
  | 'asking'
  | 'unread'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'cancelled'
  | 'waiting'
  | 'empty'

export interface ConversationState {
  key: ConversationStateKey
  label: string
  detail: string
  glyph: string
}

export function deriveConversationState(input: {
  busy: boolean
  messageCount: number
  lastMessageRole?: 'user' | 'assistant'
  lastAssistantStatus?: ChatTurnStatus
  /** Le dernier tour pose une question à choix encore ouverte (servi par le résumé IPC). */
  asksUser?: boolean
  /**
   * Le travail est fini mais l'utilisateur n'a pas encore OUVERT la conversation depuis. Un run
   * vert dont personne n'a lu le resultat n'est pas « a jour » : il reclame un coup d'oeil.
   */
  unseen?: boolean
  /**
   * Un tour est encore en cours AILLEURS que dans le dernier message (résumé IPC
   * `hasStreamingTurn`) : run rattaché au redémarrage, dernier tour de chat déjà terminé
   * (2026-10-13). L'écran n'a alors aucun tour ouvert, donc `busy` est faux.
   */
  streamingTurn?: boolean
}): ConversationState {
  // Libellés dans la langue de l'interface ; `key` reste la valeur que le code compare.
  const langue = langueCourante()
  const texte = (cle: Parameters<typeof traduireChatFil>[0]): string => traduireChatFil(cle, langue)
  if (input.busy || input.lastAssistantStatus === 'streaming' || input.streamingTurn) {
    return {
      key: 'running',
      label: texte('etat.enCours'),
      detail: texte('etat.enCours.detail'),
      glyph: ''
    }
  }
  if (input.lastMessageRole === 'user') {
    return {
      key: 'waiting',
      label: texte('etat.sansReponse'),
      detail: texte('etat.sansReponse.detail'),
      glyph: '·'
    }
  }
  if (input.lastAssistantStatus === 'failed') {
    return {
      key: 'failed',
      label: texte('etat.erreur'),
      detail: texte('etat.erreur.detail'),
      glyph: '!'
    }
  }
  if (input.lastAssistantStatus === 'interrupted') {
    return {
      key: 'interrupted',
      label: texte('etat.interrompue'),
      detail: texte('etat.interrompue.detail'),
      glyph: 'Ⅱ'
    }
  }
  if (input.lastAssistantStatus === 'cancelled') {
    return {
      key: 'cancelled',
      label: texte('etat.arretee'),
      detail: texte('etat.arretee.detail'),
      glyph: '×'
    }
  }
  // Place APRES echec/interruption/arret : ces trois-la sont plus informatifs qu'une question
  // restee ouverte, et un tour qui a echoue n'attend plus rien de l'utilisateur. Place AVANT
  // `completed` : un tour termine qui POSE une question n'est pas « a jour », il rend la main.
  if (input.asksUser) {
    return {
      key: 'asking',
      label: texte('etat.question'),
      detail: texte('etat.question.detail'),
      glyph: '?'
    }
  }
  if (input.lastAssistantStatus === 'completed') {
    // Place APRES echec/interruption/arret/question : ceux-la disent CE QUI s'est passe, le non-lu
    // ne dit que « tu n'as pas encore regarde ». Un tour termine non visite reste jaune jusqu'a
    // l'ouverture de la conversation, ou il verdit.
    if (input.unseen) {
      return {
        key: 'unread',
        label: texte('etat.nonLu'),
        detail: texte('etat.nonLu.detail'),
        glyph: '✓'
      }
    }
    return {
      key: 'completed',
      label: texte('etat.aJour'),
      detail: texte('etat.aJour.detail'),
      glyph: '✓'
    }
  }
  if (input.messageCount === 0) {
    return {
      key: 'empty',
      label: texte('etat.vide'),
      detail: texte('etat.vide.detail'),
      glyph: '○'
    }
  }
  return {
    key: 'waiting',
    label: texte('etat.sansReponse'),
    detail: texte('etat.sansReponse.detail'),
    glyph: '·'
  }
}

export interface AssistantPilotEvent {
  turnId?: string
  /**
   * Vocabulaire partagé (`src/shared/pilot-events.ts`). C'était la TROISIÈME liste recopiée à la main
   * — le main en déclarait 12, celle-ci 11 (`prompt-call` manquant), celle de `ChatView` 10. Aucune
   * ne compilait contre les autres : la frontière IPC casse, et le réducteur ci-dessous ne réagit
   * qu'aux kinds qu'il reconnaît, donc un kind absent de la liste se traduisait par un silence.
   */
  kind: PilotEventKind
  streamId?: string
  /** `stream-reset` : seulement le dernier passage du flux (`rangsEffacesParLeReset`). */
  conclusionSeule?: true
  /** `stream-reset` d'une relance : le texte retiré se garde replié dans le fil. */
  remplacee?: true
  actionId?: string
  iteration?: number
  text?: string
  name?: string
  args?: unknown
  ok?: boolean
  data?: unknown
  artifact?: PersistedChatArtifactPart['artifact']
  /** Heure posee par le main a la reception (rail du tour) : date la part ouverte. */
  at?: number
}

/** Ne se compile que si `T` vaut `never` : tout genre qui n'entre pas dans `kind` y fait une erreur. */
type AucunGenreAbsent<T extends never> = T
// fix-ok: cause mesurée — `kind` rétréci à `Exclude<PilotEventKind, 'prompt-call'>` ne se voyait qu'en passant, par chat-view-flux-pilote.ts (l.96 et l.259) ; cette garde le signale ici, à sa définition.
/**
 * Garde de COMPILATION : un genre du vocabulaire partagé absent de `kind` fait échouer la
 * compilation ici, au lieu de sortir sans bruit du réducteur.
 */
export type GenresAbsentsDeKind = AucunGenreAbsent<
  Exclude<PilotEventKind, AssistantPilotEvent['kind']>
>

/**
 * Réconcilie l'état DÉRIVÉ des actions d'un tour terminé : une action sans résultat n'est pas
 * « en cours », elle est INTERROMPUE (le tour est clos, son issue ne viendra jamais). Sans ça,
 * l'indicateur « N action en cours » restait collé indéfiniment — y compris après un redémarrage.
 */
export function settleUnresolvedActions(parts: ChatPart[]): ChatPart[] {
  let changed = false
  const settled = parts.map((part) => {
    if (part.kind !== 'action' || part.ok !== undefined || part.interrupted) return part
    changed = true
    return { ...part, interrupted: true }
  })
  return changed ? settled : parts
}

/**
 * Le run est TERMINE : l'action d'orchestration qui le portait recoit son issue.
 *
 * DEFAUT VECU le 20/08. Le fil affichait « 1 action en cours » alors que le panneau Sous-agents
 * etait vide. Les deux surfaces ne lisent pas la meme chose : le badge se derive des parts du tour,
 * le panneau se derive des runs vivants, vide a `orchestrate-end`. Rien ne les reconciliait. Quand
 * `pilotChat` ne rend jamais la main — main redemarre, evenement de fin perdu — le `finally` qui
 * clot le tour ne s'execute pas, `done` reste faux, et l'action reste « en cours » pour toujours.
 *
 * Ce que cette fonction fait, et pas plus : elle donne son issue a l'action, en la prenant du
 * statut du run, qui est l'autorite sur ce point. Elle ne clot PAS le tour — le modele peut encore
 * ecrire sa cloture apres le retour de l'outil, et fermer ici tronquerait sa reponse.
 *
 * LIMITE ASSUMEE : sur un fan-out de plusieurs orchestrations dans un meme tour, seule la DERNIERE
 * action sans issue est reglee, faute d'un identifiant de run sur la part. Regler les autres au
 * premier `orchestrate-end` leur attribuerait le statut d'un run qui n'est pas le leur — un chiffre
 * legerement trop haut vaut mieux qu'une issue fausse.
 */
export function settleOrchestrationOnRunEnd(
  parts: ChatPart[],
  statut: 'green' | 'red'
): ChatPart[] {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    if (part.ok !== undefined || part.interrupted) return parts
    const settled = parts.slice()
    settled[i] = { ...part, ok: statut === 'green' }
    return settled
  }
  return parts
}

/**
 * NOTE le skill/agent que le run vient d'engager, sur l'orchestration ENCORE EN COURS du tour.
 *
 * Meme forme que `settleOrchestrationOnRunEnd` juste au-dessus : la derniere action `orchestrate`
 * sans issue est la seule concernee, et le tableau est rendu TEL QUEL quand rien ne change (une
 * nouvelle reference a chaque battement de phase re-rendrait le fil pour rien).
 *
 * Ce qu'elle ne fait PAS : inventer. Un choix sans phase ni agent n'ajoute aucune ligne, et un
 * choix deja recu (les phases sont re-annoncees a chaque membre d'un fan-out) n'est pas duplique.
 */
export function noterChoixDePipeline(parts: ChatPart[], choix: PipelineChoice): ChatPart[] {
  const propre: PipelineChoice = {
    ...(choix.phase ? { phase: choix.phase } : {}),
    ...(choix.role ? { role: choix.role } : {}),
    ...(choix.provider ? { provider: choix.provider } : {}),
    ...(choix.model ? { model: choix.model } : {})
  }
  if (Object.keys(propre).length === 0) return parts
  /*
   * LE PROMPT DES LE DEMARRAGE. Il n'arrivait qu'avec le step TERMINE (`completerChoixDePipeline`),
   * alors qu'il est deja construit quand la phase demarre. Pendant toute la phase — 10 min sur un
   * kaizen — le deplie « prompt envoye » restait vide (« j'ai rien en preprompt », 2026-09-12).
   * Ajoute APRES le test de vacuite : un prompt seul, sans phase ni agent, ne fabrique pas de ligne.
   */
  if (choix.prompt) propre.prompt = choix.prompt
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    if (part.ok !== undefined || part.interrupted) return parts
    const deja = part.pipeline ?? []
    // La comparaison porte sur l'IDENTITE de la ligne (phase/role/agent), jamais sur son contenu
    // rendu : une ligne deja completee par son prompt ne doit pas se dupliquer au battement suivant.
    if (deja.some((ligne) => identiteDeLigne(ligne) === identiteDeLigne(propre))) return parts
    const suite = parts.slice()
    suite[i] = { ...part, pipeline: [...deja, propre] }
    return suite
  }
  return parts
}

function identiteDeLigne(ligne: PipelineChoice): string {
  return [ligne.phase ?? '', ligne.role ?? '', ligne.provider ?? '', ligne.model ?? ''].join('|')
}

/**
 * Le PROMPT reellement envoye, tel que l'enveloppe d'appel le porte.
 *
 * Rien n'est reconstitue ni resume : on concatene les blocs dans l'ordre ou le provider les a recus,
 * en nommant chaque role. Sans enveloppe (provider qui ne la remonte pas), on ne rend rien plutot
 * qu'un texte plausible.
 */
export function texteDuPrompt(prompt: OrchStep['prompt']): string | undefined {
  if (!prompt) return undefined
  const blocs = [
    ...(prompt.system
      ? [
          `[system]
${prompt.system}`
        ]
      : []),
    ...(Array.isArray(prompt.messages) ? prompt.messages : []).map(
      (message) => `[${message.role}]
${message.content}`
    )
  ]
  return blocs.join('\n\n').trim() || undefined
}

/**
 * COMPLETE la ligne de pipeline avec ce que l'etape terminee a produit : le prompt envoye et,
 * pour le controle final, la decision motivee.
 *
 * Demande utilisateur (2026-09-03) : « chacune des lignes meriterait d'etre depliable et montrer le
 * prompt envoye, et pour la gate la decision rendue et pourquoi ». Le battement de phase annonce
 * QUI joue, mais seul le step termine porte le prompt (`prompt`) et le motif (`detail`). On rattache
 * donc le step a SA ligne — meme phase/role/modele — au lieu d'ouvrir un second affichage.
 *
 * Rien d'invente : sans prompt ni texte rendu, le tableau est renvoye tel quel.
 */
export function completerChoixDePipeline(parts: ChatPart[], step: OrchStep): ChatPart[] {
  const prompt = texteDuPrompt(step.prompt)
  const rendu =
    step.step === 'gate'
      ? step.detail || step.text
      : step.text || step.error || (step.step === 'exec' ? undefined : step.detail)
  const raisonnement = step.thinking?.trim() || undefined
  if (!prompt && !rendu && !raisonnement) return parts
  // UN SOUS-AGENT COUPÉ PAR LE BOUTON STOP N'A PAS ÉCHOUÉ : le run l'écrit `failed`, mais
  // son erreur porte le motif du Stop. `ok: false` peignait sa phase en rouge, comme une panne ; il
  // est « annulé », et son texte d'arrêt reste son rendu.
  const annule = step.status === 'failed' && estArretParStop(step.error)
  const ok = annule ? undefined : step.status !== 'failed'
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    // Une orchestration DEJA close (issue rendue ou interrompue) ne se reecrit plus : un step en
    // retard ne doit pas rouvrir un tour termine.
    if (part.ok !== undefined || part.interrupted) return parts
    const deja = part.pipeline ?? []
    if (deja.length === 0) return parts
    // Appariement FIN : phase causale + modele, avec refus explicite quand un fan-out rend deux
    // lignes indiscernables — coller le prompt d'un membre sous un autre est pire que rien.
    const index = indexDeLaLignePipeline(deja, phaseDuLigne(step), step.model)
    if (index < 0) return parts
    const avant = deja[index]
    const apres: PipelineChoice = {
      ...avant,
      ...(prompt ? { prompt } : {}),
      ...(rendu ? { outcome: rendu } : {}),
      /*
       * Le raisonnement DEJA recu en direct prime sur celui de l'etape terminee : le fournisseur
       * recolle ses fragments de flux avec un saut de ligne entre chacun (`joinThinking`), ce qui
       * coupe les phrases tous les trois mots. Celui de l'etape ne sert que s'il n'est rien arrive.
       */
      ...(!avant.raisonnement && raisonnement ? { raisonnement } : {}),
      ok,
      // Absent hors d'un Stop : une ligne ordinaire garde exactement sa forme d'avant.
      annule: annule || undefined
    }
    // RIEN de nouveau a dire => meme reference, pour ne pas re-rendre le fil a chaque battement.
    if (
      apres.prompt === avant.prompt &&
      apres.outcome === avant.outcome &&
      apres.raisonnement === avant.raisonnement &&
      apres.ok === avant.ok &&
      Boolean(apres.annule) === Boolean(avant.annule)
    ) {
      return parts
    }
    const suite = parts.slice()
    const lignes = deja.slice()
    lignes[index] = apres
    suite[i] = { ...part, pipeline: lignes }
    return suite
  }
  return parts
}

/**
 * Borne du raisonnement garde par ligne. On garde la FIN — ce que l'agent pense maintenant —, a la
 * meme borne que celle du fournisseur (`THINKING_CAP`, src/main/providers/thinking.ts).
 */
export const RAISONNEMENT_MAX = REASONING_MAX

/**
 * ACCUMULE un fragment de raisonnement sous la ligne de pipeline de la phase qui l'a emis.
 *
 * DEMANDE (2026-10-13) : « quand je deplie ce bloc je vois nulle part ce qui s'ecrit dans
 * la 2e ligne du mode reduit ». Les fragments ecrasaient la ligne de vie et n'etaient gardes nulle
 * part. Ils s'ajoutent ici, sur l'orchestration ENCORE EN COURS du tour (meme regle que
 * `noterChoixDePipeline`).
 *
 * Meme refus que pour le prompt : sous une phase jouee par plusieurs membres a la fois, on ne sait
 * pas a qui appartient le fragment — le coller sous un membre au hasard serait pire que ne rien
 * montrer. Sans phase connue, la ligne la plus recente est celle qui tourne.
 */
export function ajouterRaisonnementDePipeline(
  parts: ChatPart[],
  fragment: string,
  phase?: string
): ChatPart[] {
  if (!fragment) return parts
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    if (part.ok !== undefined || part.interrupted) return parts
    const deja = part.pipeline ?? []
    if (deja.length === 0) return parts
    const index = phase ? indexDeLaLignePipeline(deja, phase, undefined) : deja.length - 1
    if (index < 0) return parts
    const avant = deja[index]
    const cumul = (avant.raisonnement ?? '') + fragment
    const lignes = deja.slice()
    lignes[index] = {
      ...avant,
      raisonnement: cumul.length > RAISONNEMENT_MAX ? cumul.slice(-RAISONNEMENT_MAX) : cumul
    }
    const suite = parts.slice()
    suite[i] = { ...part, pipeline: lignes }
    return suite
  }
  return parts
}

/**
 * LA BULLE QUI PORTE CE QU'UN EVENEMENT VISE (2026-10-15, tour
 * `33bc18ab-a9f3-4bac-8058-ec4838c647b8`).
 *
 * Une orientation ecrite pendant un tour est relue du disque APRES la bulle du tour. `patchLast`
 * ecrit « en fin de fil, jamais au-dessus d'une demande » : il ouvrait donc une bulle VIDE sous
 * l'orientation, et les battements de l'orchestration — qui visent l'action `0:0`, restee dans la
 * bulle du dessus — y etaient jetes. 29 minutes de « Raisonnement » vide a l'ecran, run arrete a la
 * main en plein nettoyage (saisie ts 1792056140576 : « cette conv a planté »).
 *
 * Un evenement qui vise une part DEJA posee (battement, verdict, ligne de pipeline) rejoint donc la
 * bulle qui la porte. On remonte le fil depuis la fin en sautant les messages de l'utilisateur et
 * les bulles du meme tour qui ne la portent pas ; une bulle CLOSE arrete la recherche : au-dela,
 * c'est un tour fini, jamais la cible d'un battement. -1 = personne ne la porte, l'appelant garde sa
 * regle d'avant.
 */
export function indexDeLaBulleQuiPorte(
  messages: readonly { role: string }[],
  porte: (message: HydratedAssistantMessage) => boolean
): number {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'assistant') continue
    const message = messages[i] as HydratedAssistantMessage
    // Le récapitulatif « Reprise du fil » est posé SOUS le tour encore vivant : ce n'est pas un
    // tour clos, la recherche le traverse. S'y arrêter envoyait dans le récapitulatif, ou perdait,
    // tout ce que le travail repris émet (35 min de fil figé).
    if (message.repriseDuChantier) continue
    if (message.done) return -1
    if (porte(message)) return i
  }
  return -1
}

/** La bulle porte-t-elle l'action `actionId` ENCORE OUVERTE, du meme tour quand on le connait ? */
export function porteLActionOuverte(
  actionId: string,
  turnId?: string
): (message: HydratedAssistantMessage) => boolean {
  return (message) =>
    (!turnId || !message.turnId || message.turnId === turnId) &&
    message.parts.some(
      (part) =>
        part.kind === 'action' &&
        part.actionId === actionId &&
        part.ok === undefined &&
        !part.interrupted
    )
}

/**
 * La bulle porte-t-elle une orchestration ENCORE OUVERTE ? Meme regle que `noterChoixDePipeline`,
 * `completerChoixDePipeline` et `ajouterRaisonnementDePipeline` : seule la DERNIERE orchestration
 * de la bulle compte, et elle doit etre sans verdict ni interruption.
 */
export function porteUneOrchestrationOuverte(message: HydratedAssistantMessage): boolean {
  for (let i = message.parts.length - 1; i >= 0; i--) {
    const part = message.parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    return part.ok === undefined && !part.interrupted
  }
  return false
}

/**
 * PHASE d'un step, telle qu'elle a ete annoncee au fil.
 *
 * Deux sources, dans cet ordre : la provenance causale (`execution.phase`, la seule fiable), puis le
 * libelle `detail` (« phase build », « phase build (reparation) »). Meme derivation que la frontiere
 * de persistance dans `commands.ts` — s'en ecarter ici ferait afficher le prompt sous une autre
 * phase que celle qui le facture.
 */
function phaseDuStep(step: Pick<OrchStep, 'detail' | 'execution'>): string | undefined {
  const brut =
    step.execution?.phase ??
    (step.detail ?? '').replace(/^phase /, '').replace(/ \(réparation\)$/, '')
  return brut || undefined
}

/**
 * PHASE sous laquelle CHERCHER la ligne d'un step.
 *
 * Le controle final est un cas a part : son `detail` ne porte PAS un libelle de phase (« phase
 * build ») mais sa DECISION MOTIVEE (« BLOQUE: preuve manquante — verdict du juge: ... »). Le
 * deriver comme les autres steps cherchait donc une phase nommee d'apres la decision, qui ne
 * designe aucune ligne : le motif du controle final n'atteignait jamais sa ligne.
 */
function phaseDuLigne(step: OrchStep): string | undefined {
  if (step.step === 'gate') return step.execution?.phase ?? 'gate'
  return phaseDuStep(step) ?? step.step
}

/**
 * LA ligne de pipeline a laquelle un step appartient — ou -1 quand on ne peut pas le dire.
 *
 * Regle : on ne RAPPROCHE que ce qui est identifiable. Phase + modele est la cle exacte (elle
 * distingue les N membres d'un fan-out) ; a defaut, la phase seule ne vaut que si elle ne designe
 * qu'UNE ligne. Deux lignes de meme phase indiscernables par le modele => aucun rapprochement :
 * mettre le prompt d'un membre sous un autre est pire que de ne rien montrer.
 */
function indexDeLaLignePipeline(
  lignes: readonly PipelineChoice[],
  phase: string | undefined,
  model: string | undefined
): number {
  if (phase && model) {
    const exact = lignes.findIndex((ligne) => ligne.phase === phase && ligne.model === model)
    if (exact >= 0) return exact
  }
  if (phase) {
    const memePhase = lignes.reduce<number[]>(
      (acc, ligne, index) => (ligne.phase === phase ? [...acc, index] : acc),
      []
    )
    if (memePhase.length === 1) return memePhase[0]
    // Une seule ligne de cette phase n'annonce PAS de modele : c'est celle qui attend son prompt.
    const sansModele = memePhase.filter((index) => !lignes[index].model)
    if (sansModele.length === 1) return sansModele[0]
    // Le refus reste ENTIER des que des lignes portent cette phase mais sont indiscernables :
    // coller le prompt d'un membre de fan-out sous un autre est pire que de ne rien montrer.
    // On ne laisse passer que le cas ou la phase ne designe AUCUNE ligne — un run de skill
    // annonce sa ligne sous le nom du SKILL (kaizen) alors que le step rend la phase du
    // PIPELINE (build) : sans cela, la regle du modele juste en dessous n'est jamais atteinte,
    // et la ligne ne peut structurellement jamais devenir depliable.
    if (memePhase.length > 0) return -1
  }
  if (model) {
    const memeModele = lignes.reduce<number[]>(
      (acc, ligne, index) => (ligne.model === model ? [...acc, index] : acc),
      []
    )
    if (memeModele.length === 1) return memeModele[0]
  }
  return -1
}

/**
 * Impose l'invariant « un tour `done` n'a plus rien en cours » sur un message VIVANT.
 *
 * `hydrateStoredAssistant` le faisait deja a la relecture disque, mais pas la session vivante : les
 * trois sites qui closent un tour (annule, echoue, termine) posaient `done = true` en laissant les
 * actions sans resultat. Consequences constatees le 2026-07-30 : l'indicateur « N action en cours »
 * restait colle, et le bouton « Reprendre » n'apparaissait qu'apres un REDEMARRAGE de l'app — alors
 * que c'est precisement le moment ou l'on veut relancer.
 *
 * Rend le message TEL QUEL quand rien ne change : `patchLast` ecrit dans un etat React, une nouvelle
 * reference a chaque passe declencherait des rendus inutiles.
 */
export function settleIfDone(message: HydratedAssistantMessage): HydratedAssistantMessage {
  if (!message.done) return message
  const parts = settleUnresolvedActions(message.parts)
  return parts === message.parts ? message : { ...message, parts }
}

function duplicateAuthoritativeClosureIndex(line: string): number | undefined {
  let searchFrom = AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length
  while (searchFrom < line.length) {
    const index = line.indexOf(AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX, searchFrom)
    if (index < 0) return undefined
    const before = line[index - 1]
    const suffix = line.slice(index + AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length)
    if (/\s/u.test(before) && (suffix === '' || /^\s*[.;]/u.test(suffix))) return index
    searchFrom = index + AUTHORITATIVE_ORCHESTRATION_CLOSURE_PREFIX.length
  }
  return undefined
}

function withoutPersistedAuthoritativeClosure(line: string): string | undefined {
  let reconciled = line
  let changed = false
  for (;;) {
    const closure = authoritativeOrchestrationClosureSpan(reconciled)
    if (!closure) break
    const leadingDecorationOnly = isAuthoritativeOrchestrationClosureLine(reconciled)
    const before = (leadingDecorationOnly ? '' : reconciled.slice(0, closure.start))
      .replace(/\s*[,;:|·/—-]\s*$/u, '')
      .trimEnd()
    const after = reconciled
      .slice(closure.end)
      .replace(/^\s*(?:(?:\*\*|__|~~|\*|_)\s*)+/u, '')
      .replace(/^\s*[,;:|·/—-]\s*/u, '')
      .trimStart()
    reconciled = [before, after].filter(Boolean).join(' ')
    changed = true
  }
  if (!changed) return line
  const useful = reconciled.trim()
  return useful && !/^(?:\*\*|__|~~|\*|_)$/u.test(useful) ? useful : undefined
}

function removePersistedAuthoritativeClosures(parts: ChatPart[]): ChatPart[] {
  let changed = false
  const textParts = parts.filter((part): part is ChatTextPart => part.kind === 'text')
  const protectedLines = markdownCodeLineProtection(textParts.map((part) => part.text))
  let textIndex = 0
  const reconciled = parts.flatMap((part): ChatPart[] => {
    if (part.kind !== 'text') return [part]
    const text = rewriteUnprotectedMarkdownLines(
      part.text,
      protectedLines[textIndex++],
      withoutPersistedAuthoritativeClosure
    )
    const withoutDeliveredFooter = removeAuthoritativeDeliveredClosingBlock(text)
    if (withoutDeliveredFooter === part.text) return [part]
    changed = true
    return withoutDeliveredFooter ? [{ ...part, text: withoutDeliveredFooter }] : []
  })
  return changed ? reconciled : parts
}

function reconcileStoredOrchestrationClosure(parts: ChatPart[]): ChatPart[] {
  let actionIndex = -1
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const part = parts[index]
    if (
      part.kind === 'action' &&
      part.name === 'orchestrate' &&
      !(
        part.ok === false &&
        typeof part.data === 'string' &&
        part.data === ORCHESTRATION_ALREADY_ISSUED_REFUSAL
      )
    ) {
      actionIndex = index
      break
    }
  }
  const action = actionIndex >= 0 ? parts[actionIndex] : undefined
  if (action?.kind !== 'action') return parts
  if (action.ok !== true || !action.data || typeof action.data !== 'object') {
    return removePersistedAuthoritativeClosures(parts)
  }

  const outcome = action.data as OrchestrationOutcome
  if (!isDeliveredOrchestrationOutcome(outcome)) return removePersistedAuthoritativeClosures(parts)
  const textIndexes = parts.flatMap((part, index) => (part.kind === 'text' ? [index] : []))
  const mutableTextStart = textIndexes.findIndex((index) => index > actionIndex)
  const storedTexts = textIndexes.map((index) => (parts[index] as ChatTextPart).text)
  const authoritativeFooterAlreadyPersisted = storedTexts.some((text, index) => {
    const partIndex = textIndexes[index]
    return partIndex > actionIndex && hasAuthoritativeDeliveredClosingBlock(text)
  })
  const reconciledText = authoritativeFooterAlreadyPersisted
    ? storedTexts
    : reconcileClosedOrchestrationTextParts(
        storedTexts,
        outcome,
        mutableTextStart < 0 ? textIndexes.length : mutableTextStart
      )
  const textByIndex = new Map(
    textIndexes.map((index, position) => [index, reconciledText[position]])
  )
  const candidateParts = parts.map((part, index) => {
    if (part.kind !== 'text') return part
    const text = textByIndex.get(index) ?? part.text
    return text === part.text ? part : { ...part, text }
  })
  let changed = candidateParts.some((part, index) => part !== parts[index])
  // Le nouveau footer autoritaire EST la clôture. Ne lui ajoute pas l'ancienne phrase synthétique
  // après coup, notamment au rechargement d'un `/skill` sans orientation tardive.
  let closureSeen = authoritativeFooterAlreadyPersisted
  const protectedLines = markdownCodeLineProtection(
    candidateParts
      .filter((part): part is ChatTextPart => part.kind === 'text')
      .map((part) => part.text)
  )
  let textIndex = 0
  const reconciled = candidateParts.flatMap((part): ChatPart[] => {
    if (part.kind !== 'text') return [part]
    const uniqueText = rewriteUnprotectedMarkdownLines(
      part.text,
      protectedLines[textIndex++],
      (line) => {
        if (!isAuthoritativeOrchestrationClosureLine(line)) return line
        if (closureSeen) return undefined
        closureSeen = true
        const duplicate = duplicateAuthoritativeClosureIndex(line)
        if (duplicate === undefined) return line
        const beforeDuplicate = line.slice(0, duplicate).trimEnd()
        return beforeDuplicate || undefined
      }
    )
    if (uniqueText === part.text) return [part]
    changed = true
    return uniqueText ? [{ ...part, text: uniqueText }] : []
  })
  if (!closureSeen) {
    reconciled.push({
      kind: 'text',
      text: 'Clôture Autowin : gate validé, RUN fermé green ; publication terminée.'
    })
    changed = true
  }
  return changed ? reconciled : parts
}

export function hydrateStoredAssistant(message: StoredAssistantMessage): HydratedAssistantMessage {
  const status = message.status ?? (message.error ? 'failed' : 'completed')
  const done = status !== 'streaming'
  const parts =
    message.parts?.map((part) => ({ ...part })) ??
    (message.content ? [{ kind: 'text' as const, text: message.content }] : [])
  const terminalParts = done
    ? status === 'completed'
      ? reconcileStoredOrchestrationClosure(settleUnresolvedActions(parts))
      : removePersistedAuthoritativeClosures(settleUnresolvedActions(parts))
    : parts
  // Relu tolérant : une entrée abîmée est jetée, elle ne fait pas tomber l'affichage du tour.
  const testsDuTerminal = lireTestsDuTerminal(message.testsDuTerminal)
  const fichiersEcrits = lireFichiersEcrits(message.fichiersEcrits)
  const { reasoning, lookDecode, actionsLog } = relireBlocsCodex(message)
  return {
    role: 'assistant',
    ...(message.turnId ? { turnId: message.turnId } : {}),
    // Transporte le proprietaire du journal : sans lui, la loupe d'un message copie chercherait
    // le tour sous le fork, ou il n'existe pas.
    ...(message.turnConversationId ? { turnConversationId: message.turnConversationId } : {}),
    // Tour déjà clos à la relecture (dont : app fermée en plein run) → plus rien « en cours ».
    parts: terminalParts,
    status,
    done,
    ...(message.error ? { error: message.error } : {}),
    // Le raisonnement SURVIT au rechargement : sans cette ligne, le bloc « Réflexion » d'un tour
    // relu reste vide alors que le tour l'a bien conservé.
    ...(reasoning ? { reasoning } : {}),
    // Le décodage d'image survit au rechargement, dans SON bloc : jamais versé dans le raisonnement.
    ...(lookDecode ? { lookDecode } : {}),
    // Le JOURNAL DES ACTIONS survit de la même façon : sans cette ligne, le bloc « Actions » d'un
    // tour relu est vide alors que le tour l'a bien conservé. `providerStatus` (l'en-tête repliée)
    // reprend la DERNIÈRE ligne, exactement ce que montrait le direct à la fin du tour.
    ...(actionsLog?.length
      ? { providerStatusLog: actionsLog, providerStatus: actionsLog.at(-1)! }
      : {}),
    // La DURÉE DU RAISONNEMENT survit de la même façon : sans elle, la capsule d'un tour relu
    // disait « Raisonnement terminé » sans compteur (R5).
    ...(typeof message.reasoningMs === 'number' ? { reasoningMs: message.reasoningMs } : {}),
    ...(testsDuTerminal.length > 0 ? { testsDuTerminal } : {}),
    ...(fichiersEcrits ? { fichiersEcrits } : {}),
    ...(message.reponsesRemplacees?.length
      ? { reponsesRemplacees: message.reponsesRemplacees }
      : {}),
    ...(typeof message.ts === 'number' ? { debutDuTour: message.ts } : {}),
    ...(message.repriseDuChantier ? { repriseDuChantier: message.repriseDuChantier } : {})
  }
}

/**
 * Le reducteur du fil, plus le DEBUT DU TOUR (rail) : un tour en direct n'a pas encore
 * d'heure de debut ; le premier evenement date par le main la lui donne, puis elle ne bouge plus.
 */
export function reduceAssistantPilotEvent(
  message: HydratedAssistantMessage,
  event: AssistantPilotEvent
): HydratedAssistantMessage {
  const suivant = reduireEvenementDuPilote(message, event)
  const debut =
    message.debutDuTour ?? (!message.done && typeof event.at === 'number' ? event.at : undefined)
  if (debut === undefined || suivant.debutDuTour === debut) return suivant
  return { ...suivant, debutDuTour: debut }
}

/**
 * Un lot d'événements du pilote (texte qui s'accumule) appliqué au message de la vue. Chaque retour
 * se fond DANS le message avant l'événement suivant : un retour partiel (un delta ne recopie ni le
 * raisonnement ni le décodage) n'efface pas ce qu'un événement précédent du lot vient d'écrire.
 */
export function fondreLotDEvenementsPilote(
  message: HydratedAssistantMessage,
  events: AssistantPilotEvent[]
): void {
  for (const event of events) Object.assign(message, reduceAssistantPilotEvent(message, event))
}

function reduireEvenementDuPilote(
  message: HydratedAssistantMessage,
  event: AssistantPilotEvent
): HydratedAssistantMessage {
  if (message.done && !message.turnId) return message
  if (message.turnId && event.turnId && message.turnId !== event.turnId) return message
  const turnId = message.turnId ?? event.turnId ?? 'pending'
  // Raisonnement live : accumulé HORS parts (transitoire, non persisté) et borné pour ne pas
  // gonfler indéfiniment sur un long raisonnement — on garde la fin, la plus informative.
  if (event.kind === 'provider-status' && event.text) {
    // Une meme ligne re-emise (un battement qui se repete a l'identique) n'ajoute rien : on ne
    // duplique que ce qui CHANGE, et on borne l'historique pour un tour tres long.
    // Le JOURNAL garde la commande entière (`data.target`), l'en-tête garde la ligne courte : en
    // dépliant une action, on lisait sinon une commande coupée à 120 caractères.
    // Même borne que le tour enregistré, qui DIT ce qu'elle retire (`bornerJournalDActions`)
    // 500 lignes de 300 caractères, coupées en silence.
    const ligne = bornerLigneDAction(statutComplet(event.text, cibleEntiereDe(event.data)))
    const journal = message.providerStatusLog ?? []
    const suite = journal.at(-1) === ligne ? journal : [...journal, ligne]
    return {
      ...message,
      turnId,
      providerStatus: event.text,
      providerStatusLog: bornerJournalDActions(suite)
    }
  }
  if (event.kind === 'reasoning' && event.text) {
    const merged = `${message.reasoning ?? ''}${event.text}`
    return { ...message, turnId, reasoning: merged.slice(-REASONING_MAX) }
  }
  // Décodage d'image (skill look) : même traitement que le raisonnement, dans SON champ — jamais dans
  // `parts`, jamais dans le statut. fix-ok: cause mesurée — sans cette branche, `look-decode` ne
  // correspond à aucun cas du réducteur : `lookDecode` reste `undefined` au lieu de « The cube is red. »
  // (relevé par vitest).
  if (event.kind === 'look-decode' && event.text) {
    const merged = `${message.lookDecode ?? ''}${event.text}`
    return { ...message, turnId, lookDecode: merged.slice(-REASONING_MAX) }
  }
  // Aperçu d'une page React : à part, comme le raisonnement. Pas de borne : la page entière sert,
  // et la réponse qui le remplace l'efface (plus bas).
  if (event.kind === 'apercu' && event.text) {
    return { ...message, turnId, apercu: `${message.apercu ?? ''}${event.text}` }
  }
  const heure = typeof event.at === 'number' ? { at: event.at } : {}
  if (event.kind === 'tests-du-terminal') {
    // Même réduction que le tour enregistré : le direct et le relu ne peuvent pas diverger.
    const { testsDuTerminal } = reduceChatTurn(
      {
        turnId,
        status: message.status,
        parts: message.parts,
        ...(message.testsDuTerminal ? { testsDuTerminal: message.testsDuTerminal } : {})
      },
      { kind: 'tests-du-terminal', tests: lireTestsDuTerminal(event.data), ...heure }
    )
    if (!testsDuTerminal || testsDuTerminal === message.testsDuTerminal) return message
    return { ...message, turnId, testsDuTerminal }
  }
  if (event.kind === 'fichiers-ecrits') {
    // Même réduction que le tour enregistré : le direct et le relu ne peuvent pas diverger.
    const chemins = lireFichiersEcrits(event.data)
    if (!chemins) return message
    const { fichiersEcrits } = reduceChatTurn(
      {
        turnId,
        status: message.status,
        parts: message.parts,
        ...(message.fichiersEcrits ? { fichiersEcrits: message.fichiersEcrits } : {})
      },
      { kind: 'fichiers-ecrits', chemins }
    )
    return { ...message, turnId, ...(fichiersEcrits ? { fichiersEcrits } : {}) }
  }
  let turnEvent: ChatTurnEvent | undefined
  if (event.kind === 'delta' && event.text && event.streamId)
    turnEvent = { kind: 'delta', streamId: event.streamId, text: event.text, ...heure }
  else if (event.kind === 'stream-reset' && event.streamId)
    turnEvent = {
      kind: 'stream-reset',
      streamId: event.streamId,
      ...(event.conclusionSeule ? { conclusionSeule: true as const } : {}),
      ...(event.remplacee ? { remplacee: true as const } : {})
    }
  else if (event.kind === 'think' && event.text)
    turnEvent = {
      kind: 'delta',
      streamId: `fallback:${event.iteration ?? 0}`,
      text: event.text,
      ...heure
    }
  else if (event.kind === 'command' && event.name)
    turnEvent = {
      kind: 'command',
      actionId: event.actionId ?? `action:${message.parts.length}`,
      name: event.name,
      args: event.args,
      ...heure
    }
  else if (event.kind === 'result' && event.name) {
    const matching = [...message.parts]
      .reverse()
      .find(
        (part) =>
          part.kind === 'action' &&
          part.name === event.name &&
          (event.actionId ? part.actionId === event.actionId : part.ok === undefined)
      )
    turnEvent = {
      kind: 'result',
      actionId:
        event.actionId ??
        (matching?.kind === 'action' ? matching.actionId : undefined) ??
        `action:${message.parts.length}`,
      name: event.name,
      ok: event.ok,
      data: event.data
    }
  } else if (event.kind === 'action-progress' && event.actionId && event.text)
    // Signe de vie d'une action longue : il ne resout rien, et le reducteur l'ignore si l'action est
    // deja close (course reelle entre le dernier battement et le verdict).
    turnEvent = { kind: 'progress', actionId: event.actionId, text: event.text }
  else if (event.kind === 'artifact' && event.artifact)
    turnEvent = { kind: 'artifact', artifact: event.artifact }
  else if (event.kind === 'done') turnEvent = { kind: 'done' }
  else if (event.kind === 'error')
    turnEvent = {
      kind: 'failed',
      error: event.text ?? traduireChatFil('modele.erreurInconnue', langueCourante())
    }
  else if (event.kind === 'cancellation') turnEvent = { kind: 'cancelled' }
  if (!turnEvent) return message

  const next = reduceChatTurn(
    {
      turnId,
      status: message.status,
      parts: message.parts,
      ...(message.error ? { error: message.error } : {}),
      ...(message.reponsesRemplacees ? { reponsesRemplacees: message.reponsesRemplacees } : {})
    },
    turnEvent
  )
  const done = next.status !== 'streaming'
  const coutRecu =
    event.kind === 'done' ? (event as { usage?: { costUsd?: unknown } }).usage?.costUsd : undefined
  const coutUsd = typeof coutRecu === 'number' ? coutRecu : message.coutUsd
  return {
    role: 'assistant',
    turnId,
    // Le tour se clôt (done / erreur / annulation) → aucune action ne peut rester « en cours ».
    parts: done ? settleUnresolvedActions(next.parts) : next.parts,
    status: next.status,
    done,
    ...(next.error ? { error: next.error } : {}),
    ...(coutUsd !== undefined ? { coutUsd } : {}),
    // Reçus plus tôt dans le tour : un delta ou la clôture ne doivent pas les effacer.
    ...(message.testsDuTerminal ? { testsDuTerminal: message.testsDuTerminal } : {}),
    ...(message.fichiersEcrits ? { fichiersEcrits: message.fichiersEcrits } : {}),
    ...(next.reponsesRemplacees ? { reponsesRemplacees: next.reponsesRemplacees } : {}),
    // La réponse arrivée (ou le tour clos) remplace l'aperçu. Écrit `undefined` : les appelants
    // FONDENT ce retour dans le message (Object.assign), un champ omis y resterait.
    ...(message.apercu === undefined
      ? {}
      : done
        ? { apercu: undefined }
        : turnEvent.kind === 'delta'
          ? { apercu: apercuApresLaReponse(message.apercu, turnEvent.text) }
          : {})
  }
}

/**
 * Ce qui reste de l'aperçu quand un texte de réponse arrive. Seule SA réponse l'efface : celle qui
 * commence comme lui (tout, ou le début s'il a déjà pris de l'avance). Un AUTRE texte — la ligne de
 * compréhension que l'app calcule en parallèle du modèle (`lectures-du-tour.ts`) — le laisse
 * intact : l'effacer retirait de la page en cours le texte déjà reçu.
 */
function apercuApresLaReponse(apercu: string, recu: string): string | undefined {
  const deja = apercu.trimStart()
  const reponse = recu.trimStart()
  if (reponse.startsWith(deja)) return undefined
  if (deja.startsWith(reponse)) return deja.slice(reponse.length) || undefined
  return apercu
}

/** Libelle du cout d'un tour ; rien quand le fournisseur ne l'a pas chiffre (jamais « 0 $ » invente). */
export function libelleCoutDuTour(coutUsd: number | undefined): string | undefined {
  if (typeof coutUsd !== 'number' || !Number.isFinite(coutUsd) || coutUsd <= 0) return undefined
  return traduireChatFil('modele.coutDuTour', langueCourante(), {
    cout: coutUsd < 0.01 ? coutUsd.toFixed(4) : coutUsd.toFixed(2)
  })
}

interface RuntimeSlot {
  slotId?: string
  provider: string
  modelId: string
  reasoningEffort: string
}

interface RuntimeTopology {
  orchestrator: RuntimeSlot
}

export interface RuntimeModel {
  id: string
  provider: string
  model: string
  label?: string
  /** Capacité du modèle, indépendante de la préférence du fournisseur et de l'effort. */
  supportsFast?: boolean
  reasoningEfforts?: string[]
  defaultReasoningEffort?: string
}

/** Une étape d'orchestration (sous-agent / juge / gate) — fil des sous-agents. */
export type OrchStep = {
  step: 'exec' | 'judge' | 'gate' | string
  provider?: string
  role?: string
  /** Modèle concret du tour — distingue les N membres d'un fan-out (rendu côte à côte). */
  model?: string
  text?: string
  detail?: string
  costUsd?: number
  /**
   * Tokens du tour, tels que remontés par le provider. Le main les envoie déjà dans
   * `OrchestrationStep` ; ils n'étaient simplement pas déclarés ici, donc invisibles à l'affichage —
   * or c'est la seule unité disponible quand le provider ne chiffre pas son coût.
   */
  tokens?: number
  /** Statut du sous-agent — un échec doit se voir (sinon un step raté passe pour réussi). */
  status?: 'completed' | 'failed'
  /** Cause de l'échec (message), affichée quand status==='failed'. */
  error?: string
  /** Raisonnement/thinking du sous-agent, conservé pour post-mortem (rendu repliable). */
  thinking?: string
  /**
   * Enveloppe envoyée au sous-agent. Type PARTAGÉ avec `PipelineChoice.prompt` : le bloc
   * orchestration affiche le MÊME prompt sous sa ligne de phase, et deux déclarations jumelles
   * finiraient par divorcer.
   */
  prompt?: PipelinePrompt
  /** Provenance causale du step — sert à rattacher son prompt à la bonne ligne de pipeline. */
  execution?: { phase?: string }
  /** Preuves d'exécution du tour (diff fichiers, stdout/exit commandes) — rendues inline. */
  evidence?: EvidencePart[]
}

/** Preuve d'exécution telle qu'affichée dans le Chat (miroir renderer de ExecutionEvidence). */
export type EvidencePart = {
  type: string
  kind: string
  ok: boolean
  summary: string
  command?: string
  exitCode?: number
  stdout?: string
  diff?: string
  path?: string
}

/** Un groupe de rendu : soit un step seul, soit un run de membres d'un même fan-out (à comparer). */
export type StepGroup =
  { kind: 'single'; step: OrchStep } | { kind: 'fanout'; key: string; steps: OrchStep[] }

/**
 * Clé de membre de fan-out : un step porteur d'un `model`, rattaché à sa phase (ou au juge).
 * INVARIANT appelant (orchestrator.ts) : deux rounds de fan-out juge consécutifs sont TOUJOURS
 * séparés par un step `gate` (clé nulle) → la clé constante 'judge' ne fusionne jamais deux rounds.
 * Si cet invariant changeait, ajouter un désambiguateur de round à la clé juge.
 */
function fanoutMemberKey(s: OrchStep): string | null {
  if (!s.model) return null // les steps mono (sans model) et synthèse/gate ne groupent pas
  const phase = s.detail?.match(/phase (\w+)/)?.[1]
  if (phase) return `${s.role ?? ''}:${phase}`
  if (s.role === 'judge') return 'judge'
  return null
}

/**
 * Regroupe les membres CONSÉCUTIFS d'un même fan-out (≥2, même clé) pour un rendu côte à côte ;
 * tout le reste (mono, synthèse, gate) reste un step seul. Pur → testable. La synthèse (rôle
 * orchestrateur, clé nulle) sépare naturellement deux phases fan-outées successives.
 */
export function groupSubagentSteps(steps: OrchStep[]): StepGroup[] {
  const out: StepGroup[] = []
  let run: { key: string; steps: OrchStep[] } | null = null
  const flush = (): void => {
    if (!run) return
    if (run.steps.length >= 2) out.push({ kind: 'fanout', key: run.key, steps: run.steps })
    else out.push({ kind: 'single', step: run.steps[0] })
    run = null
  }
  for (const s of steps) {
    const key = fanoutMemberKey(s)
    if (key && run && run.key === key) {
      run.steps.push(s)
      continue
    }
    flush()
    if (key) run = { key, steps: [s] }
    else out.push({ kind: 'single', step: s })
  }
  flush()
  return out
}

/**
 * Détecte la commande composer `/btw <texte>` (« by the way » — orienter sans interrompre).
 * Insensible à la casse ; le corps peut être multi-ligne. `/btwfoo` (pas de frontière) n'est PAS
 * une commande. Pur → testable. `/btw` seul → isBtw avec body vide (traité en no-op côté UI).
 */
export function parseBtw(text: string): { isBtw: boolean; body: string } {
  const m = /^\s*\/btw\b[ \t]*([\s\S]*)$/i.exec(text)
  return m ? { isBtw: true, body: m[1] ?? '' } : { isBtw: false, body: '' }
}

/** Une commande slash proposée dans la palette du composer. */
export interface SlashCommand {
  name: string
  hint: string
  /**
   * Description ENTIÈRE, affichée au survol de la ligne. `hint` n'en garde que la première phrase
   * bornée ; demande utilisateur du 2026-09-26 : « quand je hover un skill je veux voir la full
   * description ». Absente pour une commande sans rien de plus que son libellé.
   */
  description?: string
  /** Texte inséré dans le composer à la sélection (l'utilisateur complète le corps ensuite). */
  insert: string
}

/**
 * Commandes `/` INTÉGRÉES au composer — celles dont le comportement est câblé dans l'interface
 * (ex. `/btw` → parseBtw/submitBtw) et qui n'existent donc pas comme skill sur le disque.
 *
 * Les SKILLS ne sont plus listées ici. Elles l'étaient, et c'était le défaut : une skill ajoutée sur
 * le disque était bien découverte, chargée et invocable, mais restait ABSENTE de la palette — donc
 * invisible, donc réputée morte. Vécu le 2026-08-20 avec `think`/`learn`. La palette se déduit
 * désormais de l'inventaire réel (`skillSlashCommands`), pour qu'une skill future apparaisse seule.
 */
// `/btw` reste FONCTIONNELLE (parseBtw/submitBtw : on peut la taper) mais n'est plus PROPOSÉE dans
// la palette — retrait demandé par l'utilisateur le 2026-08-27. Aucune commande intégrée listée.
export const SLASH_COMMANDS: SlashCommand[] = []

/**
 * Palette « / » : renvoie les commandes à proposer pour l'input courant. Ouverte UNIQUEMENT quand
 * l'input est le TOKEN commande seul (`^/\w*$`, pas de corps) → filtré par préfixe (casse-insensible).
 * Un corps déjà tapé (`/btw x`) ou un texte normal → [] (palette fermée, le parse prend le relais).
 * Pur → testable.
 */
export function matchSlashCommands(
  input: string,
  skills: readonly SlashCommand[] = []
): SlashCommand[] {
  const m = /^\/(\w*)$/.exec(input)
  if (!m) return []
  const prefix = m[1].toLowerCase()
  const vues = new Set<string>()
  return [...SLASH_COMMANDS, ...skills].filter((c) => {
    if (!c.name.startsWith(prefix)) return false
    if (vues.has(c.name)) return false // une skill ne double jamais une commande intégrée
    vues.add(c.name)
    return true
  })
}

/** Longueur au-delà de laquelle une description de skill cesse d'aider et se met à encombrer. */
const HINT_MAX = 90

/**
 * Palette `/` à partir de l'inventaire des skills RÉELLEMENT invocables (celui que le main scanne
 * sur disque). Générique par construction : aucune liste à tenir à jour, une skill ajoutée apparaît
 * au prochain chargement. Les skills DÉSACTIVÉES sont écartées — proposer ce qui ne s'exécutera pas
 * est exactement le mensonge qu'on vient de corriger.
 *
 * Le front-matter `description` est une consigne de déclenchement entière (plusieurs phrases) : on
 * n'en garde que la première, bornée, sinon la palette devient illisible. Pur → testable.
 */
export function skillSlashCommands(
  items: readonly { id: string; description?: string; enabled?: boolean }[]
): SlashCommand[] {
  return (
    items
      .filter((item) => item.enabled !== false && /^[\w-]+$/u.test(item.id))
      .map((item) => {
        const brut = (item.description ?? '').trim()
        const phrase = brut.split(/(?<=\.)\s/u)[0]?.trim() ?? ''
        const hint =
          phrase.length > HINT_MAX ? `${phrase.slice(0, HINT_MAX - 1).trimEnd()}…` : phrase
        return {
          name: item.id,
          hint: hint || 'Skill',
          ...(brut.length > 0 ? { description: brut } : {}),
          insert: `/${item.id} `
        }
      })
      // ALIAS : même skill, entrée courte. Générée depuis la MÊME table que la résolution côté main
      // (`shared/skill-aliases`), sinon la palette proposerait un alias que l'injection ignore.
      .flatMap((cmd) => {
        const aliases = Object.keys(SKILL_ALIASES).filter((a) => SKILL_ALIASES[a] === cmd.name)
        return [
          cmd,
          ...aliases.map((a) => ({
            name: a,
            hint: traduireChatFil('modele.alias', langueCourante(), {
              texte: cmd.hint,
              skill: cmd.name
            }),
            ...(cmd.description
              ? {
                  description: traduireChatFil('modele.alias', langueCourante(), {
                    texte: cmd.description,
                    skill: cmd.name
                  })
                }
              : {}),
            insert: `/${a} `
          }))
        ]
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  )
}

/**
 * Volume de tokens en forme lisible d'un coup d'œil. « 795k » et « 1.0G » se comparent mentalement,
 * « 795000 » et « 1002340000 » non — et c'est un chiffre destiné à faire réagir sur une dérive.
 */
export function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) return `${(tokens / 1_000_000_000).toFixed(1)}G tokens`
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tokens`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k tokens`
  return `${tokens} tokens`
}

/**
 * Récap coût PAR MODÈLE d'un run : somme `costUsd` + nombre d'appels par `model` (steps sans model
 * ignorés). Pur → testable. Sert à voir « Opus vs Codex vs Kimi » dans un run.
 *
 * Rend AUSSI le volume NON CHIFFRÉ, sans quoi le récap mentait. Mesuré le 2026-08-04 sur le journal
 * réel : codex ne remonte aucun `costUsd` — 1 280 appels, 532M de tokens — donc `costUsd ?? 0`
 * affichait « 0.0000 $ » à côté de « ×1280 ». Un zéro se lit « gratuit », et c'est sur ce chiffre qu'on
 * décide. On ne comble pas le trou avec un tarif inventé (un prix sans source tracée serait un faux
 * présenté comme mesuré) : on expose le volume que le montant ne couvre pas.
 *
 * Tri : par TOKENS décroissants, l'unité commune aux deux cas — un modèle qui a englouti 90M tokens
 * doit passer devant un montant connu de 2 centimes. À tokens égaux (ou absents), on retombe sur le
 * coût décroissant, ce qui préserve l'ordre historique.
 */
export function costByModel(steps: OrchStep[]): Array<{
  model: string
  costUsd: number
  count: number
  /** Tokens des appels de ce modèle dont le provider n'a PAS chiffré le coût. */
  unpricedTokens: number
  /** Nombre de ces appels — un provider muet sur tout doit rester visible. */
  unpricedCalls: number
}> {
  const map = new Map<
    string,
    {
      costUsd: number
      count: number
      unpricedTokens: number
      unpricedCalls: number
      tokens: number
    }
  >()
  for (const s of steps) {
    if (!s.model) continue
    const e = map.get(s.model) ?? {
      costUsd: 0,
      count: 0,
      unpricedTokens: 0,
      unpricedCalls: 0,
      tokens: 0
    }
    e.costUsd += s.costUsd ?? 0
    e.count += 1
    e.tokens += s.tokens ?? 0
    if (!Number.isFinite(s.costUsd)) {
      e.unpricedCalls += 1
      e.unpricedTokens += s.tokens ?? 0
    }
    map.set(s.model, e)
  }
  // `tokens` sert au TRI mais ne fait pas partie du contrat rendu : on trie sur les entrées de la map,
  // puis on projette. Évite d'exposer un champ que personne n'affiche.
  return [...map.entries()]
    .sort(([, a], [, b]) => b.tokens - a.tokens || b.costUsd - a.costUsd)
    .map(([model, v]) => ({
      model,
      costUsd: v.costUsd,
      count: v.count,
      unpricedTokens: v.unpricedTokens,
      unpricedCalls: v.unpricedCalls
    }))
}

/** Icône + libellé par type d'étape d'orchestration (affichage temps réel). */
// Libellés lus à l'affichage, dans la langue de l'interface. « gate » est déjà le mot
// anglais : il ne se traduit pas.
export const STEP_META: Record<string, { icon: string; label: string }> = {
  exec: {
    icon: '🤖',
    get label() {
      return traduireChatFil('etape.sousAgent', langueCourante())
    }
  },
  judge: {
    icon: '⚖️',
    get label() {
      return traduireChatFil('etape.juge', langueCourante())
    }
  },
  gate: { icon: '🚦', label: 'gate' }
}

export interface OrchestratorModelOption {
  provider: string
  model: string
  label: string
  reasoningEfforts: string[]
  defaultReasoningEffort?: string
  reasoningEffort?: string
}

export interface OrchestratorModelGroup {
  /** Clé stable de la catégorie éditeur (anthropic, openai, google…). */
  key: string
  /** Libellé d'en-tête affiché (Anthropic, ChatGPT, Google…). */
  label: string
  options: OrchestratorModelOption[]
}

/**
 * Catégorie ÉDITEUR déduite de l'id du modèle. Ordre voulu :
 * Anthropic, puis ChatGPT, puis les autres éditeurs (alpha), puis routes auto, puis divers.
 */
function modelVendor(model: string): { key: string; label: string; rank: number } {
  const id = model.toLowerCase()
  // Les routes auto/* forment LEUR PROPRE catégorie (jamais mélangées à un éditeur),
  // testées AVANT la marque pour que `auto/claude-opus` n'atterrisse pas dans Anthropic.
  const isAuto = id.startsWith('auto') || id.startsWith('custom:') || id.includes('/auto')
  // Seules les catégories « Sélection automatique » et « Autres » se traduisent : les autres
  // libellés sont des noms d'éditeurs ou de produits, les mêmes dans les deux langues.
  if (isAuto)
    return {
      key: 'auto',
      label: traduireChatFil('modele.selectionAuto', langueCourante()),
      rank: 8
    }
  if (id.includes('claude')) return { key: 'anthropic', label: 'Anthropic', rank: 0 }
  if (/gpt|codex|\bo\d/.test(id)) return { key: 'openai', label: 'ChatGPT', rank: 1 }
  if (id.includes('gemini') || id.includes('gemma'))
    return { key: 'google', label: 'Google', rank: 2 }
  if (id.includes('kimi')) return { key: 'moonshot', label: 'Kimi (Moonshot)', rank: 2 }
  if (id.includes('mimo') || id.includes('xiaomi'))
    return { key: 'xiaomi', label: 'Xiaomi', rank: 2 }
  if (id.includes('glm') || id.includes('zai') || id.includes('z-ai'))
    return { key: 'zai', label: 'Z.ai', rank: 2 }
  if (id.includes('llama')) return { key: 'meta', label: 'Meta (Llama)', rank: 2 }
  if (id.includes('qwen')) return { key: 'qwen', label: 'Qwen', rank: 2 }
  if (id.includes('grok')) return { key: 'xai', label: 'xAI (Grok)', rank: 2 }
  if (id.includes('deepseek')) return { key: 'deepseek', label: 'DeepSeek', rank: 2 }
  if (id.includes('mistral')) return { key: 'mistral', label: 'Mistral', rank: 2 }
  return { key: 'other', label: traduireChatFil('modele.autres', langueCourante()), rank: 9 }
}

/**
 * Clé de tri d'un modèle CONCRET dans sa catégorie éditeur : famille puis version,
 * du plus capable/récent au plus ancien. Ex. Opus 4.8 avant Opus 4.5 avant Sonnet.
 */
function modelRecencyKey(model: string): [number, number] {
  const id = model.toLowerCase()
  const family = id.includes('fable')
    ? 5
    : id.includes('opus')
      ? 4
      : id.includes('sonnet')
        ? 3
        : id.includes('haiku')
          ? 2
          : 0
  const version = /(\d+)[._-](\d+)/.exec(id)
  const versionScore = version
    ? Number(version[1]) * 100 + Number(version[2])
    : /(\d+)/.test(id)
      ? Number(/(\d+)/.exec(id)![1]) * 100
      : 0
  return [family, versionScore]
}

/**
 * Clé de FAMILLE d'un modèle : son id privé de tout ce qui n'est qu'une version
 * (numéros, dates, `latest`, `preview`). `claude-opus-4-8` et `claude-opus-4-1` partagent
 * la même clé ; `claude-sonnet-4-5` et `gpt-5-mini` gardent la leur.
 */
function modelFamilyKey(model: string): string {
  return model
    .toLowerCase()
    .replace(/\d+([._-]\d+)*/g, '-')
    .replace(/\b(latest|preview|exp|snapshot)\b/g, '-')
    .replace(/[._\-/\s]+/g, '-')
    .replace(/^-|-$/g, '')
}

/**
 * Fournisseurs dont chaque entrée du catalogue est un modèle à part entière. Le CLI Codex déclare
 * pour le compte `gpt-6-luna` ET `gpt-5.6-luna` ; la clé de famille les fondait en un seul modèle.
 * Leurs entrées restent toutes, la règle « une version par famille » ne vaut que pour les autres.
 */
const FOURNISSEURS_SANS_REDUCTION_DE_VERSION = new Set(['codex'])

/**
 * Ne conserve que la version la PLUS RÉCENTE de chaque famille, par fournisseur.
 * Les fournisseurs de FOURNISSEURS_SANS_REDUCTION_DE_VERSION sont gardés en entier.
 * Le modèle actuellement lié est toujours gardé — sinon le menu perdrait sa propre sélection.
 */
function keepLatestVersionPerFamily(
  options: OrchestratorModelOption[],
  current?: { provider: string; model?: string }
): OrchestratorModelOption[] {
  const meilleur = new Map<string, OrchestratorModelOption>()
  for (const option of options) {
    if (FOURNISSEURS_SANS_REDUCTION_DE_VERSION.has(option.provider)) continue
    const cle = `${option.provider}|${modelFamilyKey(option.model)}`
    const tenant = meilleur.get(cle)
    if (!tenant) {
      meilleur.set(cle, option)
      continue
    }
    // Les snapshots datés (`…-4-20250514`) ne sont PAS des versions : une date de 8 chiffres
    // lue comme un numéro placerait le plus VIEUX modèle en tête. Mesuré sur le catalogue réel.
    const sansDate = (id: string): string => id.replace(/\d{5,}/g, '')
    const a = modelRecencyKey(sansDate(option.model))
    const b = modelRecencyKey(sansDate(tenant.model))
    if (a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])) meilleur.set(cle, option)
  }
  const gardés = new Set(meilleur.values())
  return options.filter(
    (option) =>
      FOURNISSEURS_SANS_REDUCTION_DE_VERSION.has(option.provider) ||
      gardés.has(option) ||
      (current?.provider === option.provider && current?.model === option.model)
  )
}

/** Seuils de coût-équivalent par tour (dérivés de 78k tours réels : p33/p66). */
const COST_EQ_LOW = 18_000
const COST_EQ_HIGH = 47_000

/** Coût-équivalent tokens d'un tour (output ×5, input ×1). */
export function turnCostEq(usage: { inputTokens?: number; outputTokens?: number } | null): number {
  if (!usage) return 0
  return (usage.inputTokens ?? 0) + 5 * (usage.outputTokens ?? 0)
}

/** Palier de coût du DERNIER tour (pastille live) — vert/orange/rouge selon les seuils réels. */
export function costEqTier(costEq: number): { dotClass: string; label: string } {
  const k = Math.round(costEq / 1000)
  const langue = langueCourante()
  if (costEq < COST_EQ_LOW)
    return { dotClass: 'st-ok', label: traduireChatFil('modele.tourLeger', langue, { k }) }
  if (costEq < COST_EQ_HIGH)
    return { dotClass: 'st-warn', label: traduireChatFil('modele.tourMoyen', langue, { k }) }
  return { dotClass: 'st-err', label: traduireChatFil('modele.tourLourd', langue, { k }) }
}

/**
 * Palier de prix d'un modèle (pastille coût du Chat), déduit de l'id.
 * vert = pas cher · orange = moyen · rouge = cher · gris = inconnu (auto/*, non classé).
 * Heuristique par famille — un coût $/token LIVE pourra l'affiner plus tard.
 */
export function modelCostTier(model: string): {
  tier: 'low' | 'mid' | 'high' | 'unknown'
  dotClass: string
  label: string
} {
  const id = model.toLowerCase()
  const isAuto = id.startsWith('auto') || id.startsWith('custom:') || id.includes('/auto')
  const langue = langueCourante()
  if (isAuto)
    return {
      tier: 'unknown',
      dotClass: 'st-neutral',
      label: traduireChatFil('modele.coutVariable', langue)
    }
  if (/opus|gpt-5\.\d+-pro|grok-\d+-reasoning/.test(id))
    return { tier: 'high', dotClass: 'st-err', label: traduireChatFil('modele.cher', langue) }
  if (/haiku|flash|mini|nano|lite|small|8b|7b|scout/.test(id))
    return { tier: 'low', dotClass: 'st-ok', label: traduireChatFil('modele.pasCher', langue) }
  if (/sonnet|gpt-5|gemini-\d|glm|mimo|qwen|deepseek|llama|kimi|fable/.test(id))
    return { tier: 'mid', dotClass: 'st-warn', label: traduireChatFil('modele.coutMoyen', langue) }
  return {
    tier: 'unknown',
    dotClass: 'st-neutral',
    label: traduireChatFil('modele.coutInconnu', langue)
  }
}

/**
 * Sous-tri des routes auto/* du bucket « Sélection automatique » (le regroupement par
 * éditeur est fait en amont par modelVendor). Ordre : Chat → Raisonnement → Code → reste,
 * tier « best » avant « pro ». Retourne [sous-rang, 0] ; libellé puis index tranchent les égalités.
 */
function orchestratorOptionRank(model: string): [number, number] {
  const id = model.toLowerCase()
  const dimension = id.includes('chat') ? 0 : id.includes('reason') ? 1 : id.includes('cod') ? 2 : 3
  const tier = id.includes('best') ? 0 : id.includes('pro') ? 1 : 2
  return [dimension * 10 + tier, 0]
}

export function buildOrchestratorModelGroups(
  models: RuntimeModel[],
  current?: { provider: string; model?: string }
): {
  groups: OrchestratorModelGroup[]
  currentMissing?: OrchestratorModelOption
} {
  // Regroupement par ÉDITEUR (pas par le provider technique).
  const byVendor = new Map<
    string,
    { label: string; rank: number; options: OrchestratorModelOption[] }
  >()
  for (const item of models) {
    // Bruit masqué : les variantes « Sans raisonnement » (no-think/*) n'encombrent plus le menu.
    if (/(^|\/)no-think\//i.test(item.model)) continue
    const option = {
      provider: item.provider,
      model: item.model,
      label: item.label?.trim() || item.model,
      reasoningEfforts: item.reasoningEfforts ?? ['none'],
      defaultReasoningEffort: item.defaultReasoningEffort
    }
    const vendor = modelVendor(item.model)
    const bucket = byVendor.get(vendor.key) ?? {
      label: vendor.label,
      rank: vendor.rank,
      options: []
    }
    // Dédoublonnage par COUPLE (fournisseur, id) et non par id seul : le même id exposé par deux
    // fournisseurs (ex. `claude-opus-4-8` via le CLI ET via l'API) est bien DEUX cibles
    // sélectionnables — la vue « famille » en perdait une, silencieusement, dans le menu comme dans
    // la matrice MODEL × EFFORT. Un couple présent deux fois dans le catalogue reste, lui, unique.
    if (
      !bucket.options.some(
        (entry) => entry.model === option.model && entry.provider === option.provider
      )
    ) {
      bucket.options.push(option)
    }
    byVendor.set(vendor.key, bucket)
  }
  // Éditeurs : plus récent/capable d'abord (Opus 4.8 → 4.7 …). Auto : sous-tri Chat/Code conservé.
  const sortOptions = (
    key: string,
    options: OrchestratorModelOption[]
  ): OrchestratorModelOption[] =>
    options
      .map((option, index) => ({ option, index }))
      .sort((a, b) => {
        if (key === 'auto') {
          const ra = orchestratorOptionRank(a.option.model)
          const rb = orchestratorOptionRank(b.option.model)
          return (
            ra[0] - rb[0] ||
            ra[1] - rb[1] ||
            a.option.label.localeCompare(b.option.label, 'fr', { numeric: true }) ||
            a.index - b.index
          )
        }
        const ka = modelRecencyKey(a.option.model)
        const kb = modelRecencyKey(b.option.model)
        return (
          kb[0] - ka[0] || // famille décroissante (Opus > Sonnet > Haiku)
          kb[1] - ka[1] || // version décroissante (4.8 > 4.7)
          a.option.label.localeCompare(b.option.label, 'fr', { numeric: true }) ||
          a.index - b.index
        )
      })
      .map(({ option }) => option)
  const groups = [...byVendor.entries()]
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      rank: bucket.rank,
      // Les routes auto/* ne sont pas des versions : elles ne se réduisent pas.
      options: sortOptions(
        key,
        key === 'auto' ? bucket.options : keepLatestVersionPerFamily(bucket.options, current)
      )
    }))
    .sort((a, b) => a.rank - b.rank || a.label.localeCompare(b.label, 'fr'))
    .map(({ key, label, options }) => ({ key, label, options }))
  const currentModel = current?.model
  const currentExists =
    currentModel !== undefined &&
    models.some(
      (item) =>
        item.provider === current?.provider &&
        (item.model === currentModel || item.id === currentModel)
    )
  return {
    groups,
    ...(!currentExists && current && currentModel
      ? {
          currentMissing: {
            provider: current.provider,
            model: currentModel,
            label: traduireChatFil('modele.indisponible', langueCourante(), {
              provider: current.provider,
              modele: currentModel
            }),
            reasoningEfforts: []
          }
        }
      : {})
  }
}

interface RuntimeRoleBinding {
  provider: string
  model?: string
  reasoningEffort?: string
}

export interface ChatRuntimeIdentity {
  provider: string
  model: string
  modelLabel: string
  reasoningEffort: string
}

/** Phase en cours d'exécution (avant que l'étape ne soit enregistrée) — avancement live. */
export interface LiveRunPhase {
  step: string
  provider?: string
  role?: string
  model?: string
  reasoningEffort?: string
  /** A4 — phase pipeline (scout/frame/…) pour un libellé live précis. */
  phase?: string
  /**
   * Provenance de la phase, telle que l'orchestrateur l'envoie. `groupId: 'judge:fanout'` dit que
   * plusieurs juges écrivent en même temps : le bloc des juges ne lit pas leur texte mêlé.
   */
  execution?: { groupId?: string }
}

/** Libellé lisible d'une phase de pipeline (A4) — sinon retombe sur le libellé d'étape. */
export function phaseLabel(p: { step: string; phase?: string }): string {
  // Dans la langue de l'interface. « scout », « terrain » et « build » restent tels quels :
  // ce sont les noms des skills, les mêmes dans les deux langues.
  const langue = langueCourante()
  const PHASES: Record<string, string> = {
    scout: 'scout',
    frame: traduireChatFil('phase.cadrage', langue),
    terrain: 'terrain',
    build: 'build',
    clean: traduireChatFil('phase.nettoyage', langue),
    judge: traduireChatFil('phase.juge', langue)
  }
  if (p.phase && PHASES[p.phase])
    return traduireChatFil('phase.sousAgent', langue, { phase: PHASES[p.phase] })
  return STEP_META[p.step]?.label ?? p.step
}

export interface ScopedLiveRun<TStep = unknown> {
  convId: string
  runPath?: string
  task: string
  steps: TStep[]
  status: 'running' | 'green' | 'red'
  /** Phase active (sous-agent/juge/gate) tant qu'elle n'a pas produit son étape. */
  phase?: LiveRunPhase
  /** Texte streamé de la phase en cours (réinitialisé à chaque nouvelle phase/étape). */
  liveText?: string
  /**
   * Activité COURANTE de la phase, hors livrable : « Bash en cours — 2 min 30 s ».
   *
   * Champ SÉPARÉ de `liveText` à dessein. Un battement d'outil n'est pas une partie de la réponse :
   * le mêler au texte le ferait persister puis relire comme du contenu. C'est un état, pas un
   * journal — chaque note remplace la précédente, et la phase qui s'achève l'efface.
   */
  note?: string
}

export type ScopedLiveRunEvent<TStep = unknown> =
  | { type: 'start'; convId: string; runPath?: string; task: string }
  | { type: 'phase'; convId: string; runPath?: string; phase: LiveRunPhase }
  | { type: 'delta'; convId: string; runPath?: string; delta: string }
  | { type: 'note'; convId: string; runPath?: string; note: string }
  | { type: 'step'; convId: string; runPath?: string; step: TStep }
  | { type: 'end'; convId: string; runPath?: string; status: 'green' | 'red' }
  | { type: 'clear'; convId: string; runPath?: string }

export interface RunRequestIdentity {
  id: number
  scope: 'conv' | 'tous'
  convId: string | null
}

export const CHAT_PANE_LIMITS = {
  conversations: { min: 96, max: 480 },
  workflows: { min: 280, max: 760 }
} as const

export function resolveChatRuntimeIdentity(
  topology: RuntimeTopology,
  models: RuntimeModel[],
  role?: RuntimeRoleBinding
): ChatRuntimeIdentity {
  const slot = topology.orchestrator
  if (role) {
    const imported = role.model
      ? models.find(
          (model) =>
            model.provider === role.provider &&
            (model.id === role.model || model.model === role.model)
        )
      : undefined
    return {
      provider: role.provider,
      model: imported?.model ?? role.model ?? 'default',
      modelLabel:
        imported?.label?.trim() ||
        role.model ||
        traduireChatFil('modele.parDefaut', langueCourante(), { provider: role.provider }),
      reasoningEffort: role.reasoningEffort ?? 'auto'
    }
  }
  const imported = models.find(
    (model) => model.id === slot.modelId && model.provider === slot.provider
  )
  return {
    provider: slot.provider,
    model: imported?.model ?? slot.modelId,
    modelLabel: imported?.label?.trim() || imported?.model || slot.modelId,
    reasoningEffort: slot.reasoningEffort
  }
}

export function stripAssistantThinking(text: string): string {
  let sanitized = text

  // Complete blocks, including multiline reasoning.
  sanitized = sanitized.replace(/<think(?:\s[^>]*)?>[\s\S]*?<\/think\s*>/gi, '')
  // A remaining closing tag is orphaned: everything before it is hidden reasoning.
  while (/<\/think\s*>/i.test(sanitized)) {
    sanitized = sanitized.replace(/^[\s\S]*?<\/think\s*>/i, '')
  }
  // An opening tag without its closing tag is a reasoning block still streaming.
  sanitized = sanitized.replace(/<think(?:\s[^>]*)?>[\s\S]*$/gi, '')
  // Do not flash a tag while either boundary itself is arriving token by token.
  sanitized = sanitized.replace(/<t(?:h(?:i(?:n(?:k(?:\s[^>]*)?)?)?)?)?$/i, '')
  sanitized = sanitized.replace(/^[\s\S]*?<\/(?:t(?:h(?:i(?:n(?:k)?)?)?)?)?$/i, '')

  return sanitized
}

export function coalesceAssistantParts(parts: ChatPart[]): ChatDisplayPart[] {
  const compact: ChatDisplayPart[] = []
  /** La ligne « Lecture retenue », rangée en tête à la fin. */
  let lecture: ChatDisplayPart | undefined
  const textParts = parts.filter((part): part is PersistedChatTextPart => part.kind === 'text')
  const continuationPrefixes = markdownCodeContinuationPrefixes(textParts.map((part) => part.text))
  let textIndex = 0
  let pendingText: Array<{ text: string; continuationPrefix?: string; at?: number }> = []
  const flushText = (): void => {
    // Même séparateur que `markdownCodeLineProtection` / `reconcileClosedOrchestrationTextParts` :
    // hydratation et affichage doivent projeter exactement le même flux Markdown.
    const text = stripAssistantThinking(pendingText.map((part) => part.text).join('\n'))
    // La décision de vacuité peut ignorer les espaces, mais la source rendue ne le peut pas : une
    // indentation de quatre espaces est un bloc de code CommonMark et les espaces finaux peuvent
    // appartenir à une preuve. `trim()` changeait donc la sémantique entre hydratation et écran.
    if (text.trim()) {
      const continuationPrefix = pendingText[0]?.continuationPrefix
      // L'heure du bloc fusionne est celle de sa PREMIERE part datee (rail du tour).
      const at = pendingText.find((part) => part.at !== undefined)?.at
      compact.push({
        kind: 'text',
        text,
        ...(continuationPrefix ? { markdownContinuationPrefix: continuationPrefix } : {}),
        ...(at === undefined ? {} : { at })
      })
    }
    pendingText = []
  }
  for (const part of parts) {
    if (part.kind !== 'text') {
      flushText()
      compact.push(part)
      continue
    }
    // La ligne « Lecture retenue » ne se fond pas dans la réponse qui la suit : elle reste un bloc
    // à part pour être repérée d'un coup d'œil. Elle se range TOUJOURS en tête du
    // message : lue en parallèle du modèle, elle peut arriver après le début de sa
    // réponse, qu'elle ne doit ni couper en deux ni suivre. Le texte autour reste d'un seul tenant.
    if (part.streamId === FLUX_LECTURE_RETENUE) {
      textIndex++
      if (part.text.trim() && !lecture)
        lecture = {
          kind: 'text',
          text: part.text.trim(),
          lectureRetenue: true,
          ...(part.at === undefined ? {} : { at: part.at })
        }
      continue
    }
    pendingText.push({
      text: part.text,
      continuationPrefix: continuationPrefixes[textIndex++],
      ...(part.at === undefined ? {} : { at: part.at })
    })
  }
  flushText()
  return lecture ? [lecture, ...compact] : compact
}

export function groupAssistantActivity(parts: ChatPart[]): ChatRenderBlock[] {
  const blocks: ChatRenderBlock[] = []
  for (const part of coalesceAssistantParts(parts)) {
    if (part.kind === 'text' && part.lectureRetenue) {
      blocks.push(part)
      continue
    }
    if (part.kind === 'text') {
      // Retour scout : tableau markdown rangé → le PANNEAU DE SÉLECTION (cases + « Enchaîner
      // (frame) sur la sélection »), pas un tableau en lecture seule.
      //
      // Défaut vécu le 2026-08-18 : ce panneau existait, était branché et testé depuis le 14/08,
      // mais ne s'affichait JAMAIS sur un scout de code — ce `continue` sortait avant de l'essayer,
      // et lui n'acceptait qu'une charge JSON de veille web. La fonctionnalité était donc complète
      // et inatteignable. Un scout dont on ne peut pas cocher les lignes n'avance à rien : la
      // sélection passe donc AVANT le rendu en lecture seule.
      const scoutRows = parseScoutTable(part.text)
      if (scoutRows) {
        // Seul le TABLEAU devient le panneau : le texte avant (le rapport, ses preuves)
        // et après (`CIBLE:`, la clôture) disparaissait avec lui. Le texte d'après ne continue aucun
        // bloc de code ouvert plus haut : il ne reprend pas le préfixe de continuation.
        const autour = texteAutourDuTableauScout(part.text)
        if (autour?.avant.trim()) blocks.push({ ...part, text: autour.avant })
        blocks.push({
          kind: 'candidats-pick',
          candidats: candidatsDepuisScoutTable(scoutRows),
          texteScout: part.text,
          deTableauScout: true
        })
        if (autour?.apres.trim())
          blocks.push({
            kind: 'text',
            text: autour.apres,
            ...(part.at === undefined ? {} : { at: part.at })
          })
        continue
      }
      // Scout de veille : charge utile JSON de candidats → panneau de sélection natif (cases +
      // « Enchaîner (frame) sur la sélection ») — les contrôles ne peuvent pas vivre dans le HTML
      // du modèle, le sanitizeur les refuse par conception (14/08).
      const candidatsAffiches = extraireCandidatsAffiches(part.text)
      if (candidatsAffiches) {
        // Le pavé JSON est retiré du texte affiché : la machine l'a déjà consommé, et le panneau
        // montre tout (dépliable). Le texte restant (synthèse) garde sa place au-dessus.
        const synthese = texteSansChargeJson(part.text)
        if (synthese) blocks.push({ ...part, text: synthese })
        blocks.push({ kind: 'candidats-pick', candidats: candidatsAffiches, texteScout: part.text })
        continue
      }
      // Retour scout (suggestions groupées en markdown) → vrai array de chips cliquables.
      const suggestions = parseScoutSuggestions(part.text)
      if (suggestions) blocks.push({ kind: 'suggestions', groups: suggestions })
      else blocks.push(part)
      continue
    }
    /*
     * LE RUN PARLE LUI-MEME : une orchestration livree qui porte une question garde sa
     * ligne dans le bloc d'activite (son deplie, ses phases) ET ajoute sa carte de decision. Laisser
     * la branche `ask` ci-dessous la prendre aurait fait disparaitre le run du fil au profit de sa
     * seule question.
     */
    if (part.kind === 'action' && part.name === 'orchestrate') {
      const previous = blocks.at(-1)
      if (previous?.kind === 'activity') previous.actions.push(part)
      else blocks.push({ kind: 'activity', actions: [part] })
      const decisionDuRun = parseAskDecision(part)
      if (decisionDuRun)
        blocks.push({
          kind: 'ask-decision',
          decision: decisionDuRun,
          askId: `run:${part.actionId ?? blocks.length}`
        })
      continue
    }
    // Question posee par le modele avec des reponses DECLAREES : elle devient un bloc de DECISION
    // (une ligne par reponse, empilee, dépliable) et non une grille de chips — mesure du 20/08 : la
    // rangee de pilules faisait porter tout le raisonnement au libelle. Le clic renvoie `envoi`,
    // sinon le libelle, comme prompt ordinaire.
    const askDecision = parseAskDecision(part)
    if (askDecision) {
      /*
       * UNE QUESTION REPOSEE REMPLACE LA PRECEDENTE (2026-09-24 : deux fenetres « Ask »
       * identiques). Le controle « question sans lecture » relance le modele, qui lit puis REPOSE la
       * meme question avec des options affinees. L'ancien bloc restait affiche et cliquable. Meme
       * libelle de question dans le meme message = la nouvelle version annule l'ancienne.
       */
      const memeQuestion = normaliserQuestion(askDecision.question)
      const ancienne = blocks.findIndex(
        (bloc) =>
          bloc.kind === 'ask-decision' &&
          normaliserQuestion(bloc.decision.question) === memeQuestion
      )
      if (ancienne >= 0) blocks.splice(ancienne, 1)
      blocks.push({
        kind: 'ask-decision',
        decision: askDecision,
        askId: part.kind === 'action' && part.actionId ? part.actionId : `ask:${blocks.length}`
      })
      continue
    }
    if (part.kind === 'artifact') {
      // Relecture des cartes automatiques déjà enregistrées. Une pièce jointe explicite reste
      // visible, même si elle porte le même nom qu'un fichier du projet.
      const { source, name } = part.artifact
      if (source.tool === 'file_change') {
        const chemin = source.originalPath ?? name
        if (estFichierSource(chemin) || estTableDeTraduction(chemin)) continue
      }
      empilerImage(blocks, part)
      continue
    }
    if (part.kind === 'error') {
      blocks.push(part)
      continue
    }
    const previous = blocks.at(-1)
    if (previous?.kind === 'activity') previous.actions.push(part)
    else blocks.push({ kind: 'activity', actions: [part] })
  }
  /*
   * LA DECISION PASSE EN DERNIER, apres le compte rendu.
   *
   * Le bloc se rendait a la position de l'action dans le flux : le modele appelle `ask` AVANT
   * d'ecrire sa cloture, donc les reponses cliquables apparaissaient AU-DESSUS du « ce qui est fait /
   * ce qu'il reste ». L'utilisateur devait choisir avant d'avoir lu de quoi choisir, puis redescendre.
   * L'ordre du flux est celui de la production ; l'ordre de LECTURE veut le contraire.
   *
   * Un seul bloc est deplace, le dernier : deux questions dans un meme tour resteraient dans leur
   * ordre relatif.
   */
  const derniereDecision = blocks.findLastIndex((bloc) => bloc.kind === 'ask-decision')
  if (derniereDecision >= 0 && derniereDecision < blocks.length - 1) {
    const [decision] = blocks.splice(derniereDecision, 1)
    blocks.push(decision)
  }
  return blocks
}

/** Une photo livrée doit rester visible même juste après une capture de travail. */
function estImageEmpilable(artifact: ChatArtifactPart['artifact']): boolean {
  return !artifact.openInChat && (artifact.kind === 'image' || artifact.kind === 'vector')
}

/**
 * Une image qui SUIT immédiatement une autre image (aucun texte, aucune action affichée entre
 * elles) rejoint sa pile, ou en ouvre une avec elle. Tout autre artefact garde son propre bloc.
 */
function empilerImage(blocks: ChatRenderBlock[], part: ChatArtifactPart): void {
  if (!estImageEmpilable(part.artifact)) {
    blocks.push(part)
    return
  }
  const previous = blocks.at(-1)
  if (previous?.kind === 'artifact-pile') {
    previous.artifacts.push(part.artifact)
    return
  }
  if (previous?.kind === 'artifact' && estImageEmpilable(previous.artifact)) {
    blocks[blocks.length - 1] = {
      kind: 'artifact-pile',
      artifacts: [previous.artifact, part.artifact]
    }
    return
  }
  blocks.push(part)
}

function normaliserQuestion(question: string): string {
  return question.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function isChatNearBottom(
  metrics: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>,
  threshold = 72
): boolean {
  return metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop <= threshold
}

/**
 * L'evenement `scroll` ne dit PAS qui l'a provoque. Pendant qu'un tour streame, la descente
 * automatique bouge `scrollTop` et le contenu grandit dans la meme frame : au moment ou le
 * navigateur livre l'evenement, le bas a deja recule de plus que la tolerance, donc `nearBottom`
 * repond `false`. Prendre cette mesure pour un geste de lecture COUPE le suivi definitivement — le
 * fil s'arrete au milieu de la reponse et le bouton « ↓ Derniere reponse » s'allume alors que le
 * lecteur n'a rien touche (rapporte le 2026-09-01, capture a l'appui).
 *
 * Le discriminant est le SIGNE du deplacement : on ne quitte pas le bas en DESCENDANT. Tant que
 * `scrollTop` ne RECULE pas, un suivi deja actif se poursuit ; seul un recul rend la main au lecteur.
 */
/**
 * SUIVI DU BAS A L'ENVOI. Un envoi TAPE par l'utilisateur ramene toujours en bas : il veut voir sa
 * reponse. Un envoi AUTOMATIQUE (mode auto, vidage de la file, reprise apres surcharge) n'est pas
 * un geste : il garde la position choisie par le lecteur. Avant, `send()` forcait le suivi a chaque
 * envoi, et le fil redescendait tout seul a chaque tour enchaine alors qu'on avait remonte.
 */
export function suiviDuBasApresEnvoi(input: {
  suivaitLeBas: boolean
  envoiAutomatique: boolean
}): boolean {
  return input.envoiAutomatique ? input.suivaitLeBas : true
}

export function doitSuivreLeBas(input: {
  suivaitLeBas: boolean
  precedentTop: number
  top: number
  nearBottom: boolean
}): boolean {
  if (input.nearBottom) return true
  return input.suivaitLeBas && input.top >= input.precedentTop
}

/**
 * FIL MASQUE PENDANT UN TOUR — rattrapage a la REAPPARITION.
 *
 * Defaut MESURE le 2026-09-06 sur l'app vivante (port CDP 9225) : l'agent quitte l'onglet Chat
 * pendant qu'il repond (une commande `navigate`, une skill qui ouvre une autre vue). Le conteneur
 * du fil passe alors a une hauteur de 0. Toutes les descentes du tour s'executent dans le VIDE :
 * sur un element de hauteur nulle, `scrollHeight - clientHeight` vaut 0, donc la descente se croit
 * ARRIVEE. Au retour sur le chat, le fil rouvre a 2293 px du bas, personne ne redescend, et le
 * bouton « ↓ Derniere reponse » ne s'allume meme pas — l'utilisateur doit descendre a la main :
 * « quand je prompt ca met pas la vue sur le dernier message, je suis oblige de scroll down ».
 *
 * Le discriminant est la REAPPARITION : une hauteur qui passe de 0 a une valeur reelle n'est pas un
 * redimensionnement de fenetre, c'est un fil qu'on remontre. On ne rattrape que si le lecteur
 * SUIVAIT le bas — s'il avait choisi de remonter, sa position lui appartient.
 */
export function doitRattraperApresReapparition(input: {
  suivaitLeBas: boolean
  hauteurPrecedente: number
  metrics: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>
}): boolean {
  if (!input.suivaitLeBas) return false
  if (input.hauteurPrecedente > 0 || input.metrics.clientHeight <= 0) return false
  return !isChatNearBottom(input.metrics)
}

type ScrollableChat = Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'> & {
  scrollTo(options: ScrollToOptions): void
}

/**
 * Descend jusqu'au DERNIER message, pas seulement vers le bas connu au moment du clic.
 *
 * Un unique `scrollTo(scrollHeight)` vise une cible périmée : le markdown, les images et les cartes
 * d'activité finissent de se rendre PENDANT l'animation, donc le bas réel s'éloigne et la descente
 * atterrit court. On re-cible donc à chaque frame où la hauteur bouge, et on garantit l'arrivée par
 * un dernier saut sec. Si le lecteur remonte de lui-même entre deux frames, on lui rend la main.
 *
 * DEUX DÉFAUTS MESURÉS le 2026-08-17 (sonde CDP `scripts/cdp-sonde-bloc-cloture.mjs`, fil réel) :
 * pendant un tour qui streame, le fil passait de 887 à 2575 px avec `scrollTop` immobile à **0**, et
 * le bloc de clôture — émis par l'itération de relance, donc tout à la fin — n'apparaissait qu'au
 * message suivant.
 *
 *   1. Une animation `smooth` RELANCÉE à chaque frame où la hauteur bouge n'avance jamais : chaque
 *      `scrollTo` repart d'une vitesse nulle. Un saut d'au moins une hauteur de fenêtre est donc SEC ;
 *      le `smooth` ne sert plus qu'au dernier centimètre, là où il se voit et où il aboutit.
 *   2. Le re-rendu markdown remet `scrollTop` à 0 sous nos pieds, et la garde anti-recul y voyait un
 *      lecteur reprenant la main : la descente était abandonnée sans que rien ne la reprenne. Le
 *      discriminant est la HAUTEUR — un lecteur remonte sur un fil stable, un reset de re-rendu
 *      s'accompagne d'un changement de hauteur.
 */
export function scrollChatToBottom(
  element: ScrollableChat,
  schedule: (callback: () => void) => void = requestAnimationFrame,
  maxFrames = 40,
  /**
   * FILET DE SECOURS — appelé quand la descente s'arrête, avec `false` si elle n'a PAS atteint le bas.
   * Sans lui, un texte tardif resté hors champ était SILENCIEUX : l'appelant se croyait collé au bas,
   * donc il n'armait pas le bouton « ↓ Dernière réponse », et rien ne signalait les 1688 px non lus
   * mesurés le 2026-08-17. Un défaut résiduel doit rester VISIBLE, pas se taire.
   */
  onSettled?: (landed: boolean) => void,
  /**
   * LE LECTEUR A-T-IL PRIS LA MAIN ? Sonde optionnelle, fournie par la vue, qui dit si un GESTE
   * (molette, doigt, clavier, barre de defilement) a eu lieu.
   *
   * Defaut vecu le 2026-09-12 : « quand je clique sur mode auto ca envoie le message mais ca ne
   * scrolle pas ». Pendant la descente, un re-rendu repose le fil quelques pixels plus haut SANS
   * que la hauteur change — le message qui part remplace la carte du tour precedent. Ce recul etait
   * lu comme un geste de lecture : la descente rendait la main en plein vol et allumait le bouton
   * « derniere reponse ». Sans geste declare, un recul vient donc de L'APP, et on re-vise le bas.
   * Sonde absente = comportement d'avant (tout recul rend la main).
   */
  lecteurAPrisLaMain?: () => boolean
  /**
   * REND UN ANNULEUR. Sans lui, l'effet appelant relançait une descente à CHAQUE delta de streaming
   * sans arrêter la précédente : plusieurs boucles vivaient sur le même conteneur, chacune avec son
   * propre `lastTop` et sa propre tolérance de retour-en-haut, et elles se contredisaient frame par
   * frame — c'est le « tout le chat vibre » rapporté le 2026-08-30 juste après l'envoi d'un message.
   */
): () => void {
  let annule = false
  let frames = 0
  let lastHeight = -1
  let lastTop = Number.NEGATIVE_INFINITY
  /**
   * Un re-rendu peut reposer `scrollTop` à 0 SANS changer la hauteur (mise en page recalculée à
   * l'ouverture d'une conversation déjà mesurée) : la garde par la HAUTEUR ne suffit pas, et le fil
   * restait en haut — défaut rapporté le 2026-08-28. Un saut BRUTAL au tout début n'est pas un geste
   * de lecture ; une molette recule progressivement. On tolère donc UN seul retour-à-zéro.
   */
  let retourEnHautTolere = true
  const step = (): void => {
    // Une descente plus récente a pris la main : celle-ci se tait au lieu de lutter contre elle.
    if (annule) return
    // Le fil a été démonté (changement de conversation, fermeture) : plus rien à faire piloter.
    if ('isConnected' in element && element.isConnected === false) return
    const height = element.scrollHeight
    const heightMoved = height !== lastHeight
    const reculBrutalEnHaut = element.scrollTop <= 4 && lastTop > element.clientHeight
    // Un recul accompagne d'un GESTE DECLARE appartient au lecteur, meme si le fil grandit encore
    // (streaming) : sans cela la descente re-visait le bas par-dessus sa molette (2026-09-13).
    if (element.scrollTop < lastTop - 4 && heightMoved && lecteurAPrisLaMain?.() === true) {
      onSettled?.(isChatNearBottom(element))
      return
    }
    if (element.scrollTop < lastTop - 4 && !heightMoved) {
      // AUCUN GESTE DECLARE = ce recul vient de l'app (re-rendu), pas du lecteur : on re-vise le
      // bas au lieu de rendre la main en plein vol. Voir `lecteurAPrisLaMain`.
      const reculDeLApp = lecteurAPrisLaMain !== undefined && !lecteurAPrisLaMain()
      if (!reculDeLApp && (!reculBrutalEnHaut || !retourEnHautTolere)) {
        onSettled?.(isChatNearBottom(element))
        return
      }
      if (reculDeLApp) element.scrollTo({ top: height, behavior: 'auto' })
      retourEnHautTolere = false
      element.scrollTo({ top: height, behavior: 'auto' })
    }
    const isLastFrame = frames >= maxFrames - 1
    if (heightMoved || (isLastFrame && !isChatNearBottom(element))) {
      // TOUJOURS SEC. Une animation `smooth` sur un fil qui grandit encore (envoi d'un message
      // depuis une position remontee, puis streaming) se fait re-cibler a chaque frame : chaque
      // re-ciblage repart d'une vitesse nulle et l'oeil voit une suite de petits sauts — le
      // « clignotement jusqu'en bas » rapporte le 2026-09-03. Un saut instantane n'a pas d'etape
      // intermediaire, donc rien a faire clignoter.
      element.scrollTo({ top: height, behavior: 'auto' })
    }
    lastHeight = height
    lastTop = element.scrollTop
    frames += 1
    if (isLastFrame) onSettled?.(isChatNearBottom(element))
    else schedule(step)
  }
  step()
  return () => {
    annule = true
  }
}

export function clampConversationPaneWidth(width: number): number {
  return Math.round(
    Math.min(
      CHAT_PANE_LIMITS.conversations.max,
      Math.max(CHAT_PANE_LIMITS.conversations.min, width)
    )
  )
}

export function createLiveRunDeltaBatcher<T>(
  apply: (batch: T[]) => void,
  schedule: (flush: () => void) => number,
  cancelScheduled: (handle: number) => void
): {
  enqueue: (event: T) => void
  flush: () => void
  cancel: () => void
} {
  let pending: T[] = []
  let scheduled: number | null = null
  let cancelled = false
  let generation = 0

  const applyPending = (): void => {
    if (cancelled || pending.length === 0) return
    const batch = pending
    pending = []
    apply(batch)
  }
  const flush = (): void => {
    if (scheduled !== null) cancelScheduled(scheduled)
    scheduled = null
    generation += 1
    applyPending()
  }

  return {
    enqueue(event) {
      if (cancelled) return
      pending.push(event)
      if (scheduled === null) {
        const scheduledGeneration = ++generation
        scheduled = schedule(() => {
          if (scheduledGeneration !== generation) return
          scheduled = null
          applyPending()
        })
      }
    },
    flush,
    cancel() {
      cancelled = true
      pending = []
      generation += 1
      if (scheduled !== null) cancelScheduled(scheduled)
      scheduled = null
    }
  }
}

export function reduceScopedLiveRuns<TStep>(
  current: Record<string, ScopedLiveRun<TStep>>,
  event: ScopedLiveRunEvent<TStep>
): Record<string, ScopedLiveRun<TStep>> {
  if (event.type === 'start') {
    return {
      ...current,
      [event.convId]: {
        convId: event.convId,
        runPath: event.runPath,
        task: event.task,
        steps: [],
        status: 'running'
      }
    }
  }

  const existing = current[event.convId]
  if (!existing || (event.runPath && existing.runPath && event.runPath !== existing.runPath)) {
    return current
  }
  if (event.type === 'phase') {
    // Nouvelle phase → on repart d'un texte streamé vierge, et l'activité de l'ancienne s'efface.
    return {
      ...current,
      [event.convId]: { ...existing, phase: event.phase, liveText: '', note: undefined }
    }
  }
  if (event.type === 'delta') {
    return {
      ...current,
      [event.convId]: { ...existing, liveText: (existing.liveText ?? '') + event.delta }
    }
  }
  if (event.type === 'note') {
    // REMPLACE : un battement toutes les 30 s pendant un quart d'heure empilerait trente lignes,
    // alors qu'on ne veut que l'état courant.
    return { ...current, [event.convId]: { ...existing, note: event.note } }
  }
  if (event.type === 'step') {
    // L'étape est enregistrée → phase active, texte streamé ET activité sont terminés.
    return {
      ...current,
      [event.convId]: {
        ...existing,
        steps: [...existing.steps, event.step],
        phase: undefined,
        liveText: undefined,
        note: undefined
      }
    }
  }
  if (event.type === 'end') {
    return {
      ...current,
      [event.convId]: { ...existing, status: event.status, phase: undefined, liveText: undefined }
    }
  }
  /**
   * `clear` n'efface QUE ce qui tourne encore.
   *
   * Un run TERMINÉ porte le fil de ses sous-agents, et ce fil est la preuve de ce qui a été fait : rien
   * d'autre ne le tient côté UI — `RunSummary` (`main/dashboards/runs.ts`) n'a pas de steps. Le chat
   * planifiait un `clear` 4 s après la fin, en croyant que le run « rejoignait la liste » : il
   * disparaissait. Le site de dispatch a été supprimé, et cette garde rend l'invariant STRUCTUREL plutôt
   * que dépendant de la promesse de ne plus appeler la fonction.
   * Un nouveau run dans la même conversation remplace l'entrée par `start` — la mémoire ne grossit pas.
   */
  const existant = current[event.convId]
  if (existant && existant.status !== 'running') return current
  const next = { ...current }
  delete next[event.convId]
  return next
}

export function isRunRequestCurrent(
  requested: RunRequestIdentity,
  current: RunRequestIdentity
): boolean {
  return (
    requested.id === current.id &&
    requested.scope === current.scope &&
    requested.convId === current.convId
  )
}

/**
 * BASCULE DE CONVERSATION — le premier `scroll` n'est pas un geste de lecture.
 *
 * Ouvrir une autre conversation remplace tout le contenu du fil : le navigateur emet alors un
 * evenement `scroll` (position ecretee, hauteur qui change) AVANT que la descente vers le bas ne
 * demarre. Mesure au `scrollTop` de l'ancien fil, `nearBottom` repond `false` : le bouton
 * « ↓ Dernier message » s'allumait le temps d'une frame puis disparaissait — le CLIGNOTEMENT
 * rapporte le 2026-09-02 (« parfois »), residuel apres le correctif qui ne traitait que
 * l'etat herite, pas cet evenement fantome.
 *
 * Tant que la bascule n'a pas atterri, un defilement que le LECTEUR n'a pas provoque n'a donc
 * aucune valeur d'intention. Le moindre geste (molette, doigt, clavier) rend la main immediatement.
 */
export function doitIgnorerDefilementDeBascule(input: {
  basculeEnCours: boolean
  gesteLecteur: boolean
}): boolean {
  return input.basculeEnCours && !input.gesteLecteur
}

/**
 * LE FIL QUI REMONTE PENDANT LA FRAPPE (rapporte le 2026-09-03).
 *
 * La barre de saisie grandit a chaque ligne tapee (auto-hauteur jusqu'a 180 px), et la palette
 * `/`, l'echo de portee ou un message de dictee peuvent apparaitre. Comme le fil (`.chat-scroll`,
 * `flex: 1`) partage la colonne avec cette barre, chaque grossissement RETRECIT la fenetre de
 * lecture. Le navigateur, lui, conserve `scrollTop` : le haut du contenu ne bouge pas, donc c'est
 * le BAS qui sort du champ — vu de l'utilisateur, la conversation « remonte » toute seule alors
 * qu'il n'a fait que taper.
 *
 * La compensation est arithmetique : le fil doit reculer de EXACTEMENT ce que la fenetre a perdu,
 * pour que la ligne du bas reste la meme. On ne compense QUE quand le lecteur suivait le bas —
 * s'il lisait plus haut, sa position lui appartient — et jamais au-dela du bas reel.
 */
export function compenserRetrecissementDuFil(input: {
  suivaitLeBas: boolean
  hauteurPrecedente: number
  metrics: Pick<HTMLElement, 'scrollTop' | 'clientHeight' | 'scrollHeight'>
}): number | null {
  const { clientHeight, scrollHeight, scrollTop } = input.metrics
  const perdu = input.hauteurPrecedente - clientHeight
  if (!input.suivaitLeBas || perdu <= 0) return null
  const cible = Math.min(scrollTop + perdu, Math.max(scrollHeight - clientHeight, 0))
  return cible > scrollTop ? cible : null
}

/* ---------- DENSITE DE LA LISTE DES CONVERSATIONS ---------- */

/**
 * Trois crans d'affichage de la liste, du plus serre au plus bavard. Demande du 2026-09-17 :
 * « il devrait exister plusieurs type d'affichage de la liste des conversations, plus reduite
 * comme claude code et detaille comme celle-la ».
 *
 * Le rendu serre EXISTAIT deja dans la feuille de style, mais il n'etait atteignable qu'en tirant
 * la colonne sous 170 px — densite et largeur etaient le MEME reglage. Ces trois crans en font un
 * choix explicite, independant de la largeur, et memorise comme elle.
 */
export const DENSITES_CONVERSATION = ['compact', 'normal', 'detail'] as const
export type DensiteConversation = (typeof DENSITES_CONVERSATION)[number]

/** Cran par defaut : celui d'AVANT ce reglage — personne ne doit voir sa liste changer sans l'avoir demande. */
export const DENSITE_CONVERSATION_DEFAUT: DensiteConversation = 'detail'

/** Valeur relue du stockage local : tout ce qui n'est pas un cran connu retombe sur le defaut. */
export function lireDensiteConversations(brut: string | null | undefined): DensiteConversation {
  return DENSITES_CONVERSATION.includes(brut as DensiteConversation)
    ? (brut as DensiteConversation)
    : DENSITE_CONVERSATION_DEFAUT
}

/** Rotation du bouton unique : compact → normal → detaille → compact. */
export function densiteSuivante(courante: DensiteConversation): DensiteConversation {
  const index = DENSITES_CONVERSATION.indexOf(courante)
  return DENSITES_CONVERSATION[(index + 1) % DENSITES_CONVERSATION.length]
}

/** Nom lisible du cran — sert l'infobulle ET le lecteur d'ecran, donc jamais un mot de mecanique. */
export function libelleDensite(densite: DensiteConversation): string {
  const langue = langueCourante()
  if (densite === 'compact') return traduireChatFil('densite.compacte', langue)
  if (densite === 'normal') return traduireChatFil('densite.normale', langue)
  return traduireChatFil('densite.detaillee', langue)
}

/**
 * Traits de l'icone du bouton, en coordonnees d'un carre de 16 : plus le cran est serre, plus il y
 * a de lignes. L'icone DIT donc le cran courant sans texte.
 */
export function traitsDensite(densite: DensiteConversation): number[] {
  if (densite === 'compact') return [1.9, 5.3, 8.7, 12.1]
  if (densite === 'normal') return [2.6, 7.2, 11.8]
  return [3.6, 8.6]
}
