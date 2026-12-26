/**
 * Pourquoi un envoi vers le dépôt distant n'est pas parti, dit en mots courants.
 *
 * Une seule lecture pour les deux endroits où l'utilisateur regarde : la réponse du run dans son fil,
 * et le panneau Git. Le texte du garde-fou de noms internes contient un chemin et des termes réservés :
 * on n'en reprend jamais la forme, seulement la nature du refus.
 */

export type TitreDeRefus =
  'Envoi refusé' | 'Envoi échoué' | 'Rien n’est envoyé' | 'Envoi en réparation' | 'Envoi en attente'

/** Le ⛔ ne dit qu'une chose : l'app a tout essayé, et c'est à l'utilisateur. */
const SIGNE: Record<TitreDeRefus, string> = {
  'Envoi refusé': '⛔',
  'Envoi échoué': '⛔',
  'Rien n’est envoyé': 'ℹ️',
  'Envoi en réparation': '🔧',
  'Envoi en attente': '⏳'
}

export interface RefusDePublication {
  /**
   * « Envoi refusé » : une règle a arrêté l'envoi. « Envoi échoué » : le dépôt a renvoyé une erreur.
   * « Rien n’est envoyé » : il ne manque que l'accord de l'utilisateur, rien n'a été refusé.
   * « Envoi en réparation », « Envoi en attente » : l'app s'en occupe seule, personne n'est bloqué.
   */
  titre: TitreDeRefus
  /** Ce qui a été refusé, sans point final. */
  raison: string
  /** Ce que l'utilisateur fait pour débloquer, en une phrase. */
  action: string
}

/** Un seul des deux accords de la publication automatique est donné (réglage d'avant leur réunion). */
export const REGLAGE_INCOMPLET = 'la publication automatique n’est activée qu’à moitié'
export const REGLAGE_ETEINT = 'la publication automatique est désactivée'

/** La publication automatique est activée, mais personne n'a rien demandé dans ce fil. */
export const DEMANDE_INTROUVABLE = 'demande humaine introuvable'

/** Les mots de l'utilisateur retiennent l'envoi : c'est son choix, pas une panne. */
export const PUBLICATION_INTERDITE = 'publication interdite par une demande du fil'
export const COMMIT_INTERDIT = 'commit interdit par une demande du fil'
export const TOUR_DE_FOND = 'un tour en arrière-plan ne publie pas'
/** Le tour était lui-même un `/git` : sa réponse dit déjà ce qu'il a laissé. */
export const DEJA_UNE_PUBLICATION = 'la commande de publication ne déclenche pas un second envoi'

/** Le travail est prêt, mais un tour qui l'a suivi s'est coupé : sa copie peut porter un geste à moitié fait. */
export const TOUR_SUIVANT_ARRETE =
  'le tour suivant de ce fil, qui devait envoyer ce travail, s’est arrêté avant'
export const APP_FERMEE_AVANT =
  'Autowin s’est fermé avant cet envoi, puis un autre tour a commencé sans finir'

export function estUnTravailCoupe(motif: unknown): boolean {
  return motif === TOUR_SUIVANT_ARRETE || motif === APP_FERMEE_AVANT
}

/** La fin d'un contrôle impossible que l'app rejoue elle-même dès qu'il répond. */
export const SUITE_NOUVEL_ESSAI =
  ' ; nouvel essai automatique, une fois, si ce contrôle répond dans l’heure'

/** Il ne manque que l'accord de l'utilisateur : ce qui le retient, et la question à lui poser. */
const ACCORD_MANQUANT: Record<string, Omit<RefusDePublication, 'titre'>> = {
  [DEMANDE_INTROUVABLE]: {
    raison: 'Autowin n’a pas retrouvé de demande de ta part dans ce fil',
    action: 'Ton travail est gardé sur ce poste. Tu veux le publier ?'
  },
  [PUBLICATION_INTERDITE]: {
    raison: 'tu as demandé dans ce fil de ne pas publier, ou de ne rien mettre en ligne',
    action: 'Ton travail est gardé sur ce poste. Tu veux le publier maintenant ?'
  },
  [COMMIT_INTERDIT]: {
    raison: 'tu as demandé dans ce fil de ne rien commiter',
    action: 'Ton travail est gardé sur ce poste. Tu veux le publier maintenant ?'
  },
  [TOUR_DE_FOND]: {
    raison: 'ce travail vient d’un tour lancé en arrière-plan',
    action: 'Il est gardé sur ce poste. Tu veux le publier ?'
  }
}

/** Ce motif vient-il du seul réglage, sans que rien n'ait été refusé ? */
export function estUnMotifDeReglage(motif: string | undefined): boolean {
  return motif === REGLAGE_INCOMPLET || motif === REGLAGE_ETEINT
}

/** Ce qui retient un envoi, nommé : des fichiers, des tests ou des erreurs de typage. */
export interface ObstaclesDeLEnvoi {
  /** Main et le fil y ont changé les mêmes lignes. */
  conflits?: readonly string[]
  /** Modifiés par un autre travail dans le dossier partagé, sans être commités. */
  nonCommites?: readonly string[]
  /** `tests-rouges` : les fichiers de test en échec. */
  testsEnEchec?: readonly string[]
  /** `typage-rouge` : les erreurs nouvelles, `fichier: TSxxxx: message`. */
  erreursDeTypage?: readonly string[]
}

/**
 * Le contrôle des tests n'a pas eu le temps de finir : aucun test n'est rouge. Le dire « rouge » envoyait
 * l'utilisateur corriger des échecs qui n'existent pas.
 */
export const TESTS_COUPES = 'tests coupés au plafond de temps'

/** Une cause reprise d'une erreur brute tient en une ligne : au-delà, le fil et le panneau débordent. */
const LONGUEUR_MAX_CAUSE = 240

const MOTIFS_SKIPPED: Record<string, Omit<RefusDePublication, 'titre'>> = {
  'protected-branch': {
    raison: 'la branche visée est protégée (main ou master)',
    action: 'Vérifie la branche de publication, puis relance /git.'
  },
  'invalid-publication-range': {
    raison: "le commit à publier n'a pas pu être identifié sans ambiguïté",
    action: "Relance /git ; si ça revient, regarde l'historique de la branche."
  },
  'concurrent-commits': {
    raison: "l'historique à publier contient un commit qui n'est pas celui de ce travail",
    action: "Regarde l'historique de la branche, puis relance /git."
  },
  'tests-rouges': {
    raison: 'les tests des fichiers de ce tour sont rouges',
    action: 'Corrige les tests en échec, puis relance /git.'
  },
  'typage-rouge': {
    raison: 'le typage de ce qui part est rouge',
    action: 'Corrige les erreurs de typage (npm run typecheck), puis relance /git.'
  },
  // La porte d'un fil en copie (tour de chat) : elle refuse un conflit avec la base, un fichier visé
  // modifié à part dans le dossier partagé, une base absente ou une erreur git. L'app lance alors elle-même
  // le tour qui règle la cause (`reparation-du-refus.ts`) : l'action le dit, /git reste le dernier recours.
  // L'attente (`porte-en-attente`) n'est pas un refus : elle se réessaie seule.
  'porte-refusee': {
    raison:
      "la copie de ce fil n'a pas pu entrer dans main (conflit avec la base, fichier modifié à part dans le dossier partagé, base absente ou erreur git)",
    action:
      'Autowin lance lui-même un tour dans ce fil pour régler la cause, jusqu’à 3 fois par demande : rien à faire de ton côté. Après 3 réparations refusées, relance /git.'
  }
}

/** Le garde-fou de noms internes (`scripts/separation-avant-push.mjs`, `.githooks/pre-push`). */
const RE_GARDE_NOMS = /d[eé]p[oô]t public/i
/** Le garde-fou ne peut pas tourner : sans node, il ne contrôle rien, donc il refuse. */
const RE_NODE_ABSENT = /node est introuvable/i

function refusDUneErreur(texte: string): RefusDePublication {
  if (RE_NODE_ABSENT.test(texte)) {
    return {
      titre: 'Envoi refusé',
      raison:
        'le contrôle des noms internes ne peut pas tourner : node est introuvable sur ce poste',
      action: 'Installe Node ou corrige le PATH, puis relance /git.'
    }
  }
  if (RE_GARDE_NOMS.test(texte)) {
    return {
      titre: 'Envoi refusé',
      raison:
        "ce qui part contient un élément réservé à l'entreprise (nom, terme ou fichier privé)",
      action:
        "Retire-le, commite la correction, puis relance /git. L'élément reste dans l'historique : le réécrire demande ton accord."
    }
  }
  // La ligne de commande git (« Command failed: … ») n'apprend rien à l'utilisateur : on garde la cause.
  const cause =
    texte
      .split(/\r?\n/u)
      .map((ligne) => ligne.trim())
      .find((ligne) => ligne && !/^Command failed:/iu.test(ligne)) ?? ''
  return {
    titre: 'Envoi échoué',
    raison: cause ? cause.slice(0, LONGUEUR_MAX_CAUSE) : 'cause non précisée',
    action: 'Relance /git une fois la cause réglée.'
  }
}

const NOMS_MAX = 3

function enumerer(fichiers: readonly string[]): string {
  const reste = fichiers.length - NOMS_MAX
  if (reste > 1) return `${fichiers.slice(0, NOMS_MAX).join(', ')} et ${reste} autres`
  return fichiers.length > 1
    ? `${fichiers.slice(0, -1).join(', ')} et ${fichiers[fichiers.length - 1]}`
    : (fichiers[0] ?? '')
}

/**
 * La porte d'une copie a refusé : les fichiers nommés, et la suite qui aura vraiment lieu. `reparation` à
 * `false` : aucun tour ne partira seul (celui-ci était déjà la réparation), le promettre ferait attendre.
 */
function refusDeLaPorte(
  obstacles: ObstaclesDeLEnvoi | undefined,
  reparation: boolean | undefined
): RefusDePublication {
  const general = MOTIFS_SKIPPED['porte-refusee']
  const conflits = obstacles?.conflits ?? []
  const nonCommites = obstacles?.nonCommites ?? []
  const pluriel = nonCommites.length > 1
  const raisons = [
    conflits.length
      ? `main a changé les mêmes lignes que ce fil dans ${enumerer(conflits)}`
      : undefined,
    nonCommites.length
      ? `${enumerer(nonCommites)} ${pluriel ? 'sont modifiés mais pas commités' : 'est modifié mais pas commité'} dans le dossier partagé`
      : undefined
  ].filter(Boolean)
  const raison = raisons.join(' ; ') || general.raison
  if (reparation !== false) return { titre: 'Envoi refusé', raison, action: general.action }
  const action =
    nonCommites.length && !conflits.length
      ? `Ton travail est gardé dans la copie de ce fil. Autowin refera l'envoi seul dès que ${pluriel ? 'ces fichiers seront commités' : 'ce fichier sera commité'}.`
      : 'Ton travail est gardé dans la copie de ce fil. 3 réparations automatiques ont été refusées : relance /git.'
  return { titre: 'Envoi refusé', raison, action }
}

/**
 * Un contrôle rouge (tests, typage) : ce qui échoue est nommé, sinon l'utilisateur doit le chercher dans
 * le panneau Git. La réparation n'est dite que si l'appelant sait qu'elle part.
 */
function refusDUnControle(
  reason: 'tests-rouges' | 'typage-rouge',
  obstacles: ObstaclesDeLEnvoi | undefined,
  reparation: boolean | undefined,
  detail: unknown
): RefusDePublication {
  if (detail === TESTS_COUPES)
    return {
      titre: 'Envoi refusé',
      raison:
        'le contrôle des tests a été coupé avant la fin, faute de temps (aucun test rouge n’a été relevé)',
      action: reparation
        ? 'Autowin lance lui-même un tour dans ce fil pour régler la cause : rien à faire de ton côté.'
        : 'Ton travail est gardé ; relance /git.'
    }
  const { raison, action } = MOTIFS_SKIPPED[reason]
  const tests = obstacles?.testsEnEchec ?? []
  const [premiere, ...autres] = obstacles?.erreursDeTypage ?? []
  const nomme = tests.length
    ? enumerer(tests)
    : premiere &&
      premiere.slice(0, LONGUEUR_MAX_CAUSE) +
        (autres.length ? ` et ${autres.length} autre${autres.length > 1 ? 's' : ''}` : '')
  return {
    titre: 'Envoi refusé',
    raison: nomme ? `${raison} (${nomme})` : raison,
    action: reparation
      ? 'Autowin lance lui-même un tour dans ce fil pour les corriger : rien à faire de ton côté.'
      : action
  }
}

/**
 * Le refus d'un compte rendu de publication, ou `undefined` si l'envoi est parti ou n'avait rien à
 * envoyer. Un « pas de distant », un « rien à publier » ou un travail seulement commité ne sont pas des
 * refus : les dire dans le fil ferait du bruit à chaque tour.
 */
export function refusDePublication(
  resultat: unknown,
  options: {
    /** Un tour de réparation part maintenant. */
    reparation?: boolean
    /** Un redémarrage en file retient ce tour : il ne partira qu'après. */
    apresRedemarrage?: boolean
    /** Le commit est fait : la file des envois le renvoie seule, puis répare ce qui bloque. */
    renvoi?: boolean
  } = {}
): RefusDePublication | undefined {
  const refus = lireLeRefus(resultat, options)
  if (!refus || SIGNE[refus.titre] !== '⛔') return refus
  if (options.reparation)
    return {
      titre: 'Envoi en réparation',
      raison: refus.raison,
      action: `Ton travail est gardé, mais pas encore envoyé. Autowin règle la cause puis refait l’envoi ${
        options.apresRedemarrage ? 'juste après son redémarrage, déjà prévu' : 'tout seul'
      } : rien à faire de ton côté.`
    }
  if (options.renvoi)
    return {
      titre: 'Envoi en attente',
      raison: refus.raison,
      action:
        'Autowin refait l’envoi tout seul une fois ce fil au calme, et répare la cause s’il échoue encore : rien à faire de ton côté.'
    }
  return refus
}

function lireLeRefus(
  resultat: unknown,
  { reparation }: { reparation?: boolean }
): RefusDePublication | undefined {
  if (typeof resultat !== 'object' || resultat === null) return undefined
  const { status, reason, detail, error, obstacles } = resultat as {
    status?: unknown
    reason?: unknown
    detail?: unknown
    error?: unknown
    obstacles?: ObstaclesDeLEnvoi
  }
  if (status === 'failed') return refusDUneErreur(typeof error === 'string' ? error : '')
  if (status !== 'skipped' || typeof reason !== 'string') return undefined
  if (typeof detail === 'string' && estUnMotifDeReglage(detail)) {
    return {
      titre: 'Rien n’est envoyé',
      raison: detail,
      action:
        'Ton travail est gardé sur ce poste. Tu veux le publier ? La question ne sera posée qu’une fois dans ce fil.'
    }
  }
  if (typeof detail === 'string' && Object.hasOwn(ACCORD_MANQUANT, detail))
    return { titre: 'Rien n’est envoyé', ...ACCORD_MANQUANT[detail]! }
  if (typeof detail === 'string' && estUnTravailCoupe(detail))
    return {
      titre: 'Envoi en attente',
      raison: detail,
      action: 'Ton travail est gardé dans la copie de ce fil : le prochain tour l’enverra.'
    }
  if (typeof detail === 'string' && detail.endsWith(SUITE_NOUVEL_ESSAI))
    return {
      titre: 'Envoi en attente',
      raison: detail.slice(0, -SUITE_NOUVEL_ESSAI.length),
      action:
        'Autowin réessaie tout seul dès que ce contrôle répond, et lance une réparation s’il ne répond pas dans l’heure : rien à faire de ton côté.'
    }
  if (reason === 'publication-interdite' || reason === 'controle-indisponible') {
    return {
      titre: 'Envoi refusé',
      raison: typeof detail === 'string' ? detail : 'publication sans accord ou sans preuve',
      action: 'Le travail reste en local.'
    }
  }
  if (reason === 'secret-detected') {
    // Le motif seul : la valeur du secret ne sort jamais.
    const nature = typeof detail === 'string' && detail.trim() ? ` (${detail.trim()})` : ''
    return {
      titre: 'Envoi refusé',
      raison: `un secret est dans ce qui part${nature}`,
      action:
        "Retire le secret, commite la correction, puis relance /git. Il reste dans l'historique : le réécrire demande ton accord."
    }
  }
  // fix-ok: cause mesurée — le contrôle des noms sur un commit de fin de run n'avait aucune phrase : le
  // refus restait muet dans le fil et sur le Board. Le détail (terme, chemin) ne sort jamais.
  if (reason === 'separation-entreprise') {
    return {
      titre: 'Envoi refusé',
      raison:
        "un élément réservé à l'entreprise (nom, terme ou fichier privé) était dans un commit à créer : ce commit n'a pas été fait, rien n'est parti",
      action: 'Retire-le du travail, puis relance /git.'
    }
  }
  if (reason === 'porte-refusee') return refusDeLaPorte(obstacles, reparation)
  if (reason === 'tests-rouges' || reason === 'typage-rouge')
    return refusDUnControle(reason, obstacles, reparation, detail)
  const motif = MOTIFS_SKIPPED[reason]
  return motif ? { titre: 'Envoi refusé', ...motif } : undefined
}

/** La phrase d'un refus, pour le fil : ce qui s'est passé, puis ce qu'il faut faire. */
export function phraseDuRefus(refus: RefusDePublication): string {
  return `${SIGNE[refus.titre]} ${refus.titre} : ${refus.raison.trim().replace(/\.$/u, '')}. ${refus.action}`
}

/**
 * Reconnaît une phrase de refus (`phraseDuRefus`) à son préfixe : le Board la relit depuis le fil, sans
 * la refaire. Le préfixe vit ici, à côté de la phrase qu'il désigne.
 */
const LIGNE_DU_REFUS = /^⛔ (?:Envoi refusé|Envoi échoué) : [^\r\n]*/mu

/**
 * La phrase d'un refus (`phraseDuRefus`) écrite dans un texte du fil, ligne entière. Le Board la relit
 * ainsi sans la refaire : la réponse d'un run la porte après son bandeau de commit, pas en tête.
 */
export function phraseDuRefusDans(texte: string): string | undefined {
  return LIGNE_DU_REFUS.exec(texte)?.[0]
}

/** Le début du message par lequel l'app lance un tour de réparation ; l'écran le reconnaît aussi. */
export const DEBUT_DE_REPARATION =
  '[Reprise automatique] Envoi refusé, réparation lancée par Autowin'

const REPARATION_ANNONCEE = `${SIGNE['Envoi en réparation']} Envoi en réparation : `
const ENVOI_REGLE = '✅ Envoi réglé : '

export function annonceUneReparation(texte: string): boolean {
  return texte.startsWith(REPARATION_ANNONCEE)
}

/** Un travail pas encore parti, que son entrée règle ; « Rien n’est envoyé » attend un accord, pas une issue. */
export function annonceUnTravailRetenu(texte: string): boolean {
  return issueDUnAvis(texte) === 'refusee' && !proposeDePublier(texte)
}

/** Ce que dit un avis d'envoi de l'app : l'envoi réglé, ou un travail pas encore parti. */
export function issueDUnAvis(texte: string): 'reglee' | 'refusee' | undefined {
  if (texte.startsWith(ENVOI_REGLE)) return 'reglee'
  return Object.entries(SIGNE).some(([titre, signe]) => texte.startsWith(`${signe} ${titre} : `))
    ? 'refusee'
    : undefined
}

/**
 * L'issue heureuse d'un envoi refusé ou en réparation. Un envoi qui part ne disait rien dans le fil :
 * le refus dépassé en restait le dernier mot, et invitait encore à relancer /git. `undefined` : rien ne prouve que le travail est parti.
 */
export function phraseDeLEnvoiRegle(
  resultat: unknown,
  /** Le contrôle a comparé toute la copie du fil : sans compte rendu, il n'y restait plus rien à envoyer. */
  copieComparee: boolean
): string | undefined {
  if (resultat === undefined)
    return copieComparee
      ? `${ENVOI_REGLE}il ne reste rien à envoyer, la copie de ce fil ne contient plus aucun travail en attente.`
      : undefined
  const { status, branch, mode } = (resultat ?? {}) as {
    status?: unknown
    branch?: unknown
    mode?: unknown
  }
  if (status === 'committed') return `${ENVOI_REGLE}ton travail est entré dans main.`
  if (status !== 'pushed') return undefined
  return mode === 'direct'
    ? `${ENVOI_REGLE}ton travail est en ligne, sur ${String(branch)}.`
    : `${ENVOI_REGLE}ton travail est en ligne, sur la branche à part ${String(branch)}.`
}

/** Vrai si le texte porte l'avis « la publication automatique n'est pas activée » (`phraseDuRefus`). */
export function porteLAvisDuReglage(texte: string): boolean {
  return /^ℹ️ Rien n’est envoyé : la publication automatique /mu.test(texte)
}

/** Vrai si le texte demande à l'utilisateur s'il veut publier : le fil y pose ses boutons. */
export function proposeDePublier(texte: string): boolean {
  return /^ℹ️ Rien n’est envoyé : /mu.test(texte)
}

/** Le message que l'utilisateur envoie, d'un clic, pour publier le travail d'un fil. */
export function promptPublierLeFil(conversationId: string): string {
  return `/git : publie le travail terminé de ce fil (${conversationId}), et lui seul`
}

/** Un `/git` envoyé après la question y répond, cliqué ou tapé. */
export function estUnePublicationDemandee(texte: string): boolean {
  return /^\s*\/git(?![\w-])/iu.test(texte)
}

/** Vrai si le texte porte une phrase de refus. Le préfixe vit à côté de la phrase qu'il désigne. */
export function estUnRefusDePublication(texte: string): boolean {
  return phraseDuRefusDans(texte) !== undefined
}

/**
 * Un envoi parti, avec une réserve à lire : le contrôle des noms n'a pas pu tourner pour le profil,
 * ou le commit de rattachement a été refusé et la branche locale n'a pas été rattachée. Ce n'est pas un
 * refus : l'envoi est bien parti. `undefined` pour un envoi sans réserve.
 */
export function avertissementDePublication(resultat: unknown): string | undefined {
  if (typeof resultat !== 'object' || resultat === null) return undefined
  const { status, rejoue } = resultat as { status?: unknown; rejoue?: unknown }
  if (status !== 'pushed' || typeof rejoue !== 'object' || rejoue === null) return undefined
  const { controleNonFait, rattachementRefuse, rattachementSansControle } = rejoue as {
    controleNonFait?: unknown
    rattachementRefuse?: unknown
    rattachementSansControle?: unknown
  }
  if (controleNonFait === true) {
    return "⚠️ Publié sans contrôle des noms d'entreprise : un profil d'entreprise de ce poste est mal formé. Corrige-le : le pré-envoi refuse tant qu'il ne l'est pas."
  }
  if (rattachementRefuse === true) {
    return "⚠️ Publié, mais la branche locale n'a pas été rattachée : le contrôle des noms d'entreprise n'a pas validé le commit de rattachement. Retire l'élément réservé s'il y en a un, puis relance /git."
  }
  if (rattachementSansControle === true) {
    return '⚠️ Publié, mais la branche locale n’a pas été rattachée : le contrôle des noms d’entreprise n’a pas pu tourner sur le commit de rattachement. Relance /git.'
  }
  return undefined
}

/**
 * La publication du projet doit être rejouée : l'erreur porte le compte rendu, pour que la réponse du
 * run dise pourquoi l'envoi n'est pas parti (le rejeu, lui, reste celui du coordinateur).
 */
export class PublicationARejouer extends Error {
  readonly project: unknown
  constructor(project: unknown) {
    super(`Publication projet distante a rejouer: ${JSON.stringify(project)}`)
    this.name = 'PublicationARejouer'
    this.project = project
  }
}
