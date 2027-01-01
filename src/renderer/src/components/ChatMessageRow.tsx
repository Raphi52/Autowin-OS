/**
 * Ligne de message du fil (bulle utilisateur / assistant) et ses satellites, extraits de
 * `ChatView.tsx` (levier « découpe »). Déplacement PUR : aucune ligne de logique modifiée.
 *
 * Ce module est volontairement PROP-DRIVEN : il ne connaît ni l'état du composer, ni la file, ni
 * l'IPC. C'est ce qui rend tenable l'invariant perf « composer change ≠ re-render des lignes »
 * (comparateur data-only en bas de fichier).
 */
import { Glyphe, IconeGeste } from '../apparence/icones'
import { tourRefusePourAutoLancer } from './veille-candidats-message'
import React, { Fragment, memo, Profiler, useRef, useState } from 'react'
import { langueCourante } from '../langue'
import { traduireChatFil, useTextesChatFil } from '../textes-ecrans/chat-fil'
import { noterRenduMessage, tailleDuMessage } from './rendu-long'
import { BarriereErreur } from './BarriereErreur'
import { promptDuClic } from './bouton-prompt-html'
import { Markdown } from './Markdown'
import { MessageDuFil, identiteDeLaReponse } from './message-du-fil'
import { SuggestionGrid } from './SuggestionGrid'
import {
  CandidatsPickPanel,
  type ChoisirPistes,
  type IssuePlanDeSelection
} from './CandidatsPickPanel'
import { AskDecisionBlock } from './AskDecision'
import { AvisReglagePublication } from './AvisReglagePublication'
import { JugesPanel, JugesPanelEnDirect } from './JugesPanel'
import { ArtifactPreview } from './ArtifactPreview'
import { ArtifactPile } from './ArtifactPile'
import { AssistantActivityGroup } from './ChatView.parts'
import { anciensBilansRemplaces, clotureEnDernier } from './cloture-en-dernier'
import { CheckIcon, CopyIcon, EditIcon, ForkIcon, InspectIcon, RewindIcon } from './chat-view-icons'
import type { PersistedReponseRemplacee } from '../../../shared/chat-turn'
import { formatFileSize } from './chat-attachments'
import { formaterHeure, formaterHeureComplete, formaterHeureMessage } from './heure-message'
import {
  groupAssistantActivity,
  libelleCoutDuTour,
  type ChatErrorPart,
  type ChatPart,
  type ChatRenderBlock
} from './chat-view-model'
import {
  instantDuBloc,
  natureDuBloc,
  placeDeLaReponse,
  type NatureDuNoeud
} from './rail-du-tour'
import { bilanDuTour, formaterBilan } from './bilan-tour'
import { LigneDesPreuves } from './PreuvesDuTour'
import { estErreurAuthExpiree } from './erreur-auth'
import type { TerminalStatus } from './chat-resume-refine'
import type { AttachmentMeta, DirectiveReceipt, Msg } from './chat-view-types'
import type { InspectTurnTarget } from '../observatory-focus'
import type { ChatArtifact } from '../../../shared/artifacts'
import type { SelectionAPlanifier } from '../../../shared/plan-de-lots'
import { SuiviReparation } from './SuiviReparation'
import type { SuiviReparation as Suivi } from './chat-message-keys'
import { porteLAvisDuReglage, proposeDePublier } from '../../../shared/echec-publication'
import { ceQuiAEteCompris, FLUX_LECTURE_RETENUE } from '../../../shared/lecture-retenue'
import { Spinner } from './Spinner'
import { ThinkingBlock } from './ThinkingBlock'
import { LookDecodeBlock } from './LookDecodeBlock'

/** Le texte de la ligne « compréhension » : ce que l'agent a compris, en clair et en gras, seul. */
function LigneDeLaLectureRetenue({ texte }: { texte: string }): React.JSX.Element {
  return (
    <span className="msg-lecture-texte">
      <strong className="msg-lecture-sens">{ceQuiAEteCompris(texte)}</strong>
    </span>
  )
}

/** Le texte COPIABLE d'un message : la bulle utilisateur, ou tout le texte rendu par l'agent. */
function texteCopiable(message: Msg): string {
  if (message.role === 'user') return message.content ?? ''
  return message.parts
    .filter((part): part is Extract<ChatPart, { kind: 'text' }> => part.kind === 'text')
    .map((part) => part.text)
    .join('\n')
    .trim()
}

/**
 * Bouton « copier ce message » — pose le texte du message dans le presse-papier et confirme par une
 * coche pendant 1,5 s. Demande utilisateur du 2026-09-12 : il vit A COTE du bouton brancher.
 */
export function CopyMessageButton({ message }: { message: Msg }): React.JSX.Element | null {
  const { t } = useTextesChatFil()
  const [copie, setCopie] = React.useState(false)
  const texte = texteCopiable(message)
  if (!texte) return null
  return (
    <button
      type="button"
      className="msg-turn-icon"
      data-testid="copy-message"
      title={t('message.copier.titre')}
      aria-label={t('message.copier')}
      onClick={() => {
        void navigator.clipboard?.writeText(texte).then(
          () => {
            setCopie(true)
            setTimeout(() => setCopie(false), 1500)
          },
          () => setCopie(false)
        )
      }}
    >
      {copie ? <CheckIcon /> : <CopyIcon />}
    </button>
  )
}

/**
 * Un texte MIS DE CÔTÉ dit qu'il attend, et POURQUOI : le refus d'injection est voulu,
 * jamais un échec. Sans motif (app principale plus ancienne), on dit seulement ce qui est sûr.
 */
function libelleAttente(receipt: DirectiveReceipt): string {
  const langue = langueCourante()
  if (receipt.attenteMotif === 'commande' && receipt.commande)
    return traduireChatFil('message.attente.commande', langue, { commande: receipt.commande })
  if (receipt.attenteMotif === 'lot') return traduireChatFil('message.attente.lot', langue)
  if (receipt.attenteMotif === 'lot-quota')
    return traduireChatFil('message.attente.lotQuota', langue)
  if (receipt.attenteMotif === 'hors-tour')
    return traduireChatFil('message.attente.horsTour', langue)
  return traduireChatFil('message.attente.defaut', langue)
}

export function DirectiveReceiptRow({
  receipt,
  onAnnuler
}: {
  receipt: DirectiveReceipt
  /**
   * Retire de la file un texte qui attend la fin du tour (2026-11-03) : sans lui, seul
   * Stop l'en sortait, en coupant aussi le tour en cours. Offert aux deux statuts qui sont EN FILE.
   */
  onAnnuler?: (receipt: DirectiveReceipt) => void
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  const enFile = receipt.status === 'attente' || receipt.status === 'failed'
  return (
    <div className={`msg user directive-receipt is-${receipt.status}`}>
      {/* Plus de libelle « Toi » (2026-10-11) ; l'etat de l'envoi, lui, reste. */}
      <div className="msg-meta">
        <span className="directive-receipt-status" role="status">
          {receipt.status === 'sending' ? (
            <>
              <Spinner />{' '}
              {receipt.reponse
                ? t('message.recu.reponseEnvoi')
                : t('message.recu.orientationEnvoi')}
            </>
          ) : receipt.status === 'sent' ? (
            receipt.reponse ? (
              <Glyphe>{t('message.recu.repondu')}</Glyphe>
            ) : (
              // Pas « dans sa prochaine réponse » : l'orientation n'entre qu'à la fin de l'appel
              // en cours, et le texte suivant n'y répond pas (tour cdbc9802, 93 s).
              <Glyphe>{t('message.recu.recue')}</Glyphe>
            )
          ) : receipt.status === 'differee' ? (
            <Glyphe>{t('message.recu.differee')}</Glyphe>
          ) : receipt.status === 'attente' ? (
            <Glyphe>{libelleAttente(receipt)}</Glyphe>
          ) : (
            <Glyphe>{t('message.recu.erreur')}</Glyphe>
          )}
        </span>
        {enFile && onAnnuler && (
          <button
            type="button"
            className="directive-receipt-annuler"
            data-testid="annuler-envoi-en-attente"
            title={t('message.attente.annuler.titre')}
            onClick={() => onAnnuler(receipt)}
          >
            <Glyphe>{t('message.attente.annuler')}</Glyphe>
          </button>
        )}
      </div>
      <div className="msg-body" dir="auto">
        {receipt.text}
      </div>
    </div>
  )
}

const ERROR_CAUSE_LABEL = {
  send: 'erreur.cause.envoi',
  turn: 'erreur.cause.tour'
} as const satisfies Record<ChatErrorPart['cause'], Parameters<typeof traduireChatFil>[0]>

/**
 * Rendu DÉDIÉ d'une erreur de tour. Une erreur n'est pas du contenu : elle est annoncée
 * (`role="alert"`), sa CAUSE est nommée, et elle porte sa propre sortie de secours — l'ancien
 * `⚠️ …` texte n'offrait aucune des trois.
 */
export function ChatErrorBlock({
  part,
  retryPrompt,
  bilan,
  onResend,
  onRefineResume,
  onLogin
}: {
  part: ChatErrorPart
  retryPrompt?: string
  /**
   * Ce que le tour a accompli AVANT de s'arreter. Sans lui, un arret se lit comme un echec total :
   * vecu le 2026-08-19, deux commits etaient dans `main` et l'ecran ne montrait que « budget duree
   * depasse ». Le travail vivait dans les parts du meme message — il n'y avait qu'a le dire.
   */
  bilan?: string
  onResend?: (prompt: string) => void
  onRefineResume?: (prompt: string, status: TerminalStatus, reason?: string | null) => void
  /** Ouvre le login du provider. Seul levier utile quand la session a expire. */
  onLogin?: () => void
}): React.JSX.Element {
  const { t } = useTextesChatFil()
  // SESSION EXPIREE : renvoyer ou reprendre echouerait a l'identique. On n'offre que le login.
  const authExpiree = estErreurAuthExpiree(part.message)
  return (
    <div className="msg-error" role="alert" data-cause={part.cause}>
      <span className="msg-error-cause">
        <Glyphe>⚠️</Glyphe> {t(ERROR_CAUSE_LABEL[part.cause])}
      </span>
      <span className="msg-error-message">{part.message}</span>
      {bilan && (
        <span className="msg-error-bilan" data-testid="erreur-bilan">
          {bilan}
        </span>
      )}
      {authExpiree && onLogin ? (
        <span className="msg-error-actions">
          <button
            type="button"
            className="msg-error-action"
            data-testid="error-login"
            title={t('erreur.reconnexion.titre')}
            onClick={onLogin}
          >
            <Glyphe>{t('erreur.reconnexion')}</Glyphe>
          </button>
        </span>
      ) : (
        retryPrompt &&
        (onResend || onRefineResume) && (
          <span className="msg-error-actions">
            {onResend && (
              <button
                type="button"
                className="msg-error-action"
                title={t('erreur.renvoyer.titre', { prompt: retryPrompt })}
                onClick={() => onResend(retryPrompt)}
              >
                <Glyphe>{t('erreur.renvoyer')}</Glyphe>
              </button>
            )}
            {onRefineResume && (
              <button
                type="button"
                className="msg-error-action"
                data-testid="error-refine"
                title={t('erreur.preciser.titre')}
                onClick={() => onRefineResume(retryPrompt, 'failed', part.message)}
              >
                <Glyphe>{t('erreur.preciser')}</Glyphe>
              </button>
            )}
          </span>
        )
      )}
    </div>
  )
}

/**
 * Motif d'échec RÉEL du tour, pour l'injecter dans la reprise « en précisant ». Deux sources,
 * dans l'ordre : la part d'erreur structurée (chemin courant) puis l'ancien `⚠️ …` texte, qui
 * reste présent dans les conversations DÉJÀ persistées.
 */
function terminalFailureReason(message: Msg): string | undefined {
  if (message.role !== 'assistant') return undefined
  for (const part of message.parts) {
    if (part.kind === 'error') return part.message
  }
  for (const part of message.parts) {
    if (part.kind === 'text' && part.text.trimStart().startsWith('⚠️'))
      return part.text.replace('⚠️', '').trim() || undefined
  }
  return undefined
}

type AssistantTimelineItem =
  | { kind: 'parts'; parts: ChatPart[] }
  | { kind: 'receipt'; receipt: DirectiveReceipt }
  | { kind: 'remplacee'; reponse: PersistedReponseRemplacee }

/**
 * Clé d'un point du rail : celle que portait le bloc avant le rail. Une question `ask` garde
 * l'identité de son action (son verrou « déjà répondu » ne doit pas repartir à zéro), une image
 * celle de son fichier ; le reste, son rang.
 */
function cleDuBloc(part: ChatRenderBlock, index: number): string {
  if (part.kind === 'ask-decision') return `ask-${part.askId}`
  if (part.kind === 'artifact') return part.artifact.id
  if (part.kind === 'artifact-pile') return `pile-${part.artifacts[0].id}`
  return String(index)
}

function splitAssistantTimeline(
  parts: ChatPart[],
  receipts: DirectiveReceipt[],
  remplacees: readonly PersistedReponseRemplacee[],
  termine: boolean
): AssistantTimelineItem[] {
  // Une consigne arrivée pendant le tour peut légitimement avoir sa propre réponse.
  const sansRepere = receipts.length === 0 && remplacees.length === 0
  const anciens = termine && sansRepere ? anciensBilansRemplaces(parts) : undefined
  if (sansRepere && !anciens?.size) return [{ kind: 'parts', parts }]
  // Un recu SANS point d accroche (la reponse n affichait encore rien) passe EN DERNIER : sinon
  // le message tape pendant un travail s affichait AU-DESSUS du bloc en cours (2026-09-01).
  const rang = function (receipt: DirectiveReceipt): number {
    return receipt.afterPartIndex < 0 ? Number.MAX_SAFE_INTEGER : receipt.afterPartIndex
  }
  const ordered = receipts
    .slice()
    .sort(
      (left, right) =>
        rang(left) - rang(right) ||
        (left.afterTextOffset ?? Number.MAX_SAFE_INTEGER) -
          (right.afterTextOffset ?? Number.MAX_SAFE_INTEGER) ||
        left.id - right.id
    )
  const timeline: AssistantTimelineItem[] = []
  let pendingParts: ChatPart[] = []
  let receiptIndex = 0
  const flushParts = (): void => {
    if (pendingParts.length === 0) return
    timeline.push({ kind: 'parts', parts: pendingParts })
    pendingParts = []
  }
  const appendReceipt = (receipt: DirectiveReceipt): void => {
    flushParts()
    timeline.push({ kind: 'receipt', receipt })
  }
  // Une réponse remplacée se pose AVANT la part de son rang : c'est là que la relance l'a remplacée.
  // Le tri est stable : deux réponses au même rang gardent leur ordre d'écriture.
  const ordreDesRemplacees = remplacees.slice().sort((gauche, droite) => gauche.rang - droite.rang)
  let remplaceeIndex = 0
  const appendRemplacees = (rangMax: number): void => {
    let reponse = ordreDesRemplacees[remplaceeIndex]
    while (reponse && reponse.rang <= rangMax) {
      flushParts()
      timeline.push({ kind: 'remplacee', reponse })
      remplaceeIndex += 1
      reponse = ordreDesRemplacees[remplaceeIndex]
    }
  }

  parts.forEach((part, partIndex) => {
    appendRemplacees(partIndex)
    if (part.kind === 'text') {
      if (anciens?.has(partIndex)) {
        flushParts()
        timeline.push({ kind: 'remplacee', reponse: { rang: partIndex, parts: [part] } })
        return
      }
      let textOffset = 0
      while (ordered[receiptIndex]?.afterPartIndex === partIndex) {
        const receipt = ordered[receiptIndex]
        const receiptOffset = Math.max(
          textOffset,
          Math.min(part.text.length, receipt.afterTextOffset ?? part.text.length)
        )
        if (receiptOffset > textOffset)
          pendingParts.push({ ...part, text: part.text.slice(textOffset, receiptOffset) })
        appendReceipt(receipt)
        textOffset = receiptOffset
        receiptIndex += 1
      }
      if (textOffset < part.text.length)
        pendingParts.push({ ...part, text: part.text.slice(textOffset) })
      return
    }
    pendingParts.push(part)
    while (ordered[receiptIndex]?.afterPartIndex === partIndex) {
      appendReceipt(ordered[receiptIndex])
      receiptIndex += 1
    }
  })
  appendRemplacees(Number.POSITIVE_INFINITY)
  while (receiptIndex < ordered.length) {
    appendReceipt(ordered[receiptIndex])
    receiptIndex += 1
  }
  flushParts()
  return timeline
}

function sentImageArtifact(file: AttachmentMeta, index: number): ChatArtifact | undefined {
  if (!file.mimeType.startsWith('image/')) return undefined
  if (file.artifact?.kind === 'image') return file.artifact
  if (file.content)
    return {
      id: `sent-image-${index}-${file.name}-${file.size}`,
      name: file.name,
      mimeType: file.mimeType,
      kind: 'image',
      size: file.size,
      createdAt: 0,
      encoding: 'base64',
      content: file.content,
      source: { provider: 'user' }
    }
  if (file.originalUnavailable)
    return {
      id: `sent-image-unavailable-${index}-${file.name}-${file.size}`,
      name: file.name,
      mimeType: file.mimeType,
      kind: 'image',
      size: file.size,
      createdAt: 0,
      source: { provider: 'user' }
    }
  if (!file.thumbnail?.startsWith('data:image/')) return undefined
  return {
    id: `sent-image-${index}-${file.name}-${file.size}`,
    name: file.name,
    mimeType: file.mimeType,
    kind: 'image',
    size: file.size,
    createdAt: 0,
    url: file.thumbnail,
    source: { provider: 'utilisateur' }
  }
}

/**
 * CHAQUE LIGNE MESURE SON RENDU (2026-10-22) : le fil était mesuré d'un bloc (28 gels
 * `vue-chat-fil`, 62,4 s depuis le 15/10) sans dire QUEL message coûtait. Voir rendu-long.ts.
 */
// fix-ok: src/renderer/src/components/ChatMessageRow.tsx — composant et pas `return mesurer(<div…>)` : une ligne qui ne rend pas du JSX directement fait perdre ses props typées à react/prop-types (mesuré : 0 erreur avant, 44 après)
function LigneMesuree({
  message,
  children
}: {
  message: Msg
  children: React.JSX.Element
}): React.JSX.Element {
  return (
    <Profiler
      id="message"
      onRender={(_id, _phase, ms) =>
        noterRenduMessage({
          cle:
            message.messageId ??
            (message.role === 'assistant' ? message.turnId : undefined) ??
            'sans-cle',
          role: message.role,
          taille: tailleDuMessage(message),
          ms
        })
      }
    >
      {children}
    </Profiler>
  )
}

const LigneDuFil = memo(
  function ChatMessageRow({
    message,
    conversationId,
    onInspectTurn,
    onFork,
    onModifier,
    onRevenir,
    onOpenImage,
    onPickSuggestion,
    onPlanSelection,
    onOpenLiveAction,
    directiveReceipts,
    onAnnulerEnvoi,
    retryPrompt,
    onResend,
    onRefineResume,
    onLogin,
    askReponse,
    suiviReparation,
    autoLancerCandidats,
    onAnswerAsk,
    tourEnCours,
    filOccupe,
    finDuRaisonnement
  }: {
    message: Msg
    /**
     * Heure où la pensée de cette bulle est passée à une bulle suivante du même tour, sous une
     * orientation (`finDuRaisonnementRelaye`) : son chrono du raisonnement s'y arrête.
     */
    finDuRaisonnement?: number
    /**
     * Message utilisateur dont le tour court encore (`tourDuMessageEnCours`) : sa capsule
     * « Image envoyée » est alors allumée, comme l'image lue et Raisonnement / Actions du même
     * tour ; tour fini, elle pâlit avec elles.
     */
    tourEnCours?: boolean
    /** Le fil travaille. Fourni aux seuls messages qui proposent l'historique local. */
    filOccupe?: boolean
    conversationId: string | null
    /** Prompt utilisateur à l'origine de ce tour — ce qu'on renvoie ou reprend. */
    retryPrompt?: string
    onResend?: (prompt: string) => void
    /** Pré-remplit le composer avec le prompt d'origine + le motif d'échec. N'ENVOIE RIEN. */
    onRefineResume?: (prompt: string, status: TerminalStatus, reason?: string | null) => void
    /** Reconnexion du provider, offerte a la place du renvoi quand la session a expire. */
    onLogin?: () => void
    onInspectTurn?: (target: InspectTurnTarget) => void
    onFork?: (messageId: string) => void
    /**
     * « Modifier et relancer » un message de l'utilisateur : repartir d'une copie du fil
     * arrêtée JUSTE AVANT lui, son texte dans la saisie. N'envoie rien.
     */
    onModifier?: (messageId: string) => void
    /**
     * « Revenir à ce tour, code et fil » : le code du début de ce tour rouvert dans une
     * copie séparée, et une copie du fil arrêtée juste avant ce message qui y travaille.
     */
    onRevenir?: (messageId: string) => void
    onOpenImage?: (image: { src: string; name: string }) => void
    /** `suite` : les lots suivants d'une sélection de candidats scout, envoyés un par tour. */
    onPickSuggestion?: ChoisirPistes
    /** Une sélection de candidats en plusieurs lots part en super conversation. */
    onPlanSelection?: (selection: SelectionAPlanifier) => Promise<IssuePlanDeSelection>
    /** Mode auto : le panneau de candidats appuie lui-meme sur son bouton avec le choix du scout. */
    autoLancerCandidats?: boolean
    onOpenLiveAction?: (mode: 'live' | 'history') => void
    directiveReceipts?: DirectiveReceipt[]
    /** Retire de la file un texte qui attend la fin du tour. Callback stable. */
    onAnnulerEnvoi?: (receipt: DirectiveReceipt) => void
    /**
     * Le texte du message du fil qui REPOND a une question de ce tour (`askReponseDuFil`),
     * `undefined` tant qu'elle est ouverte. Il ferme le bloc ET dit quelle reponse mettre en evidence.
     */
    askReponse?: string
    /** Où en est la réparation que ce message annonce (`suiviDeLaReparation`). */
    suiviReparation?: Suivi
    /**
     * Reponse a une question `ask`. Chemin DEDIE, jamais celui des suggestions : une reponse a une
     * question est un message ORDINAIRE, pas une orientation en vol (pastille « ✓ Orienté »).
     */
    onAnswerAsk?: (prompt: string) => void
  }): React.JSX.Element {
    const { t } = useTextesChatFil()
    /*
     * BOUTONS « PROMPTER » DES BLOCS html-render (voir bouton-prompt-html.ts) : un lien
     * `#autowin-prompt` envoie son libellé visible par le chemin d'une réponse `ask`. Mêmes règles que
     * le bloc `ask` : rien avant la fin du tour, un seul envoi (verrou synchrone au clic, puis verrou
     * DURABLE par le fil : `askReponse` reconnaît aussi le libellé d'un bouton déjà envoyé).
     */
    const promptEnvoye = useRef(false)
    const [promptParti, setPromptParti] = useState(false)
    const promptsOuverts =
      message.role === 'assistant' &&
      message.done === true &&
      askReponse === undefined &&
      onAnswerAsk !== undefined &&
      !promptParti
    const surClicPrompt = (event: React.MouseEvent<HTMLDivElement>): void => {
      const prompt = promptDuClic(event.target)
      if (prompt === null) return
      // Une ancre interne ne doit jamais changer l'adresse de l'app, bouton ouvert ou fermé.
      event.preventDefault()
      if (!promptsOuverts || promptEnvoye.current) return
      promptEnvoye.current = true
      setPromptParti(true)
      onAnswerAsk?.(prompt)
    }
    if (message.role === 'user') {
      const ligne = (
        <div
          className={`msg user fade-in${message.orientation ? ' is-orientation' : ''}`}
          // Étiquettes lues par l'Alt+clic « C'est quoi ça ? » (reference-element.ts).
          data-origine="message-utilisateur"
          data-message-id={message.messageId}
        >
          {/* PLUS DE LIGNE « TOI » au-dessus des messages de l'utilisateur, dans aucun theme
              (2026-10-11, apres la ligne « Agent »). L'en-tete ne reste que pour porter
              l'etiquette d'orientation ; l'heure passe dans la rangee de boutons sous la bulle. */}
          {/* MESSAGE INJECTE EN COURS DE TOUR (2026-09-04). Le drapeau `orientation`
              existait deja cote donnees, mais RIEN ne le montrait : un message tape pendant un
              tour n'ouvre pas de nouveau tour, il rejoint celui qui court -- et l'utilisateur
              concluait qu'il etait perdu (« mon dernier msg a pas lance de tour »). */}
          {message.orientation ? (
            <div className="msg-meta">
              <span className="msg-orientation-tag" title={t('message.orientation.titre')}>
                {t('message.orientation')}
              </span>
            </div>
          ) : null}
          {/* Une skill nommée ne change plus la bulle : le texte reste celui que
              l'utilisateur a tapé. Le bandeau « KAIZEN » cachait le préfixe et laissait croire
              à un mode à part, alors que le message ouvre un tour comme les autres. */}
          {message.content && (
            <div className="msg-body msg-bulle" dir="auto">
              {message.content}
            </div>
          )}
          {message.attachments && message.attachments.length > 0 && (
            <div
              className={`attachment-list sent${
                message.attachments.some((file) => sentImageArtifact(file, 0)) ? ' has-preview' : ''
              }`}
            >
              {message.attachments.map((file, fileIndex) => {
                const artifact = sentImageArtifact(file, fileIndex)
                return artifact ? (
                  <ArtifactPreview
                    key={`${file.name}-${fileIndex}`}
                    artifact={artifact}
                    displayName={t('message.image.nom')}
                    provenanceLabel={t('message.image.provenance')}
                    sourceLabel={t('message.image.source', { nom: file.name })}
                    previewError={
                      file.originalUnavailable ? t('message.image.nonConservee') : undefined
                    }
                    conversationId={conversationId}
                    turnId={file.turnId}
                    onOpenImage={onOpenImage}
                    live={tourEnCours === true}
                  />
                ) : (
                  <span className="attachment-chip" key={`${file.name}-${fileIndex}`}>
                    <span aria-hidden="true">
                      <Glyphe>{file.mimeType.startsWith('image/') ? '▧' : '▤'}</Glyphe>
                    </span>
                    <span className="attachment-name">{file.name}</span>
                    <small>{formatFileSize(file.size)}</small>
                  </span>
                )
              })}
            </div>
          )}
          <div className="msg-turn-actions">
            {/* Heure d'ecriture, toujours visible au seul survol du message (`.msg:hover .msg-time`). */}
            {message.ts ? (
              <span className="msg-time" data-heure-complete={formaterHeureComplete(message.ts)}>
                {formaterHeureMessage(message.ts)}
              </span>
            ) : null}
            <CopyMessageButton message={message} />
            {message.messageId && onFork && (
              <button
                type="button"
                className="msg-turn-icon"
                title={t('message.brancher')}
                aria-label={t('message.brancher')}
                onClick={() => onFork(message.messageId!)}
              >
                <ForkIcon />
              </button>
            )}
            {message.messageId && message.content && onModifier && (
              <button
                type="button"
                className="msg-turn-icon"
                title={t('message.modifier.titre')}
                aria-label={t('message.modifier')}
                onClick={() => onModifier(message.messageId!)}
              >
                <EditIcon />
              </button>
            )}
            {message.messageId && onRevenir && (
              <button
                type="button"
                className="msg-turn-icon"
                title={t('message.revenir.titre')}
                aria-label={t('message.revenir')}
                onClick={() => onRevenir(message.messageId!)}
              >
                <RewindIcon />
              </button>
            )}
          </div>
        </div>
      )
      return <LigneMesuree message={message}>{ligne}</LigneMesuree>
    }
    // RAIL DU TOUR (« Implementer 1 + 5 ») : chaque element du tour devient un POINT d'un
    // rail trace a gauche du message — heures du tour a gauche (la 1), verdict des juges puis
    // reponse en bleu au bout (la 5). Calculs dans rail-du-tour.ts, dessin dans ChatView.css.
    const timeline = splitAssistantTimeline(
      // TOUR TERMINE : le bloc de cloture se lit en DERNIER, meme si une action a ete
      // declenchee apres son ecriture (demande du 2026-09-12). Pendant l'ecriture, on ne
      // touche a rien : le texte doit apparaitre dans l'ordre ou il arrive.
      message.done ? clotureEnDernier(message.parts) : message.parts,
      directiveReceipts ?? [],
      message.reponsesRemplacees ?? [],
      message.status === 'completed'
    )
    const blocsParElement = timeline.map((element) =>
      element.kind === 'parts' ? groupAssistantActivity(element.parts) : []
    )
    const reponse = placeDeLaReponse(blocsParElement, message.done)
    // La ligne « compréhension » se lit EN TÊTE du tour, au-dessus des blocs Raisonnement, Actions
    // et Étapes (2026-10-29) : elle dit ce que l'agent a compris avant tout ce qu'il
    // fait. Elle sort donc de la suite du tour (`estLaLigneDeComprehension`) pour passer devant.
    const estLaLigneDeComprehension = (bloc: ChatRenderBlock): boolean =>
      bloc.kind === 'text' && bloc.lectureRetenue === true
    const lignesDeComprehension = blocsParElement.flat().filter(estLaLigneDeComprehension)
    // Cette ligne arrive avant le modèle : seule, elle ne dit pas que le tour a commencé à répondre.
    const rienDuModele = message.parts.every(
      (part) => part.kind === 'text' && part.streamId === FLUX_LECTURE_RETENUE
    )
    const debut = message.debutDuTour
    // Une colonne d'heures n'a de sens que si le tour a ete enregistre AVEC elles : un texte ou une
    // action date. Les images ont toujours eu leur heure : sur un tour d'avant le rail, elles seules
    // remplissaient la colonne, trouee partout ailleurs (2026-10-19). Ce tour-la se dessine
    // donc sans colonne.
    const avecHeures =
      debut !== undefined &&
      message.parts.some(
        (part) => (part.kind === 'text' || part.kind === 'action') && typeof part.at === 'number'
      )
    const noeud = (
      cle: string,
      nature: NatureDuNoeud,
      instant: number | undefined,
      contenu: React.ReactNode
    ): React.ReactNode => {
      if (contenu === null || contenu === undefined || contenu === false) return null
      return (
        <div key={cle} className="rail-noeud" data-nature={nature} data-testid="rail-noeud">
          {avecHeures && instant !== undefined ? (
            <span className="rail-heure" title={formaterHeureComplete(instant)}>
              {formaterHeure(instant)}
            </span>
          ) : null}
          {contenu}
        </div>
      )
    }
    /* Panneau des JUGES : décisions en barre, verdict complet en dépliant — même manière que les
       candidats du scout (14/08). Rendu sous les tours qui ont orchestré, alimenté par le fil de
       sous-agents persisté du dernier run. Sur le rail, c'est l'AVANT-DERNIER point : juste avant
       la réponse (la 5 du /draft), au lieu d'un bandeau sous elle. */
    const aOrchestre = message.parts.some(
      (candidate) => candidate.kind === 'action' && candidate.name === 'orchestrate'
    )
    // PENDANT le tour, le bloc se remplit en direct (« pendant que ça judge ça remplisse
    // le bloc en live ») : il suivait jusqu'ici la seule trace sur disque, écrite à la fin du run.
    const juges =
      conversationId && aOrchestre
        ? message.status === 'completed'
          ? noeud('juges', 'juge', undefined, <JugesPanel conversationId={conversationId} />)
          : !message.done
            ? noeud(
                'juges',
                'juge',
                undefined,
                <JugesPanelEnDirect conversationId={conversationId} />
              )
            : null
        : null
    const rendreBloc = (part: ChatRenderBlock, index: number): React.ReactNode =>
      part.kind === 'text' && part.lectureRetenue ? (
        // La lecture que l'agent a retenue, sous la « Pastille nacrée » (/draft)
        // Étiquette « compréhension » à cadre dégradé et coche, puis ce que l'agent a
        // compris, en clair et en gras, seul. Le reflet ne passe que pendant le tour : un fil
        // rouvert plus tard ne fait pas reluire toutes ses anciennes pastilles.
        <p key={index} className="msg-lecture-retenue" dir="auto" data-testid="lecture-retenue">
          <span className="msg-lecture-etiquette" data-arrivee={message.done ? undefined : ''}>
            <IconeGeste nom="valider" taille={11}>
              <svg className="msg-lecture-coche" viewBox="0 0 10 10" aria-hidden="true">
                <path d="M2 5.2 4.2 7.3 8 2.8" />
              </svg>
            </IconeGeste>
            {t('message.lectureRetenue')}
          </span>
          <LigneDeLaLectureRetenue texte={part.text} />
        </p>
      ) : part.kind === 'text' ? (
        // Le clic ne fait qu'ÉCOUTER les liens `#autowin-prompt` du bloc html-render :
        // le clavier passe par le lien lui-même (Entrée y déclenche ce même clic).
        <div
          key={index}
          className="msg-body"
          dir="auto"
          data-prompts={promptsOuverts ? 'ouverts' : 'fermes'}
          onClick={surClicPrompt}
        >
          {/* La réponse qui porte les blocs : une carte « Lancer en N fils » s'en souvient par
              réponse, pas par contenu (défaut D5, `message-du-fil.ts`). */}
          <MessageDuFil.Provider value={identiteDeLaReponse(message, conversationId)}>
            <Markdown
              text={part.text}
              continuationPrefix={part.markdownContinuationPrefix}
              highlightFinalSummary
            />
          </MessageDuFil.Provider>
        </div>
      ) : part.kind === 'suggestions' ? (
        <SuggestionGrid
          key={index}
          groups={part.groups}
          onPick={(prompt) => onPickSuggestion?.(prompt)}
        />
      ) : part.kind === 'ask-decision' ? (
        /* Cle STABLE = l'identite de l'action `ask`. Avec `key={index}` le bloc etait
           remonte des que le flux se regroupait, et son verrou « deja repondu »
           repartait a zero : c'est ce qui rendait le spam-clic possible.

           LE BLOC N'EXISTE QU'UNE FOIS LE TOUR TERMINE (2026-09-02, defaut vecu :
           « le bloc ask apparait avant que le tour finisse et quand je click trop tot
           ca marche pas »). Pendant le tour, un clic passe par l'injection dans le
           tour en cours ; celle-ci n'est plus relue apres l'execution des commandes,
           et ce qui n'a pas ete lu est efface a la fermeture du tour — la reponse
           disparaissait pendant que le bloc se verrouillait sur « Repondu ». Rien a
           cliquer avant la fin = aucune reponse perdue. */
        !message.done ? null : (
          <AskDecisionBlock
            key={`ask-${part.askId}`}
            decision={part.decision}
            dejaRepondu={askReponse !== undefined}
            reponseDuFil={askReponse}
            onPick={(prompt) => onAnswerAsk?.(prompt)}
            idDurable={message.turnId ? `${message.turnId}:${part.askId}` : undefined}
          />
        )
      ) : part.kind === 'candidats-pick' ? (
        <CandidatsPickPanel
          key={index}
          candidats={part.candidats}
          texteScout={part.texteScout}
          autoLancer={
            autoLancerCandidats === true &&
            !tourRefusePourAutoLancer(
              message.status,
              message.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []))
            )
          }
          onPick={onPickSuggestion}
          {...(onPlanSelection ? { onPlan: onPlanSelection } : {})}
        />
      ) : part.kind === 'error' ? (
        <ChatErrorBlock
          key={index}
          part={part}
          bilan={formaterBilan(bilanDuTour(message.parts))}
          retryPrompt={retryPrompt?.trim()}
          onResend={onResend}
          onRefineResume={onRefineResume}
          onLogin={onLogin}
        />
      ) : part.kind === 'artifact' ? (
        <ArtifactPreview
          key={part.artifact.id}
          artifact={part.artifact}
          conversationId={conversationId}
          turnId={message.turnId}
          onOpenImage={onOpenImage}
          live={!message.done}
        />
      ) : part.kind === 'artifact-pile' ? (
        <ArtifactPile
          key={`pile-${part.artifacts[0].id}`}
          artifacts={part.artifacts}
          conversationId={conversationId}
          turnId={message.turnId}
          onOpenImage={onOpenImage}
          live={!message.done}
        />
      ) : (
        <AssistantActivityGroup
          key={index}
          actions={part.actions}
          onOpenLiveAction={onOpenLiveAction}
          conversationId={conversationId}
          filOccupe={filOccupe === true || !message.done}
          // Reprendre passe par le canal d'orchestration DIRECT : le main y retrouve l'acquis
          // persisté et repart à la phase suivante, sans écrire dans le fil un message que
          // l'utilisateur n'a pas tapé (le renvoi par le composer fabriquait un faux tour).
          // Le résultat est RENVOYÉ au bouton (plus de `void`) : il porte l'état de
          // chargement et rend visible un `{ok:false, error}` au lieu de le jeter.
          onResume={(task) =>
            window.api?.orchestrate?.(task, conversationId ?? undefined) ??
            Promise.resolve({ ok: false, error: t('message.orchestrationIndisponible') })
          }
        />
      )
    const ligne = (
      <div
        className={`msg assistant fade-in msg--rail${avecHeures ? ' avec-heures' : ''}`}
        // Étiquettes lues par l'Alt+clic « C'est quoi ça ? » (reference-element.ts).
        data-origine="reponse-agent"
        data-turn-id={message.turnId}
        data-fil-du-tour={message.turnConversationId}
        data-message-id={message.messageId}
      >
        {/* PLUS DE LIGNE « AGENT » au-dessus de la reponse, dans aucun theme (2026-10-11 :
            « enleve carrement cette ligne de tous les themes elle pollue pour rien »). Son spinner
            part avec elle : le tour en cours se lit aux capsules Raisonnement / Actions et au bouton
            d'arret de la saisie. Les styles `.msg.assistant > .msg-meta` restent : l'en-tete
            « Bureau cache » de HdeskTv.tsx porte le meme balisage. */}
        {/* Le raisonnement se lit ICI, repliable, écrit en direct pendant que le modèle pense.
            L'attente AVANT le premier fragment de pensée passe par le MÊME bloc (corps vide) :
            l'ancien placeholder texte « réflexion… » etait un vestige qui court-circuitait le
            bloc depliable et donnait l'impression d'une retrogradation. */}
        {/* LES DEUX BLOCS SURVIVENT A LA FIN DU TOUR (demande du 2026-09-12 : « les blocs action et
            raisonnement doivent pas disparaitre a la fin du tour »). Avant, la condition exigeait
            `message.reasoning` des que le tour etait clos : sur un modele dont la pensee arrive
            chiffree (opus-5), tout le journal d'actions s'effacait a la seconde ou le tour finissait
            et il n'en restait aucune trace lisible dans le fil. Le journal des actions suffit donc
            desormais a garder les deux blocs. */}
        {lignesDeComprehension.map((bloc, rang) =>
          // Sans heure sur le rail : posée au-dessus du début du tour, la sienne (quelques secondes
          // plus tard) se lirait à rebours de la colonne.
          noeud(`comprehension-${rang}`, natureDuBloc(bloc), undefined, rendreBloc(bloc, rang))
        )}
        {(message.reasoning ||
          message.providerStatusLog?.length ||
          message.providerStatus ||
          (!message.done && rienDuModele)) &&
          noeud(
            'tour',
            'tour',
            debut,
            <ThinkingBlock
              text={message.reasoning ?? ''}
              done={message.done}
              {...(message.providerStatus ? { status: message.providerStatus } : {})}
              {...(message.providerStatusLog?.length
                ? { statusLog: message.providerStatusLog }
                : {})}
              {...(message.turnId ? { turnId: message.turnId } : {})}
              {...(message.reasoningMs !== undefined ? { reasoningMs: message.reasoningMs } : {})}
              {...(message.debutDuTour !== undefined ? { debutDuTour: message.debutDuTour } : {})}
              {...(finDuRaisonnement !== undefined ? { finDuRaisonnement } : {})}
            />
          )}
        {/* Le décodage de l'image (skill look) a SON bloc, à côté du raisonnement et jamais à sa place :
            le bloc Raisonnement ci-dessus ne le reçoit pas. */}
        {message.lookDecode
          ? noeud('look-decode', 'tour', undefined, <LookDecodeBlock text={message.lookDecode} />)
          : null}
        <div className="msg-turn">
          {timeline.map((timelineItem, timelineIndex) =>
            timelineItem.kind === 'remplacee' ? (
              noeud(
                `remplacee-${timelineIndex}`,
                'autre',
                timelineItem.reponse.parts[0]?.at,
                <details className="msg-remplacee">
                  <summary>Réponse remplacée par une relance</summary>
                  <div className="msg-body" dir="auto">
                    <MessageDuFil.Provider value={identiteDeLaReponse(message, conversationId)}>
                      <Markdown
                        text={timelineItem.reponse.parts.map((part) => part.text).join('')}
                      />
                    </MessageDuFil.Provider>
                  </div>
                </details>
              )
            ) : timelineItem.kind === 'receipt' ? (
              noeud(
                `receipt-${timelineItem.receipt.id}`,
                'autre',
                undefined,
                <DirectiveReceiptRow receipt={timelineItem.receipt} onAnnuler={onAnnulerEnvoi} />
              )
            ) : (
              <Fragment key={`parts-${timelineIndex}`}>
                {blocsParElement[timelineIndex].map((part, index) => {
                  if (estLaLigneDeComprehension(part)) return null
                  const estReponse = reponse?.[0] === timelineIndex && reponse[1] === index
                  const point = noeud(
                    cleDuBloc(part, index),
                    estReponse ? 'reponse' : natureDuBloc(part),
                    instantDuBloc(part),
                    rendreBloc(part, index)
                  )
                  return estReponse && juges ? (
                    <Fragment key="reponse-et-juges">
                      {juges}
                      {point}
                    </Fragment>
                  ) : (
                    point
                  )
                })}
              </Fragment>
            )
          )}
          {/* Tour sans réponse écrite (orchestration seule) : le verdict reste le dernier point. */}
          {reponse ? null : juges}
          {/* Page React qui s'écrit (fil en page React) : montrée avant que la réponse arrive en
              bloc entier, qui la remplace. Tour fini : plus rien ici. */}
          {!message.done && message.apercu
            ? noeud(
                'apercu',
                'reponse',
                undefined,
                <div className="msg-body" dir="auto" data-testid="msg-apercu">
                  <Markdown text={message.apercu} />
                </div>
              )
            : null}
        </div>
        {message.done &&
          message.parts.some((part) => part.kind === 'text' && proposeDePublier(part.text)) && (
            <AvisReglagePublication
              conversationId={conversationId}
              reglage={message.parts.some(
                (part) => part.kind === 'text' && porteLAvisDuReglage(part.text)
              )}
              repondu={askReponse !== undefined}
              onPublier={onAnswerAsk}
            />
          )}
        {suiviReparation && <SuiviReparation suivi={suiviReparation} />}
        {/* Statuts terminaux MUETS : un tour annulé, interrompu ou EN ÉCHEC ne poussait aucune
            action — la bulle restait une impasse. `failed` rejoint le bloc : sans lui, un tour
            raté n'offrait qu'un `⚠️ …` inerte, indistinguable d'un contenu modèle. */}
        {message.done &&
          (message.status === 'cancelled' ||
            message.status === 'interrupted' ||
            // Un `failed` porteur d'une part d'ERREUR structurée a déjà sa barre d'actions dans
            // le bloc d'alerte : la dupliquer ici donnerait deux « ↻ Renvoyer » côte à côte.
            (message.status === 'failed' &&
              !message.parts.some((part) => part.kind === 'error'))) &&
          (() => {
            const status = message.status as TerminalStatus
            const echoue = status === 'failed'
            const annule = status === 'cancelled'
            const prompt = retryPrompt?.trim()
            // Un tour en échec se RENVOIE (le tour n'a rien produit à poursuivre) ; un tour
            // interrompu se REPREND là où il s'est arrêté.
            const raison = terminalFailureReason(message)
            return (
              <div className="msg-terminal" data-status={message.status}>
                <span className="msg-terminal-text">
                  {echoue
                    ? t('reponse.echec')
                    : annule
                      ? t('reponse.annulee')
                      : t('reponse.interrompue')}
                </span>
                {prompt && echoue && onResend && (
                  <button
                    type="button"
                    className="msg-terminal-action"
                    title={t('erreur.renvoyer.titre', { prompt })}
                    onClick={() => onResend(prompt)}
                  >
                    <Glyphe>{t('erreur.renvoyer')}</Glyphe>
                  </button>
                )}
                {/* Rejouer À L'IDENTIQUE un tour qui vient d'échouer refait le même échec. Ce
                    troisième bouton prépare une reprise INFORMÉE dans le composer — et n'envoie
                    rien : l'utilisateur précise d'abord ce qui doit changer. */}
                {prompt && echoue && onRefineResume && (
                  <button
                    type="button"
                    className="msg-terminal-action msg-terminal-refine"
                    data-testid="resume-refine"
                    title={t('erreur.preciser.titre')}
                    onClick={() => onRefineResume(prompt, status, raison)}
                  >
                    <Glyphe>{t('erreur.preciser')}</Glyphe>
                  </button>
                )}
              </div>
            )
          })()}
        {message.done && message.fichiersEcrits?.length ? (
          <LigneDesPreuves
            message={message}
            conversationId={conversationId}
            onOpenImage={onOpenImage}
          />
        ) : null}
        <div className="msg-turn-actions">
          <CopyMessageButton message={message} />
          {libelleCoutDuTour((message as { coutUsd?: number }).coutUsd) && (
            <span className="c-faint tnum msg-turn-cost" data-testid="msg-turn-cost">
              {libelleCoutDuTour((message as { coutUsd?: number }).coutUsd)}
            </span>
          )}
          {message.turnId && message.turnId !== 'pending' && conversationId && onInspectTurn && (
            <button
              type="button"
              className="msg-turn-icon"
              title={t('reponse.inspecter.titre')}
              aria-label={t('reponse.inspecter')}
              // Un message COPIE par un fork garde son tour, mais le journal de ce tour vit dans
              // la conversation d'origine : on l'ouvre LA-BAS plutot que de chercher sous le fork.
              onClick={() =>
                onInspectTurn({
                  conversationId: message.turnConversationId ?? conversationId,
                  turnId: message.turnId!
                })
              }
            >
              <InspectIcon />
            </button>
          )}
          {message.messageId && onFork && (
            <button
              type="button"
              className="msg-turn-icon"
              title={t('reponse.brancher')}
              aria-label={t('reponse.brancher')}
              onClick={() => onFork(message.messageId!)}
            >
              <ForkIcon />
            </button>
          )}
        </div>
      </div>
    )
    return <LigneMesuree message={message}>{ligne}</LigneMesuree>
  },
  (prev, next) =>
    // Comparateur DATA-ONLY : la ligne ne re-rend QUE si sa donnée change (message/conversation/reçus).
    // Les props callbacks sont déjà stables (send via sendRef→pickSuggestion, fork/inspect via useCallback,
    // setters useState) → les ignorer n'introduit aucun stale et immunise la ligne contre le churn du
    // composer (frappe/ghost-text) : garantit l'invariant perf « composer change ≠ re-render des lignes ».
    prev.message === next.message &&
    prev.conversationId === next.conversationId &&
    prev.retryPrompt === next.retryPrompt &&
    prev.askReponse === next.askReponse &&
    prev.suiviReparation === next.suiviReparation &&
    prev.directiveReceipts === next.directiveReceipts &&
    prev.tourEnCours === next.tourEnCours &&
    prev.filOccupe === next.filOccupe &&
    // La relève arrive sans changer CE message : sans cette ligne, la bulle du dessus ne l'apprend
    // jamais et son chrono continue de battre.
    prev.finDuRaisonnement === next.finDuRaisonnement
)

/**
 * UN MESSAGE ILLISIBLE N'EMPORTE PAS LE FIL : son contenu vient d'un modèle ou d'un outil,
 * c'est la donnée la plus imprévisible de l'interface. `cle` : la suite d'un message en cours d'écriture
 * est un nouvel objet, il retente donc seul (un texte encore partiel peut redevenir lisible).
 */
export function ChatMessageRow(props: React.ComponentProps<typeof LigneDuFil>): React.JSX.Element {
  return (
    <BarriereErreur zone="chat-message" cle={props.message}>
      <LigneDuFil {...props} />
    </BarriereErreur>
  )
}
