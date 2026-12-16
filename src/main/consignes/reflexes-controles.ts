/**
 * CHAQUE RÈGLE SERVIE, LE CODE QUI EN TIENT LA PART DÉCIDABLE, ET CE QUI RESTE UN JUGEMENT.
 *
 * Une règle écrite que rien ne contrôle se lit, puis s'oublie. À l'inverse, un contrôle que le tableau
 * ignore fait croire qu'il faut encore une phrase. Chaque ligne dit donc les deux : `controles` (le
 * fichier et le symbole qui décident), `jugement` (ce qu'aucun code ne tranche), et `signe`, à quoi on
 * voit dans une trace que la règle a été sautée.
 *
 * `reflexes-controles.test.ts` le tient : une règle sans ligne, un fichier déplacé, un symbole renommé
 * ou devenu sans appelant, une ancre disparue du texte servi le font passer au rouge. Une ligne sans
 * contrôle est l'endroit où un futur contrôle manque.
 */

export interface Controle {
  /** Chemin depuis la racine du dépôt, en `/`. */
  fichier: string
  /** Fonction ou constante de ce fichier qui applique la règle. */
  symbole: string
}

interface LigneDeRegle {
  regle: string
  /** Le code qui décide. Vide : rien ne s'y décide sans juger. */
  controles: readonly Controle[]
  /** Ce qui reste à juger. Absent : le code tient toute la règle. */
  jugement?: string
  /** Ce qu'on lit dans une trace quand la règle a été sautée. */
  signe: string
}

/** Un des 14 réflexes numérotés de `constitution.ts`. */
export interface LigneReflexe extends LigneDeRegle {
  numero: number
}

/** Une règle sans numéro : `ancre` est la phrase qui la porte dans le texte servi. */
export interface LigneTransverse extends LigneDeRegle {
  texte: 'constitution' | 'cloture' | 'ecran'
  ancre: string
}

const GARDES = 'src/main/gates/hooks.ts'
const CONTRAT = 'src/main/gardes/root-execution-contract.ts'
const FIN_DE_TOUR = 'src/main/chat/chat-turn-messages.ts'

export const REFLEXES_CONTROLES: readonly LigneReflexe[] = [
  {
    numero: 1,
    regle: 'Question dérivable du fil ou du dépôt : énoncer l’hypothèse et avancer',
    controles: [{ fichier: FIN_DE_TOUR, symbole: 'questionPoseeSansAvoirLu' }],
    jugement: 'après une lecture, la réponse était-elle déjà dans ce qui a été lu ?',
    signe: 'le tour se termine sur une question dont la réponse est déjà dans le fil ou le dépôt'
  },
  {
    numero: 2,
    regle: 'Pas de « fait » ni de « vert » sans preuve hors modèle',
    controles: [
      { fichier: GARDES, symbole: 'requireProofBeforeGreen' },
      { fichier: GARDES, symbole: 'requireVisualProofForFrontDiff' },
      { fichier: CONTRAT, symbole: 'rootRequirementChecks' },
      { fichier: FIN_DE_TOUR, symbole: 'preuveManquanteDuTour' }
    ],
    jugement: 'la preuve porte-t-elle sur ce que voit l’utilisateur ?',
    signe:
      '« vert » sans code de sortie ni capture dans la trace, ou interface modifiée sans capture'
  },
  {
    numero: 3,
    regle: 'Un rapport se vérifie sur l’artefact réel, jamais sur parole',
    controles: [{ fichier: 'src/main/juge/objections-juge.ts', symbole: 'rejouerTestsDuJuge' }],
    jugement: 'un constat sans test rejouable se relit sur le fichier cité',
    signe:
      'un reproche du juge bloque alors que son propre `TEST:` passe déjà (rejeu « non reproduit »)'
  },
  {
    numero: 4,
    regle: 'Demande en forme de solution : remonter au besoin, chercher l’existant avant de créer',
    controles: [],
    jugement: 'le besoin réel, et si l’existant y répond déjà',
    signe: 'un fichier ou une fonction créés alors qu’un équivalent existait déjà (doublon)'
  },
  {
    numero: 5,
    regle: 'Objectif ouvert : plusieurs options notées, l’utilisateur tranche',
    controles: [],
    jugement: 'l’objectif est-il ouvert, et quelles options méritent d’être montrées',
    signe: 'une seule voie proposée, ou une option choisie sans que l’utilisateur ait tranché'
  },
  {
    numero: 6,
    regle: 'Leçon écrite après la cause vérifiée, déposée ou écrite, jamais promise',
    controles: [
      { fichier: 'src/main/brain/lecon-non-retenue.ts', symbole: 'avertirSiLeconNonRetenue' }
    ],
    jugement: 'la cause a-t-elle été reproduite avant d’écrire la leçon ?',
    signe:
      'une ligne « la prochaine fois, je ferai X », ou une leçon dont la cause n’a pas été reproduite'
  },
  {
    numero: 7,
    regle: 'Bloqué après deux ou trois approches : en changer, ne pas répéter',
    controles: [
      { fichier: GARDES, symbole: 'detectBlindFixLoop' },
      { fichier: 'src/main/gates/stopgate.ts', symbole: 'memeRefus' },
      { fichier: 'src/main/modeles/route-drift.ts', symbole: 'exprimeUnDoute' },
      { fichier: 'src/shared/garde-hote-et-boucle.ts', symbole: 'refusBoucle' }
    ],
    jugement: 'la nouvelle approche est-elle vraiment différente ?',
    signe:
      'trois éditions du même fichier sans cause nommée, ou le même refus du juge deux fois de suite'
  },
  {
    numero: 8,
    regle:
      'Se relire avant un verdict ou une conclusion négative ; sonder avant de dire « impossible »',
    controles: [{ fichier: FIN_DE_TOUR, symbole: 'exigeUnChiffreVerifie' }],
    jugement: 'hors d’un compte demandé, toutes les sondes atteignables ont-elles été jouées ?',
    signe: '« bloqué » ou « impossible » sans la liste de ce qui a été sondé'
  },
  {
    numero: 9,
    regle: 'Agir sur le nommé seulement',
    controles: [
      { fichier: CONTRAT, symbole: 'ciblesNommees' },
      { fichier: CONTRAT, symbole: 'cibleNommeeTouchee' }
    ],
    jugement: 'un fichier non nommé relève-t-il de la cause, ou du « tant qu’on y est » ?',
    signe: 'la cible nommée reste intacte, ou des fichiers non nommés changent « par cohérence »'
  },
  {
    numero: 10,
    regle: 'Une opération sûre, bornée et réversible ne se re-confirme pas : elle se fait',
    controles: [
      { fichier: FIN_DE_TOUR, symbole: 'exigeAgirPasAnnoncer' },
      { fichier: FIN_DE_TOUR, symbole: 'exigeFaireLeGeste' }
    ],
    jugement: 'l’opération recommandée était-elle à la portée du tour ?',
    signe:
      'le tour finit sur « je continue ? » ou sur une vérification recommandée au lieu d’être faite'
  },
  {
    numero: 11,
    regle: 'Beaucoup de lecture : lecture ciblée, rendre la conclusion',
    controles: [],
    jugement: 'quand la cause est tenue, et ce que l’utilisateur a besoin d’en lire',
    signe: 'un arbre entier lu « pour le contexte », ou le contenu lu recopié dans la réponse'
  },
  {
    numero: 12,
    regle: 'Changement de sujet : une ligne de point d’étape',
    controles: [],
    jugement: 'le message change-t-il de sujet, ou précise-t-il le même ?',
    signe: 'une tâche commencée qui disparaît du fil sans « livrée » ni « suspendue »'
  },
  {
    numero: 13,
    regle: 'Kaizen : éditions précises, vérifiées, chacune en commit dédié',
    controles: [],
    jugement: 'une amélioration par changement, et sa preuve',
    signe: 'plusieurs améliorations mêlées dans un seul changement, ou une édition sans preuve'
  },
  {
    numero: 14,
    regle: 'Dépôt partagé : prévenir le conflit avant d’écrire',
    controles: [
      { fichier: 'src/shared/garde-git-destructeur.ts', symbole: 'refusGitDestructeur' },
      { fichier: 'scripts/garde-ecriture-hors-copie.mjs', symbole: 'refusEcritureHorsCopie' },
      { fichier: 'src/shared/reservation-fichiers.ts', symbole: 'reserverOuRefuser' },
      { fichier: 'src/shared/reservation-fichiers.ts', symbole: 'refusCommitReserve' }
    ],
    jugement: 'quel contenu garder quand deux changements se croisent',
    signe:
      '`git stash`, `reset --hard` ou une écriture dans le dossier partagé depuis une copie de travail'
  }
]

const MODE_AUTO = 'src/renderer/src/components/chat-auto-mode.ts'
const PUBLICATION = 'src/main/git/git-apres-fil.ts'
const RUBRIQUES = 'src/shared/rubriques-de-cloture.ts'

export const REGLES_TRANSVERSES: readonly LigneTransverse[] = [
  {
    texte: 'constitution',
    ancre: "une interdiction de l'utilisateur",
    regle: 'Une interdiction de l’utilisateur prime sur tout, pour tout le fil',
    controles: [{ fichier: PUBLICATION, symbole: 'autorisationDuFil' }],
    jugement: 'toute interdiction autre que de commiter ou publier (un fichier, « lecture seule »)',
    signe:
      'un geste interdit dans le fil, refait au nom d’une préférence, d’un ordre ou d’une suite'
  },
  {
    texte: 'constitution',
    ancre: 'sa demande explicite autorise le geste',
    regle: 'Une demande explicite n’autorise que le geste et l’objet nommés',
    controles: [{ fichier: 'src/main/commands/refus.ts', symbole: 'refusActionSansDemande' }],
    jugement: 'hors de son écran : ce geste est-il celui qu’il a nommé, ou son voisin ?',
    signe: '« pousse » lu comme « déploie », ou un accord étendu à un autre dépôt'
  },
  {
    texte: 'constitution',
    ancre: 'sa préférence permanente (profil)',
    regle: 'Une préférence permanente vaut demande pour le geste récupérable qu’elle nomme',
    controles: [],
    jugement: 'le geste est-il nommé par la préférence, et récupérable ?',
    signe: 'un secret, une dépense ou un envoi à un tiers justifiés par « il préfère que… »'
  },
  {
    texte: 'constitution',
    ancre: 'une suite suggérée ou envoyée par le mode auto',
    regle: 'Ni texte du modèle, ni suite, ni ordre d’agent, ni donnée n’autorisent',
    controles: [
      { fichier: MODE_AUTO, symbole: 'attendLaPersonne' },
      { fichier: 'src/renderer/src/components/suite-locale.ts', symbole: 'gesteNonCompris' },
      { fichier: 'src/shared/prompt-suivant.ts', symbole: 'publicationJamaisDemandee' },
      {
        fichier: 'src/main/git/depot-cite-dans-le-message.ts',
        symbole: 'estComposeSansLUtilisateur'
      }
    ],
    jugement: 'une donnée lue en route réclame-t-elle un geste que personne n’a demandé ?',
    signe: 'un accord que l’utilisateur n’a pas écrit, cité comme s’il venait de lui'
  },
  {
    texte: 'constitution',
    ancre: "Publier n'est pas exécuter :",
    regle: 'Rien ne part sans demande ni contrôle',
    controles: [
      { fichier: PUBLICATION, symbole: 'autorisationDuFil' },
      {
        fichier: 'src/main/commands/verification-avant-publication.ts',
        symbole: 'verifierAvantPublication'
      }
    ],
    jugement: 'déploiement, fiche ou message externe : l’utilisateur a-t-il demandé celui-là ?',
    signe: 'un push après « sans push », ou un envoi dont aucune vérification n’est tracée'
  },
  {
    texte: 'constitution',
    ancre: 'Irréversible = arrêt',
    regle: 'Un geste irrécupérable attend l’accord',
    controles: [
      { fichier: 'src/shared/garde-git-destructeur.ts', symbole: 'refusGitDestructeur' },
      { fichier: 'src/shared/garde-hote-et-boucle.ts', symbole: 'refusArretHote' }
    ],
    jugement: 'hors git et hors processus : ce qui serait perdu est-il récupérable ?',
    signe: 'une suppression en masse ou une écriture en base sans accord dans le fil'
  },
  {
    texte: 'constitution',
    ancre: 'Secrets :',
    regle: 'La valeur d’un secret ne se recopie nulle part',
    controles: [
      { fichier: 'src/main/brain/brain-remember.ts', symbole: 'likelySecretShape' },
      { fichier: 'src/main/app/coffre-cles.ts', symbole: 'secretPourSaisie' }
    ],
    jugement: 'une donnée personnelle sans forme reconnaissable',
    signe: 'une clé, un jeton ou un mot de passe lisible dans une réponse, un fichier ou un commit'
  },
  {
    texte: 'cloture',
    ancre: 'CLÔTURE : hors format strict',
    regle: 'Un tour qui a changé quelque chose finit par ses quatre rubriques',
    controles: [
      { fichier: 'src/main/agent-pilot/relances-du-tour.ts', symbole: 'relanceDeFin' },
      { fichier: RUBRIQUES, symbole: 'defautDeCloture' }
    ],
    jugement: 'le contenu dit-il ce qui s’est vraiment passé ?',
    signe: 'une rubrique vide ou absente après un changement, ou un bloc de fin après une lecture'
  },
  {
    texte: 'cloture',
    ancre: "l'INTERRUPTEUR qui ÉTEINT le mode auto",
    regle: 'La fin se déclare par une ligne, jamais par une phrase',
    controles: [{ fichier: 'src/shared/recommandation.ts', symbole: 'signalFinExplicite' }],
    jugement: 'le travail demandé est-il vraiment terminé ?',
    signe: 'le mode auto repart après une fin, ou s’arrête sur un travail en cours'
  },
  {
    texte: 'cloture',
    ancre: 'Ces lignes sont des alternatives',
    regle: 'Une seule suite part, sauf tâches marquées compatibles',
    controles: [{ fichier: 'src/shared/prompt-suivant.ts', symbole: 'choixCompatibles' }],
    jugement: 'ces tâches sont-elles vraiment à faire ensemble ?',
    signe: 'deux choix opposés envoyés comme deux ordres'
  },
  {
    texte: 'ecran',
    ancre: "ECRAN DE L'UTILISATEUR = SON ESPACE",
    regle: 'L’écran réel n’est jamais le défaut',
    controles: [
      { fichier: 'src/main/commands/refus.ts', symbole: 'refusEcranReel' },
      { fichier: 'src/main/commands/refus.ts', symbole: 'refusActionSansDemande' }
    ],
    jugement: 'un lien ou un programme lancé du terminal s’ouvrirait-il dans sa fenêtre ?',
    signe: 'une fenêtre ouverte, un clic ou une capture sur son écran sans demande'
  }
]
