// Relances de fin d'itération d'un tour de chat. Chaque contrôle lit l'état du tour
// (`etat-du-tour.ts`) et rend la relance à envoyer au modèle — consignes poussées dans le fil,
// motif de l'itération accordée en plus du cap, réponse affichée à remplacer —, ou rien ; quand il
// mord, il consomme lui-même son crédit. `relanceDeFin` et `relanceApresRemember` en tiennent l'ORDRE :
// le fond d'abord, la mise en forme ensuite, jointe à la même relance. AgentPilot.chat() les envoie.
import {
  cheminsRelatifsCites,
  nommerLesChemins,
  relanceCheminsComplets
} from '../fichiers/chemins-complets'
import {
  cleDEchec,
  consigneApresEchec,
  defautDeConclusion,
  exigeAgirPasAnnoncer,
  exigeCorrigerEtPoursuivre,
  exigeDireLEchec,
  exigeFaireLeGeste,
  exigePreuveAvantDePromettre,
  exigeUnChiffreVerifie,
  exigeUneConclusion,
  preuveManquanteDuTour,
  questionPoseeSansAvoirLu,
  relanceDePreuveManquante,
  RELANCE_CHIFFRE_NON_VERIFIE,
  RELANCE_FAIRE_LE_GESTE,
  RELANCE_PREUVE_AVANT_DE_PROMETTRE,
  RELANCE_QUESTION_SANS_LECTURE
} from '../chat/chat-turn-messages'
import {
  conversationPretendueInaccessible,
  correctionConversationLisible,
  correctionOutilsPresents,
  outilsFaussementAbsents
} from '../../shared/outil-pretendu-absent'
import type { MotifDeRallonge } from './aides-du-tour'
import type { ContexteDuTour } from './contexte-du-tour'
import { formeLibre } from './correction-de-forme'
import type { EtatDuTour } from './etat-du-tour'
import { BLOC_DE_FIN_DEMANDE, RELANCE_CONCLUSION_ABSENTE } from './issue-des-commandes'
import { REJECTED_QUESTION_MARKER, type OrderedPilotToken } from './jetons-de-commande'

/** Une relance : ce que chat() envoie au modèle avant de rejouer l'itération. */
export interface Relance {
  /** Motif de l'itération accordée en plus du cap (`grantRecoveryIteration`). */
  motif: MotifDeRallonge
  /** Segments poussés dans le fil, dans cet ordre. */
  consignes: string[]
  /** La réponse relancée REMPLACE celle de cette itération à l'écran (D2). */
  remplace?: true
}

/** Consignes de budget poussées en tête de l'itération `i`, avant l'envoi au modèle. */
export function consignesDuBudget(etat: EtatDuTour, i: number): string[] {
  const consignes: string[] = []
  /**
   * CAP RÉINJECTÉ COMME CONSIGNE DE CLÔTURE FORCÉE.
   *
   * Le modèle ignorait tout du cap : il continuait d'agir jusqu'à ce que la boucle meure sur
   * « Cap d'itérations (N) atteint sans réponse finale », en jetant le texte déjà dit. On le
   * PRÉVIENT à la dernière itération pour qu'il règle/rapporte l'erreur en cours et conclue.
   * Injectée une seule fois par index : `grantRecoveryIteration` peut relever le cap APRÈS,
   * auquel cas la nouvelle dernière itération reçoit sa propre consigne.
   */
  /**
   * BUDGET DU TOUR ANNONCE A MI-PARCOURS, PAS SEULEMENT AU DERNIER APPEL.
   *
   * Le modele n'apprenait son cap qu'a `iterationLimit - 1` : a cet instant il ne peut plus
   * changer de methode, seulement CONSTATER. Mesure le 2026-09-03 : douze iterations
   * depensees une par une en lecture (un `read_file` par appel), la seule ecriture tentee au
   * douzieme — et refusee. L'utilisateur a recu un diagnostic la ou il demandait un correctif,
   * alors que le levier existait des le premier appel : plusieurs commandes tiennent dans UN
   * SEUL message et ne coutent qu'un appel.
   *
   * On annonce donc le RESTE a mi-parcours, en NOMMANT ce levier. Jamais sur la derniere
   * iteration, qui porte deja sa propre consigne de cloture. Si `grantRecoveryIteration` releve
   * le cap ensuite, la nouvelle moitie recoit sa propre annonce : le budget a change, le modele
   * doit le savoir.
   */
  if (i > 0 && i < etat.iterationLimit - 1 && i === Math.floor(etat.iterationLimit / 2)) {
    consignes.push(
      `SYSTÈME — BUDGET DU TOUR : appel ${i + 1} sur ${etat.iterationLimit}, il en reste ` +
        `${etat.iterationLimit - i - 1}. Si la tâche demandée n'est pas encore ENGAGÉE, change de ` +
        'méthode maintenant : plusieurs commandes tiennent dans UN SEUL message et ne coûtent ' +
        "qu'un appel — groupe tes lectures, ou délègue-les. Au dernier appel il ne restera plus " +
        'qu’à constater ce qui n’a pas été fait.'
    )
  }
  if (i === etat.iterationLimit - 1 && etat.consigneClotureInjectee !== i) {
    etat.consigneClotureInjectee = i
    consignes.push(
      `SYSTÈME — DERNIÈRE ITÉRATION DE CE TOUR (${i + 1}/${etat.iterationLimit}) : c'est ton dernier ` +
        "appel. N'émets plus de commande : une action de plus fait mourir le tour sans réponse. RÈGLE ou RAPPORTE " +
        "l'erreur en cours (ce qui a échoué, sa cause, l'état réel laissé), puis CONCLUS en " +
        'clair. Un tour sans conclusion écrite est perdu pour l’utilisateur.'
    )
  }
  return consignes
}

/** Les deux segments d'une question refusée : poussés dans le fil, que la relance ait lieu ou non. */
export const CONSIGNES_QUESTION_REFUSEE: readonly string[] = [
  `TOI: ${REJECTED_QUESTION_MARKER}`,
  'SYSTÈME: question refusée — aucun motif de blocage autorisé et vérifiable. ' +
    'Continue de façon autonome avec une hypothèse raisonnable, sans solliciter l’utilisateur.'
]

/** Question refusée : l'itération est rejouée UNE fois, ses segments déjà poussés dans le fil. */
export function relanceQuestionRefusee(etat: EtatDuTour): Relance | undefined {
  if (etat.invalidQuestionRecoveryAvailable) {
    etat.invalidQuestionRecoveryAvailable = false
    return { motif: 'invalid-question', consignes: [] }
  }
  return undefined
}

/** Un `<cmd>` cassé et zéro commande valide : le bloc est réinjecté, la main rendue aux commandes. */
export function relanceCommandeIllisible(
  etat: EtatDuTour,
  blocsIllisibles: Array<Extract<OrderedPilotToken, { kind: 'invalid' }>>,
  texteProvider: string
): Relance | undefined {
  if (blocsIllisibles.length && etat.commandeIllisibleRecoveryAvailable) {
    etat.commandeIllisibleRecoveryAvailable = false
    return {
      motif: 'commande-illisible',
      consignes: [
        `TOI: ${texteProvider}`,
        'SYSTÈME: ton bloc <cmd> est INEXPLOITABLE (' +
          blocsIllisibles.map((bloc) => bloc.reason).join(' ; ') +
          ') — AUCUNE action n’a été exécutée, la demande n’est donc PAS satisfaite, malgré ce ' +
          'que ton texte annonce. Vérifie que le JSON est COMPLET (accolades équilibrées, ' +
          'guillemets échappés) et RÉ-ÉMETS MAINTENANT la commande au format exact ' +
          '<cmd>{"name":"...","args":{...}}</cmd>. N’annonce rien : agis.'
      ]
    }
  }
  return undefined
}

// Le tour a appelé un outil mais n'a rien dit : on redemande la conclusion plutot que de livrer des
// etiquettes nues. Borne a une relance pour ne jamais boucler. S'il a changé quelque chose, la demande
// porte aussi le bloc de fin : la relance pose le verrou, il ne serait plus jamais demandé.
export function relanceTourMuet(tour: ContexteDuTour): Relance | undefined {
  const { etat } = tour
  if (!etat.anySpokenText && etat.anyActionExecuted && etat.conclusionRecoveryAvailable) {
    etat.relanceDeFormeUtilisee = true
    etat.conclusionRecoveryAvailable = false
    return {
      motif: 'muted-turn',
      consignes: [
        'SYSTÈME: tu as agi mais tu n’as rien dit — l’utilisateur ne voit que des étiquettes ' +
          'd’action, il ne peut pas savoir ce qui a été fait. Conclus MAINTENANT en clair, SANS ' +
          'aucune commande : ce que tu as fait, ce que cela a produit (résultats/exit codes ' +
          'observés), et ce qui reste. Si une action a échoué, dis-le explicitement.' +
          (formeLibre(tour) && blocDeFinAttendu(etat) ? ` Termine par ${BLOC_DE_FIN_DEMANDE}.` : '')
      ]
    }
  }
  return undefined
}

/*
 * L'AGENT DIT NE PAS AVOIR UN OUTIL QU'IL A.
 *
 * Mesure du 20/08 sur une conversation reelle : « `edit_file` n'existe pas dans le catalogue
 * reellement disponible de cette session », puis huit tours a reclamer des droits shell dont
 * il n'avait pas besoin, 13,15 $, zero ligne ecrite. Un tour pilote par l'utilisateur recoit
 * TOUJOURS le catalogue complet (systeme-du-tour.ts).
 *
 * C'est la plus falsifiable des trois relances de cette famille — le catalogue est connu du
 * code qui vient de l'envoyer — donc elle passe la premiere.
 */
export function relanceOutilPretenduAbsent(tour: ContexteDuTour): Relance | undefined {
  const { etat, catalog } = tour
  if (!etat.relanceDeFormeUtilisee && etat.outilAbsentRecoveryAvailable) {
    const faussementAbsents = outilsFaussementAbsents(
      etat.visibleTextThisTurn,
      catalog.map((commande) => commande.name)
    )
    if (faussementAbsents.length) {
      etat.outilAbsentRecoveryAvailable = false
      etat.relanceDeFormeUtilisee = true
      return {
        motif: 'outil-pretendu-absent',
        consignes: [correctionOutilsPresents(faussementAbsents)]
      }
    }
    /*
     * DEUXIEME FORME : l'agent ne nie aucun outil, il nie l'ACCES a une conversation. Mesure du
     * 21/08 : « Le scout n'existe dans mon contexte qu'a travers le tableau du frame », alors
     * que `conversation_read` etait la et que sa description interdit deja cette reponse, mot
     * pour mot. Meme verrou : une seule relance de forme par tour.
     */
    const conversationLisible = conversationPretendueInaccessible(
      etat.visibleTextThisTurn,
      catalog.map((commande) => commande.name)
    )
    if (conversationLisible) {
      etat.outilAbsentRecoveryAvailable = false
      etat.relanceDeFormeUtilisee = true
      return {
        motif: 'outil-pretendu-absent',
        consignes: [correctionConversationLisible(conversationLisible)]
      }
    }
  }
  return undefined
}

/**
 * IL PARLE SANS AGIR — miroir du tour muet, decouvert le 2026-08-15.
 *
 * Demande : « ranges moi mes conversations dans des sous categories adequates ». Reponse
 * recue, marquee `completed` : « Je vais d'abord identifier… », « Je cible maintenant… »,
 * et ZERO action. Rien n'a ete range. Les cinq gardes precedentes exigent toutes
 * `anyActionExecuted` : aucune ne pouvait voir un tour qui n'agit pas du tout.
 */
export function relanceAnnonceSansAction(tour: ContexteDuTour): Relance | undefined {
  const { etat, exigerExperienceSoignee, latestUserMessage } = tour
  if (
    exigerExperienceSoignee &&
    !etat.relanceDeFormeUtilisee &&
    etat.annonceSansActionRecoveryAvailable &&
    exigeAgirPasAnnoncer(
      latestUserMessage,
      etat.visibleTextThisTurn,
      etat.anyActionExecuted || etat.actionNativeCeTour
    )
  ) {
    etat.annonceSansActionRecoveryAvailable = false
    etat.relanceDeFormeUtilisee = true
    return {
      motif: 'annonce-sans-action',
      consignes: [
        'SYSTÈME: tu as ANNONCÉ ce que tu allais faire, sans rien faire — aucune commande n’a ' +
          'été exécutée, donc la demande n’est PAS satisfaite. AGIS maintenant : émets les ' +
          'commandes nécessaires, puis rends compte de ce qu’elles ont réellement produit. Si ' +
          'tu ne peux pas agir, dis-le explicitement et pourquoi — ne décris jamais un plan au ' +
          'futur comme s’il tenait lieu de résultat.'
      ]
    }
  }
  return undefined
}

// En cas de reprise, l'ancien bilan reste consultable à part. Le récit sans bilan reste en place.
export function bilanARefaire(etat: EtatDuTour): boolean {
  const texte = etat.visibleTextThisTurn.trim()
  return texte.length > 0 && !exigeUneConclusion(true, texte)
}

/*
 * CORRIGE, PUIS POURSUIS — passe AVANT l'aveu d'echec, et c'est deliberé.
 *
 * `exigeDireLEchec` obtient un constat honnete mais ordonne de reformuler « SANS aucune
 * commande » : elle FIGE le tour sur son echec. Celle-ci est la seule relance de la famille
 * qui REND la main aux commandes — l'agent repart de l'erreur reelle, la corrige, et termine
 * la tache. Si la reprise echoue a son tour, l'aveu d'echec reste en second rideau.
 */
export function relanceCorrectionApresEchec(
  tour: ContexteDuTour,
  echecTu: boolean
): Relance | undefined {
  const { etat, exigerExperienceSoignee } = tour
  // La première reprise vide les erreurs déjà transmises. Si elle ne fait rien et n'explique
  // rien, la cible reste à traiter dans la limite des deux reprises. Un refus de mémoire a
  // sa propre reprise et reste signalé automatiquement à la clôture.
  const ignorees =
    echecTu && !etat.echecsASignaler.size
      ? [...etat.commandesEnEchecNonRattrape].filter((cible) => cible !== cleDEchec('remember'))
      : []
  if (
    exigerExperienceSoignee &&
    !etat.relanceDeFormeUtilisee &&
    etat.reprisesApresEchecRestantes > 0 &&
    exigeCorrigerEtPoursuivre(
      etat.echecDeLaDerniereIteration || etat.echecsASignaler.size > 0 || ignorees.length > 0,
      etat.visibleTextThisTurn
    )
  ) {
    etat.reprisesApresEchecRestantes -= 1
    /*
     * Le depot impose « UNE SEULE relance de forme par tour, toutes gardes confondues ». La
     * reprise d'ACTION en est une exception ASSUMEE : elle rend la main aux commandes, ce
     * qu'aucune relance de forme ne fait, et la brider reviendrait a re-figer le tour sur son
     * echec — le defaut d'origine. L'ESCALADE, elle, signifie « tu tournes en rond » : a ce
     * stade plus rien ne doit se debloquer derriere, sinon on empile des appels payants sur un
     * tour deja en difficulte (audit du 2026-08-21).
     */
    if (etat.dernierEchecEstUnRejeu) etat.relanceDeFormeUtilisee = true
    const aSignaler = [...etat.echecsASignaler]
    for (const cible of ignorees) aSignaler.push([cible, ''])
    etat.echecsASignaler.clear()
    return {
      motif: 'correction-apres-echec',
      consignes: [
        consigneApresEchec(
          etat.dernierEchecEstUnRejeu ? [etat.derniereSignatureDEchec] : [],
          etat.derniereSignatureDEchec,
          aSignaler
        )
      ]
    }
  }
  return undefined
}

/**
 * UNE ACTION A ECHOUE ET LA REPONSE N'EN DIT RIEN. Trouve : dernier
 * `edit_file` en `ok:false`, et le texte lu se termine par « ✅ Fait ». Un bloc de cloture
 * rendu obligatoire sans exigence d'honnetete produit un faux vert qui RASSURE.
 */
export function relanceEchecTaise(etat: EtatDuTour, echecTu: boolean): Relance | undefined {
  if (echecTu && !etat.relanceDeFormeUtilisee && etat.echecTuRecoveryAvailable) {
    etat.relanceDeFormeUtilisee = true
    etat.echecTuRecoveryAvailable = false
    // D2 : la reponse reformulee REMPLACE celle qui taisait l'echec (fluxAffichesCetteIteration).
    return {
      motif: 'echec-taise',
      consignes: [
        'SYSTÈME: au moins une de tes actions a ÉCHOUÉ et ta réponse n’en dit rien. Reformule ' +
          'MAINTENANT, SANS aucune commande : dis EXPLICITEMENT laquelle a échoué et ce que ' +
          'cela empêche. N’écris « Fait » que pour ce qui a RÉELLEMENT abouti — un « ✅ Fait » ' +
          'posé sur un échec est pire que pas de conclusion du tout, parce qu’il rassure à tort. ' +
          'Ta nouvelle réponse REMPLACE la précédente à l’écran : écris-la en entier.'
      ],
      remplace: true
    }
  }
  return undefined
}

// Geste d'écran rendu à l'utilisateur alors que le bureau était piloté (tour c4e319ca).
// fix-ok: ne dépend PAS de relanceDeFormeUtilisee — dans le tour c4e319ca la relance
// « échec tu » part d'abord et éteignait cette garde ; son propre drapeau la borne à 1.
export function relanceGesteRendu(tour: ContexteDuTour): Relance | undefined {
  const { etat, exigerExperienceSoignee } = tour
  if (
    exigerExperienceSoignee &&
    etat.gesteRenduRecoveryAvailable &&
    exigeFaireLeGeste(etat.visibleTextThisTurn, etat.bureauUtilise)
  ) {
    etat.gesteRenduRecoveryAvailable = false
    etat.relanceDeFormeUtilisee = true
    return { motif: 'geste-rendu', consignes: [RELANCE_FAIRE_LE_GESTE] }
  }
  return undefined
}

/*
 * DU CODE ÉCRIT SANS PREUVE RETENUE. Une seule fois, et jamais bloquant : si
 * l'agent ne fait rien de la relance, le tour finit normalement et le Board dit vrai. Un tour
 * de fond n'a personne devant lui pour le coût d'un appel de plus.
 * fix-ok: rouge resté en place sans aucune relance, mesuré du 29/10 au 01/11 sur 139 demandes
 * qui ont écrit du code par leurs Edit/Write : 92 finies sur un test rouge, 7 sans aucun test.
 * Faits lus dans `executionEvidence`, seul canal relu à l'identique après un redémarrage.
 */
export function relancePreuveAbsente(tour: ContexteDuTour): Relance | undefined {
  const { etat, exigerExperienceSoignee, sendLimits, workspaceDuTour, recoveredProviderCall } = tour
  const preuveManquante =
    exigerExperienceSoignee &&
    !etat.relanceDeFormeUtilisee &&
    etat.preuveAbsenteRecoveryAvailable &&
    !sendLimits?.tourDeFond
      ? preuveManquanteDuTour({
          dossier: workspaceDuTour,
          traces: etat.tracesDuTour,
          verifications: etat.verificationsDuTour,
          orchestrationLancee: etat.orchestrationLanceeCeTour,
          verifyRefuse: etat.verifyRefuseCeTour,
          captureRegardee: etat.captureRegardeeCeTour,
          tourEntierVu: (recoveredProviderCall?.iteration ?? 0) === 0
        })
      : undefined
  if (preuveManquante) {
    etat.preuveAbsenteRecoveryAvailable = false
    etat.relanceDeFormeUtilisee = true
    // La réponse relancée REMPLACE celle-ci, comme ses sœurs : une clôture « Fait » resterait
    // sinon affichée au-dessus du rouge que la relance vient de nommer.
    return {
      motif: 'preuve-absente',
      consignes: [relanceDePreuveManquante(preuveManquante, workspaceDuTour)],
      remplace: true
    }
  }
  return undefined
}

/*
 * LA PROMESSE DE COMPTE-RENDU — passe AVANT le bloc visuel, et c'est deliberé : elle porte
 * un TRAVAIL potentiellement perdu (run non recolté), l'autre ne porte qu'un rendu cassé.
 */
export function relancePreuvePromise(tour: ContexteDuTour): Relance | undefined {
  const { etat, exigerExperienceSoignee } = tour
  if (
    exigerExperienceSoignee &&
    !etat.relanceDeFormeUtilisee &&
    etat.preuvePromiseRecoveryAvailable &&
    exigePreuveAvantDePromettre(etat.visibleTextThisTurn, etat.anyActionExecuted)
  ) {
    etat.preuvePromiseRecoveryAvailable = false
    etat.relanceDeFormeUtilisee = true
    // D2 : le compte-rendu REMPLACE la promesse — sinon elle reste affichee, dementie juste dessous.
    return {
      motif: 'preuve-promise',
      consignes: [RELANCE_PREUVE_AVANT_DE_PROMETTRE],
      remplace: true
    }
  }
  return undefined
}

/** Une question posée sans rien avoir lu : relancée une fois (deux sites dans chat()). */
export function relanceQuestionSansLecture(etat: EtatDuTour): Relance | undefined {
  if (
    etat.questionSansLectureRecoveryAvailable &&
    questionPoseeSansAvoirLu(etat.questionPoseeCeTour, etat.anyReadExecuted)
  ) {
    etat.questionSansLectureRecoveryAvailable = false
    return { motif: 'question-sans-lecture', consignes: [RELANCE_QUESTION_SANS_LECTURE] }
  }
  return undefined
}

/**
 * UN CHIFFRE DONNE SANS AVOIR RIEN LU — le symetrique du tour muet, et aussi trompeur.
 *
 * MESURE en pilotant l'app le 2026-08-15, sur deux series de 10 sondes a verite terrain :
 * 19 reussites sur 20, et l'UNIQUE echec repond en 3 secondes — trop vite pour avoir liste
 * quoi que ce soit. La question identique avait reussi en 8 s dans la meme serie : ce n'est
 * donc pas une capacite manquante mais une VARIANCE, l'agent devinant au lieu d'appeler.
 *
 * Le prompt l'interdit deja en toutes lettres (« RÈGLE ABSOLUE — si la question demande un
 * NOMBRE… tu appelles une commande de lecture AVANT de repondre »). Il a quand meme devine.
 * Ce depot connait la lecon, elle est ecrite au-dessus pour le tour muet : un correctif
 * DECLARATIF ne garantit rien, seule une relance MECANIQUE tient.
 *
 * Bornee a une fois, comme sa jumelle, et strictement additive : elle ne peut que demander
 * une verification, jamais modifier une reponse deja verifiee.
 */
export function relanceChiffreNonVerifie(tour: ContexteDuTour): Relance | undefined {
  const { etat, latestUserMessage, history } = tour
  if (
    etat.chiffreNonVerifieRecoveryAvailable &&
    exigeUnChiffreVerifie(
      latestUserMessage,
      etat.visibleTextThisTurn,
      etat.anyReadExecuted || etat.sortieDeCommandeObservee,
      // Une réponse recollée dans son message n'est pas SA demande de compte.
      history.filter((message) => message.role === 'assistant').map((message) => message.content)
    )
  ) {
    etat.chiffreNonVerifieRecoveryAvailable = false
    // D2 : la reponse verifiee REMPLACE celle-ci dans le fil — d'ou la consigne de la redonner
    // EN ENTIER (« corrige-toi » supposait une premiere reponse restee affichee).
    return {
      motif: 'chiffre-non-verifie',
      consignes: [RELANCE_CHIFFRE_NON_VERIFIE],
      remplace: true
    }
  }
  return undefined
}

/** Dépôt `remember` refusé : la main est rendue aux commandes, une fois, avec le motif exact. */
export function relanceRepriseRemember(etat: EtatDuTour): Relance | undefined {
  if (!etat.refusRememberAuxiliaire || !etat.repriseRememberRefuseDisponible) return undefined
  // REFUS REPARABLE : on ne clot pas, on rend la main aux commandes (voir
  // `repriseRememberRefuseDisponible`). La consigne part apres les RESULTATS reels — le modele lit
  // donc le motif exact, pas un resume.
  etat.repriseRememberRefuseDisponible = false
  // La reprise transmet déjà ce refus. Il reste visible au bilan sans déclencher un second appel.
  etat.echecsASignaler.delete(cleDEchec('remember'))
  return {
    motif: 'correction-apres-echec',
    consignes: [
      'SYSTÈME: ton dépôt de mémoire a été REFUSÉ (' +
        etat.refusRememberAuxiliaire +
        ') — RIEN n’a été écrit, malgré ce que ton texte annonce. Corrige la CAUSE du refus dans ' +
        'les arguments (portée du projet ou « global », type parmi lesson/decision/preference/' +
        'domain, source tracée) et RÉ-ÉMETS `remember` MAINTENANT. Si le refus n’est pas ' +
        'réparable, dis-le explicitement dans ta clôture au lieu de le taire. REPRENDS aussi ta ' +
        'conclusion EN ENTIER dans ce nouveau message : lui seul sera affiché à l’utilisateur, le ' +
        'texte précédent ne sera pas conservé.'
    ]
  }
}

const DIRE_L_ECHEC = 'si un échec subsiste, dis quelle action a échoué et ce que cela empêche'

/** Un défaut de mise en forme : sa relance s'il est seul, son rappel s'il voyage avec une autre. */
interface DefautDeForme {
  motif: MotifDeRallonge
  relance: string
  rappel: string
}

/**
 * Le bloc de fin manque-t-il ? Il suit un CHANGEMENT — commande qui écrit, fichier modifié par les
 * outils du modèle —, jamais une simple lecture, et une page qui le porte déjà le dispense.
 */
function blocDeFinAttendu(etat: EtatDuTour): boolean {
  return (etat.changementCeTour || etat.actionNativeCeTour) && !etat.cloturePoseeDansLeFil
}

/**
 * Ce que l'app n'a pas su corriger elle-même dans la MISE EN FORME (`correction-de-forme.ts`), demandé
 * une seule fois par tour, tout ensemble. Avant, un bloc de fin puis un chemin coûtaient deux
 * réponses, ou le second défaut restait.
 */
function defautsDeForme(tour: ContexteDuTour, reponse: string): DefautDeForme[] {
  const { etat } = tour
  if (!formeLibre(tour) || etat.relanceDeFormeUtilisee || etat.formeDejaDemandee) return []
  const defauts: DefautDeForme[] = []
  const constat = defautDeConclusion(blocDeFinAttendu(etat), etat.visibleTextThisTurn)
  if (constat)
    defauts.push({
      motif: 'conclusion-absente',
      // Le constat précis : une rubrique oubliée n'appelle pas la même réponse qu'un bloc absent.
      relance: `${RELANCE_CONCLUSION_ABSENTE} Constat : ${constat}.`,
      rappel: `termine par le bloc de fin : ${BLOC_DE_FIN_DEMANDE}`
    })
  const chemins = cheminsRelatifsCites(reponse)
  if (chemins.length)
    defauts.push({
      motif: 'chemin-incomplet',
      relance: relanceCheminsComplets(chemins),
      rappel: `écris en entier, disque compris, chaque chemin de fichier (${nommerLesChemins(chemins)})`
    })
  return defauts
}

/** Joint la mise en forme à la relance de fond, ou la demande seule : jamais une passe pour chacune. */
function avecLaForme(
  etat: EtatDuTour,
  fond: Relance | undefined,
  defauts: DefautDeForme[],
  /** Ce que la réponse à la relance de fond doit dire aussi. */
  aDireAussi: string[] = []
): Relance | undefined {
  if (defauts.length) etat.formeDejaDemandee = true
  const rappels = [
    ...(fond ? aDireAussi : []),
    ...(fond ? defauts : defauts.slice(1)).map(({ rappel }) => rappel)
  ]
  const joints = rappels.length
    ? [`SYSTÈME: dans cette même réponse finale, ${rappels.join(' ; ')}.`]
    : []
  if (fond) return { ...fond, consignes: [...fond.consignes, ...joints] }
  if (!defauts.length) return undefined
  // D2 : la réponse refaite REMPLACE celle-ci dans le fil.
  return {
    motif: defauts[0].motif,
    consignes: [defauts[0].relance, ...joints],
    remplace: true
  }
}

/**
 * LA relance d'une réponse sans commande : la première de fond qui s'applique, dans cet ordre, chacune
 * bornée par son propre crédit, et avec elle la mise en forme encore due.
 *
 * Une question ou un chiffre sans lecture passent AVANT l'aveu d'un échec et la mise en forme : ils
 * envoient lire, donc refont la réponse. Placés en dernier, ils la faisaient refaire une fois de
 * plus — 43 tours en 30 jours ont payé une réécriture de forme ou d'aveu, puis une lecture. L'échec
 * tu voyage avec la relance qui part ; son propre contrôle reste armé si la suite le tait encore.
 */
export function relanceDeFin(
  tour: ContexteDuTour,
  entree: {
    blocsIllisibles: Array<Extract<OrderedPilotToken, { kind: 'invalid' }>>
    texteProvider: string
    /** La partie de la réponse qu'une réécriture remplacerait (`corrigerLaForme`). */
    reponse: string
  }
): Relance | undefined {
  const { etat } = tour
  // Lus AVANT le fond : une relance de fond pose le verrou qui les ferme.
  const defauts = defautsDeForme(tour, entree.reponse)
  // Une tentative ratée puis réussie sur la même cible est déjà tracée. Seule une cible encore
  // en échec justifie de refaire le bilan, y compris si la reprise a déjà été demandée.
  const echecTu =
    tour.exigerExperienceSoignee &&
    exigeDireLEchec(etat.commandesEnEchecNonRattrape.size > 0, etat.visibleTextThisTurn)
  const fond =
    relanceCommandeIllisible(etat, entree.blocsIllisibles, entree.texteProvider) ??
    relanceTourMuet(tour) ??
    relanceOutilPretenduAbsent(tour) ??
    relanceAnnonceSansAction(tour) ??
    relanceCorrectionApresEchec(tour, echecTu) ??
    relanceQuestionSansLecture(etat) ??
    relanceChiffreNonVerifie(tour) ??
    relanceEchecTaise(etat, echecTu) ??
    relanceGesteRendu(tour) ??
    relancePreuveAbsente(tour) ??
    relancePreuvePromise(tour)
  return avecLaForme(
    etat,
    fond,
    defauts,
    echecTu && fond?.motif !== 'echec-taise' ? [DIRE_L_ECHEC] : []
  )
}

/**
 * Le même contrôle pour une réponse livrée AVEC un dépôt de mémoire : ce raccourci clôt le tour sans
 * passer par `relanceDeFin`. Un dépôt refusé se corrige, et la mise en forme due part avec.
 */
export function relanceApresRemember(tour: ContexteDuTour, reponse: string): Relance | undefined {
  const defauts = defautsDeForme(tour, reponse)
  // Le dépôt a sa propre limite de reprise. Son succès ne solde pas les autres actions du tour.
  const fond = tour.etat.refusRememberAuxiliaire
    ? relanceRepriseRemember(tour.etat)
    : relanceCorrectionApresEchec(tour, false)
  return avecLaForme(tour.etat, fond, defauts)
}
