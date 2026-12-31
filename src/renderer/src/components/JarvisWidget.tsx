import { useCallback, useEffect, useRef, useState } from 'react'
import { Glyphe, IconeGeste } from '../apparence/icones'
import { JarvisAnneau } from './JarvisAnneau'
import type { ModeleDuFil } from './chat-view-types'
import { sousAgentsDuFilNeuf } from './modele-sous-agents-memorise'
import { jouerBipEveil } from './jarvis-bip'
import { fabriqueMoteur } from './jarvis-moteur'
import {
  listerVoix,
  oublierEtatPiper,
  oublierVoixChoisie,
  parler,
  taireJarvis,
  VOIX_PIPER_URI
} from './jarvis-parole'

/**
 * Décroissance de la crête par image d'affichage (~60/s) : ~1 s pour retomber d'une voix forte au
 * silence. Plus rapide, le verdict clignote entre les mots ; plus lent, il ment sur l'instant.
 */
const DECROISSANCE_CRETE = 0.96
import { type MoteurVocal } from './jarvis-moteur-whisper'
import {
  EVENEMENT_NOM_JARVIS,
  ecrireNomJarvis,
  lireNomJarvis,
  NOM_JARVIS_LONGUEUR_MAX,
  titreJarvis
} from './jarvis-nom'
import {
  DEBIT_MAX,
  DEBIT_MIN,
  HAUTEUR_MAX,
  HAUTEUR_MIN,
  ecrireReglageVoix,
  lireReglageVoix,
  type ReglageVoix
} from './jarvis-voix-reglage'
import {
  MESSAGE_VERDICT,
  SEUIL_MAX,
  SEUIL_MIN,
  SEUIL_PAROLE,
  jaugeDepuisNiveau,
  verdictMicro,
  type VerdictMicro
} from './whisper-audio'
import type { EtatWhisper } from '../../../main/media/whisper-local'
import type { EtatPiper } from '../../../main/media/piper-local'
import {
  basculerEcoute,
  ecouteInitiale,
  erreurDAutorisationMicro,
  erreurRattrapableParMicro,
  evenementsDirects,
  extraireCommandeEveil,
  messageErreurMoteur,
  phraseDeJarvis,
  estEcho,
  reagirAParole,
  retenirPhraseDite,
  type EvenementDirect,
  type JarvisEcoute,
  type ModeEcoute,
  type PhraseDite,
  type SommaireDirect
} from './jarvis-voice'
import { langueCourante } from '../langue'
import { traduireAccueil, useTextesAccueil } from '../textes-ecrans/accueil'

/**
 * Le widget d'accueil pour PARLER a Jarvis, et pour voir ce qui se passe pendant qu'on lui parle.
 *
 * Deux choses seulement vivent ici, parce qu'elles ne sont pas testables hors navigateur : le moteur
 * de reconnaissance vocale et le sondage des conversations. Toutes les DECISIONS (une parole
 * compte-t-elle ? est-ce un ordre ? qu'est-ce qui a bouge ?) sont dans `jarvis-voice.ts`, ou elles
 * se prouvent sans micro.
 *
 * Deux gardes qui ne doivent pas etre « simplifiees » :
 *  - la relance sur `onend` est GARDEE par l'interrupteur : un moteur qui repart apres l'arret
 *    laisserait un micro ouvert a l'insu de l'utilisateur.
 *  - rien ne part vers un run sans le mot d'eveil : un micro continu entend toute la piece.
 */

interface ApiJarvis {
  conversations?: () => Promise<SommaireDirect[]>
  conversationsCreate?: (p: {
    title: string
    category: string
    provider: string
    modeleSousAgents?: ModeleDuFil
  }) => Promise<{ id: string }>
  whisperEtat?: () => Promise<EtatWhisper>
  whisperInstaller?: () => Promise<EtatWhisper>
  whisperTranscrire?: (wav: Uint8Array) => Promise<string>
  ouvrirReglagesMicro?: () => Promise<{ ouvert: boolean; raison?: string }>
  piperEtat?: () => Promise<EtatPiper>
  piperInstaller?: () => Promise<EtatPiper>
  pilotChat?: (
    messages: Array<{ role: 'user' | 'assistant'; content: string }>,
    conversationId?: string
  ) => Promise<{ ok: boolean; cancelled: boolean; error?: string }>
}

/**
 * LES ICONES DES DEUX SOURDINES, dessinees en SVG plutot qu'en emoji.
 *
 * DEMANDE DE L'UTILISATEUR (2026-09-02) : « l'icone micro est pourri ». Un emoji est rendu par la
 * police du systeme : couleur imposee, trait epais, taille imprevisible — il jurait avec le HUD
 * or et fin du widget. Ces traces suivent `currentColor`, donc la couleur du bouton (or au repos,
 * rouge en sourdine), et restent nets a 12 px.
 */
function IconeMicro({ coupe }: { coupe: boolean }): React.JSX.Element {
  return (
    <IconeGeste nom={coupe ? 'micro-coupe' : 'micro'} taille={15}>
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <rect x="9" y="2" width="6" height="11" rx="3" />
          <path d="M5 11a7 7 0 0 0 14 0" />
          <path d="M12 18v3" />
          {coupe ? <path d="M4 3l16 18" /> : null}
        </g>
      </svg>
    </IconeGeste>
  )
}

function IconeSon({ coupe }: { coupe: boolean }): React.JSX.Element {
  return (
    <IconeGeste nom={coupe ? 'son-coupe' : 'son'} taille={15}>
      <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden="true" focusable="false">
        <g
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 9v6h4l5 4V5L8 9H4z" />
          {coupe ? (
            <path d="M17 9l5 6M22 9l-5 6" />
          ) : (
            <>
              <path d="M17 9a4 4 0 0 1 0 6" />
              <path d="M19.5 6.5a8 8 0 0 1 0 11" />
            </>
          )}
        </g>
      </svg>
    </IconeGeste>
  )
}

const apiJarvis = (): ApiJarvis | undefined => (window as unknown as { api?: ApiJarvis }).api

/** Le direct se relit souvent : c'est ce qui le rend « direct ». Assez lent pour rester gratuit. */
const SONDAGE_MS = 4_000
const MAX_EVENEMENTS = 12

/**
 * Le nom regle, RELU EN DIRECT.
 *
 * Le reglage vit dans la meme fenetre que le widget : le navigateur n'y emet pas `storage`, donc
 * sans l'evenement de `jarvis-nom` le widget garderait l'ancien nom jusqu'au redemarrage — c'est
 * exactement « il ne connait pas son nom quand je le change ». Un `ref` accompagne l'etat parce que
 * la reconnaissance vocale lit le nom HORS rendu, dans ses rappels.
 */
function useNomJarvis(): { nom: string; nomRef: React.MutableRefObject<string> } {
  const [nom, setNom] = useState<string>(() => lireNomJarvis(window.localStorage))
  const nomRef = useRef(nom)
  useEffect(() => {
    // Le `ref` est ecrit ICI, jamais pendant le rendu : React interdit d'y toucher au rendu, et
    // c'est ce chemin-la qui doit rester juste puisque le micro lit le nom hors rendu.
    const relire = (): void => {
      const courant = lireNomJarvis(window.localStorage)
      nomRef.current = courant
      setNom(courant)
    }
    window.addEventListener(EVENEMENT_NOM_JARVIS, relire)
    // L'autre fenetre (ou un autre onglet) reste couverte par l'evenement standard.
    window.addEventListener('storage', relire)
    relire()
    return () => {
      window.removeEventListener(EVENEMENT_NOM_JARVIS, relire)
      window.removeEventListener('storage', relire)
    }
  }, [])
  return { nom, nomRef }
}

export function JarvisWidget(): React.JSX.Element {
  const { t } = useTextesAccueil()
  const { nom: nomJarvis, nomRef } = useNomJarvis()
  /**
   * LES REGLAGES DE L'ASSISTANT, DANS SON PROPRE WIDGET.
   *
   * DEMANDE DE L'UTILISATEUR (2026-09-01) : « les settings liees a Bernard doivent etre dans le
   * widget ». Ils vivaient dans le panneau « Reglages » de l'accueil, a l'autre bout de l'ecran de
   * la tuile qu'ils reglent — et melanges aux reglages de la PAGE (widgets affiches, disposition),
   * qui n'ont rien a voir avec l'assistant.
   */
  /**
   * Ce qui est TAPE, distinct du nom RETENU : le nom retenu ne peut jamais etre vide (la tuile doit
   * garder un titre), alors que la saisie doit pouvoir l'etre le temps d'effacer pour retaper.
   */
  const [saisieNom, setSaisieNom] = useState(nomJarvis)
  const changerNom = useCallback((saisie: string): void => {
    setSaisieNom(saisie)
    // `ecrireNomJarvis` emet l'evenement que `useNomJarvis` ecoute : le titre de la tuile suit.
    ecrireNomJarvis(window.localStorage, saisie)
  }, [])
  /**
   * LES VOIX DU POSTE. La liste n'est PAS prete au premier rendu : les navigateurs la chargent en
   * differe et previennent par `voiceschanged`. Sans cette souscription, le menu resterait vide sur
   * un poste qui a pourtant des voix.
   */
  const [voixDisponibles, setVoixDisponibles] = useState<SpeechSynthesisVoice[]>(() => listerVoix())
  const [reglageVoix, setReglageVoix] = useState<ReglageVoix>(() =>
    lireReglageVoix(window.localStorage)
  )
  useEffect(() => {
    const relever = (): void => setVoixDisponibles(listerVoix())
    relever()
    const synthese = (window as unknown as { speechSynthesis?: EventTarget }).speechSynthesis
    synthese?.addEventListener?.('voiceschanged', relever)
    return () => synthese?.removeEventListener?.('voiceschanged', relever)
  }, [])
  /**
   * Enregistre le changement ET oublie la voix deja chargee : sans cet oubli, l'assistant garderait
   * jusqu'au redemarrage la voix prise a sa premiere phrase, et le nouveau choix serait inaudible.
   */
  const changerReglageVoix = useCallback((modification: Partial<ReglageVoix>): void => {
    const retenu = ecrireReglageVoix(window.localStorage, modification)
    oublierVoixChoisie()
    setReglageVoix(retenu)
  }, [])
  const essayerVoix = useCallback((): void => {
    oublierVoixChoisie()
    // RESTE EN FRANÇAIS : c'est la voix française choisie d'office qui le prononce.
    void parler('Bonjour, je suis a votre ecoute.')
  }, [])
  const [ecoute, setEcoute] = useState<JarvisEcoute>(ecouteInitiale)
  /**
   * L'ETAT D'ECOUTE LU HORS RENDU — parce qu'un envoi ne doit JAMAIS partir d'un updater.
   *
   * DEFAUT VECU le 2026-09-01 : une phrase dictee UNE fois lancait jusqu'a 6 tours en
   * 1,5 s. `reagirAParole` etait appelee DANS l'updater de `setEcoute`, et l'ordre partait de la.
   * Or React reexecute un updater a sa guise — deux fois d'office sous StrictMode, davantage
   * quand la file d'updates est rejouee — et chaque rejeu renvoyait la meme phrase au pilote.
   * L'updater redevient PUR : la reaction se calcule ici, sur cette reference, et l'effet de bord
   * (bip, envoi) part une seule fois, hors du rendu.
   */
  const ecouteRef = useRef(ecoute)
  /**
   * LES DEUX SOURDINES DU WIDGET — micro coupé, voix coupée. Deux choses distinctes : on peut
   * vouloir dicter sans que l'assistant réponde à voix haute (bureau partagé), ou le laisser
   * parler tout en fermant le micro. Elles sont donc SÉPARÉES, et lues hors rendu par des `ref`
   * puisque le micro et la parole travaillent en dehors du rendu React.
   */
  /**
   * CE QUE L'ASSISTANT VIENT DE DIRE À VOIX HAUTE, avec l'heure. Sert à reconnaître SA PROPRE voix
   * quand le micro la reprend (voir `estEcho`). On ne ferme PAS le micro pendant qu'il parle :
   * enchaîner un second ordre pendant « Tout de suite. » est légitime et doit passer.
   */
  const ditRef = useRef<PhraseDite[]>([])
  /** La vue est-elle encore montée ? Une énumération de micros qui revient après la fermeture
   * n'a personne à informer. */
  const monteRef = useRef(true)
  useEffect(
    () => () => {
      monteRef.current = false
    },
    []
  )
  const [microCoupe, setMicroCoupe] = useState(false)
  const microCoupeRef = useRef(false)
  const [sonCoupe, setSonCoupe] = useState(false)
  const sonCoupeRef = useRef(false)
  const [flux, setFlux] = useState<EvenementDirect[]>([])
  const [erreur, setErreur] = useState<string | null>(null)
  /**
   * LE CODE de la derniere panne du moteur, garde tel quel a cote du message. DEFAUT VECU
   * (2026-09-03) : « aucun bouton pour le faire » — le message disait quoi faire, l'ecran n'offrait
   * aucun geste. Le code decide QUELS boutons apparaissent : relancer le micro, ouvrir la page
   * « Microphone » de Windows, ou aucun des deux.
   */
  const [codeErreur, setCodeErreur] = useState<string | null>(null)
  const [envoi, setEnvoi] = useState<string | null>(null)
  const [whisper, setWhisper] = useState<EtatWhisper | null>(null)
  /** L'état de la voix neuronale. `null` tant qu'il n'a pas été lu : on n'affiche rien à l'aveugle. */
  const [piper, setPiper] = useState<EtatPiper | null>(null)
  const moteurRef = useRef<MoteurVocal | null>(null)
  const whisperRef = useRef<EtatWhisper | null>(null)
  const actifRef = useRef(false)
  /**
   * Les phrases FIGEES deja inscrites, retenues par identite d'objet. Un `WeakSet` parce que ces
   * objets appartiennent au moteur : quand il les oublie, la memoire se libere avec eux.
   */
  const finauxVusRef = useRef<WeakSet<object>>(new WeakSet())
  const precedentRef = useRef<SommaireDirect[]>([])
  const [peripheriques, setPeripheriques] = useState<Array<{ id: string; nom: string }>>([])
  const [peripherique, setPeripherique] = useState('')
  const [seuil, setSeuil] = useState(SEUIL_PAROLE)
  const peripheriqueRef = useRef('')
  const seuilRef = useRef(SEUIL_PAROLE)
  /**
   * LA JAUGE NE PASSE PAS PAR REACT. `auBloc` remonte un niveau ~12 fois par seconde : autant de
   * `setState` re-rendrait tout le direct et le flux à chaque bloc. Le niveau vit donc dans un
   * `ref`, et une boucle `requestAnimationFrame` écrit la largeur directement sur le noeud.
   */
  const niveauRef = useRef(0)
  /**
   * LA CRÊTE RÉCENTE, pas le niveau instantané : entre deux syllabes le RMS retombe à zéro, et un
   * verdict rendu sur l'instantané afficherait « aucun son » en plein milieu d'une phrase. La crête
   * décroît doucement (`DECROISSANCE_CRETE` par image) pour retomber en ~1 s après la parole.
   */
  const creteRef = useRef(0)
  const [verdict, setVerdict] = useState<VerdictMicro>('coupe')
  /**
   * LE VERDICT AFFICHE, derive de l'etat d'ecoute.
   *
   * Micro coupe => 'coupe', sans qu'aucun effet n'ecrive d'etat : un `setState` synchrone dans un
   * effet cascade les rendus (regle react-hooks refusee a la verification). Quand l'ecoute
   * reprend, la boucle d'affichage reecrit `verdict` des la premiere image.
   */
  const verdictAffiche: VerdictMicro = ecoute.active ? verdict : 'coupe'
  const barreRef = useRef<HTMLDivElement | null>(null)
  /** Vrai quand le micro tourne EN MODE ENREGISTREMENT : on note, Jarvis ne repond pas. */
  const enregistre = ecoute.active && ecoute.mode === 'enregistrement'
  const commande = ecoute.active && ecoute.mode === 'jarvis'

  /**
   * FAIT PARLER JARVIS, si tant est qu'il doive parler. L'etat lu est `ecouteRef` — jamais celui du
   * rendu : la reponse part d'un effet de bord asynchrone (fin de tour, echec d'envoi), et l'etat
   * capture par une cloture serait celui d'il y a plusieurs secondes. Micro coupe entre-temps =
   * silence, ce qui est exactement la garde attendue.
   */
  const dire = useCallback((evenement: Parameters<typeof phraseDeJarvis>[1]) => {
    // Voix coupée = silence TOTAL, y compris sur une erreur : la sourdine n'a de valeur que si
    // elle tient pour toutes les phrases, sinon l'assistant parle quand même au pire moment.
    if (sonCoupeRef.current) return
    const phrase = phraseDeJarvis(ecouteRef.current, evenement)
    if (!phrase) return
    // IL NE S'ÉCOUTE PAS LUI-MÊME. Le micro reste OUVERT pendant qu'il parle (enchaîner un ordre
    // doit rester possible) : on retient donc la phrase dite, et la reconnaissance qui la rend
    // telle quelle est écartée comme écho — voir `estEcho`.
    ditRef.current = retenirPhraseDite(ditRef.current, phrase, Date.now())
    void parler(phrase)
  }, [])

  /**
   * Envoie un ordre a Jarvis, dans UNE CONVERSATION NEUVE — une par ordre dicte.
   *
   * DEFAUT VECU le 2026-09-01 : « ca a envoye 2 messages et ca a duplique la transcript, et quand
   * j'ai enchaine 2 demandes la 2e a pas cree de conversation ». Le widget creait une conversation
   * PUIS demandait au routeur (`os:conversations:routeMessage`) ou poser le message. Sur une
   * conversation vide le routeur repond « nouveau contexte » et CREE lui-meme une seconde
   * conversation (`conversation-router.ts`) : deux fils pour un seul ordre, dont une coquille vide.
   * La cible retenue etait ensuite gardee dans un `ref`, donc le 2e ordre — cette fois route sur
   * « contexte courant » — retombait dans le MEME fil : « la 2e n'a pas cree de conversation ».
   *
   * Le routeur n'a rien a arbitrer ici : une demande dictee au micro N'A PAS de contexte courant,
   * elle EST son propre debut. On le retire donc du chemin, et chaque ordre ouvre son fil. C'est
   * aussi un appel modele de moins par ordre.
   */
  const envoyer = useCallback(
    async (texte: string) => {
      const api = apiJarvis()
      if (!api?.conversationsCreate) {
        setErreur(traduireAccueil('jarvis.passerelleConversations', langueCourante()))
        return
      }
      setEnvoi(texte)
      // JARVIS REPOND. La phrase se decide dans `jarvis-voice.ts` (muet si micro coupe ou en mode
      // enregistrement) ; ici on ne fait que la prononcer.
      dire({ genre: 'ordre' })
      try {
        const creee = await api.conversationsCreate({
          title: titreJarvis(texte, nomRef.current),
          category: 'chat',
          provider: 'claude',
          ...(await sousAgentsDuFilNeuf())
        })
        const cible = creee?.id
        if (!cible) {
          setErreur(
            traduireAccueil('jarvis.aucuneConversation', langueCourante(), {
              nom: nomRef.current
            })
          )
          dire({ genre: 'erreur' })
          return
        }
        // `pilotChat` ECRIT le message de l'utilisateur (`beginTurn`) et lance le tour : c'est le
        // seul canal d'ecriture. Un second canal en amont, c'etait le message en double.
        if (!api.pilotChat) {
          setErreur(traduireAccueil('jarvis.passerellePilote', langueCourante()))
          dire({ genre: 'erreur' })
          return
        }
        const resultat = await api.pilotChat([{ role: 'user', content: texte }], cible)
        if (!resultat?.ok && !resultat?.cancelled) {
          setErreur(resultat?.error ?? traduireAccueil('jarvis.ordreNonExecute', langueCourante()))
          dire({ genre: 'erreur' })
          return
        }
        setErreur(null)
      } catch (cause) {
        setErreur(cause instanceof Error ? cause.message : String(cause))
        dire({ genre: 'erreur' })
      } finally {
        setEnvoi(null)
      }
    },
    [dire, nomRef]
  )

  const auResultat = useCallback(
    (event: unknown) => {
      const e = event as {
        resultIndex?: number
        results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal?: boolean }>
      }
      // MICRO VERROUILLE : rien n'entre. Pas de ligne inscrite, pas de bip, pas d'ordre envoye —
      // le moteur, lui, n'est pas touche, donc lever le verrou ne relance aucune ecoute.
      if (microCoupeRef.current) return
      for (let i = e.resultIndex ?? 0; i < e.results.length; i += 1) {
        const resultat = e.results[i]
        // UNE PHRASE FIGEE NE S'INSCRIT QU'UNE FOIS. Chez Chromium, `results` est CUMULATIF sur
        // toute la session et un evenement suivant peut REPOINTER sur une phrase deja figee : elle
        // etait alors reinscrite. « J'ai dit Robert, puis j'ai redit Robert et ca a ecrit 2 lignes
        // d'un coup », reproductible a l'infini (vecu le 2026-09-01).
        //
        // On reconnait le deja-vu a l'OBJET, pas a son index : les index ne veulent pas dire la
        // meme chose selon le moteur (l'ecoute hors ligne renvoie toujours l'index 0 avec une
        // liste d'UN element, non cumulative — s'en servir la rendrait sourde des la 2e phrase).
        // Chromium, lui, REUTILISE l'objet d'une phrase deja figee : c'est ce qui le trahit.
        if (resultat?.isFinal === true) {
          if (finauxVusRef.current.has(resultat)) continue
          finauxVusRef.current.add(resultat)
        }
        const texte = resultat?.[0]?.transcript ?? ''
        const final = resultat?.isFinal === true
        // SA PROPRE VOIX, reprise par le micro : ni inscrite, ni bipée, ni envoyée.
        if (estEcho(texte, ditRef.current, Date.now())) continue
        const reaction = reagirAParole(
          ecouteRef.current,
          { texte, final, le: Date.now() },
          nomRef.current
        )
        ecouteRef.current = reaction.etat
        setEcoute(reaction.etat)
        // Le bip part sur le PARTIEL : c'est ce qui dit « je t'ai entendu, parle maintenant ».
        // Attendre la phrase figée le ferait arriver apres que l'utilisateur a deja parle.
        if (reaction.bip) jouerBipEveil()
        if (reaction.ordre && actifRef.current) void envoyer(reaction.ordre)
      }
    },
    [envoyer, nomRef]
  )

  /**
   * ALLUMER / COUPER LE MICRO — ENTIEREMENT HORS DU RENDU.
   *
   * DEFAUT VECU le 2026-09-01 : « jarvis a encore lance 2x la conversation ». L'envoi de l'ordre
   * avait deja ete sorti de l'updater de `setEcoute`, mais la CREATION DU MOTEUR y etait restee.
   * React reexecute librement un updater — deux fois d'office sous StrictMode — donc UN clic
   * ouvrait DEUX micros, chacun entendait la phrase, et chacun envoyait son ordre. Ici tout est
   * calcule sur `ecouteRef` et `setEcoute` ne recoit qu'une VALEUR : un clic = un moteur.
   *
   * LA MESURE : deux conversations ont ete creees a 2 ms d'ecart (11:46:06.602 et .604) avec le
   * meme ordre dicte une seule fois. Meme motif pour conv-12/13 et conv-36/37.
   */
  const basculer = useCallback(
    (mode: ModeEcoute) => {
      const precedent = ecouteRef.current
      const suivant = basculerEcoute(precedent, Date.now(), mode)
      // Tout changement d'etat ferme le moteur courant : basculer de mode sans le fermer
      // laisserait le micro precedent ouvert.
      moteurRef.current?.stop()
      moteurRef.current = null
      // On coupe la parole EN MEME TEMPS que le micro : une phrase encore en cours apres l'arret
      // ferait parler Jarvis alors que l'utilisateur vient de l'eteindre.
      taireJarvis()
      actifRef.current = suivant.active
      if (!suivant.active) {
        ecouteRef.current = suivant
        setEcoute(suivant)
        return
      }
      const Fabrique = fabriqueMoteur(
        whisperRef.current?.installe === true,
        peripheriqueRef.current || undefined
      )
      if (!Fabrique) {
        actifRef.current = false
        setErreur(traduireAccueil('jarvis.aucunMoteur', langueCourante()))
        setCodeErreur(null)
        return
      }
      ecouteRef.current = suivant
      setEcoute(suivant)
      const moteur = new Fabrique()
      // Nouvelle session d'ecoute = nouveaux objets resultats : on repart d'une memoire vierge.
      finauxVusRef.current = new WeakSet()
      moteur.continuous = true
      moteur.interimResults = true
      if ('commandeVocale' in moteur) moteur.commandeVocale = mode === 'jarvis'
      moteur.verrouiller?.(microCoupeRef.current)
      moteur.lang = 'fr-FR'
      moteur.onresult = auResultat
      moteur.seuilParole = seuilRef.current
      moteur.onniveau = (rms) => {
        niveauRef.current = rms
      }
      moteur.onerror = (evenement) => {
        const code = String((evenement as { error?: unknown } | null)?.error ?? 'inconnue')
        // `no-speech` / `aborted` = fonctionnement normal d'un micro qui attend : `onend` relance.
        // Tout le reste EMPECHE d'entendre. L'avaler en silence laissait le widget afficher
        // « ecoute en cours » sur un moteur mort — c'est exactement le « il ne m'entend pas ».
        if (code === 'no-speech' || code === 'aborted') return
        actifRef.current = false
        moteurRef.current = null
        setErreur(messageErreurMoteur(code))
        setCodeErreur(code)
        const arrete = { ...ecouteRef.current, active: false, partiel: '' }
        ecouteRef.current = arrete
        setEcoute(arrete)
      }
      moteur.onend = () => {
        if (actifRef.current && moteurRef.current === moteur) moteur.start()
      }
      moteurRef.current = moteur
      setErreur(null)
      setCodeErreur(null)
      moteur.start()
    },
    [auResultat]
  )

  /**
   * SOURDINE DU MICRO = UN VERROU, PAS UN INTERRUPTEUR.
   *
   * DEMANDE DE L'UTILISATEUR (2026-09-02) : « je veux pas qu'il lance l'ecoute quand je le
   * reactive, et je veux pas qu'il enleve la barre de capture, juste qu'il la verrouille ».
   * Ce bouton ne DEMARRE et n'ARRETE donc JAMAIS l'ecoute : allumer et eteindre reste le seul
   * travail de l'interrupteur a cote. Il ne fait que fermer l'entree — plus rien n'est retenu,
   * aucun bip, aucun ordre — et la jauge reste a l'ecran, figee, pour montrer qu'elle est tenue.
   */
  const basculerMicro = useCallback((): void => {
    const suivant = !microCoupeRef.current
    microCoupeRef.current = suivant
    moteurRef.current?.verrouiller?.(suivant)
    if (suivant) {
      const etat = { ...ecouteRef.current, partiel: '', eveille: false, eveilAnnonce: false }
      ecouteRef.current = etat
      setEcoute(etat)
    }
    setMicroCoupe(suivant)
  }, [])

  /** SOURDINE DE LA VOIX : coupe la phrase EN COURS, puis toutes les suivantes (voir `dire`). */
  const basculerSon = useCallback((): void => {
    const suivant = !sonCoupeRef.current
    sonCoupeRef.current = suivant
    setSonCoupe(suivant)
    if (suivant) taireJarvis()
  }, [])

  /** L'etat REEL de whisper, relu au montage : ni cache, ni supposition. */
  const relireWhisper = useCallback(async (): Promise<EtatWhisper | null> => {
    const api = apiJarvis()
    if (!api?.whisperEtat) return null
    try {
      const etat = await api.whisperEtat()
      whisperRef.current = etat
      setWhisper(etat)
      return etat
    } catch {
      return null
    }
  }, [])

  // L'etat est lu APRES le premier rendu, jamais pendant : le widget s'affiche sans attendre le
  // disque, puis l'offre d'installation apparait si l'ecoute locale manque.
  useEffect(() => {
    let vivant = true
    const lireEtat = async (): Promise<void> => {
      const etat = await relireWhisper()
      if (!vivant || !etat) return
    }
    void lireEtat()
    return () => {
      vivant = false
    }
  }, [relireWhisper])

  /** L'etat REEL de la voix neuronale, relu sur le disque : ni cache, ni supposition. */
  const relirePiper = useCallback(async (): Promise<EtatPiper | null> => {
    const api = apiJarvis()
    if (!api?.piperEtat) return null
    try {
      const etat = await api.piperEtat()
      setPiper(etat)
      return etat
    } catch {
      return null
    }
  }, [])

  useEffect(() => {
    // Meme forme que la relecture Whisper juste au-dessus : la lecture disque passe par une
    // fonction async DECLAREE dans l'effet. Appeler `relirePiper()` nu faisait lire a l'analyse
    // un `setPiper` synchrone dans le corps de l'effet (`react-hooks/set-state-in-effect`),
    // alors qu'il n'a lieu qu'apres l'attente.
    async function lireEtatPiper(): Promise<void> {
      await relirePiper()
    }
    void lireEtatPiper()
  }, [relirePiper])

  /**
   * L'installation de la VOIX, UNE fois. Rien ne descend dans le dos de l'utilisateur : le poids
   * est ecrit sur le bouton, et c'est son clic qui declenche le seul acces reseau de ce chemin.
   */
  const installerPiper = useCallback(async () => {
    const api = apiJarvis()
    if (!api?.piperInstaller) return
    setErreur(null)
    setPiper((precedent) =>
      precedent
        ? {
            ...precedent,
            installation: { enCours: true, etape: 'demarrage', fraction: 0, erreur: null }
          }
        : precedent
    )
    const suivi = setInterval(() => void relirePiper(), 1_000)
    try {
      const etat = await api.piperInstaller()
      setPiper(etat)
      // Sans cet oubli, la parole garderait « Piper absent » jusqu'au redemarrage : la voix
      // fraichement installee ne s'entendrait jamais.
      oublierEtatPiper()
    } catch (cause) {
      setErreur(cause instanceof Error ? cause.message : String(cause))
      await relirePiper()
    } finally {
      clearInterval(suivi)
    }
  }, [relirePiper])

  /**
   * L'installation, UNE fois. ~215 Mo descendus explicitement par l'utilisateur : rien ne se
   * telecharge dans son dos, et la progression est relue a la source pendant la descente.
   */
  const installerWhisper = useCallback(async () => {
    const api = apiJarvis()
    if (!api?.whisperInstaller) return
    setErreur(null)
    setWhisper((precedent) =>
      precedent
        ? {
            ...precedent,
            installation: { enCours: true, etape: 'demarrage', fraction: 0, erreur: null }
          }
        : precedent
    )
    const suivi = setInterval(() => void relireWhisper(), 1_000)
    try {
      const etat = await api.whisperInstaller()
      whisperRef.current = etat
      setWhisper(etat)
    } catch (cause) {
      setErreur(cause instanceof Error ? cause.message : String(cause))
      await relireWhisper()
    } finally {
      clearInterval(suivi)
    }
  }, [relireWhisper])

  useEffect(() => {
    seuilRef.current = seuil
    if (moteurRef.current) moteurRef.current.seuilParole = seuil
  }, [seuil])

  useEffect(() => {
    peripheriqueRef.current = peripherique
  }, [peripherique])

  /** La liste des micros REELS de la machine. Les libellés n'existent qu'une fois l'autorisation
   * accordée : avant, le navigateur rend des entrées anonymes — on les nomme alors par rang.
   * Relue AUSSI par « Réessayer le micro » : un casque branché après l'erreur doit apparaître dans
   * le choix AVANT la relance, sinon le bouton rejouerait l'échec sur la même liste périmée. */
  const relirePeripheriques = useCallback(async (): Promise<void> => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    try {
      const tous = await navigator.mediaDevices.enumerateDevices()
      if (!monteRef.current) return
      setPeripheriques(
        tous
          .filter((d) => d.kind === 'audioinput')
          .map((d, index) => ({
            id: d.deviceId,
            nom: d.label || traduireAccueil('micro.numero', langueCourante(), { n: index + 1 })
          }))
      )
    } catch {
      // Pas d'énumération possible (permission refusée, environnement sans micro) : le micro par
      // défaut reste utilisable, on n'affiche simplement aucun choix.
    }
  }, [])

  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    const lire = (): void => void relirePeripheriques()
    lire()
    // Un micro branché ou débranché pendant la session doit apparaître sans recharger la vue.
    navigator.mediaDevices.addEventListener?.('devicechange', lire)
    return () => {
      navigator.mediaDevices.removeEventListener?.('devicechange', lire)
    }
  }, [relirePeripheriques])

  /**
   * LE GESTE QUI MANQUAIT. Le message d'erreur disait « puis réessayez » sans qu'aucun bouton
   * n'existe : il fallait couper puis rallumer l'écoute à la main, en devinant. Ce bouton relit la
   * liste des micros, efface l'erreur, puis rallume l'écoute — un seul clic, le même chemin que
   * l'interrupteur.
   */
  /**
   * LA PAGE « MICROPHONE » DE WINDOWS, ouverte depuis l'app. Le filtre qui n'autorise que
   * http/https vers l'exterieur reste en place : il protege les liens venus d'un TEXTE de modele.
   * Ici l'adresse est une constante du processus principal, le rendu ne fait que la declencher.
   */
  const ouvrirReglagesMicro = useCallback((): void => {
    const api = apiJarvis()
    if (!api?.ouvrirReglagesMicro) return
    void api.ouvrirReglagesMicro().then((r) => {
      if (!r?.ouvert) setErreur(traduireAccueil('jarvis.reglagesWindows', langueCourante()))
    })
  }, [])

  const reessayerMicro = useCallback((): void => {
    setErreur(null)
    setCodeErreur(null)
    void relirePeripheriques()
    if (!ecouteRef.current.active) basculer('jarvis')
  }, [basculer, relirePeripheriques])

  // La boucle d'affichage de la jauge : elle ne tourne QUE pendant l'écoute, sinon elle brûlerait
  // une frame par seconde d'affichage pour peindre une barre vide.
  useEffect(() => {
    if (!ecoute.active) {
      niveauRef.current = 0
      creteRef.current = 0
      // Pas de `setVerdict` ICI : un `setState` synchrone dans un effet cascade les rendus. Micro
      // coupe => le verdict affiche est DERIVE de `ecoute.active` (voir `verdictAffiche`).
      if (barreRef.current) barreRef.current.style.width = '0%'
      return
    }
    let vivant = true
    let image = 0
    const peindre = (): void => {
      if (!vivant) return
      const barre = barreRef.current
      // Micro verrouille : la barre RESTE a l'ecran mais ne bouge plus — c'est ce qui donne a voir
      // le verrou, la faire disparaitre reviendrait a effacer la preuve que le micro existe.
      const verrouille = microCoupeRef.current
      if (barre) {
        const fraction = verrouille ? 0 : jaugeDepuisNiveau(niveauRef.current)
        barre.style.width = `${Math.round(fraction * 100)}%`
        barre.dataset.parle =
          !verrouille && niveauRef.current >= seuilRef.current ? 'true' : 'false'
      }
      creteRef.current = Math.max(niveauRef.current, creteRef.current * DECROISSANCE_CRETE)
      // `setVerdict` ne re-rend QUE si le verdict change : React abandonne un état identique.
      // C'est ce qui autorise cet appel dans une boucle à 60 images/s sans rallumer le rendu.
      setVerdict(verrouille ? 'coupe' : verdictMicro(true, creteRef.current, seuilRef.current))
      image = requestAnimationFrame(peindre)
    }
    image = requestAnimationFrame(peindre)
    return () => {
      vivant = false
      cancelAnimationFrame(image)
    }
  }, [ecoute.active])

  // Le micro ne survit pas au demontage de la vue.
  useEffect(
    () => () => {
      actifRef.current = false
      moteurRef.current?.stop()
      moteurRef.current = null
    },
    []
  )

  useEffect(() => {
    let vivant = true
    const lire = async (): Promise<void> => {
      const api = apiJarvis()
      if (!api?.conversations) return
      try {
        const sommaires = await api.conversations()
        if (!vivant) return
        const maintenant = Date.now()
        const evenements = evenementsDirects(precedentRef.current, sommaires, maintenant)
        precedentRef.current = sommaires
        if (evenements.length > 0) {
          setFlux((precedent) =>
            [...[...evenements].reverse(), ...precedent].slice(0, MAX_EVENEMENTS)
          )
          // UNE seule annonce par releve, meme si deux tours finissent ensemble : deux phrases
          // simultanees s'annulent l'une l'autre (`parler` coupe la precedente) et on n'entendrait
          // que la derniere, tronquee.
          const finie = evenements.find((e) => e.genre === 'fin')
          if (finie) dire({ genre: 'fin', sujet: finie.titre })
        }
      } catch {
        // Un sondage rate n'efface pas le fil d'activite deja affiche : mieux vaut un releve
        // d'il y a 4 s qu'un vide qui se lirait « il ne se passe rien ».
      }
    }
    void lire()
    const timer = setInterval(() => void lire(), SONDAGE_MS)
    return () => {
      vivant = false
      clearInterval(timer)
      taireJarvis()
    }
  }, [dire])

  return (
    <div className="jarvis" data-ecoute={ecoute.active ? 'true' : undefined}>
      {/*
        LA TETE DU WIDGET : l'anneau a gauche, la commande a droite. L'anneau dit l'ETAT de loin
        (ce que le libelle du bouton ne fait qu'a la lecture) ; le bouton reste le seul point
        cliquable — l'anneau est purement visuel (aria-hidden).
      */}
      <div className="jarvis__tete">
        <JarvisAnneau
          nom={nomJarvis}
          etat={
            !ecoute.active
              ? t('jarvis.etatHorsLigne')
              : enregistre
                ? t('jarvis.etatEnregistre')
                : ecoute.eveille
                  ? t('jarvis.etatEcoute')
                  : t('jarvis.etatVeille')
          }
        />
        <div className="jarvis__barre">
          <button
            type="button"
            data-testid="jarvis-bascule"
            className="jarvis__bascule"
            aria-pressed={commande}
            onClick={() => basculer('jarvis')}
          >
            <Glyphe>{commande ? t('jarvis.couper') : t('jarvis.activer')}</Glyphe>
          </button>
          {/*
            LES DEUX SOURDINES, en petit, a cote de l'interrupteur : couper le micro (on n'est plus
            entendu) et couper la voix (il n'est plus entendu). Deux gestes distincts, deux boutons.
          */}
          <button
            type="button"
            data-testid="jarvis-mute-micro"
            className="jarvis__mute"
            aria-pressed={microCoupe}
            title={microCoupe ? t('jarvis.microVerrouille') : t('jarvis.verrouillerMicro')}
            aria-label={microCoupe ? t('jarvis.microVerrouille') : t('jarvis.verrouillerMicro')}
            onClick={basculerMicro}
          >
            <IconeMicro coupe={microCoupe} />
          </button>
          <button
            type="button"
            data-testid="jarvis-mute-son"
            className="jarvis__mute"
            aria-pressed={sonCoupe}
            title={sonCoupe ? t('jarvis.voixCoupee') : t('jarvis.couperVoix')}
            aria-label={sonCoupe ? t('jarvis.voixCoupee') : t('jarvis.couperVoix')}
            onClick={basculerSon}
          >
            <IconeSon coupe={sonCoupe} />
          </button>
          {/*
          L'ENREGISTREMENT A SON PROPRE WIDGET (« Enregistrements ») : il ECRIT sur le disque et
          montre les fichiers déjà écrits. Le bouton n'est plus ici, mais le mode l'est encore :
          basculer sur l'enregistrement ne doit toujours RIEN envoyer à Jarvis.
        */}
          <span className="jarvis__aide">
            <Glyphe>
              {!ecoute.active
                ? t('micro.coupe')
                : enregistre
                  ? t('jarvis.enregistrement', { nom: nomJarvis })
                  : ecoute.eveille
                    ? t('jarvis.jeVousEcoute')
                    : t('jarvis.dites', { nom: nomJarvis })}
            </Glyphe>
          </span>
        </div>
      </div>

      {erreur ? (
        <div className="jarvis__whisper" data-testid="jarvis-erreur">
          <p className="home-error">{erreur}</p>
          {codeErreur !== null && erreurDAutorisationMicro(codeErreur) ? (
            <button
              type="button"
              data-testid="jarvis-reglages-micro"
              className="jarvis__whisper-bouton"
              onClick={ouvrirReglagesMicro}
            >
              {t('jarvis.autoriserMicro')}
            </button>
          ) : null}
          {codeErreur !== null && erreurRattrapableParMicro(codeErreur) ? (
            <button
              type="button"
              data-testid="jarvis-reessayer-micro"
              className="jarvis__whisper-bouton"
              onClick={reessayerMicro}
            >
              {t('jarvis.reessayerMicro')}
            </button>
          ) : null}
        </div>
      ) : null}

      {/*
        L'INSTALLATION, visible tant que l'ecoute locale n'existe pas sur cette machine. Sans elle,
        le seul moteur disponible est celui de Chromium — qui rend `network` dans Electron, donc un
        micro ouvert qui n'entend jamais rien.
      */}
      {whisper && !whisper.installe && apiJarvis()?.whisperInstaller ? (
        <div className="jarvis__whisper">
          <button
            type="button"
            data-testid="jarvis-installer-whisper"
            className="jarvis__whisper-bouton"
            disabled={whisper.installation?.enCours === true}
            onClick={() => void installerWhisper()}
          >
            {whisper.installation?.enCours
              ? whisper.installation.fraction !== null
                ? t('jarvis.installationPourcent', {
                    etape: whisper.installation.etape,
                    pourcent: Math.round(whisper.installation.fraction * 100)
                  })
                : t('jarvis.installationAttente', { etape: whisper.installation.etape })
              : t('jarvis.installerWhisper', { mo: whisper.megaoctets })}
          </button>
          <span className="jarvis__aide">{t('jarvis.whisperAide')}</span>
        </div>
      ) : null}
      {whisper?.installe ? (
        <p className="jarvis__aide" data-testid="jarvis-moteur">
          {t('jarvis.whisperPret')}
        </p>
      ) : null}

      {/*
        LA VOIX, en qualité neuronale. Les voix de Windows sont le plafond du poste : ni le débit
        ni la hauteur ne les rendent plus agréables. Celle-ci se télécharge UNE fois, sur ce clic,
        puis parle hors ligne. Tant qu'elle n'est pas là, Jarvis parle exactement comme avant.
      */}
      {piper && !piper.installe && apiJarvis()?.piperInstaller ? (
        <div className="jarvis__whisper">
          <button
            type="button"
            data-testid="jarvis-installer-piper"
            className="jarvis__whisper-bouton"
            disabled={piper.installation?.enCours === true}
            onClick={() => void installerPiper()}
          >
            {piper.installation?.enCours
              ? piper.installation.fraction !== null
                ? t('jarvis.installationVoixPourcent', {
                    etape: piper.installation.etape,
                    pourcent: Math.round(piper.installation.fraction * 100)
                  })
                : t('jarvis.installationVoixAttente', { etape: piper.installation.etape })
              : t('jarvis.installerPiper', { mo: piper.megaoctets })}
          </button>
          <span className="jarvis__aide">{t('jarvis.piperAide')}</span>
        </div>
      ) : null}
      {piper?.installe ? (
        <p className="jarvis__aide" data-testid="jarvis-voix-piper">
          {t('jarvis.piperPret')}
        </p>
      ) : null}

      {/*
        LA PREUVE QUE LE MICRO ENTEND. Sans elle, un micro trop faible produit un silence qui
        ressemble trait pour trait à une panne : rien à l'écran ne distinguait « je parle dans le
        vide » de « Jarvis est cassé ». La barre montre le niveau BRUT, et change d'état dès qu'il
        dépasse le seuil de parole retenu.
      */}
      {ecoute.active ? (
        <div
          className="jarvis__jauge"
          data-testid="jarvis-jauge"
          data-verrouille={microCoupe ? 'true' : undefined}
        >
          <div className="jarvis__jauge-piste">
            <div className="jarvis__jauge-barre" ref={barreRef} data-testid="jarvis-jauge-barre" />
            <span
              className="jarvis__jauge-seuil"
              style={{ left: `${Math.round(jaugeDepuisNiveau(seuil) * 100)}%` }}
            />
          </div>
          <span className="jarvis__aide" data-testid="jarvis-verdict" data-verdict={verdictAffiche}>
            {microCoupe ? t('jarvis.microVerrouilleRien') : MESSAGE_VERDICT[verdictAffiche]}
          </span>
        </div>
      ) : null}

      <details className="jarvis__audio" data-testid="jarvis-reglages">
        <summary>{t('jarvis.reglagesAssistant')}</summary>
        {/* Le nom saisi ici EST le titre de la tuile : une seule source, jamais deux. */}
        <label className="jarvis__audio-champ">
          <span>{t('jarvis.sonNom')}</span>
          <input
            type="text"
            value={saisieNom}
            maxLength={NOM_JARVIS_LONGUEUR_MAX}
            data-testid="jarvis-nom"
            onChange={(event) => changerNom(event.target.value)}
            onBlur={() => setSaisieNom(nomJarvis)}
          />
        </label>
        {/* La voix : celle du poste. Vide = l'application choisit (le francais d'abord). */}
        <label className="jarvis__audio-champ">
          <span>{t('jarvis.saVoix')}</span>
          <select
            value={reglageVoix.voixURI}
            data-testid="jarvis-voix"
            onChange={(event) => changerReglageVoix({ voixURI: event.target.value })}
          >
            <option value="">{t('jarvis.voixAuto')}</option>
            {/*
              LA VOIX NEURONALE, nommée dans la liste. Elle ne vient pas de `speechSynthesis` :
              sans cette entrée, l'utilisateur l'installait puis ne la trouvait NULLE PART.
            */}
            {piper?.installe ? (
              <option value={VOIX_PIPER_URI}>{t('jarvis.voixPiper')}</option>
            ) : null}
            {voixDisponibles.map((voix) => (
              <option key={voix.voiceURI || voix.name} value={voix.voiceURI || voix.name}>
                {voix.name} — {voix.lang}
              </option>
            ))}
          </select>
        </label>
        {voixDisponibles.length === 0 ? (
          <span className="jarvis__aide" data-testid="jarvis-voix-vide">
            {t('jarvis.aucuneVoix')}
          </span>
        ) : null}
        <label className="jarvis__audio-champ">
          <span>{t('jarvis.debit', { valeur: reglageVoix.debit.toFixed(2) })}</span>
          <input
            type="range"
            min={DEBIT_MIN}
            max={DEBIT_MAX}
            step={0.05}
            value={reglageVoix.debit}
            data-testid="jarvis-debit"
            onChange={(event) => changerReglageVoix({ debit: Number(event.target.value) })}
          />
        </label>
        <label className="jarvis__audio-champ">
          <span>{t('jarvis.hauteur', { valeur: reglageVoix.hauteur.toFixed(2) })}</span>
          <input
            type="range"
            min={HAUTEUR_MIN}
            max={HAUTEUR_MAX}
            step={0.05}
            value={reglageVoix.hauteur}
            data-testid="jarvis-hauteur"
            onChange={(event) => changerReglageVoix({ hauteur: Number(event.target.value) })}
          />
        </label>
        <button
          type="button"
          className="jarvis__bascule"
          onClick={essayerVoix}
          data-testid="jarvis-voix-test"
          title={t('jarvis.essaiTitre')}
        >
          {t('jarvis.essai')}
        </button>
      </details>

      <details className="jarvis__audio" data-testid="jarvis-audio">
        <summary>{t('audio.parametres')}</summary>
        <label className="jarvis__audio-champ">
          <span>{t('audio.micro')}</span>
          <select
            data-testid="jarvis-peripherique"
            value={peripherique}
            onChange={(e) => setPeripherique(e.target.value)}
          >
            <option value="">{t('audio.microDefaut')}</option>
            {peripheriques.map((micro) => (
              <option key={micro.id} value={micro.id}>
                {micro.nom}
              </option>
            ))}
          </select>
        </label>
        <label className="jarvis__audio-champ">
          <span>{t('jarvis.seuil')}</span>
          <input
            type="range"
            data-testid="jarvis-seuil"
            min={SEUIL_MIN}
            max={SEUIL_MAX}
            step={0.001}
            value={seuil}
            onChange={(e) => setSeuil(Number(e.target.value))}
          />
        </label>
        <span className="jarvis__aide">{t('jarvis.changementMicro')}</span>
      </details>

      <p className="jarvis__partiel" data-testid="jarvis-partiel">
        {ecoute.partiel || (ecoute.active ? '…' : '')}
      </p>

      {envoi ? (
        <p className="jarvis__envoi">{t('jarvis.envoiA', { nom: nomJarvis, texte: envoi })}</p>
      ) : null}

      <ul className="jarvis__paroles" data-testid="jarvis-paroles">
        {/* En enregistrement, la liste EST le transcript : la tronquer a 5 lignes le perdrait. */}
        {ecoute.commandes.slice(0, enregistre ? ecoute.commandes.length : 5).map((parole) => (
          <li
            key={parole.id}
            data-eveil={
              !enregistre && extraireCommandeEveil(parole.texte, nomJarvis) ? 'true' : undefined
            }
          >
            {parole.texte}
          </li>
        ))}
      </ul>

      {flux.length > 0 ? (
        <ul className="jarvis__flux" data-testid="jarvis-flux">
          {flux.map((evenement, index) => (
            <li key={`${evenement.conversationId}-${evenement.le}-${index}`}>
              <Glyphe>{evenement.genre === 'message' ? '＋' : '✓'}</Glyphe> {evenement.titre}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
