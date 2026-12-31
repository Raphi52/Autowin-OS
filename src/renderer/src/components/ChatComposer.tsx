/**
 * LE COMPOSER, ISOLÉ. Extrait de `ChatView.tsx` parce qu'une frappe y coûtait un rendu
 * de la vue ENTIÈRE : listes de conversations, panneaux, fil. Symptôme mesuré par l'utilisateur —
 * les lettres n'apparaissent pas, puis tombent d'un coup.
 *
 * Le contrat de l'extraction :
 * - le TEXTE en cours de frappe (et les palettes `/` et `;`, qui n'en dépendent que) vit ICI ;
 * - les BROUILLONS restent à ChatView (une carte par conversation) : chaque frappe lui est notifiée
 *   par `onDraftInput`, qui écrit la carte SANS re-rendre la vue ;
 * - ChatView réimpose une valeur (changement de conversation, préremplissage) via le handle
 *   impératif, jamais par une prop d'état — sinon la frappe repasserait par le parent.
 *
 * Ce qui n'appartient pas au composer (pièces jointes, cadrage, friction, méta) est reçu en
 * `ReactNode` : le parent les rend, elles ne se recalculent donc pas à chaque caractère.
 */
import {
  forwardRef,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import { matchSlashCommands, parseBtw, type SlashCommand } from './chat-view-model'
import { Council, ConseilsEnAttente } from './Council'
import { ConseilsEnAttenteContext } from './chat-view-brouillons'
import { NEW_DRAFT_KEY } from './chat-view-outils'
import type { ComposerDraft } from './chat-view-types'
import { questionCouncil, type MembreCouncil } from '../../../shared/council'
import { useTextes } from '../textes'
import { useTextesChatFil } from '../textes-ecrans/chat-fil'
import {
  applyMention,
  contexteDesMentions,
  matchMentions,
  type MentionCandidate,
  type MentionSources
} from './chat-mentions'
import {
  Dictee,
  GAIN_MAX,
  GAIN_MIN,
  dependancesDicteeNavigateur,
  insererDictee,
  type EtatDictee
} from './composer-dictee'
import { Spinner } from './Spinner'
import type { PropositionSuite } from '../../../shared/prompt-suivant'
import { saisieArriveeDUnBloc, ultrathinkResteTape } from '../../../shared/ultrathink'

/** Où le volume de capture est mémorisé : un micro trop faible doit se régler UNE fois, pas à chaque dictée. */
const CLE_GAIN_DICTEE = 'autowin.dictee.gain'

function gainMemorise(): number {
  try {
    const brut = Number(window.localStorage?.getItem(CLE_GAIN_DICTEE))
    if (Number.isFinite(brut) && brut >= GAIN_MIN && brut <= GAIN_MAX) return brut
  } catch {
    // Stockage indisponible (fenêtre restreinte) : on retombe sur le son du micro tel quel.
  }
  return 1
}

/** Le pont vers la transcription LOCALE (whisper.cpp), exposé par le préchargement. */
interface ApiWhisper {
  whisperTranscrire?: (w: Uint8Array) => Promise<string>
  whisperEtat?: () => Promise<{ installe: boolean }>
  whisperInstaller?: () => Promise<{ installe: boolean }>
}
const apiWhisper = (): ApiWhisper | undefined => (window as unknown as { api?: ApiWhisper }).api

/**
 * Déclare à l'app qu'une personne a TAPÉ « ultrathink » dans le texte qui part. Appelé avant
 * l'envoi : la déclaration précède le message, quel que soit son chemin (tour, orientation, file).
 * Sans pont (tests, aperçu hors Electron), rien ne part et le mot ne monte rien.
 */
function declarerUltrathinkTape(texte: string): void {
  const api = (
    window as unknown as { api?: { declarerUltrathinkTape?: (texte: string) => Promise<unknown> } }
  ).api
  void api?.declarerUltrathinkTape?.(texte)?.catch(() => undefined)
}

const pontWhisper = (): ((wav: Uint8Array) => Promise<string>) | undefined => {
  const api = apiWhisper()
  return api?.whisperTranscrire ? api.whisperTranscrire.bind(api) : undefined
}

/**
 * WHISPER EST-IL INSTALLÉ ? La seule présence de la fonction du pont ne le dit PAS : le processus
 * principal refuse de transcrire tant que le binaire et le modèle ne sont pas là
 * (`whisper-local.ts`, `transcrire`). Sans cette lecture, le micro s'ouvrait pour rien et l'échec
 * ressortait en « Rien n'a été reconnu » — un message faux.
 * Rend `null` quand l'état est illisible (pont absent) : on ne bloque pas sur une inconnue.
 */
async function whisperInstalle(): Promise<boolean | null> {
  const api = apiWhisper()
  if (!api?.whisperEtat) return null
  try {
    return (await api.whisperEtat()).installe === true
  } catch {
    return null
  }
}

/**
 * ICÔNES DU MICRO — dessinées, pas des emojis.
 *
 * DEMANDE DE L'UTILISATEUR (2026-09-02) : « l'icone est pourri, mets en un autre ». Un emoji 🎤 est
 * rendu par la police du système : couleur imposée, trait épais, taille imprévisible. Ces tracés
 * suivent `currentColor` (donc la couleur du bouton : neutre au repos, rouge en écoute) et restent
 * nets à 15 px comme à 13 px en mosaïque.
 *
 * LE MICRO EST UN MASQUE CSS, PAS UN <svg> ENFANT (2026-10-10, « quand je fais ctrl+molette ya
 * certains zoom où le micro est pas centré »). Chromium arrondit au pixel la boîte d'un <svg>
 * enfant INDÉPENDAMMENT de celle du rond : selon le zoom et la position du bouton, les deux tombent
 * sur des tailles de parité différente et le tracé glisse d'un demi-pixel, jusqu'à 2 px avec
 * l'ancien `translateX(-0.5px)`. Ce <span> remplit tout le bouton, donc il est arrondi COMME le
 * rond ; le tracé y est peint par `mask` (ChatView.css, `.composer-dictee-trait`). Mesuré dans
 * Electron 44 sur les 26 crans de zoom × 40 positions : 847/1040 décalés de ≥ 0,5 px avant,
 * 0/1040 après (pire écart 0,2 px).
 */
function IconeMicroTrait(): React.JSX.Element {
  return (
    <IconeGeste nom="micro" taille={19}>
      <span className="composer-dictee-trait" aria-hidden="true" />
    </IconeGeste>
  )
}

/** ENVOYER : un avion en plein, lisible sur le bouton de couleur vive. */
function IconeEnvoyer(): React.JSX.Element {
  return (
    <IconeGeste nom="envoyer" taille={20}>
      <svg
        viewBox="0 0 24 24"
        width="19"
        height="19"
        /* RECENTRAGE OPTIQUE (2026-09-04) : la masse de l avion penche vers le haut
         gauche, donc le centre GEOMETRIQUE ne tombe pas sur le centre PERCU du cercle.
         1 px vers le bas et vers la droite, demande par l utilisateur apres observation.
         Puis 1 px de plus vers la droite (2026-10-10 : « decale la fleche dans le
         bouton envoyer de 1 px a droite »). */
        style={{ transform: 'translate(2px, 1px)' }}
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {/* Avion en PLEIN avec son pli visible : le dart precedent se lisait comme une simple
          fleche a 16px (retour utilisateur, 2026-09-04). Le pli separe l aile du corps
          et rend l objet identifiable a cette taille. */}
        <path
          d="M2.2 21 22.4 12 2.2 3l0 7.1 13.3 1.9-13.3 1.9z"
          fill="currentColor"
          stroke="none"
        />
      </svg>
    </IconeGeste>
  )
}

/** Le carré d'arrêt : même trait, même graisse que le micro. */
function IconeArret(): React.JSX.Element {
  return (
    <IconeGeste nom="arreter" taille={15}>
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" />
      </svg>
    </IconeGeste>
  )
}

/** Les trois points de la transcription en cours. */
function IconeTranscription(): React.JSX.Element {
  return (
    <IconeGeste nom="attendre" taille={15}>
      <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" focusable="false">
        <g fill="currentColor">
          <circle cx="6" cy="12" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="18" cy="12" r="1.8" />
        </g>
      </svg>
    </IconeGeste>
  )
}

export interface ChatComposerHandle {
  /** Impose une valeur (brouillon rechargé, préremplissage) sans passer par un rendu du parent. */
  setInput: (value: string, conseil?: ComposerDraft['conseil']) => void
  focus: () => void
  /** Focus + caret placé (`-1` = fin du texte). */
  focusAt: (caret: number) => void
  /**
   * Insère au curseur, sans rien effacer, avec les espaces de la dictée (moment vidéo pointé). Un
   * texte sélectionné reste en place ET sélectionné : la référence s'insère juste avant lui.
   */
  insererAuCurseur: (texte: string) => void
}

export interface ChatComposerProps {
  busy: boolean
  hasActiveConversation: boolean
  /** Le dernier tour est reprenable — le composer y ajoute « et rien n'est tapé ». */
  resumeAvailable: boolean
  attachmentCount: number
  mentionSources: MentionSources
  skillCommands: SlashCommand[]
  ghostRecommendation: string | null
  /**
   * Les suites proposées par le modèle, de la mieux notée à la moins bien notée (trois au plus) :
   * montrées en boutons quand le champ est vide, un clic remplit le champ comme Tab.
   * Absent ou vide : seul le texte grisé reste, comme avant.
   */
  propositionsSuite?: readonly PropositionSuite[]
  placeholderPendantTour: boolean
  /** Chaque frappe : le parent écrit son brouillon. Ne doit PAS re-rendre le parent. */
  onDraftInput: (value: string, conseil?: ComposerDraft['conseil']) => void
  /** Bascule vide ↔ non-vide seulement : la home en dépend, pas chaque caractère. */
  onDraftPresence: (present: boolean) => void
  /** True si le texte est un `/btw` déjà traité — le composer n'envoie alors pas. */
  onBtw: () => boolean
  /** Seuls les champs qui envoient à pilotChat peuvent joindre les membres du conseil. */
  brouillonCouncil?: string | null
  brouillonInitial?: ComposerDraft
  onSend: (council?: MembreCouncil[]) => void
  onQueue: () => void
  onResume: () => void
  onPaste: (files: FileList) => void
  attachmentsNode?: ReactNode
  errorNode?: ReactNode
  cadrageNode?: ReactNode
  frictionNode?: ReactNode
  leadingNode?: ReactNode
  stopNode?: ReactNode
  metaNode?: ReactNode
}

/**
 * Hauteur libre AU-DESSUS d'un élément avant qu'un ancêtre ne la coupe (`overflow` non visible),
 * pour borner un encart superposé : au-delà, le texte serait rogné au lieu de défiler. Mesuré le
 * 2026-09-26 dans une fenêtre de 670 px : 213 px au-dessus de la palette `/`. Plancher de 80 px.
 */
function espaceAuDessus(element: HTMLElement): number {
  const haut = element.getBoundingClientRect().top
  let borne = 0
  for (let n = element.parentElement; n; n = n.parentElement) {
    if (getComputedStyle(n).overflowY !== 'visible')
      borne = Math.max(borne, n.getBoundingClientRect().top)
  }
  const PONT = 6 // la marge transparente entre l'encart et la liste (.slash-detail-zone)
  return Math.max(80, Math.floor(haut - borne - PONT - 4))
}

/**
 * Le message composé par les suites cochées : le texte tel quel pour une seule — le
 * clic d'avant, inchangé —, une liste numérotée au-delà, pour que l'agent les traite TOUTES.
 */
function composerSuites(textes: readonly string[]): string {
  if (textes.length <= 1) return textes[0] ?? ''
  return textes.map((t, i) => `${i + 1}. ${t}`).join('\n')
}

/**
 * AUTO-HAUTEUR DU CHAMP : la hauteur de son texte, 180 px au plus (règle d'avant l'extraction),
 * et JAMAIS plus que la place laissée par la colonne (2026-10-22). Mesuré à 900 × 670
 * avec deux suggestions cochées : la zone des messages était déjà à son minimum, la saisie ne
 * rétrécit pas, et un champ de 5 lignes poussait la rangée d'outils (∞, trombone, micro) hors du
 * cadre. Le champ est le seul élément de la saisie qui sait défiler : c'est lui qui rend la place
 * qui dépasse, sans descendre sous sa hauteur minimale (deux lignes, ChatView.css).
 *
 * LA SAISIE GARDE SA HAUTEUR PENDANT LA MESURE. En `auto`, un champ de plus de deux lignes rapetisse ;
 * la zone des messages prenait la place puis la rendait, et le navigateur recalait son défilement à
 * chaque lettre. Ce recalage attend la fin de l'image en cours : profilé à 1 008 ms par lettre, pour
 * 16 ms de calcul (gels `renderer:chat-saisie`). Tenue, la zone des messages ne bouge que si le
 * nombre de lignes change.
 */
function ajusterHauteurChamp(champ: HTMLTextAreaElement): void {
  const saisie = champ.closest<HTMLElement>('.composer')
  if (saisie) saisie.style.height = `${saisie.getBoundingClientRect().height}px`
  champ.style.height = 'auto'
  const voulue = Math.min(champ.scrollHeight, 180)
  champ.style.height = `${voulue}px`
  if (saisie) saisie.style.height = ''
  const colonne = saisie?.parentElement
  if (!saisie || !colonne) return
  const basVisible = colonne.getBoundingClientRect().top + colonne.clientTop + colonne.clientHeight
  const depassement = saisie.getBoundingClientRect().bottom - basVisible
  if (depassement <= 0) return
  const plancher = Number.parseFloat(getComputedStyle(champ).minHeight) || 0
  champ.style.height = `${Math.max(plancher, voulue - depassement)}px`
}

export const ChatComposer = forwardRef<ChatComposerHandle, ChatComposerProps>(
  function ChatComposer(props, ref): React.JSX.Element {
    const [input, setInput] = useState(props.brouillonInitial?.input ?? '')
    const [conseil, setConseil] = useState(props.brouillonInitial?.conseil)
    // Les textes de la zone de saisie suivent la langue de Settings · Interface.
    const { t } = useTextes()
    const { t: tFil } = useTextesChatFil()
    const conseils = useContext(ConseilsEnAttenteContext)
    const pendantConseil =
      props.busy && props.brouillonCouncil && conseils?.actifs.has(props.brouillonCouncil)
    const [slashIndex, setSlashIndex] = useState(0)
    const [slashDismissed, setSlashDismissed] = useState(false)
    /** Skill SURVOLÉE dans la palette `/` : son nom, pour afficher sa description entière. */
    const [slashSurvol, setSlashSurvol] = useState<string | null>(null)
    /** Hauteur disponible AU-DESSUS de la palette pour l'encart, mesurée à l'entrée du survol. */
    const [slashEspace, setSlashEspace] = useState(0)
    const [mentionIndex, setMentionIndex] = useState(0)
    const [mentionDismissed, setMentionDismissed] = useState(false)
    /** Suites COCHÉES : ne valent que tant que le champ est exactement leur composition. */
    const [suitesCochees, setSuitesCochees] = useState<readonly string[]>([])
    const inputRef = useRef<HTMLTextAreaElement>(null)
    const boutonCouncil = useRef<HTMLButtonElement>(null)
    const question = props.brouillonCouncil === undefined ? undefined : questionCouncil(input)

    // Auto-hauteur à la frappe : voir `ajusterHauteurChamp`. Les suggestions qui apparaissent ou
    // disparaissent changent aussi la place restante : effet déclaré plus bas, après leur calcul.

    // Une fenêtre qui rapetisse sans frappe réduit aussi la place : on réajuste au redimensionnement
    // de la colonne (jamais de la saisie elle-même, que le réajustement redimensionne à son tour).
    useEffect(() => {
      const colonne = inputRef.current?.closest('.composer')?.parentElement
      if (!colonne || typeof ResizeObserver === 'undefined') return
      const observateur = new ResizeObserver(() => {
        if (inputRef.current) ajusterHauteurChamp(inputRef.current)
      })
      observateur.observe(colonne)
      return () => observateur.disconnect()
    }, [])

    // Le parent n'a besoin que du BOOLÉEN « il y a un brouillon », pas de sa valeur.
    const present = input.trim().length > 0
    const presenceRef = useRef<boolean | null>(null)
    const onPresence = props.onDraftPresence
    useEffect(() => {
      if (presenceRef.current === present) return
      presenceRef.current = present
      onPresence(present)
    }, [present, onPresence])

    /**
     * Le « ultrathink » du brouillon a-t-il été tapé à la main ? Seul ce cas monte la réflexion
     * (règle de Claude Code) : collé, proposé ou rempli par l'app, le mot reste du texte.
     */
    const [ultrathinkTape, setUltrathinkTape] = useState(false)
    function suivreUltrathink(apres: string, tape: boolean): void {
      setUltrathinkTape((deja) =>
        ultrathinkResteTape({ avant: input, apres, dejaTape: deja, tape })
      )
    }

    /** `tape` : vrai seulement pour la frappe au clavier dans le champ. */
    function pousserTexte(value: string, tape = false): void {
      suivreUltrathink(value, tape)
      if (conseil && questionCouncil(value) === undefined) setConseil(undefined)
      setInput(value)
      props.onDraftInput(value)
    }

    /** Envoi ou mise en file du brouillon : l'app apprend d'abord si son « ultrathink » est tapé. */
    function envoyer(): void {
      if (question !== undefined) {
        // Entrée utilise le même bouton et ses mêmes refus, y compris pendant un tour.
        boutonCouncil.current?.click()
        return
      }
      // `/btw` est retiré avant l'envoi : l'app doit reconnaître le texte qui part, pas le brouillon.
      const btw = parseBtw(input)
      if (ultrathinkTape) declarerUltrathinkTape(btw.isBtw ? btw.body : input)
      if (props.busy && props.hasActiveConversation) props.onQueue()
      else props.onSend()
    }

    function acceptSlash(cmd: SlashCommand): void {
      pousserTexte(cmd.insert)
      setSlashIndex(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    }

    function acceptMention(candidate: MentionCandidate): void {
      const caret = inputRef.current?.selectionStart ?? input.length
      const { text, caret: nextCaret } = applyMention(input, candidate, caret)
      pousserTexte(text)
      setMentionIndex(0)
      setMentionDismissed(true)
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(nextCaret, nextCaret)
      })
    }

    /**
     * DICTÉE (micro) — même bouton pour le chat plein et la mosaïque : elles partagent CE composer.
     * Le texte reconnu repasse par `pousserTexte`, sinon le brouillon tenu par le parent serait
     * perdu au changement de conversation.
     */
    const [dicteeEtat, setDicteeEtat] = useState<EtatDictee>('inactif')
    const [dicteeErreur, setDicteeErreur] = useState<string | null>(null)
    /**
     * APERÇU EN COURS DE PHRASE — texte PROVISOIRE, jamais inséré dans le champ : il est remplacé au
     * rafraîchissement suivant, puis effacé quand la phrase finie est écrite pour de bon. Sans lui,
     * quelqu'un qui parle sans pause voit un champ vide et croit que le micro est mort.
     */
    const [dicteeApercu, setDicteeApercu] = useState('')
    /** Niveau du micro (0..1) : c'est le SEUL signe visible que la voix entre pendant qu'on parle. */
    const [dicteeNiveau, setDicteeNiveau] = useState(0)
    /** Volume de capture, réglable pendant qu'on parle : lu à chaque bloc audio via `dicteeGainRef`. */
    const [dicteeGain, setDicteeGain] = useState(gainMemorise)
    const dicteeGainRef = useRef(dicteeGain)
    useEffect(() => {
      dicteeGainRef.current = dicteeGain
    }, [dicteeGain])
    const dicteeRef = useRef<Dictee | null>(null)
    // `null` = pas encore su. Le bouton n'est barré que sur un « non » LU, jamais sur une inconnue.
    const [dicteeInstallee, setDicteeInstallee] = useState<boolean | null>(null)
    const [dicteeInstallation, setDicteeInstallation] = useState(false)
    // Démonter la vue ne doit pas laisser un micro ouvert.
    useEffect(() => () => dicteeRef.current?.annuler(), [])
    useEffect(() => {
      let vivant = true
      void whisperInstalle().then((etat) => {
        if (!vivant) return
        // Pas de message sous la barre : le bouton lui-même propose l'installation.
        setDicteeInstallee(etat)
      })
      return () => {
        vivant = false
      }
    }, [])

    /**
     * ÉCRIRE DANS LE CHAMP au fil de la parole. La valeur est LUE dans le champ à cet instant, pas
     * capturée au clic : l'utilisateur peut taper pendant que le micro tourne.
     */
    function ecrireDictee(texte: string): void {
      if (texte === '') return
      const el = inputRef.current
      const courant = el?.value ?? input
      const caret = el?.selectionStart ?? courant.length
      const suivant = insererDictee(courant, texte, caret)
      pousserTexte(suivant.texte)
      requestAnimationFrame(() => {
        const champ = inputRef.current
        if (!champ) return
        champ.focus()
        champ.setSelectionRange(suivant.caret, suivant.caret)
      })
    }

    /**
     * INSÉRER UNE RÉFÉRENCE VIDÉO SANS RIEN EFFACER (2026-10-11).
     *
     * Même calcul que la dictée (`insererDictee`), deux différences mesurées par
     * `ChatView.pointer-video.test.tsx` :
     * - une SÉLECTION reste sélectionnée, décalée de la longueur insérée (la dictée la réduisait à
     *   un curseur) ;
     * - le champ est écrit TOUT DE SUITE : deux pointages avant le prochain rendu React lisaient
     *   tous deux l'ancien `el.value`, et la seconde référence écrasait la première.
     */
    function insererSansEffacer(texte: string): void {
      if (texte.trim() === '') return
      const el = inputRef.current
      const courant = el?.value ?? input
      const debut = el?.selectionStart ?? courant.length
      const fin = el?.selectionEnd ?? debut
      const suivant = insererDictee(courant, texte, debut)
      const decalage = suivant.texte.length - courant.length
      const [selDebut, selFin] =
        debut === fin ? [suivant.caret, suivant.caret] : [debut + decalage, fin + decalage]
      if (el) {
        el.value = suivant.texte
        el.setSelectionRange(selDebut, selFin)
      }
      pousserTexte(suivant.texte)
      requestAnimationFrame(() => {
        const champ = inputRef.current
        if (!champ) return
        champ.focus()
        champ.setSelectionRange(selDebut, selFin)
      })
    }

    // Déclaré APRÈS `insererSansEffacer` : appelé avant sa déclaration, il était refusé par ESLint
    // (react-hooks, « Cannot access variable before it is declared »).
    // fix-ok: ChatComposer.tsx — insererAuCurseur lisait insererSansEffacer avant sa déclaration (eslint 244:44)
    useImperativeHandle(ref, () => ({
      // Texte posé par l'écran (brouillon rendu, suite proposée) : jamais de la frappe.
      setInput: (value, conseil) => {
        suivreUltrathink(value, false)
        setConseil(conseil)
        setInput(value)
      },
      focus: () => inputRef.current?.focus(),
      focusAt: (caret: number) => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        const pos = caret < 0 ? el.value.length : caret
        el.setSelectionRange(pos, pos)
      },
      // Le caret d'un champ quitté (clic sur le lecteur) est conservé par le navigateur : la
      // référence atterrit là où l'utilisateur écrivait.
      insererAuCurseur: (texte: string) => insererSansEffacer(texte)
    }))

    async function installerDictee(): Promise<void> {
      const api = apiWhisper()
      if (!api?.whisperInstaller) {
        setDicteeErreur(tFil('saisie.dictee.installationIndisponible'))
        return
      }
      setDicteeErreur(null)
      setDicteeInstallation(true)
      try {
        const etat = await api.whisperInstaller()
        setDicteeInstallee(etat.installe === true)
        if (etat.installe !== true) setDicteeErreur(tFil('saisie.dictee.installationEchouee'))
      } catch (cause) {
        setDicteeErreur(
          tFil('saisie.dictee.installationEchoueeDetail', {
            raison: cause instanceof Error ? cause.message : String(cause)
          })
        )
      } finally {
        setDicteeInstallation(false)
      }
    }

    async function basculerDictee(): Promise<void> {
      if (dicteeEtat === 'transcription' || dicteeInstallation) return
      if (dicteeEtat === 'inactif' && dicteeInstallee === false) {
        await installerDictee()
        return
      }
      if (dicteeEtat === 'ecoute') {
        setDicteeEtat('transcription')
        const dictee = dicteeRef.current
        // La FIN de phrase restée dans le tampon ; les phrases précédentes sont déjà écrites.
        const texte = (await dictee?.arreter()) ?? ''
        dicteeRef.current = null
        setDicteeApercu('')
        setDicteeEtat('inactif')
        setDicteeNiveau(0)
        if (texte === '') {
          if (dictee?.aDejaEcrit !== true) setDicteeErreur(tFil('saisie.dictee.rienReconnu'))
          return
        }
        ecrireDictee(texte)
        return
      }
      const transcrire = pontWhisper()
      if (!transcrire) {
        setDicteeErreur(tFil('saisie.dictee.indisponible'))
        return
      }
      // Re-lecture au clic : l'installation a pu se faire depuis l'ouverture de la vue.
      const installee = await whisperInstalle()
      setDicteeInstallee(installee)
      if (installee === false) return
      const dictee = new Dictee(
        dependancesDicteeNavigateur(
          transcrire,
          (texte) => {
            // Micro encore ouvert : le texte apparaît dans la barre de prompt pendant qu'on parle.
            if (dicteeRef.current === dictee) {
              ecrireDictee(texte)
              setDicteeApercu('')
            }
          },
          (apercu) => {
            if (dicteeRef.current === dictee) setDicteeApercu(apercu)
          },
          (niveau) => {
            if (dicteeRef.current === dictee) setDicteeNiveau(niveau)
          },
          () => dicteeGainRef.current
        )
      )
      dicteeRef.current = dictee
      setDicteeErreur(null)
      setDicteeApercu('')
      setDicteeNiveau(0)
      setDicteeEtat('ecoute')
      if (!(await dictee.demarrer())) {
        dicteeRef.current = null
        setDicteeEtat('inactif')
        setDicteeNiveau(0)
        setDicteeErreur(tFil('saisie.dictee.microIndisponible'))
      }
    }

    const champVide = !input.trim() && props.attachmentCount === 0
    const canResume = props.resumeAvailable && champVide
    /*
     * ENVOYER ET DICTER, UN SEUL BOUTON (2026-12-02 : « le bouton envoyer quand j'ai rien écrit il
     * doit lancer le micro »). Champ vide → le micro ; dès qu'il y a de quoi partir → l'avion.
     * Une dictée commencée garde le bouton jusqu'à sa fin : le texte qu'elle écrit en route remplit
     * le champ, et l'avion ne doit pas remplacer l'arrêt sous le doigt. Au repos, Reprendre passe
     * avant le micro : c'est le geste attendu juste après un tour coupé.
     */
    const dicteeEnCours = dicteeEtat !== 'inactif' || dicteeInstallation
    const reprise = canResume && !dicteeEnCours
    const boutonDictee = dicteeEnCours || (champVide && !canResume)
    const libelleDictee =
      dicteeEtat === 'ecoute'
        ? t('chat.dictee.arreterEtTranscrire')
        : dicteeEtat === 'transcription'
          ? t('chat.dictee.transcription')
          : dicteeInstallation
            ? t('chat.dictee.installation')
            : dicteeInstallee === false
              ? t('chat.dictee.nonInstallee')
              : t('chat.dictee.dicter')
    const titreDictee = dicteeInstallation
      ? t('chat.dictee.installation')
      : dicteeInstallee === false
        ? t('chat.dictee.nonInstallee')
        : (dicteeErreur ??
          (dicteeEtat === 'ecoute' ? t('chat.dictee.arreter') : t('chat.dictee.dicterWhisper')))
    const mentions = matchMentions(input, props.mentionSources)
    const mentionsVisibles = mentionDismissed ? [] : mentions
    const slashItems =
      question === undefined
        ? matchSlashCommands(input, props.skillCommands).filter(
            (cmd) => cmd.name !== 'council' || props.brouillonCouncil !== undefined
          )
        : []
    const slashVisibles = slashDismissed ? [] : slashItems
    const mentionSel = Math.min(mentionIndex, mentionsVisibles.length - 1)
    const slashSel = Math.min(slashIndex, slashVisibles.length - 1)
    // Description ENTIÈRE de la skill survolée — seulement si elle dit plus que le libellé court.
    // Déduite des lignes VISIBLES : une skill filtrée par la frappe ne laisse pas d'encart orphelin.
    const slashDetail = slashVisibles.find(
      (c) => c.name === slashSurvol && c.description && c.description !== c.hint
    )
    /*
     * LES SUITES EN BOUTONS : seulement champ VIDE, hors tour en cours et sans palette
     * ouverte — dès qu'on tape, on écrit autre chose, et pendant un tour le champ sert à orienter.
     * COCHABLES (« je veux pouvoir cocher plusieurs propositions ») : les boutons
     * restent aussi tant que le champ est EXACTEMENT la composition des cases cochées. L'état des
     * cases est déduit de ce champ, pas tenu à part : un texte retouché, envoyé ou vidé décoche
     * tout de lui-même, sans effet de remise à zéro à synchroniser.
     */
    const propositions = props.propositionsSuite ?? []
    const cocheesEnCours =
      suitesCochees.length > 0 && input === composerSuites(suitesCochees) ? suitesCochees : []
    const suitesVisibles =
      (input.trim() === '' || cocheesEnCours.length > 0) &&
      !props.placeholderPendantTour &&
      mentionsVisibles.length === 0 &&
      slashVisibles.length === 0
        ? propositions
        : []

    // Auto-hauteur (voir `ajusterHauteurChamp`) : à la frappe, et quand les suggestions apparaissent
    // ou disparaissent — elles prennent ou rendent de la place au-dessus du champ.
    useEffect(() => {
      if (inputRef.current) ajusterHauteurChamp(inputRef.current)
    }, [input, suitesVisibles.length])

    function basculerSuite(texte: string): void {
      // Ordre AFFICHÉ (mieux notée d'abord), pas ordre des clics : le champ reste prévisible.
      // Toutes se cochent : `cumulable` borne l'envoi automatique, pas une personne qui choisit
      // et relit le champ avant d'envoyer.
      const suivantes = propositions
        .map((p) => p.texte)
        .filter((t) => (t === texte ? !cocheesEnCours.includes(t) : cocheesEnCours.includes(t)))
      setSuitesCochees(suivantes)
      pousserTexte(composerSuites(suivantes))
      requestAnimationFrame(() => {
        const el = inputRef.current
        if (!el) return
        el.focus()
        el.setSelectionRange(el.value.length, el.value.length)
      })
    }

    return (
      // `data-origine` : lu par l'Alt+clic « C'est quoi ça ? » (reference-element.ts).
      <div className="composer" data-origine="saisie">
        <div className="composer-field">
          {props.attachmentsNode}
          {props.errorNode}
          {props.cadrageNode}
          {props.frictionNode}
          {mentionsVisibles.length > 0 ? (
            <ul
              className="slash-palette mention-palette fade-in"
              role="listbox"
              aria-label={t('chat.cibles')}
              data-testid="mention-palette"
            >
              {mentionsVisibles.map((c, i) => (
                <li
                  key={`${c.kind}:${c.id}`}
                  role="option"
                  aria-selected={i === mentionSel}
                  className={`slash-item${i === mentionSel ? ' is-selected' : ''}`}
                  data-testid="mention-item"
                  onMouseDown={(ev) => {
                    ev.preventDefault() // garde le focus du composer
                    acceptMention(c)
                  }}
                >
                  {/* « @fichier » reste tel quel : c'est la syntaxe de mention que la saisie insère
                      et que le chat relit (`mentionRef`, chat-mentions.ts). */}
                  <span className="slash-name mono">
                    {c.kind === 'run' ? '@run' : '@fichier'} {c.label}
                  </span>
                  {c.hint && <span className="slash-hint">{c.hint}</span>}
                </li>
              ))}
            </ul>
          ) : null}
          {slashVisibles.length > 0 ? (
            /*
              DESCRIPTION ENTIÈRE AU SURVOL (demande du 2026-09-26) : un encart SUPERPOSÉ au-dessus
              de la liste, qui ne décale rien. Deux formes ont été mesurées fausses dans l'app
              (scripts/cdp-slash-palette-survol.mjs) : déplier la ligne faisait sauter les lignes
              suivantes sous la souris ; un encart dans le flux poussait la liste de 239 px vers
              le bas (la zone des messages ne rétrécit pas assez). Il reste affiché tant que le
              pointeur est dans le bloc, encart compris, pour pouvoir le faire défiler.
            */
            <div className="slash-palette-bloc" onMouseLeave={() => setSlashSurvol(null)}>
              {slashDetail ? (
                <div className="slash-detail-zone">
                  <div
                    className="slash-detail"
                    data-testid="slash-detail"
                    style={{ maxHeight: slashEspace }}
                  >
                    <span className="slash-name mono">/{slashDetail.name}</span>
                    <p className="slash-detail-texte">{slashDetail.description}</p>
                  </div>
                </div>
              ) : null}
              <ul className="slash-palette fade-in" role="listbox" aria-label={t('chat.commandes')}>
                {slashVisibles.map((c, i) => (
                  <li
                    key={c.name}
                    role="option"
                    aria-selected={i === slashSel}
                    className={`slash-item${i === slashSel ? ' is-selected' : ''}`}
                    onMouseEnter={(ev) => {
                      const bloc = ev.currentTarget.closest('.slash-palette-bloc')
                      if (bloc instanceof HTMLElement) setSlashEspace(espaceAuDessus(bloc))
                      setSlashSurvol(c.name)
                    }}
                    onMouseDown={(ev) => {
                      ev.preventDefault() // garde le focus du composer
                      acceptSlash(c)
                    }}
                  >
                    <span className="slash-name mono">/{c.name}</span>
                    <span className="slash-hint">{c.hint}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {suitesVisibles.length > 0 ? (
            <div
              className="composer-suites fade-in"
              role="group"
              aria-label={t('chat.suites')}
              data-testid="composer-suites"
            >
              {/* Titre du bloc, demandé tel quel par l'utilisateur. */}
              <span className="composer-suites-titre" aria-hidden="true">
                {t('chat.suites')}
              </span>
              {suitesVisibles.map((suite, i) => {
                const cochee = cocheesEnCours.includes(suite.texte)
                return (
                  <button
                    key={suite.texte}
                    type="button"
                    role="checkbox"
                    aria-checked={cochee}
                    className={`composer-suite${i === 0 ? ' is-best' : ''}${cochee ? ' is-cochee' : ''}`}
                    data-testid="composer-suite"
                    title={`${suite.texte}\n\n${
                      i === 0 ? `${t('chat.suites.mieuxNotee')}\n` : ''
                    }${t('chat.suites.aide')}`}
                    // Garde le focus du champ : le clic remplit, l'Entrée envoie juste après.
                    onMouseDown={(ev) => ev.preventDefault()}
                    onClick={() => basculerSuite(suite.texte)}
                  >
                    <span className="composer-suite-case" aria-hidden="true">
                      {cochee && <Glyphe>✓</Glyphe>}
                    </span>
                    {suite.score !== null ? (
                      <span
                        className="composer-suite-score mono"
                        aria-label={t('chat.suites.note', { score: suite.score })}
                      >
                        {suite.score}
                      </span>
                    ) : null}
                    <span className="composer-suite-texte">{suite.texte}</span>
                  </button>
                )
              })}
            </div>
          ) : null}
          {/* Dans le conseil, seul le menu de chaque membre détermine son effort. */}
          {ultrathinkTape && question === undefined ? (
            <span
              className="composer-ultrathink"
              data-testid="composer-ultrathink"
              title={tFil('saisie.ultrathink.titre')}
            >
              <span className="composer-ultrathink-mot">ultrathink</span>{' '}
              {tFil('saisie.ultrathink')}
            </span>
          ) : null}
          {props.brouillonCouncil !== undefined && (
            <ConseilsEnAttente
              fil={props.brouillonCouncil ?? NEW_DRAFT_KEY}
              champOccupe={input.length > 0 || props.attachmentCount > 0}
            />
          )}
          {question !== undefined && (
            <Council
              key={conseil?.refus?.turnId ?? props.brouillonCouncil}
              conseil={conseil}
              choisir={(choix) => {
                const suivant = { ...conseil, choix }
                setConseil(suivant)
                props.onDraftInput(input, suivant)
              }}
              conversationId={props.brouillonCouncil ?? undefined}
              longueurQuestion={
                question.length + contexteDesMentions(question, props.mentionSources).length
              }
              avecPieceJointe={props.attachmentCount > 0}
              occupe={props.busy}
              bouton={boutonCouncil}
              envoyer={props.onSend}
            />
          )}
          <div className="composer-input-row">
            {/*
              APERCU DE DICTEE, EN GRIS, DANS LE CHAMP LUI-MEME.
              Un textarea natif ne sait pas afficher deux couleurs : le texte provisoire est donc
              peint par un calque pose EXACTEMENT sur le champ (memes police, taille et marges),
              ou le texte deja saisi est rendu invisible pour reserver sa place, et seul l'apercu
              se voit. Le calque ne recoit aucun clic : le curseur reste dans le vrai champ.
            */}
            {dicteeApercu !== '' && dicteeEtat === 'ecoute' ? (
              <div
                className="composer-dictee-apercu"
                data-testid="composer-dictee-apercu"
                aria-hidden="true"
              >
                <span className="composer-dictee-apercu-place">{input}</span>
                <span className="composer-dictee-apercu-texte">
                  {input !== '' && !input.endsWith(' ') ? ' ' : ''}
                  {dicteeApercu}
                </span>
              </div>
            ) : null}
            {props.leadingNode}
            <textarea
              ref={inputRef}
              className="input grow"
              rows={1}
              value={input}
              onChange={(e) => {
                pousserTexte(
                  e.target.value,
                  !saisieArriveeDUnBloc((e.nativeEvent as InputEvent).inputType)
                )
                setSlashDismissed(false)
                setSlashIndex(0)
                setMentionDismissed(false)
                setMentionIndex(0)
              }}
              onKeyDown={(e) => {
                // La palette de MENTIONS passe avant la slash : les deux ne peuvent pas être
                // ouvertes en même temps (une mention exclut un `/` en tête de frappe).
                if (!mentionDismissed && mentions.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setMentionIndex((i) => (i + 1) % mentions.length)
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setMentionIndex((i) => (i - 1 + mentions.length) % mentions.length)
                    return
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    acceptMention(mentions[Math.min(mentionIndex, mentions.length - 1)])
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setMentionDismissed(true)
                    return
                  }
                }
                if (!slashDismissed && slashItems.length > 0) {
                  if (e.key === 'ArrowDown') {
                    e.preventDefault()
                    setSlashIndex((i) => (i + 1) % slashItems.length)
                    return
                  }
                  if (e.key === 'ArrowUp') {
                    e.preventDefault()
                    setSlashIndex((i) => (i - 1 + slashItems.length) % slashItems.length)
                    return
                  }
                  if (e.key === 'Enter' || e.key === 'Tab') {
                    e.preventDefault()
                    acceptSlash(slashItems[Math.min(slashIndex, slashItems.length - 1)])
                    return
                  }
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setSlashDismissed(true)
                    return
                  }
                }
                // Ghost-text (CLI-like) : Tab accepte la recommandation quand le champ est vide
                // et qu'aucun menu slash n'est actif. Remplit l'input avec l'étape recommandée.
                // Maj+Tab coche TOUTES les suites affichées ; Tab seul prend la mieux notée.
                if (
                  e.key === 'Tab' &&
                  e.shiftKey &&
                  input.trim() === '' &&
                  suitesVisibles.length > 1
                ) {
                  e.preventDefault()
                  const toutes = suitesVisibles.map((p) => p.texte)
                  setSuitesCochees(toutes)
                  pousserTexte(composerSuites(toutes))
                  return
                }
                if (
                  e.key === 'Tab' &&
                  !props.placeholderPendantTour &&
                  props.ghostRecommendation &&
                  input.trim() === ''
                ) {
                  e.preventDefault()
                  // Tab coche la mieux notée quand elle est un bouton : on peut en ajouter d'autres.
                  const ghost = props.ghostRecommendation
                  setSuitesCochees(propositions.some((p) => p.texte === ghost) ? [ghost] : [])
                  pousserTexte(ghost)
                  return
                }
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  if (question === undefined && props.onBtw()) return
                  envoyer()
                }
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData?.files
                if (pasted && pasted.length > 0) {
                  e.preventDefault()
                  props.onPaste(pasted)
                }
              }}
              placeholder={
                props.placeholderPendantTour
                  ? pendantConseil
                    ? tFil('council.apres')
                    : t('chat.placeholder.pendantTour')
                  : props.ghostRecommendation
                    ? `⇥ ${props.ghostRecommendation}`
                    : t('chat.placeholder')
              }
            />
            {props.metaNode}
            {/* La jauge suit `.composer-meta` (ChatComposerExtras.css) : elle se pose au bout de la
                rangée d'outils, sous le bouton qui écoute, au lieu de s'intercaler entre les icônes. */}
            {dicteeEtat === 'ecoute' ? (
              <span
                className="composer-dictee-niveau"
                data-testid="composer-dictee-niveau"
                // Niveau brut ×4 : la parole normale vit vers 0,05-0,25 en valeur efficace, une
                // barre à l'échelle 1 resterait plate et ne prouverait rien à l'oeil.
                style={{ '--niveau': String(Math.min(1, dicteeNiveau * 4)) } as React.CSSProperties}
                title={t('chat.dictee.niveau', { gain: dicteeGain.toFixed(1) })}
              >
                <i aria-hidden="true" />
                {/* Le réglage VIT SUR la barre verticale : curseur vertical transparent posé
                    dessus, pas une seconde barre horizontale à côté (demande du 2026-09-03). */}
                <input
                  type="range"
                  className="composer-dictee-gain"
                  data-testid="composer-dictee-gain"
                  min={GAIN_MIN}
                  max={GAIN_MAX}
                  step={0.1}
                  value={dicteeGain}
                  onChange={(e) => {
                    const valeur = Number(e.target.value)
                    setDicteeGain(valeur)
                    try {
                      window.localStorage?.setItem(CLE_GAIN_DICTEE, String(valeur))
                    } catch {
                      // Réglage non mémorisé : il vaut quand même pour la dictée en cours.
                    }
                  }}
                  aria-label={t('chat.dictee.volume')}
                  title={t('chat.dictee.volumeTitre', { gain: dicteeGain.toFixed(1) })}
                />
              </span>
            ) : null}
            {props.stopNode}
            {/* `is-stop` en écoute : chaque thème peint déjà ce bouton en rouge d'arrêt sous cette
                classe et l'exclut de son habillage « prêt à envoyer » (ChatView.css, thèmes). */}
            {(question === undefined || boutonDictee) && (
              <button
                className={`btn-accent btn composer-send${reprise ? ' is-resume' : ''}${
                  boutonDictee ? ' is-dictee' : ''
                }${dicteeEtat === 'ecoute' ? ' is-stop is-recording' : ''}`}
                data-testid="composer-send"
                data-mode={reprise ? 'reprise' : boutonDictee ? 'dictee' : 'envoi'}
                onClick={() => {
                  if (boutonDictee) {
                    void basculerDictee()
                    return
                  }
                  if (props.onBtw()) return
                  // Plus de branche « composer vide → arrêter » : Stop a son propre bouton, ce bouton
                  // ne fait plus qu'une chose à la fois — dicter, reprendre, mettre en file, ou envoyer.
                  if (reprise) {
                    props.onResume()
                    return
                  }
                  envoyer()
                }}
                disabled={
                  boutonDictee
                    ? dicteeEtat === 'transcription' || dicteeInstallation
                    : props.busy
                      ? !props.hasActiveConversation || !input.trim()
                      : reprise
                        ? false
                        : champVide
                }
                aria-pressed={boutonDictee ? dicteeEtat === 'ecoute' : undefined}
                aria-label={
                  boutonDictee
                    ? libelleDictee
                    : reprise
                      ? t('chat.envoi.reprendreAria')
                      : props.busy
                        ? pendantConseil
                          ? tFil('council.apres')
                          : t('chat.envoi.orienterAria')
                        : t('chat.envoi.envoyerAria')
                }
                title={boutonDictee ? titreDictee : undefined}
              >
                {boutonDictee ? (
                  dicteeInstallation ? (
                    // L'installation dure : l'atome animé dit « ça bosse », comme partout ailleurs.
                    <Spinner size={15} />
                  ) : dicteeEtat === 'transcription' ? (
                    <IconeTranscription />
                  ) : dicteeEtat === 'ecoute' ? (
                    <IconeArret />
                  ) : (
                    // Enfant DIRECT du bouton : son masque remplit le rond (voir IconeMicroTrait).
                    <IconeMicroTrait />
                  )
                ) : (
                  <span className="composer-btn-glyph" aria-hidden="true">
                    {reprise ? <Glyphe>↻</Glyphe> : <IconeEnvoyer />}
                  </span>
                )}
                <span className="composer-btn-label">
                  {boutonDictee
                    ? libelleDictee
                    : reprise
                      ? t('chat.envoi.reprendre')
                      : props.busy
                        ? pendantConseil
                          ? t('chat.envoi.envoyer')
                          : t('chat.envoi.orienter')
                        : t('chat.envoi.envoyer')}
                </span>
              </button>
            )}
          </div>
          {dicteeErreur ? (
            <div
              className="composer-dictee-message"
              data-testid="composer-dictee-message"
              role="status"
            >
              {dicteeErreur}
            </div>
          ) : null}
        </div>
      </div>
    )
  }
)
