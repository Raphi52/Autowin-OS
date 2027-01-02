import { avancerLesEtapes } from '../../../shared/etapes-du-tour'
import {
  REASONING_MAX,
  type ChatTurnStatus,
  type PipelineChoice,
  type PipelinePrompt
} from '../../../shared/chat-turn'
import { langueCourante } from '../langue'
import { traduireChatFil } from '../textes-ecrans/chat-fil'
import { SKILL_ALIASES } from '../../../shared/skill-aliases'
import { estArretParStop } from '../../../shared/arret-par-stop'
import type { ChatPart, HydratedAssistantMessage } from './chat-view-types'

// Point d'entrée conservé pour la vue, les lecteurs de réponses et les autres écrans.
export type { PipelineChoice, PipelinePrompt }
export type {
  AssistantPilotEvent,
  ChatActionPart,
  ChatArtifactPart,
  ChatErrorPart,
  ChatPart,
  ChatTextPart,
  GenresAbsentsDeKind,
  HydratedAssistantMessage,
  StoredAssistantMessage
} from './chat-view-types'
export {
  fondreLotDEvenementsPilote,
  hydrateStoredAssistant,
  reduceAssistantPilotEvent,
  settleIfDone,
  settleUnresolvedActions
} from './chat-view-evenements'
export {
  coalesceAssistantParts,
  groupAssistantActivity,
  stripAssistantThinking,
  type ChatActivityBlock,
  type ChatArtifactPileBlock,
  type ChatAskDecisionBlock,
  type ChatCandidatsPickBlock,
  type ChatRenderBlock,
  type ChatSuggestionsBlock
} from './chat-view-activites'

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
 * RANGE une note d'étape (« Étape #2 en cours · … ») sous la phase qui l'a émise, sur l'orchestration
 * ENCORE EN COURS du tour. Un run rattaché après un redémarrage n'a plus aucune ligne de phase : la
 * première étape reçue ouvre la sienne, sinon la liste resterait invisible jusqu'à la phase suivante.
 */
export function noterEtapeDePipeline(
  parts: ChatPart[],
  note: string,
  phase: string | undefined,
  maintenant: number
): ChatPart[] {
  for (let i = parts.length - 1; i >= 0; i--) {
    const part = parts[i]
    if (part.kind !== 'action' || part.name !== 'orchestrate') continue
    if (part.ok !== undefined || part.interrupted) return parts
    const deja = part.pipeline?.length ? part.pipeline : [phase ? { phase } : {}]
    // Plusieurs agents sous une même phase : leurs étapes sont signées, elles tiennent ensemble sur la
    // dernière ligne de la phase.
    const index = phase ? deja.findLastIndex((ligne) => ligne.phase === phase) : deja.length - 1
    if (index < 0) return parts
    const avant = deja[index].etapes ?? []
    const etapes = avancerLesEtapes(avant, note, maintenant)
    if (etapes === avant) return parts
    const suite = parts.slice()
    suite[i] = {
      ...part,
      pipeline: deja.map((ligne, rang) => (rang === index ? { ...ligne, etapes } : ligne))
    }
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
// la palette — retrait demandé par l'utilisateur le 2026-08-27.
export const SLASH_COMMANDS: SlashCommand[] = [
  {
    name: 'council',
    insert: '/council ',
    get hint() {
      return traduireChatFil('council.palette', langueCourante())
    }
  }
]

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
    const nom = c.name.toLowerCase()
    if (!nom.startsWith(prefix)) return false
    if (vues.has(nom)) return false // une skill ne double jamais une commande intégrée
    vues.add(nom)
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

/** Le modèle d'un fil retrouvé dans le catalogue, par son nom ou par son identifiant. */
export function dansLeCatalogue(
  modele: { provider: string; model?: string } | null,
  catalog: readonly RuntimeModel[]
): RuntimeModel | undefined {
  if (!modele?.model) return undefined
  return catalog.find(
    (item) =>
      item.provider === modele.provider && (item.model === modele.model || item.id === modele.model)
  )
}

/**
 * Le menu du modèle reste-t-il fermé au clic ? Pendant un tour, il s'ouvre encore s'il porte des comptes :
 * seul le modèle est alors verrouillé.
 */
export function menuDuModeleFerme(etat: {
  busy: boolean
  pending: boolean
  models: readonly RuntimeModel[]
  comptes?: { accounts: readonly unknown[] }
}): boolean {
  return (etat.busy && !etat.comptes?.accounts.length) || etat.pending || etat.models.length === 0
}

/** Le modèle du catalogue, sous la forme que `changerModeleDuFil` et le sélecteur attendent. */
export function optionDuCatalogue(item: RuntimeModel): OrchestratorModelOption {
  return {
    provider: item.provider,
    model: item.model,
    label: item.label?.trim() || item.model,
    reasoningEfforts: item.reasoningEfforts ?? ['none'],
    defaultReasoningEffort: item.defaultReasoningEffort
  }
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
    const option = optionDuCatalogue(item)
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
/** Images de suite sans mouvement avant que la descente cesse de demander chaque image. */
const IMAGES_STABLES_AVANT_VEILLE = 3
/** Une veille remplace ce nombre d'images : la fenêtre surveillée garde la même durée. */
const IMAGES_PAR_VEILLE = 3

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
  lecteurAPrisLaMain?: () => boolean,
  /**
   * LE FIL NE BOUGE PLUS : on le regarde toutes les 50 ms au lieu de chaque image. Demander une image
   * fait recalculer le style de toute la page, atomes animés compris. Mesuré le 2026-12-27, sept fils
   * en cours : 5 à 6 ms par recalcul, deux par image, pendant 40 images à chaque morceau de texte reçu.
   */
  veiller: (callback: () => void) => void = (callback) => void setTimeout(callback, 50)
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
  let imagesStables = 0
  const step = (): void => {
    // Une descente plus récente a pris la main : celle-ci se tait au lieu de lutter contre elle.
    if (annule) return
    // Le fil a été démonté (changement de conversation, fermeture) : plus rien à faire piloter.
    if ('isConnected' in element && element.isConnected === false) return
    const height = element.scrollHeight
    const heightMoved = height !== lastHeight
    const immobile = !heightMoved && element.scrollTop === lastTop
    imagesStables = immobile ? imagesStables + 1 : 0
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
    if (isLastFrame) {
      onSettled?.(isChatNearBottom(element))
      return
    }
    const enVeille = imagesStables >= IMAGES_STABLES_AVANT_VEILLE
    // Jamais au-delà de la dernière image : c'est elle qui garantit l'atterrissage.
    frames = enVeille ? Math.min(frames + IMAGES_PAR_VEILLE, maxFrames - 1) : frames + 1
    if (enVeille) veiller(step)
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

/** Cran par defaut : les lignes serrees de « Ma vue », une par fil (2026-12-17). */
export const DENSITE_CONVERSATION_DEFAUT: DensiteConversation = 'compact'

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
