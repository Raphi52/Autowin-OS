import { memo, useRef } from 'react'
import { VueMesuree } from './VueMesuree'
import { useTenirRefAJour } from './tenir-ref-a-jour'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { ChatComposer, type ChatComposerHandle } from './ChatComposer'
import { CadrageHypotheses } from './CadrageHypotheses'
import { ModelQuotaIndicator } from './ModelQuotaIndicator'
import { texteFil, IconeInfini, IconePageReact, type ModeleDuFil } from './chat-view-outils'
import { BoutonQuestionACote } from './QuestionACote'
import type { ChatAttachment, SendOptions } from './chat-view-types'
import type { OrchestratorAccounts } from './OrchestratorModelSelector'
import type { FrictionEchecsRepetes } from '../../../shared/friction-echecs-repetes'
import type { HypotheseDeCadrage } from '../../../shared/cadrage-confiance'
import type { MentionSources } from './chat-mentions'
import type { PropositionSuite } from '../../../shared/prompt-suivant'
import type { SlashCommand } from './chat-view-model'

/** Ce que ChatView passe à la zone de saisie : des données, et les gestes qui y répondent. */
export type ProprietesSaisie = {
  activeId: string | null
  addFiles: (
    files: FileList | File[],
    cible?: string | undefined,
    cleDeDoublon?: (fichier: { name: string; size: number }) => string
  ) => Promise<void>
  attachmentError: string | null
  attachments: ChatAttachment[]
  autoConvs: Set<string>
  autoNouveauFil: boolean
  basculerModeAuto: () => void
  /** Interrupteur « page React » : le fil ouvert répond en page (`chat-view-page-react.ts`). */
  pageReact: boolean
  basculerPageReact: () => void
  bindingEffectif: ModeleDuFil | null
  busy: boolean
  cadrageReplie: Record<string, string>
  composerDraftKeyRef: React.RefObject<string>
  composerRef: React.RefObject<ChatComposerHandle | null>
  comptesDeConversation: OrchestratorAccounts | undefined
  fileInputRef: React.RefObject<HTMLInputElement | null>
  friction: FrictionEchecsRepetes | undefined
  ghostRecommendation: string | null
  handleBtw: () => boolean
  hypothesesCadrage: Record<string, HypotheseDeCadrage[]>
  interruptingConversations: Set<string>
  mentionSources: MentionSources
  propositionsSuite: PropositionSuite[]
  questionACoteOuverte: boolean
  queueCurrentMessage: () => void
  rendrePiecesJointesEnAttente: (
    fichiers: ChatAttachment[],
    retirer: (index: number) => void
  ) => React.ReactNode
  resumeAvailable: boolean
  resumePilotTurn: (cible?: string | undefined) => Promise<void>
  retirerPieceJointeDuBrouillonCourant: (fileIndex: number) => void
  runDuCadrageRef: React.RefObject<Record<string, string>>
  send: (text?: string | undefined, options?: SendOptions | undefined) => Promise<void>
  setBrouillonPresent: React.Dispatch<React.SetStateAction<boolean>>
  setCadrageReplie: React.Dispatch<React.SetStateAction<Record<string, string>>>
  setDraftInput: (key: string, value: string) => void
  setQuestionACoteOuverte: React.Dispatch<React.SetStateAction<boolean>>
  skillCommands: SlashCommand[]
  stopPilotTurn: (cible?: string | undefined) => void
}

/**
 * LA ZONE DE SAISIE NE SUIT PAS CHAQUE MORCEAU DE RÉPONSE (2026-12-03).
 *
 * `gels.jsonl` du 03/12 : 472 gels `renderer:vue-chat-saisie`, 1 492 s, contre 2 la veille.
 * L'étiquette est le sous-bloc du chat qui a le PLUS rendu dans les 2 s d'avant
 * (`sousBlocDominant`, rendu-long.ts) : c'était la saisie, parce qu'elle se redessinait à CHAQUE
 * rendu de ChatView — 30 morceaux de réponse = 30 rendus (chat-view-saisie.rendus-repetes.test.tsx).
 * ChatView lui passe une douzaine de fonctions recréées à chaque rendu, et `mentionSources`,
 * `propositionsSuite`, `comptesDeConversation` recalculés en objets neufs au contenu identique.
 *
 * Donc : la saisie ne se redessine que si une DONNÉE change de valeur (`memesDonneesDeSaisie`),
 * et ses gestes appellent toujours la fonction du DERNIER rendu de ChatView, lue dans `dernieres`
 * au moment du geste — jamais une fonction figée dans un rendu sauté.
 */
export function SaisieDuFil(props: ProprietesSaisie): React.JSX.Element {
  const dernieres = useRef(props)
  useTenirRefAJour(dernieres, props)
  return <SaisieMemorisee {...props} dernieres={dernieres} />
}

/** Assez profond pour `mentionSources.files[i].label` ; au-delà, on redessine (sens sûr). */
const PROFONDEUR_MAX = 5

function estDonneeSimple(valeur: unknown): valeur is Record<string, unknown> {
  if (valeur === null || typeof valeur !== 'object') return false
  const prototype = Object.getPrototypeOf(valeur)
  return Array.isArray(valeur) || prototype === Object.prototype || prototype === null
}

/**
 * Même valeur, à identité près. Une fonction est tenue pour égale : la saisie n'en appelle aucune
 * figée — ses gestes lisent `dernieres`, et `rendrePiecesJointesEnAttente`, seule appelée au
 * rendu, ne dépend que de ses arguments. Un Set, une Map ou un élément du DOM se comparent par
 * identité : ChatView les tient dans son état, leur identité change avec eux.
 */
function memeValeur(a: unknown, b: unknown, profondeur = 0): boolean {
  if (Object.is(a, b)) return true
  if (typeof a === 'function' && typeof b === 'function') return true
  if (profondeur >= PROFONDEUR_MAX || !estDonneeSimple(a) || !estDonneeSimple(b)) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const cles = Object.keys(a)
  return (
    cles.length === Object.keys(b).length &&
    cles.every((cle) => Object.hasOwn(b, cle) && memeValeur(a[cle], b[cle], profondeur + 1))
  )
}

function memesDonneesDeSaisie(
  avant: Readonly<Record<string, unknown>>,
  apres: Readonly<Record<string, unknown>>
): boolean {
  const cles = Object.keys(apres)
  return (
    cles.length === Object.keys(avant).length &&
    cles.every((cle) => memeValeur(avant[cle], apres[cle]))
  )
}

const SaisieMemorisee = memo(SaisieRendue, memesDonneesDeSaisie)

/** La zone de saisie du fil unique : composer, pièces jointes, cadrage, suites proposées et quota. */
function SaisieRendue({
  activeId,
  attachmentError,
  attachments,
  autoConvs,
  autoNouveauFil,
  pageReact,
  bindingEffectif,
  busy,
  cadrageReplie,
  composerDraftKeyRef,
  composerRef,
  comptesDeConversation,
  fileInputRef,
  friction,
  ghostRecommendation,
  hypothesesCadrage,
  interruptingConversations,
  mentionSources,
  propositionsSuite,
  questionACoteOuverte,
  rendrePiecesJointesEnAttente,
  resumeAvailable,
  runDuCadrageRef,
  skillCommands,
  dernieres
}: ProprietesSaisie & { dernieres: React.RefObject<ProprietesSaisie> }): React.JSX.Element {
  // Les libellés passent par `texteFil`, lu au rendu : le hook redessine la saisie au changement de
  // langue, que le `memo` ne verrait pas.
  useTextesChatFil()
  // Les puces de compte gardent leur rendu entre deux données : leur choix passe par le dernier rendu.
  const comptes = comptesDeConversation && {
    ...comptesDeConversation,
    onSelect: (id: string) => dernieres.current.comptesDeConversation?.onSelect(id)
  }
  return (
    <VueMesuree id="chat-saisie" bloc cle={activeId}>
      <ChatComposer
        ref={composerRef}
        busy={busy}
        hasActiveConversation={Boolean(activeId)}
        resumeAvailable={resumeAvailable}
        attachmentCount={attachments.length}
        mentionSources={mentionSources}
        skillCommands={skillCommands}
        ghostRecommendation={ghostRecommendation}
        propositionsSuite={propositionsSuite}
        placeholderPendantTour={busy && activeId !== null}
        onDraftInput={(value) =>
          dernieres.current.setDraftInput(composerDraftKeyRef.current, value)
        }
        onDraftPresence={(present) => dernieres.current.setBrouillonPresent(present)}
        onBtw={() => dernieres.current.handleBtw()}
        onSend={() => void dernieres.current.send()}
        onQueue={() => dernieres.current.queueCurrentMessage()}
        onResume={() => void dernieres.current.resumePilotTurn()}
        onPaste={(files) => void dernieres.current.addFiles(files)}
        attachmentsNode={rendrePiecesJointesEnAttente(attachments, (index) =>
          dernieres.current.retirerPieceJointeDuBrouillonCourant(index)
        )}
        errorNode={
          attachmentError ? <div className="attachment-error">{attachmentError}</div> : null
        }
        cadrageNode={
          /* CADRAGE : ce sur quoi le run repose SANS l'avoir vérifié, montré pendant qu'il
               tourne. Ne bloque rien ; un clic pré-remplit le composer pour corriger. */
          activeId && hypothesesCadrage[activeId]?.length ? (
            <CadrageHypotheses
              hypotheses={hypothesesCadrage[activeId]}
              onCorriger={(amorce) =>
                dernieres.current.setDraftInput(composerDraftKeyRef.current, amorce)
              }
              replie={cadrageReplie[activeId] !== undefined}
              onBasculerRepli={() =>
                dernieres.current.setCadrageReplie((current) => {
                  const suivant = { ...current }
                  if (suivant[activeId] !== undefined) delete suivant[activeId]
                  else suivant[activeId] = runDuCadrageRef.current[activeId] ?? ''
                  return suivant
                })
              }
            />
          ) : null
        }
        frictionNode={
          /* FRICTION : une série d'orchestrations sans livraison, visible AVANT la relance
               suivante. Ne bloque rien — la décision reste humaine. */
          friction ? (
            <div className="composer-friction" data-testid="friction-echecs-repetes" role="status">
              <span aria-hidden="true">⚠</span> {friction.message}
            </div>
          ) : null
        }
        leadingNode={
          <>
            {/* La barre des quotas ouvre la popup et detache la rangee d'outils du champ. */}
            <ModelQuotaIndicator provider={bindingEffectif?.provider} comptes={comptes} />
            {/* EN TÊTE DE LA RANGÉE (2026-12-02 : « on met joindre fichier en premier icône ») : le
                      premier dans le DOM après la jauge (sortie du flux), sans `order` à part.
                      `btn` comme ∞ voisin : même fond, même survol, même état
                      désactivé. Sans elle, le trombone gardait un style à part (survol vert,
                      contour voilé) que les thèmes générés recopiaient.
                      JAMAIS DÉSACTIVÉ PENDANT UN TOUR (2026-10-13 : « ça m'empêche
                      d'upload et de préparer mon prochain prompt pendant que la conv travaille »).
                      Le glisser-déposer et le collage joignaient déjà pendant le tour ; l'envoi en
                      cours de tour emporte les pièces jointes (submitBtw, repli en file avec elles). */}
            <button
              type="button"
              className="btn attachment-button"
              onClick={() => fileInputRef.current?.click()}
              aria-label={texteFil('saisie.joindre')}
              title={texteFil('saisie.joindre')}
            >
              <svg className="attachment-icon" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <path
                  d="m8.75 12.85 5.9-5.9a3.05 3.05 0 0 1 4.31 4.31l-7.42 7.42a5.05 5.05 0 0 1-7.14-7.14l7.25-7.25"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="m7.55 15.45 7.16-7.16a1.25 1.25 0 0 1 1.77 1.77l-6.12 6.12"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            {/* MODE AUTO DE CE FIL — distinct du bouton global de la liste des conversations. */}
            <button
              type="button"
              className={`btn composer-auto${
                (activeId ? autoConvs.has(activeId) : autoNouveauFil) || autoConvs.has('*')
                  ? ' actif'
                  : ''
              }`}
              data-testid="composer-auto-toggle"
              aria-pressed={
                (activeId ? autoConvs.has(activeId) : autoNouveauFil) || autoConvs.has('*')
              }
              aria-label={
                autoConvs.has(activeId ?? '')
                  ? texteFil('saisie.auto.arreter')
                  : texteFil('saisie.auto')
              }
              onClick={() => dernieres.current.basculerModeAuto()}
              title={
                autoConvs.has('*')
                  ? texteFil('saisie.auto.tous')
                  : autoConvs.has(activeId ?? '')
                    ? texteFil('saisie.auto.arreter')
                    : // « Recommandé : rien » reste en français : c'est la ligne que l'agent écrit.
                      texteFil('saisie.auto.titre')
              }
            >
              {/* Rond du mode auto, signe INFINI : « ça continue sans moi ». */}
              <IconeInfini />
            </button>
            {/* RÉPONSE EN PAGE REACT : le fil répond par une page, affichée pendant qu'elle s'écrit,
                dont les liens font écrire la page suivante. Il reprend la classe du rond ∞ voisin
                (`composer-auto`), que chaque thème habille : même rond, même doré allumé. */}
            <button
              type="button"
              className={`btn composer-auto composer-page-react${pageReact ? ' actif' : ''}`}
              data-testid="composer-page-react"
              aria-pressed={pageReact}
              aria-label={
                pageReact ? texteFil('saisie.pageReact.eteindre') : texteFil('saisie.pageReact')
              }
              title={
                pageReact
                  ? texteFil('saisie.pageReact.eteindre')
                  : texteFil('saisie.pageReact.titre')
              }
              onClick={() => dernieres.current.basculerPageReact()}
            >
              <IconePageReact />
            </button>
            {activeId && (
              <BoutonQuestionACote
                ouvert={questionACoteOuverte}
                onBasculer={() => dernieres.current.setQuestionACoteOuverte((ouverte) => !ouverte)}
              />
            )}
            <input
              ref={fileInputRef}
              className="attachment-input"
              type="file"
              multiple
              onChange={(event) => {
                if (event.currentTarget.files)
                  void dernieres.current.addFiles(event.currentTarget.files)
                event.currentTarget.value = ''
              }}
            />
          </>
        }
        stopNode={
          /*
              ARRÊTER ne doit dépendre de RIEN d'autre que « un tour est en cours » : ni du texte
              tapé, ni d'un état accessoire. Stop a donc son propre bouton, et il reste dans le
              parent — il ne dépend pas de la frappe.
            */
          busy ? (
            <button
              className="btn composer-stop"
              data-testid="composer-stop"
              onClick={() => dernieres.current.stopPilotTurn()}
              disabled={!activeId || interruptingConversations.has(activeId ?? '')}
              aria-label={texteFil('saisie.arreterReponse')}
              title={texteFil('saisie.arreterReponse.titre')}
            >
              <span className="composer-btn-glyph" aria-hidden="true">
                ■
              </span>
              <span className="composer-btn-label">
                {/* « Stop » s'écrit pareil en anglais. */}
                {interruptingConversations.has(activeId ?? '') ? texteFil('saisie.arret') : 'Stop'}
              </span>
            </button>
          ) : null
        }
        metaNode={
          <div className="composer-meta">
            <span className="composer-hint">{texteFil('saisie.aide')}</span>
          </div>
        }
      />
    </VueMesuree>
  )
}
