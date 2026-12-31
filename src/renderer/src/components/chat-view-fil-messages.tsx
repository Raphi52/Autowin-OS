import { memo, useCallback, useMemo, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import {
  doitIgnorerDefilementDeBascule,
  isChatNearBottom,
  doitSuivreLeBas,
  type ScopedLiveRun,
  type OrchStep
} from './chat-view-model'
import { memoriserPositionLecture } from './position-lecture'
import { mesurerMessagesRendus } from './chat-mesure-messages'
import { texteFil } from './chat-view-outils'
import { AnimationAccueilChat } from './AnimationAccueilChat'
import { presenceDepuisRunsVivants } from './run-presence'
import { DirectiveReceiptRow } from './ChatMessageRow'
import { VueMesuree } from './VueMesuree'
import { useTenirRefAJour } from './tenir-ref-a-jour'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import { PointerMomentVideo, type MomentPointe } from './video-pointage-context'
import { RunsEnDirect } from './runs-en-direct'
import { EnvoyerDepuisLaPage, RemplirSaisieDuFil } from './saisie-du-fil'
import {
  PagesReactDuFil,
  memesPages,
  pagesReactDesMessages,
  type PagesDuFil
} from './page-react-fil'
import type { Conv, DirectiveReceipt, Msg } from './chat-view-types'
import type { UsageDeSkill } from './chat-home-suggestions'

export type ProprietesFilDesMessages = {
  activeDirectiveReceipts: DirectiveReceipt[]
  activeId: string | null
  activeRef: React.RefObject<string | null>
  annulerEnvoi: (receipt: DirectiveReceipt) => void
  basculeConvRef: React.RefObject<boolean>
  brouillonPresent: boolean
  busy: boolean
  busyConversations: Set<string>
  convLoad: {
    status: 'idle' | 'loading' | 'error'
    target?: Conv | undefined
    error?: string | undefined
  }
  dernierScrollTopRef: React.RefObject<number>
  descenteEnVolRef: React.RefObject<boolean>
  filRendu: React.JSX.Element[]
  followTailRef: React.RefObject<boolean>
  gesteLecteurRef: React.RefObject<boolean>
  isActive: boolean
  liveRuns: Record<string, ScopedLiveRun<OrchStep>>
  loadConv: (c: Conv, filDeRepli?: readonly Msg[] | undefined) => Promise<void>
  messages: Msg[]
  phrasesAccueil: string[]
  pointerMomentVideo: (moment: MomentPointe) => void
  remplirSaisie: (texte: string) => void
  /** Fil en page React : un lien de la page ENVOIE son libellé ; null, il remplit la saisie. */
  envoyerDepuisLaPage: ((texte: string, etatDeLaPage?: string) => void) | null
  repriseEnCours: boolean
  scrollRef: React.RefObject<HTMLDivElement | null>
  setHasNewActivity: React.Dispatch<React.SetStateAction<boolean>>
  setScrolledAwayFromTail: React.Dispatch<React.SetStateAction<boolean>>
  surRelachementDansLeFil: () => void
  usagesAccueil: UsageDeSkill[]
}

const RUNS_EN_DIRECT_VIDE: Readonly<Record<string, ScopedLiveRun<OrchStep>>> = {}

function accueilVisible(p: ProprietesFilDesMessages): boolean {
  return p.convLoad.status === 'idle' && p.messages.length === 0 && (!p.busy || p.activeId === null)
}

function memesRecusAvantFil(
  avant: readonly DirectiveReceipt[],
  apres: readonly DirectiveReceipt[]
): boolean {
  if (avant === apres) return true
  let i = 0
  let j = 0
  for (;;) {
    while (i < avant.length && avant[i].afterMessageIndex >= 0) i += 1
    while (j < apres.length && apres[j].afterMessageIndex >= 0) j += 1
    if (i === avant.length && j === apres.length) return true
    if (i === avant.length || j === apres.length) return false
    if (avant[i] !== apres[j]) return false
    i += 1
    j += 1
  }
}

/**
 * Le fil ne se redessine que si une donnée qu'il affiche change : son propre `filRendu`, son
 * propre `liveRuns[activeId]`, ses reçus avant fil ou son chargement. Les événements d'une AUTRE
 * conversation (`liveRuns[autre]`, `busyConversations`), `brouillonPresent` (hors accueil) et les
 * fonctions recréées par ChatView ne redessinent plus `VueMesuree id="chat-fil"`.
 */
type ProprietesFilMemorise = ProprietesFilDesMessages & {
  dernieres: React.RefObject<ProprietesFilDesMessages>
  pointerStable: (moment: MomentPointe) => void
  remplirStable: (texte: string) => void
  annulerStable: (receipt: DirectiveReceipt) => void
  envoyerStable: ((texte: string, etatDeLaPage?: string) => void) | null
}

function memesDonneesDuFil(avant: ProprietesFilMemorise, apres: ProprietesFilMemorise): boolean {
  if (
    avant.activeId !== apres.activeId ||
    avant.filRendu !== apres.filRendu ||
    avant.messages !== apres.messages ||
    avant.repriseEnCours !== apres.repriseEnCours ||
    avant.convLoad.status !== apres.convLoad.status ||
    avant.convLoad.error !== apres.convLoad.error ||
    avant.convLoad.target?.id !== apres.convLoad.target?.id ||
    Boolean(avant.envoyerDepuisLaPage) !== Boolean(apres.envoyerDepuisLaPage) ||
    avant.activeRef !== apres.activeRef ||
    avant.basculeConvRef !== apres.basculeConvRef ||
    avant.dernierScrollTopRef !== apres.dernierScrollTopRef ||
    avant.descenteEnVolRef !== apres.descenteEnVolRef ||
    avant.followTailRef !== apres.followTailRef ||
    avant.gesteLecteurRef !== apres.gesteLecteurRef ||
    avant.scrollRef !== apres.scrollRef ||
    !memesRecusAvantFil(avant.activeDirectiveReceipts, apres.activeDirectiveReceipts)
  ) {
    return false
  }
  const runAvant = avant.activeId ? avant.liveRuns[avant.activeId] : undefined
  const runApres = apres.activeId ? apres.liveRuns[apres.activeId] : undefined
  if (runAvant !== runApres) return false

  const avantAccueil = accueilVisible(avant)
  const apresAccueil = accueilVisible(apres)
  if (avantAccueil !== apresAccueil) return false
  if (apresAccueil) {
    if (
      avant.brouillonPresent !== apres.brouillonPresent ||
      avant.isActive !== apres.isActive ||
      avant.phrasesAccueil !== apres.phrasesAccueil ||
      avant.usagesAccueil !== apres.usagesAccueil
    ) {
      return false
    }
    const actifsAvant =
      avant.busyConversations.size + presenceDepuisRunsVivants(avant.liveRuns).runsActifs
    const actifsApres =
      apres.busyConversations.size + presenceDepuisRunsVivants(apres.liveRuns).runsActifs
    if (actifsAvant !== actifsApres) return false
  }
  return true
}

/** Le fil des messages défilant, avec l’accueil quand le fil est vide et les reçus des consignes. */
export function FilDesMessages(props: ProprietesFilDesMessages): React.JSX.Element {
  const dernieres = useRef(props)
  useTenirRefAJour(dernieres, props)
  const pointerStable = useCallback(
    (moment: MomentPointe) => dernieres.current.pointerMomentVideo(moment),
    []
  )
  const remplirStable = useCallback((texte: string) => dernieres.current.remplirSaisie(texte), [])
  const annulerStable = useCallback(
    (receipt: DirectiveReceipt) => dernieres.current.annulerEnvoi(receipt),
    []
  )
  const envoyerActif = Boolean(props.envoyerDepuisLaPage)
  const envoyerStable = useMemo(
    () =>
      envoyerActif
        ? (texte: string, etatDeLaPage?: string): void => {
            dernieres.current.envoyerDepuisLaPage?.(texte, etatDeLaPage)
          }
        : null,
    [envoyerActif]
  )
  return (
    <FilDesMessagesMemorise
      {...props}
      dernieres={dernieres}
      pointerStable={pointerStable}
      remplirStable={remplirStable}
      annulerStable={annulerStable}
      envoyerStable={envoyerStable}
    />
  )
}

const FilDesMessagesMemorise = memo(FilDesMessagesRendu, memesDonneesDuFil)

function FilDesMessagesRendu({
  activeDirectiveReceipts,
  activeId,
  activeRef,
  basculeConvRef,
  brouillonPresent,
  busy,
  busyConversations,
  convLoad,
  dernierScrollTopRef,
  descenteEnVolRef,
  filRendu,
  followTailRef,
  gesteLecteurRef,
  isActive,
  liveRuns,
  messages,
  phrasesAccueil,
  repriseEnCours,
  scrollRef,
  usagesAccueil,
  dernieres,
  pointerStable,
  remplirStable,
  annulerStable,
  envoyerStable
}: ProprietesFilMemorise): React.JSX.Element {
  // Les libellés passent par `texteFil`, lu au rendu : le hook redessine le fil au changement de
  // langue, que le `memo` ne verrait pas.
  useTextesChatFil()
  // Les pages React du fil, vues par chacune (retour sans IA, page de suite, mémoire du fil). La
  // liste ne change d'identité que si une page close apparaît : écrire une réponse ne redessine pas
  // les pages au-dessus.
  const pagesCalculees = useMemo(() => pagesReactDesMessages(messages), [messages])
  const [pagesDuFil, setPagesDuFil] = useState<PagesDuFil>(() => ({
    fil: activeId,
    pages: pagesCalculees
  }))
  if (pagesDuFil.fil !== activeId || !memesPages(pagesDuFil.pages, pagesCalculees)) {
    setPagesDuFil({ fil: activeId, pages: pagesCalculees })
  }
  // Seul le run du fil OUVERT est exposé au contexte `RunsEnDirect` (lu par `JugesPanel` sous
  // `RunsEnDirect[conversationId]`) : l'activité d'un autre fil ne déclenche aucun re-rendu ici.
  const runDuFil = activeId ? liveRuns[activeId] : undefined
  const runsDuFil = useMemo(
    () => (activeId && runDuFil ? { [activeId]: runDuFil } : RUNS_EN_DIRECT_VIDE),
    [activeId, runDuFil]
  )
  return (
    <div
      className={`chat-scroll scroll-y chat-scroll--ascenseur${repriseEnCours ? ' chat-scroll--reprise' : ''}`}
      ref={scrollRef}
      onMouseUp={() => dernieres.current.surRelachementDansLeFil()}
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
      // LES GESTES QUI COMPTENT : molette, doigt, clavier, prise de la barre de defilement.
      onWheel={() => {
        gesteLecteurRef.current = true
      }}
      onTouchStart={() => {
        gesteLecteurRef.current = true
      }}
      onPointerDown={() => {
        gesteLecteurRef.current = true
      }}
      onKeyDown={() => {
        gesteLecteurRef.current = true
      }}
      onScroll={(event) => {
        const conteneur = event.currentTarget
        // Defilement FANTOME de la bascule : mesure sur l'ancienne position, aucune intention
        // de lecture. Le lire allumait « ↓ Dernier message » une frame — le clignotement.
        if (
          doitIgnorerDefilementDeBascule({
            basculeEnCours: basculeConvRef.current,
            gesteLecteur: gesteLecteurRef.current
          })
        ) {
          dernierScrollTopRef.current = conteneur.scrollTop
          return
        }
        const nearBottom = isChatNearBottom(conteneur)
        // La position de lecture se retient a chaque mouvement DU LECTEUR : quitter une
        // conversation ne passe pas toujours par un evenement de fermeture (changement de
        // conversation, fermeture brutale de l'app). Un defilement provoque par l'APP, lui,
        // n'ecrit rien : c'est ce qui rouvrait le fil au milieu.
        if (activeRef.current && gesteLecteurRef.current)
          memoriserPositionLecture(activeRef.current, conteneur, mesurerMessagesRendus(conteneur))
        // Pendant une descente automatique (envoi d'un message, streaming, fin de tour), les
        // evenements `scroll` viennent de NOUS : les prendre pour un geste de lecture coupait le
        // suivi et laissait le fil arrete au milieu du tour. Seul un recul rend la main.
        /*
         * UN DEFILEMENT QUE PERSONNE N'A PROVOQUE NE COUPE PAS LE SUIVI.
         *
         * Defaut vecu le 2026-09-06 : « quand je prompt ca met pas la vue sur le dernier
         * message ». Entre l'envoi et la frame de descente, l'app bouge le fil elle-meme (le
         * champ de saisie se vide et rend sa hauteur). Cet evenement arrivait ici avec le fil
         * encore en haut, `nearBottom` repondait faux, le suivi tombait, et la descente
         * s'annulait a la frame suivante — personne ne descendait.
         *
         * Le discriminant existe deja : `gesteLecteurRef` n'est vrai que si la molette, un
         * doigt, le clavier ou le pointeur ont touche le fil. Un `scroll` sans geste vient
         * donc de NOUS, exactement comme pendant une descente en vol, et se juge sur le SIGNE
         * du deplacement au lieu de la seule distance au bas.
         */
        const suit =
          descenteEnVolRef.current || !gesteLecteurRef.current
            ? doitSuivreLeBas({
                suivaitLeBas: followTailRef.current,
                precedentTop: dernierScrollTopRef.current,
                top: conteneur.scrollTop,
                nearBottom
              })
            : nearBottom
        dernierScrollTopRef.current = conteneur.scrollTop
        followTailRef.current = suit
        dernieres.current.setScrolledAwayFromTail(!suit)
        if (suit) dernieres.current.setHasNewActivity(false)
      }}
    >
      {/* Chargement du fil : squelette pendant l'attente, bandeau ACTIONNABLE en cas d'échec.
              Un fil vide muet ne disait pas la différence entre « rien à afficher » et « la
              lecture a planté ». */}
      {convLoad.status === 'loading' && (
        <div className="conv-load-skeleton" role="status" aria-label={texteFil('fil.chargement')}>
          <span className="conv-load-skeleton-line" />
          <span className="conv-load-skeleton-line" />
          <span className="conv-load-skeleton-line" />
        </div>
      )}
      {convLoad.status === 'error' && (
        <div className="conv-load-error" role="alert">
          <span className="conv-load-error-text">
            <Glyphe>{texteFil('fil.illisible', { erreur: convLoad.error ?? '' })}</Glyphe>
          </span>
          {convLoad.target && (
            <button
              type="button"
              className="conv-load-retry"
              onClick={() => void dernieres.current.loadConv(convLoad.target as Conv)}
            >
              <Glyphe>{texteFil('fil.reessayer')}</Glyphe>
            </button>
          )}
        </div>
      )}

      {/* Sans cadre autour : le panneau de l'ancien bloc restait gris sur les thèmes clairs.
                La phrase REMPLIT la saisie, elle ne l'envoie pas (« 3+5 »). */}
      {convLoad.status === 'idle' && messages.length === 0 && (!busy || activeId === null) && (
        <AnimationAccueilChat
          libelle={texteFil('accueil.titre')}
          detail={texteFil('accueil.detail')}
          phrases={phrasesAccueil}
          usages={usagesAccueil}
          agentsAuTravail={busyConversations.size + presenceDepuisRunsVivants(liveRuns).runsActifs}
          saisieRemplie={brouillonPresent}
          actif={isActive}
          onChoisir={remplirStable}
        />
      )}

      {activeDirectiveReceipts
        .filter((receipt) => receipt.afterMessageIndex < 0)
        .map((receipt) => (
          <DirectiveReceiptRow
            key={`directive-receipt-${receipt.id}`}
            receipt={receipt}
            onAnnuler={annulerStable}
          />
        ))}

      <VueMesuree id="chat-fil" bloc cle={activeId}>
        <PointerMomentVideo.Provider value={pointerStable}>
          {/* Les runs en cours, pour le bloc des juges qui se remplit en direct. */}
          <RunsEnDirect.Provider value={runsDuFil}>
            {/* Boutons de choix des pages interactives : ils remplissent CETTE saisie. */}
            <RemplirSaisieDuFil.Provider value={remplirStable}>
              <EnvoyerDepuisLaPage.Provider value={envoyerStable}>
                <PagesReactDuFil.Provider value={pagesDuFil}>{filRendu}</PagesReactDuFil.Provider>
              </EnvoyerDepuisLaPage.Provider>
            </RemplirSaisieDuFil.Provider>
          </RunsEnDirect.Provider>
        </PointerMomentVideo.Provider>
      </VueMesuree>
    </div>
  )
}
