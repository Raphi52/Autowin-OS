import { tableDeTextes } from '../textes'

/**
 * TEXTES — CHAT — LISTE DES FILS, EN-TÊTE, FIL DES MESSAGES ET SAISIE (traduction anglaise, 2026-10-27).
 *
 * Écrans couverts : ChatView et ses parties, ChatMessageRow, ChatFindBar, ChatMosaic, SuppressionConversationsCarte,
 * AscenseurDuFil, BarrePassage, ChatContextRule, et ce que la table principale ne porte pas encore de
 * ChatComposer.
 *
 * Une table par groupe d'écrans pour que les lots de traduction, menés en même temps, n'écrivent
 * jamais dans le même fichier. Règles communes, vérifiées par `tables.test.ts` : le FRANÇAIS fait
 * foi, mot pour mot celui de l'écran ; l'anglais a les MÊMES clés (le type refuse une clé manquante
 * ou en trop), n'est jamais vide, diffère du français et garde les mêmes `{valeurs}`. Un anglais
 * volontairement identique au français (nom propre, nom de produit) se déclare dans
 * `IDENTIQUES_AU_FRANCAIS`, avec sa raison.
 */
export const TEXTES_FR = {
  // BarrePassage.tsx
  'passage.barre': 'Répondre à ce passage',

  // passage-selectionne.ts
  'passage.citer': 'Citer',
  'passage.citer.titre': 'Citer ce passage dans ta réponse',
  'passage.detaille': 'Détaille',
  'passage.detaille.titre': 'Demander d’approfondir ce passage',
  'passage.faux': 'C’est faux',
  'passage.faux.titre': 'Contester ce passage : l’agent le revérifie',
  'passage.retenir': 'Retiens ça',
  'passage.retenir.titre': 'Demander à l’agent de garder ce passage en mémoire',

  // ChatContextRule.tsx
  'contexte.libelle': 'contexte',

  // ChatFindBar.tsx
  'recherche.aucun': 'Aucun résultat',
  'recherche.champ': 'Chercher dans la conversation',
  'recherche.precedent': 'Résultat précédent',
  'recherche.precedent.titre': 'Résultat précédent (Maj+Entrée)',
  'recherche.suivant': 'Résultat suivant',
  'recherche.suivant.titre': 'Résultat suivant (Entrée)',
  'recherche.fermer': 'Fermer la recherche',
  'recherche.fermer.titre': 'Fermer (Échap)',

  // AscenseurDuFil.tsx
  'ascenseur.aria': 'Défilement du fil : un cran par message que tu as écrit',
  'ascenseur.cran': 'Aller à ton message {numero} : {texte}',

  // chat-attachments.ts
  'taille.octets': '{n} o',
  'taille.ko': '{n} Ko',
  'taille.mo': '{n} Mo',

  // chat-home-suggestions.ts
  'accueil.suggestion.revueArchi': 'Crée une conversation « Revue archi » en catégorie codex',
  'accueil.suggestion.jugeCodex': 'Mets le juge sur codex',
  'accueil.suggestion.grapheBrain': 'Ouvre le graphe du brain',
  'accueil.suggestion.etatWorkflows': 'Quel est l’état des workflows ?',
  'accueil.usage.draft': 'six versions de cet écran, à mixer',
  'accueil.usage.scout': 'ce qu’on peut améliorer dans ce projet',
  'accueil.usage.judge': 'le dernier livrable, sans complaisance',
  'accueil.usage.kaizen': 'ce qui a coincé dans cette session',
  'accueil.usage.heal': 'les défauts de cette page, et corrige-les',
  'accueil.usage.arena': 'le meilleur workflow pour cette tâche',
  'accueil.usage.steal': 'le meilleur de chaque concurrent',
  'accueil.usage.grill': 'mon projet, jusqu’à ce que tout soit clair',
  'accueil.usage.frame': 'ce besoin, avant d’écrire une ligne',
  'accueil.usage.remake': 'ce livrable, avec le recul',
  'accueil.usage.forge': 'l’outil qui me manque',
  'accueil.usage.look': 'ce qui est affiché à l’écran',
  'accueil.runsBloques': 'Runs bloqués',
  'accueil.debloque': 'Débloque @run:{sujet}',
  'accueil.decisionsAttendues': 'En attente de votre décision',
  'accueil.rappelleDecision': 'Rappelle-moi la décision de @run:{sujet}',
  'accueil.pourDemarrer': 'Pour démarrer',

  // conversation-groups.ts
  'groupe.divers': 'Divers',

  // vue-des-fils.ts, ChoixDeLaVue.tsx
  'vue.aria': 'Classer les fils',
  'vue.etat': 'État',
  'vue.projet': 'Projet',
  'vue.jour': 'Jour',
  'vue.sansEtat': 'Le partage de {nom} ne dit pas l’état de ses fils',
  'vue.aReprendre': 'À reprendre',
  'vue.aujourdhui': 'Aujourd’hui',
  'vue.hier': 'Hier',
  'vue.age.minutes': '{n} min',
  'vue.age.heures': '{n} h',
  'vue.age.jours': '{n} j',
  'vue.age.mois': '{n} mois',

  // chat-parts-helpers.ts
  'lien.deuxiemeTentative': '2ᵉ TENTATIVE',
  'lien.repriseApresEchec': 'REPRISE APRÈS ÉCHEC',
  'lien.verification': 'VÉRIFICATION',
  'lancement.ligne':
    'Travail lancé{quoi} — dans une copie de travail séparée, résultat vérifié avant de revenir ici.',

  // human-message.ts
  'humain.etatApp': '(état de l’app)',

  // prompt-composition.ts
  'composition.nonAttribue': 'non attribué',

  // SuppressionConversationsCarte.tsx
  'suppression.surtitreLot': 'SÉLECTION · {total} FILS · {messages} MSG',
  'suppression.titreLot': 'Supprimer {total} conversations ?',
  'suppression.titre': 'Supprimer la conversation ?',
  'suppression.liste': 'Conversations supprimées',
  'suppression.autres': 'autres',
  'suppression.autre': 'autre',
  'suppression.detailLot':
    'Leur historique local sera retiré de cet appareil. Les autres conversations ne sont pas touchées.',
  'suppression.detail': 'Son historique local sera retiré de cet appareil.',
  'suppression.supprimerLot': 'Supprimer les {total}',
  'suppression.supprimer': 'Supprimer définitivement',
  'suppression.garderLot': 'Garder',
  'suppression.garder': 'Garder la conversation',

  // ChatMosaic.tsx
  'mosaique.sansTitre': 'Sans titre',
  'mosaique.tourEnCours': 'Tour en cours',
  'mosaique.ouvrirPleinEcran': 'Ouvrir {titre} en plein ecran',
  'mosaique.laConversation': 'la conversation',
  'mosaique.ouvrirSeule': 'Ouvrir cette conversation seule',
  'mosaique.fermer': 'Fermer {titre}',
  'mosaique.aucunMessage': 'Aucun message.',
  'mosaique.dernierMessage': '↓ Dernier message',
  'mosaique.nouvelle': '+ Nouvelle conversation',
  'mosaique.vide':
    "Clique une conversation à gauche pour l'ouvrir ici. Chaque ouverture ajoute une fenêtre.",

  // chat-auto-mode.ts
  'autoArret.quotaHebdo':
    'Mode auto arrêté : le quota hebdomadaire Claude est à {quota} % (seuil réglé : {seuil} %). ∞ est éteint sur ce fil : rallume ∞ quand le quota sera repassé sous le seuil, ou relève ce seuil dans Settings › Behaviour puis rallume ∞.',
  'autoArret.toursAutoMax':
    "Mode auto arrêté : {tours} tours automatiques d'affilée sans message de ta part (seuil réglé : {seuil}). ∞ est éteint sur ce fil : écris un message (le compte repart de zéro) puis rallume ∞, ou relève ce seuil dans Settings › Behaviour puis rallume ∞.",
  'autoArret.finExplicite':
    "Mode auto terminé : l'agent a signalé explicitement que le travail est fini.",
  'autoArret.recommandationRien': 'Mode auto terminé : plus rien de recommandé.',
  'autoArret.faitRien': 'Mode auto terminé : le bloc « Fait » ne rapporte plus rien.',
  'autoArret.resteRien': 'Mode auto terminé : il ne reste plus rien à faire.',
  'autoArret.scoutSansCible':
    'Mode auto terminé : le scout n’a retenu aucune piste (aucune ligne `CIBLE:`). Choisis une ligne du tableau pour continuer.',
  'autoArret.cibleDestructrice':
    'Mode auto en pause : la piste retenue détruit quelque chose. Elle ne part pas toute seule — dis-moi si tu la lances.',
  'autoArret.ciblesNonNommees':
    'Mode auto en pause : la ligne `CIBLES:` ne donne que des numéros. Hors du tableau ils ne désignent rien — récris les pistes en toutes lettres.',
  'autoArret.suiteAttendUtilisateur':
    'Mode auto en pause : la suite proposée attend des informations que toi seul peux donner (identifiants, clés, choix). Écris-les dans ton message pour continuer.',
  'autoArret.suiteDifferee':
    'Mode auto en pause : la suite attend toujours son moment après plusieurs relances programmées. Relance-la toi-même le moment venu.',
  'autoArret.tacheDeFondCoupee':
    'Mode auto arrêté — ∞ était allumé sur ce fil et vient de s’éteindre : le dernier tour s’est fini pendant une tâche de fond, sans proposer de suite. Son résultat est perdu — relance-la toi-même, puis rallume ∞ si tu veux que la chaîne reprenne.',

  // ChatComposer.tsx — ce que la table principale ne porte pas encore
  'saisie.dictee.installationIndisponible':
    'Installation de la reconnaissance vocale indisponible.',
  'saisie.dictee.installationEchouee': 'Installation de la reconnaissance vocale échouée.',
  'saisie.dictee.installationEchoueeDetail': 'Installation échouée : {raison}',
  'saisie.dictee.rienReconnu': 'Rien n’a été reconnu.',
  'saisie.dictee.indisponible': 'Reconnaissance vocale indisponible.',
  'saisie.dictee.microIndisponible': 'Micro indisponible.',
  'saisie.ultrathink': 'réflexion poussée pour ce message',
  'saisie.ultrathink.titre':
    'Ce message seul part au niveau de réflexion xhigh si le modèle le propose, sinon à son niveau le plus haut en dessous. Le réglage du fil ne change pas.',

  // ChatMessageRow.tsx
  'message.copier.titre': 'Copier ce message dans le presse-papier',
  'message.copier': 'Copier ce message',
  'message.attente.commande':
    '⏸ Attend la fin du tour — lu comme la commande « {commande} », qui ne s’ajoute pas à un tour en cours',
  'message.attente.lot':
    '⏸ Lot suivant de la sélection — il partira tout seul à la fin du tour en cours',
  'message.attente.lotQuota':
    '⏸ Lot suivant de la sélection — retenu : le lot précédent a été coupé par la limite de quota. Reprends-le quand la limite est levée, celui-ci partira à la fin de la reprise',
  'message.attente.horsTour':
    '⏸ Attend la fin du tour — le tour se terminait, il partira juste après',
  'message.attente.defaut':
    '⏸ Attend la fin du tour — il ne pouvait pas s’ajouter au tour en cours, il partira juste après',
  'message.attente.annuler': '✕ Annuler',
  'message.attente.annuler.titre': 'Retirer ce message de la file : il ne partira pas',
  'message.recu.reponseEnvoi': 'Réponse…',
  'message.recu.orientationEnvoi': 'Orientation…',
  'message.recu.repondu': '✓ Répondu',
  'message.recu.recue': '✓ Reçue — l’agent finit ce qu’il fait, puis y répond',
  'message.recu.differee': '⏸ Reçue — l’agent la lira à la phase suivante du run',
  'message.recu.erreur': '⚠ Erreur d’envoi — il attend la fin du tour et partira juste après',
  'erreur.cause.envoi': 'Envoi impossible',
  'erreur.cause.tour': 'Le tour a échoué',
  'erreur.reconnexion.titre': 'Ouvrir la reconnexion Claude — la session a expiré',
  'erreur.reconnexion': '🔑 Se reconnecter',
  'erreur.renvoyer.titre': 'Renvoyer : {prompt}',
  'erreur.renvoyer': '↻ Renvoyer',
  'erreur.preciser.titre':
    'Pré-remplir le composer avec ce prompt et le motif d’échec, sans envoyer',
  'erreur.preciser': '✎ Reprendre en précisant…',
  'message.orientation.titre':
    'Envoyé pendant un tour en cours : ce texte a rejoint la réponse en cours au lieu d’ouvrir un nouveau tour',
  'message.orientation': 'orienté en cours de tour',
  'message.image.nom': 'image envoyée',
  'message.image.provenance': 'Image envoyée',
  'message.image.source': 'Envoyée · {nom}',
  'message.image.nonConservee': 'Image originale non conservée · stockage indisponible',
  'message.brancher': 'Créer une branche à partir de ce message',
  'message.modifier.titre':
    'Modifier et relancer : repart d’une copie du fil juste avant ce message, son texte dans la saisie',
  'message.modifier': 'Modifier et relancer ce message',
  'message.revenir.titre':
    'Revenir à ce tour : le code de son début dans une copie séparée, le fil juste avant ce message',
  'message.revenir': 'Revenir à ce tour, code et fil',
  'message.lectureRetenue': 'compréhension',
  'message.orchestrationIndisponible': 'orchestration indisponible',
  'reponse.echec': 'Réponse en échec',
  'reponse.annulee': 'Réponse annulée',
  'reponse.interrompue': 'Réponse interrompue avant la fin',
  'reponse.inspecter.titre': "Inspecter ce tour dans l'Observatory",
  'reponse.inspecter': 'Inspecter ce tour',
  'reponse.brancher': 'Créer une branche à partir de ce tour',

  // chat-view-model.ts
  'etat.enCours': 'En cours',
  'etat.enCours.detail': 'Réponse en cours de génération',
  'etat.sansReponse': 'Sans réponse',
  'etat.sansReponse.detail': 'Le dernier message utilisateur est sans réponse',
  'etat.erreur': 'Erreur',
  'etat.erreur.detail': 'Le dernier tour a échoué',
  'etat.interrompue': 'Interrompue',
  'etat.interrompue.detail': 'Le dernier tour a été interrompu',
  'etat.arretee': 'Arrêtée',
  'etat.arretee.detail': 'Le dernier tour a été arrêté',
  'etat.question': 'Ta réponse attendue',
  'etat.question.detail': 'Le dernier tour pose une question à choix restée ouverte',
  'etat.nonLu': 'Terminé, non lu',
  'etat.nonLu.detail': 'Le tour est terminé et la conversation n’a pas été ouverte depuis',
  'etat.aJour': 'À jour',
  'etat.aJour.detail': 'Le dernier tour est terminé',
  'etat.vide': 'Vide',
  'etat.vide.detail': 'Aucun message',
  'modele.erreurInconnue': 'Erreur inconnue',
  'modele.coutDuTour': 'coût du tour : {cout} $',
  'modele.alias': '{texte} (alias de /{skill})',
  'modele.selectionAuto': 'Sélection automatique',
  'modele.autres': 'Autres',
  'modele.tourLeger': 'Dernier tour léger (~{k}k)',
  'modele.tourMoyen': 'Dernier tour moyen (~{k}k)',
  'modele.tourLourd': 'Dernier tour lourd (~{k}k)',
  'modele.coutVariable': 'Coût variable (route auto)',
  'modele.cher': 'Modèle cher',
  'modele.pasCher': 'Modèle pas cher',
  'modele.coutMoyen': 'Coût moyen',
  'modele.coutInconnu': 'Coût inconnu',
  'modele.indisponible': '{provider} · {modele} (indisponible)',
  'etape.sousAgent': 'sous-agent',
  'etape.juge': 'juge',
  'phase.cadrage': 'cadrage',
  'phase.nettoyage': 'nettoyage',
  'phase.juge': 'juge',
  'phase.sousAgent': 'sous-agent · {phase}',
  'modele.parDefaut': '{provider} · modèle par défaut',
  'densite.compacte': 'compacte',
  'densite.normale': 'normale',
  'densite.detaillee': 'détaillée',

  // ChatView.parts.tsx
  'commande.conversationCreee': 'Conversation créée',
  'commande.conversationRenommee': 'Conversation renommée',
  'commande.conversationSupprimee': 'Conversation supprimée',
  'commande.roleRegle': 'Rôle réglé',
  'commande.decisionResolue': 'Décision résolue',
  'commande.grapheCharge': 'Graphe chargé',
  'commande.lectureEtat': 'Lecture d’état',
  'commande.skillChargee': 'Skill chargée',
  'pipeline.replier': 'Replier {nom}',
  'pipeline.deplierSansAccent': 'Deplier le detail de {nom}',
  'pipeline.deplier': 'Déplier le détail de {nom}',
  'pipeline.etapeSansAccent': 'etape',
  'pipeline.promptEnvoye': 'prompt envoyé',
  'pipeline.raisonnement': 'raisonnement',
  'pipeline.decisionEtMotif': 'décision et motif',
  'pipeline.rendu': 'ce que l’étape a rendu',
  'capsule.etape': 'étape',
  'capsule.promptEnvoyeA': 'prompt envoyé à {nom}',
  'capsule.raisonnementDirect': 'raisonnement · en direct',
  'capsule.rendu': 'rendu',
  'capsule.pasEncore': 'pas encore — s’affiche ici quand {nom} finit',
  'sortie.replier': 'Replier la sortie',
  'sortie.deplier': 'Déplier la sortie',
  'prompt.voir': 'Voir le prompt envoyé',
  'prompt.systeme': 'Système · instructions + skills/contexte injectés',
  'prompt.aucunSysteme': 'Aucun bloc système.',
  'prompt.messages': 'Messages transmis',
  'prompt.options': 'Options de transport',
  'sousAgent.echec': 'échec',
  'sousAgent.annule': 'annulé',
  'sousAgent.coutNonChiffre': 'Coût non chiffré par le provider',
  'sousAgent.raisonnement': 'Raisonnement',
  'cout.parModele': 'Coût par modèle',
  'cout.nonChiffre': '{volume} non chiffré',
  'cout.nonChiffres': '{volume} non chiffrés',
  'preuve.fichierModifie': 'fichier modifié',
  'preuve.codeDeSortie': 'code de sortie {code}',
  'activite.terminee': '{actions} terminée',
  'activite.terminees': '{actions} terminées',
  'activite.enCours': '{actions} en cours',
  'activite.sansEffet': '{actions} sans effet',
  'activite.avecErreur': '{actions} avec erreur',
  'activite.interrompue': '{actions} interrompue',
  'activite.interrompues': '{actions} interrompues',
  'activite.voirTrace': 'Voir la trace complète dans Workflows',
  'reprise.repriseEnCours': 'Reprise en cours : {tache}',
  'reprise.relanceEnCours': 'Relance en cours : {tache}',
  'reprise.repriseEchouee': 'Reprise échouée : {erreur} — cliquer pour réessayer',
  'reprise.relanceEchouee': 'Relance échouée : {erreur} — cliquer pour réessayer',
  'reprise.reprendre': 'Reprendre : {tache}',
  'reprise.relancer': 'Relancer : {tache}',
  'reprise.refusee': 'reprise refusée',
  'reprise.boutonReprise': '↻ Reprise…',
  'reprise.boutonRelance': '↻ Relance…',
  'reprise.boutonReessayer': '↻ Réessayer',
  'reprise.boutonReprendre': '↻ Reprendre',
  'reprise.boutonRelancer': '↻ Relancer',
  'capsule.enCours': 'en cours',
  'capsule.travailDemande': 'travail demandé',
  'capsule.demandeEtResultat': 'demande et résultat du run',
  'activite.actionLocale': 'Action locale : son détail est affiché ici même (aucun run à ouvrir)',
  'activite.ouvrirEnCours': 'Ouvrir cette action en cours dans Workflows',
  'activite.voirDetail': 'Voir le détail de cette action dans Workflows',

  // ChatView.tsx
  'liste.filtre.toutes': 'Toutes',
  'liste.filtre.actives': 'Actives',
  'liste.filtre.archivees': 'Archivées',
  'liste.etat': 'État de la conversation : {etat}',
  'liste.lot': 'lot {rang}/{total}',
  'liste.selectionner': 'Sélectionner « {titre} »',
  'liste.lot.titre': "Lot d'un plan, rangé sous son fil chef",
  // Fil privé du village commun (D6).
  'liste.prive': 'privé',
  'liste.prive.titre': 'Fil privé : les collègues voient son tanuki, pas son titre',
  'liste.modele.titre': 'Modèle : {modele}',
  'liste.modele.titreAvecSousAgents': 'Modèle : {modele} · Sous-agents : {sousAgents}',
  // Signe d'une super conv dans la liste.
  'liste.superConv.compte': '{finis} lots finis sur {total}',
  'liste.superConv.question': 'Le lot {rang} attend ta réponse — l’ouvrir',
  'liste.mosaiqueOuverte': '« {titre} » ouverte en mosaïque — cliquer pour fermer',
  'liste.mosaiqueFermee': '« {titre} » fermée — cliquer pour ouvrir',
  'liste.ouverte': 'Ouverte',
  'liste.fermee': 'Fermée',
  'liste.actions': 'Actions de la conversation',
  'modele.nonEnregistreNouveauFil': 'Modèle non enregistré sur le nouveau fil : {raison}',
  'modele.sousAgentsNonEnregistreNouveauFil':
    'Modèle sous-agents non enregistré sur le nouveau fil : {raison}',
  'modele.creationRefusee': 'Création de la conversation refusée : {raison}',
  'modele.redemarrer': 'redémarre Autowin pour activer le modèle par conversation',
  'modele.changementNonEnregistre': 'Changement non enregistré : {raison}',
  'modele.studioNonMisAJour':
    'Modèle retenu pour ce fil, mais le modèle par défaut des nouvelles conversations n’a pas changé : {raison}',
  'pj.maximum': 'Maximum {max} fichiers par message.',
  'pj.tropGros': '{nom} dépasse la limite de 10 Mo.',
  'pj.imageVide':
    '{nom} est arrivée vide (0 octet) : le presse-papiers n’a livré aucune image. Recopie-la, puis colle-la à nouveau.',
  'pj.totalTropGros': 'Le total des pièces jointes dépasse 20 Mo.',
  'pj.lectureImpossible': 'Lecture impossible : {raison}',
  'orientation.apresFin':
    '⚠️ « {titre} » : {n} orientation(s) arrivée(s) après la fin du tour : {suite}.',
  'orientation.remises': 'remise(s) dans la zone de saisie (Stop demandé)',
  'orientation.gardees': 'gardée(s) en file derrière les lots retenus par la limite de quota',
  'orientation.renvoyees': 'renvoyée(s) comme nouveau message',
  'fil.tache': 'tâche',
  'fil.introuvableStore': 'conversation introuvable dans le store',
  'run.conversationIntrouvable': 'Conversation introuvable pour ce RUN',
  'copie.creee':
    "Copie « {titre} » créée avec ton message à modifier. Le tour en cours continue ici — elle t'attend dans la liste.",
  'revenir.titre': 'Retour au premier tour',
  'revenir.brancheRefusee':
    "Code remis à son état du début de ce tour dans {chemin}, mais la branche du fil n'a pas pu être rattachée à cette copie ({raison}). Rien n'a été ouvert : elle aurait travaillé dans le dossier partagé.",
  'revenir.fait':
    "Code remis à son état du début de ce tour, dans une copie séparée : {chemin}. Ce fil y travaille ; le dossier partagé n'a pas bougé. Les dépendances (node_modules) n'y sont pas reliées : installe-les avant d'y lancer les tests.",
  'branche.refusee': 'branche refusée',
  'branche.dossierNonPose': 'dossier de travail non posé',
  'fils.origineIntrouvable': 'fil d’origine introuvable',
  'fils.aLaSuite':
    '{n} tâches à la suite dans ce fil : la première part, les autres attendent leur tour. Coût : {n} tours.',
  'fils.origineIllisible': 'fil d’origine illisible ({raison})',
  'fils.reponseIntrouvable': 'réponse de la carte introuvable dans le fil enregistré',
  'fils.messageIntrouvable': 'message d’origine introuvable dans le fil',
  'fils.brancheRefusee': 'fil {rang} « {titre} » (branche refusée)',
  'fils.refus': 'fil {rang} « {titre} » ({raison})',
  'fils.rienParti': 'Rien n’est parti : {raisons}.',
  'fils.aucuneBranche': 'aucune branche créée',
  'fils.lance': '{n} fil lancé en même temps : {fils}.',
  'fils.lances': '{n} fils lancés en même temps : {fils}.',
  'fils.memesFichiers':
    'Les tâches qui touchent les mêmes fichiers passent à la suite dans le même fil.',
  'fils.cout': 'Coût : {n} tour.',
  'fils.couts': 'Coût : {n} tours.',
  'fils.nonParti': 'Non parti : {refus}.',
  'auto.verifFilIndisponible':
    "Mode auto : je ne peux pas vérifier si le tour de {fil} est terminé (vérificateur indisponible — redémarre l'app). La suite attend.",
  'auto.filToujoursPasFini':
    "Mode auto : le tour de {fil} n'est toujours pas terminé après {heures} h. J'arrête d'attendre — relance la suite quand tu veux.",
  'auto.verifFichierIndisponible':
    "Mode auto : je ne peux pas vérifier si {fichier} existe (vérificateur indisponible — redémarre l'app). La suite attend.",
  'auto.fichierToujoursAbsent':
    "Mode auto : {fichier} n'existe toujours pas après {heures} h de vérification. J'arrête d'attendre — relance la suite quand tu veux.",
  'auto.attendFichier':
    "Mode auto : la suite proposée attend {fichier}. Je vérifie toutes les 5 min, sans frais, et je la relance seul dès qu'il existe (éteins ∞ ou écris un message pour annuler).",
  'auto.attendFil':
    "Mode auto : la suite proposée attend la fin du tour de {fil}. Je vérifie chaque minute, sans frais, et je la relance seul dès qu'il est terminé (éteins ∞ ou écris un message pour annuler).",
  'auto.attendMoment':
    'Mode auto : la suite proposée attend son moment. Je la relance seul {quand} (éteins ∞ ou écris un message pour annuler).',
  'envoi.impossible': 'Envoi impossible : {raison}',
  'fil.aucuneReponse': '_(aucune réponse)_',
  'quota.repriseFaite': '{n} conversation reprise.',
  'quota.reprisesFaites': '{n} conversations reprises.',
  'quota.etat.imminenteUne': '{n} conversation repart seule sous peu.',
  'quota.etat.imminentePlusieurs': '{n} conversations repartent seules, la première sous peu.',
  'quota.etat.attenteUne': '{n} conversation repart seule à {heure}.',
  'quota.etat.attentePlusieurs': '{n} conversations repartent seules, à partir de {heure}.',
  'quota.etat.attenteUneJour': '{n} conversation repart seule le {jour} à {heure}.',
  'quota.etat.attentePlusieursJour':
    '{n} conversations repartent seules, à partir du {jour} à {heure}.',
  'quota.etat.essaiRate': 'Reprise automatique ratée : {n} à relancer à la main.',
  'quota.etat.manuelle': 'À relancer à la main ({n}) : {raison}.',
  'quota.raison.aucuneHeure': 'aucune heure de retour annoncée',
  'quota.raison.coupureAncienne': 'coupure trop ancienne',
  'quota.raison.run': 'un run attend sa propre reprise',
  'quota.raison.planDeLots': 'plan de lots, jamais relancé seul',
  'quota.raison.inactive': 'conversation marquée inactive',
  'quota.raison.horsDuChat': 'tour lancé hors du chat, ou d’origine inconnue',
  // fix-ok: une exclusion sans texte laisse le fil rouge sans dire pourquoi il attend (un fil
  // « Assistant mails », puis une coupure recopiée par `fork`) : chaque raison a sa ligne, en français comme en anglais.
  'quota.raison.branche': 'branche d’une conversation coupée',
  'quota.raison.relaisPossible': 'un autre compte peut prendre la suite',
  'pj.agrandirNom': 'Agrandir {nom}',
  'pj.agrandir': 'Agrandir',
  'pj.retirerNom': 'Retirer {nom}',
  'pj.retirer': 'Retirer',
  'saisie.auto': 'Mode auto de cette conversation',
  'saisie.pageReact': 'Mode dynamique',
  'saisie.pageReact.titre':
    'Mode dynamique : ce fil répond par une page vivante (tableaux, graphiques, scènes 3D), affichée pendant qu’elle s’écrit. Un lien de la page fait écrire la suivante.',
  'saisie.pageReact.eteindre': 'Revenir aux réponses en texte',
  'pageReact.erreur': 'La page n’a pas pu s’afficher : {erreur}',
  'pageReact.clicSansGeste':
    'Un lien de la page a essayé d’envoyer un message sans clic : rien n’est parti.',
  'pageReact.saisieAbsente': 'Lien « {texte} » : aucune saisie à remplir ici.',
  'pageReact.barre': 'Actions de la page dynamique',
  'pageReact.navigation': 'Pages déjà écrites dans ce fil',
  'pageReact.precedente': '‹ Page précédente',
  'pageReact.suivante': 'Page suivante ›',
  'pageReact.position': 'Page {rang} / {total}',
  'pageReact.dejaEcrite': 'déjà écrite, réaffichée sans IA',
  'pageReact.revenir': 'Revenir à cette réponse',
  'pageReact.corrigerMessage': 'Corrige la page React affichée : {probleme}',
  'saisie.auto.mosaique': 'Mode auto de CETTE conversation : renvoie tout seul la suite proposée.',
  'saisie.arreterTour': 'Arrêter ce tour',
  'statut.indisponible': 'Statut indisponible : redémarre Autowin OS pour activer « Archiver ».',
  'statut.nonEnregistre': 'Le statut n’a pas pu être enregistré : {raison}',
  'prive.indisponible': 'Fil privé indisponible : redémarre Autowin OS pour l’activer.',
  'surlignage.indisponible':
    'Surlignage indisponible : cette version de l’application n’expose pas encore l’enregistrement du repère. Redémarre Autowin OS pour l’activer.',
  'surlignage.nonEnregistre': 'Le surlignage n’a pas pu être enregistré : {raison}',

  // ChatView.tsx
  'avis.fermer': 'Fermer l’avertissement',
  'mosaique.fermerTout.titre': 'Fermer toutes les fenêtres ouvertes',
  'mosaique.fermerTout': 'Tout fermer',
  'liste.recherche': 'Rechercher partout…',
  'liste.recherche.aria': 'Rechercher dans les conversations',
  'liste.recherche.effacer': 'Effacer la recherche',
  'liste.nouveau.titre': 'Démarrer une nouvelle conversation',
  'liste.nouveau': 'Nouveau fil',

  // chat-view-panneau-liste.tsx — le menu des collègues au-dessus de la recherche
  'collegues.aria': 'Voir les fils de',
  'collegues.moi': 'Moi',
  'collegues.fil': '{n} fil partagé',
  'collegues.fils': '{n} fils partagés',
  'collegues.activite': 'actif le {date}',
  'collegues.liste.aria': 'Fils de {nom}',
  'collegues.lots.question': 'Le lot {rang} attend une réponse chez {nom} — l’ouvrir',
  'collegues.menu.titre':
    'Le fil de {nom} : le renommer, le ranger, l’archiver ou le supprimer se fait sur son poste.',
  'collegues.menu.ouvrir': 'Ouvrir son fil',
  'collegues.menu.importer': 'Importer chez moi',
  'collegues.menu.importer.titre':
    'Copier ce fil de {nom} dans ta liste, pour le continuer avec ton agent : son fil à lui ne change pas.',
  'collegues.menu.copier': 'Copier l’identifiant',
  'collegues.nouveau': 'Nouveau fil chez {nom}',
  'collegues.nouveau.titre':
    'Écrire à {nom} dans un fil neuf : la demande part chez lui et attend son accord',
  'collegues.choix': 'Fils de {nom} — changer de personne',
  'collegues.quota': 'quota {fenetre} : {n} % restant',
  'collegues.quota.recharge': 'quota {fenetre} : {n} % restant, recharge à {heure}',

  'selection.annuler': 'Annuler la sélection',
  'liste.desarchiver': 'Désarchiver',
  'liste.archiver': 'Archiver',
  'liste.rangerCategorie': 'Ranger dans une catégorie…',
  'selection.supprimer': 'Supprimer ({n})',
  'quota.masquer': 'Masquer',
  'quota.masquer.titre': 'Masquer (réapparaît si une autre conversation est coupée)',
  'quota.reprendre.titre':
    'Relance les conversations dont le dernier tour a ete coupe par un quota epuise',
  'quota.reprendre': 'Reprendre les conversations coupées par le quota ({n})',
  'quota.limiteModele.une':
    '{n} conversation arrêtée par la limite de {modele} : aucun relais n’a pris la suite, choisis un autre modèle.',
  'quota.limiteModele.plusieurs':
    '{n} conversations arrêtées par la limite de {modele} : aucun relais n’a pris la suite, choisis un autre modèle.',
  'quota.limiteModele.choisir': 'Autre modèle…',
  'quota.limiteModele.choisir.libelle':
    'Modèle sur lequel reprendre les conversations bloquées par {modele}',
  'quota.limiteModele.reprendre': 'Reprendre sur ce modèle ({n})',
  'quota.limiteModele.refuse': '{modele} n’a pas été retenu : aucune conversation reprise.',
  'quota.limiteModele.reprendre.titre':
    'Passe ces conversations sur le modèle choisi, puis les reprend. Pendant un tour, la bascule est automatique : autre compte du même modèle, puis Claude, puis ChatGPT.',
  'liste.vide': 'Aucune conversation — écris un message pour en démarrer une.',
  'liste.aucunResultat': 'Aucun message ou titre trouvé.',
  'liste.filtre.titre': 'Statut affiché : {statut} — cliquer pour changer',
  'liste.filtre.aria': 'Filtrer par statut : {statut}',
  'liste.filtre.activesPied': '● Actives',
  'liste.filtre.archiveesPied': '○ Archivées',
  'densite.titre': 'Densité de la liste : {densite} — cliquer pour la rendre {suivante}',
  'densite.aria': 'Densité de la liste : {densite}',
  'vue.mosaique.aria': 'Vue mosaïque',
  'vue.revenirListe': 'Revenir à la liste',
  'vue.passerMosaique': 'Passer en mosaïque',
  'vue.mosaique': 'Mosaïque',
  'menu.renommer': 'Renommer',
  'menu.sortirDossier': 'Sortir du dossier',
  'menu.retirerSurlignage': 'Retirer le surlignage',
  'menu.surligner': 'Surligner',
  'menu.marquerPrive': 'Marquer privé au village',
  'menu.retirerPrive': 'Ne plus marquer privé',
  'menu.prive.titre': 'Les collègues voient toujours son tanuki, mais plus le titre de ce fil',
  'menu.signaler': 'Signaler un problème sur ce fil',
  'menu.signaler.titre':
    'Ouvre un fil neuf prérempli avec /kaizen et le numéro de ce fil : écris ce qui n’a pas marché, puis envoie',
  'selection.signaler': 'Signaler un problème ({n})',
  'selection.signaler.titre':
    'Ouvre un fil neuf prérempli avec /kaizen et les numéros des fils sélectionnés',
  'menu.selectionner': 'Sélectionner',
  'menu.supprimer': 'Supprimer',
  'branches.aria': 'Branches du depot',
  'branches.lecture.aria': 'Lecture des branches en cours',
  'branches.lecture': 'Lecture des branches…',
  'branches.aucune': 'Aucune branche lue',
  'branches.refusee': 'Bascule refusee.',
  'branches.courante': ' · courante',
  'dossiers.categories.aria': 'Catégories de conversations',
  'dossiers.repertoires.aria': 'Répertoires de travail',
  'dossiers.cetOrdinateur.titre': 'Travailler sur cet ordinateur, sans projet : {chemin}',
  'dossiers.parDefaut': '{nom} · par défaut',
  'dossiers.aucun': 'Aucun dossier de conversations',
  'dossiers.retirerNom': 'Retirer {chemin} de la liste',
  'dossiers.retirer': 'Retirer de la liste',
  'dossiers.parcourir': 'Parcourir…',
  'dossiers.categories': 'Catégories',
  'dossiers.nouvelleCategorie': 'Nouvelle catégorie…',
  'dossiers.nomNouvelleCategorie': 'Nom de la nouvelle catégorie',
  'dossiers.nomCategorie': 'Nom de la catégorie',
  'liste.redimensionner': 'Redimensionner la bibliothèque de conversations',
  'depot.titre': 'Dépose tes fichiers ici',
  'depot.detail': 'Ils seront joints au prochain message',
  'entete.nouvelle': 'Nouvelle conversation',
  'entete.connexion': 'connexion…',
  'entete.compte.titre': 'Les tokens de cette conversation partent du compte {compte}.',
  'entete.compte.remplace':
    'Les tokens de cette conversation partent du compte {compte}, à la place de {remplace}.',
  'entete.modeleApplication': 'modèle de l’application',
  'entete.sousAgents.rappel': 'sous-agents : {modele}',
  'entete.sousAgents.titre': 'Sous-agents de cette conversation : {modele}. Cliquer pour modifier.',
  'entete.vitesseIndisponible':
    'Standard · Fast indisponible ou non vérifié pour ce compte et ce modèle',
  'entete.identifiant':
    "Identifiant de cette conversation : {id}. C'est ce nom que l'agent emploie quand il parle d'une conversation. Clic : le copier.",
  'entete.identifiantCopie': '{id} copié dans le presse-papiers',
  'entete.aucuneOuverte': 'Aucune conversation ouverte',
  'entete.aucune': 'aucune conversation',
  'entete.dossierAssigne': 'Dossier de travail assigné à cette conversation : {chemin}',
  'entete.dossierProchainFil': 'Dossier de travail du prochain fil : {chemin}',
  'entete.dossierRacine': 'Dossier racine par défaut de l’agent : {chemin}',
  'entete.racineDepot': 'racine du dépôt',
  'entete.dossier.titre': '{titre}\nCliquer pour changer le dossier de travail.',
  'entete.branche.titre':
    'Branche git courante du depot : {branche}\nCliquer pour choisir une autre branche.',
  'entete.dossierCopie': 'Ce fil travaille sur {projet}, dans sa propre copie : {copie}',
  'entete.copieDuFil.titre':
    'Ce fil travaille dans sa propre copie de {projet}.\nSes changements entrent dans la branche {branche} de {projet} à la fin de chaque tour, et la copie reçoit ceux des autres fils au début du tour suivant.',
  'entete.details.titre': 'Détails de l’exécution',
  'entete.details': 'Détails',
  'contexte.jauge':
    'Contexte : {utilises} tokens sur {limite} ({pourcent} %), dont {cache} relus du cache.',
  'integration.controles':
    'Ton travail entre dans son projet : contrôles en cours{depuis}, souvent un quart d’heure. Inutile de redémarrer.',
  'integration.depuis': ' depuis {minutes} min',
  'integration.file.un':
    'Ton travail attend pour entrer dans son projet : 1 autre passe avant. Inutile de redémarrer.',
  'integration.file.plusieurs':
    'Ton travail attend pour entrer dans son projet : {n} autres passent avant. Inutile de redémarrer.',
  'nonPublie.traiter.titre': 'Ouvrir une conversation neuve avec un prompt pret a envoyer',
  'nonPublie.traiter': 'Traiter',
  'nonPublie.liste.titre': 'Lister ces travaux et lire leur diff',
  'nonPublie.liste': 'Voir la liste',
  'nonPublie.fermer': 'Fermer cet avertissement',
  'nonPublie.masquer': 'Masquer jusqu’au prochain changement',
  'auto.fermerArret': 'Fermer l’avertissement du mode auto',
  // Bouton du bandeau d'arrêt : le chemin écrit en toutes lettres avait vieilli sans bruit.
  'auto.ouvrirSeuils': 'Ouvrir Settings › Behaviour',
  'auto.ouvrirSeuils.titre': 'Les seuils qui arrêtent le mode auto se règlent dans Behaviour',
  'auto.quotaInconnu':
    "Mode auto : le quota hebdomadaire Claude n'a pas pu être lu. Seul le seuil de {tours} tours automatiques d'affilée peut arrêter la chaîne.",
  'renommer.surtitre': 'RENOMMER',
  'renommer.titre': 'Nouveau titre',
  'renommer.champ': 'Nouveau titre de la conversation',
  'dialogue.annuler': 'Annuler',
  'run.pieceJointe': 'PIÈCE JOINTE EXTERNE',
  'run.irreversible': 'ACTION IRRÉVERSIBLE',
  'run.detacherTitre': 'Détacher ce RUN ?',
  'run.supprimerTitre': 'Supprimer ce RUN ?',
  'run.detacherDetail': 'sera retiré de cette conversation. Son fichier externe restera intact.',
  'run.supprimerDetail': 'et sa trace locale seront supprimés de cet appareil.',
  'run.traitement': 'Traitement…',
  'run.detacher': 'Détacher',
  'run.supprimer': 'Supprimer définitivement',
  'fil.chargement': 'Chargement du fil…',
  'fil.illisible': '⚠️ Conversation illisible : {erreur}',
  'fil.reessayer': '↻ Réessayer',
  'accueil.titre': 'Parle à l’agent',
  'accueil.detail':
    'Il répond ET peut agir sur l’app (naviguer, créer une conversation, régler un rôle, ouvrir un graphe…). Ses actions apparaissent en direct.',
  'fil.derniereReponse': '↓ Dernière réponse',
  'fil.dernierMessage': '↓ Dernier message',
  'saisie.auto.arreter': 'Arrêter le mode auto de cette conversation',
  'saisie.auto.tous':
    'Le mode auto est déjà actif sur TOUS les fils (bouton de la liste des conversations)',
  'saisie.auto.titre':
    "Mode auto de CETTE conversation : renvoie tout seul la suite proposée, jusqu'à « Recommandé : rien »",
  'saisie.joindre': 'Joindre des fichiers',
  // QuestionACote.tsx — question à côté du fil
  'question.titre': 'Question à côté',
  'question.note': 'Rien n’est gardé dans le fil',
  'question.ouvrir': 'Question à côté (Ctrl+;)',
  'question.champ': 'Une question sur ce fil…',
  'question.envoyer': 'Demander',
  'question.fermer': 'Fermer (Échap)',
  'question.enCours': 'Réponse en cours…',
  'question.precedentes': 'Questions précédentes',
  'question.revoir': 'Revoir cette réponse',
  'question.outilRefuse': 'Un outil a été demandé puis refusé : rien n’a été lancé.',
  'question.motif.sans-session':
    'Ce fil n’a pas encore de session : envoie d’abord un message, puis repose ta question.',
  'question.motif.autre-modele':
    'Ce fil tourne sur un autre modèle IA : la question à côté n’existe qu’avec Claude ou Gemini.',
  'question.motif.compte-absent':
    'Le compte qui a ouvert ce fil a été retiré : sa session n’est plus accessible.',
  'question.motif.session-introuvable':
    'La session de ce fil est introuvable : le prochain message en ouvrira une nouvelle.',
  'question.motif.outil-requis':
    'Cette question demande un outil : rien n’a été lancé. Pose-la dans le fil.',
  'question.motif.delai': 'Pas de réponse après deux minutes : la question a été arrêtée.',
  'question.motif.echec': 'La question a échoué : {detail}',
  'saisie.arreterReponse': 'Arrêter la réponse',
  'saisie.arreterReponse.titre': 'Arrêter la réponse en cours (indépendant de ce qui est tapé)',
  'saisie.arret': 'Arrêt…',
  'saisie.aide': 'Entrée pour envoyer · Maj + Entrée pour une nouvelle ligne · 8 fichiers max',
  'apercu.aria': 'Aperçu de {nom}',
  'apercu.fermer': 'Fermer l’aperçu'
} as const

export const TEXTES_EN: Record<keyof typeof TEXTES_FR, string> = {
  // BarrePassage.tsx
  'passage.barre': 'Reply to this passage',

  // passage-selectionne.ts
  'passage.citer': 'Quote',
  'passage.citer.titre': 'Quote this passage in your answer',
  'passage.detaille': 'Elaborate',
  'passage.detaille.titre': 'Ask to go deeper into this passage',
  'passage.faux': 'That’s wrong',
  'passage.faux.titre': 'Challenge this passage: the agent checks it again',
  'passage.retenir': 'Remember this',
  'passage.retenir.titre': 'Ask the agent to keep this passage in memory',

  // ChatContextRule.tsx
  'contexte.libelle': 'context',

  // ChatFindBar.tsx
  'recherche.aucun': 'No result',
  'recherche.champ': 'Search the conversation',
  'recherche.precedent': 'Previous result',
  'recherche.precedent.titre': 'Previous result (Shift+Enter)',
  'recherche.suivant': 'Next result',
  'recherche.suivant.titre': 'Next result (Enter)',
  'recherche.fermer': 'Close the search',
  'recherche.fermer.titre': 'Close (Esc)',

  // AscenseurDuFil.tsx
  'ascenseur.aria': 'Thread scrolling: one notch per message you wrote',
  'ascenseur.cran': 'Go to your message {numero}: {texte}',

  // chat-attachments.ts
  'taille.octets': '{n} B',
  'taille.ko': '{n} KB',
  'taille.mo': '{n} MB',

  // chat-home-suggestions.ts
  'accueil.suggestion.revueArchi':
    'Create a conversation “Architecture review” in the codex category',
  'accueil.suggestion.jugeCodex': 'Put the judge on codex',
  'accueil.suggestion.grapheBrain': 'Open the brain graph',
  'accueil.suggestion.etatWorkflows': 'What is the state of the workflows?',
  'accueil.usage.draft': 'six versions of this screen, to mix',
  'accueil.usage.scout': 'what we can improve in this project',
  'accueil.usage.judge': 'the latest deliverable, no indulgence',
  'accueil.usage.kaizen': 'what got stuck in this session',
  'accueil.usage.heal': 'the flaws of this page, and fix them',
  'accueil.usage.arena': 'the best workflow for this task',
  'accueil.usage.steal': 'the best of every competitor',
  'accueil.usage.grill': 'my project, until everything is clear',
  'accueil.usage.frame': 'this need, before writing a line',
  'accueil.usage.remake': 'this deliverable, with hindsight',
  'accueil.usage.forge': 'the tool I am missing',
  'accueil.usage.look': 'what is on the screen right now',
  'accueil.runsBloques': 'Blocked runs',
  'accueil.debloque': 'Unblock @run:{sujet}',
  'accueil.decisionsAttendues': 'Awaiting your decision',
  'accueil.rappelleDecision': 'Remind me of the decision on @run:{sujet}',
  'accueil.pourDemarrer': 'To get started',

  // conversation-groups.ts
  'groupe.divers': 'Other',

  // vue-des-fils.ts, ChoixDeLaVue.tsx
  'vue.aria': 'Sort the threads',
  'vue.etat': 'Status',
  'vue.projet': 'Project',
  'vue.jour': 'Day',
  'vue.sansEtat': 'What {nom} shares does not say the status of their threads',
  'vue.aReprendre': 'To resume',
  'vue.aujourdhui': 'Today',
  'vue.hier': 'Yesterday',
  'vue.age.minutes': '{n} min',
  'vue.age.heures': '{n} h',
  'vue.age.jours': '{n} d',
  'vue.age.mois': '{n} mo',

  // chat-parts-helpers.ts
  'lien.deuxiemeTentative': '2ND ATTEMPT',
  'lien.repriseApresEchec': 'RESUME AFTER FAILURE',
  'lien.verification': 'VERIFICATION',
  'lancement.ligne':
    'Work launched{quoi} — in a separate working copy, result checked before coming back here.',

  // human-message.ts
  'humain.etatApp': '(app state)',

  // prompt-composition.ts
  'composition.nonAttribue': 'unattributed',

  // SuppressionConversationsCarte.tsx
  'suppression.surtitreLot': 'SELECTION · {total} THREADS · {messages} MSG',
  'suppression.titreLot': 'Delete {total} conversations?',
  'suppression.titre': 'Delete the conversation?',
  'suppression.liste': 'Deleted conversations',
  'suppression.autres': 'others',
  'suppression.autre': 'other',
  'suppression.detailLot':
    'Their local history will be removed from this device. The other conversations are not affected.',
  'suppression.detail': 'Its local history will be removed from this device.',
  'suppression.supprimerLot': 'Delete all {total}',
  'suppression.supprimer': 'Delete permanently',
  'suppression.garderLot': 'Keep',
  'suppression.garder': 'Keep the conversation',

  // ChatMosaic.tsx
  'mosaique.sansTitre': 'Untitled',
  'mosaique.tourEnCours': 'Turn in progress',
  'mosaique.ouvrirPleinEcran': 'Open {titre} full screen',
  'mosaique.laConversation': 'the conversation',
  'mosaique.ouvrirSeule': 'Open this conversation on its own',
  'mosaique.fermer': 'Close {titre}',
  'mosaique.aucunMessage': 'No message.',
  'mosaique.dernierMessage': '↓ Latest message',
  'mosaique.nouvelle': '+ New conversation',
  'mosaique.vide': 'Click a conversation on the left to open it here. Each opening adds a window.',

  // chat-auto-mode.ts
  'autoArret.quotaHebdo':
    'Auto mode stopped: the weekly Claude quota is at {quota}% (threshold set: {seuil}%). ∞ is off for this thread: turn ∞ back on once the quota is below the threshold again, or raise this threshold in Settings › Behaviour and turn ∞ back on.',
  'autoArret.toursAutoMax':
    'Auto mode stopped: {tours} automatic turns in a row without a message from you (threshold set: {seuil}). ∞ is off for this thread: write a message (the count starts again from zero) and turn ∞ back on, or raise this threshold in Settings › Behaviour and turn ∞ back on.',
  'autoArret.finExplicite':
    'Auto mode finished: the agent explicitly reported that the work is done.',
  'autoArret.recommandationRien': 'Auto mode finished: nothing more is recommended.',
  'autoArret.faitRien': 'Auto mode finished: the “Done” block no longer reports anything.',
  'autoArret.resteRien': 'Auto mode finished: there is nothing left to do.',
  'autoArret.scoutSansCible':
    'Auto mode finished: the scout kept no lead (no `CIBLE:` line). Pick a row of the table to continue.',
  'autoArret.cibleDestructrice':
    'Auto mode paused: the chosen lead destroys something. It does not start on its own — tell me if you launch it.',
  'autoArret.ciblesNonNommees':
    'Auto mode paused: the `CIBLES:` line only gives numbers. Outside the table they point to nothing — rewrite the leads in full.',
  'autoArret.suiteAttendUtilisateur':
    'Auto mode paused: the proposed next step waits for information only you can give (credentials, keys, choices). Write them in your message to continue.',
  'autoArret.suiteDifferee':
    'Auto mode paused: the next step is still waiting for its moment after several scheduled relaunches. Relaunch it yourself when the time comes.',
  'autoArret.tacheDeFondCoupee':
    'Auto mode stopped — ∞ was on for this thread and has just turned off: the last turn ended during a background task, without proposing a next step. Its result is lost — relaunch it yourself, then turn ∞ back on if you want the chain to resume.',

  // ChatComposer.tsx
  'saisie.dictee.installationIndisponible': 'Speech recognition installation unavailable.',
  'saisie.dictee.installationEchouee': 'Speech recognition installation failed.',
  'saisie.dictee.installationEchoueeDetail': 'Installation failed: {raison}',
  'saisie.dictee.rienReconnu': 'Nothing was recognised.',
  'saisie.dictee.indisponible': 'Speech recognition unavailable.',
  'saisie.dictee.microIndisponible': 'Microphone unavailable.',
  'saisie.ultrathink': 'deeper thinking for this message',
  'saisie.ultrathink.titre':
    'Only this message runs at the xhigh thinking level if the model offers it, otherwise at its highest level below. The thread setting does not change.',

  // ChatMessageRow.tsx
  'message.copier.titre': 'Copy this message to the clipboard',
  'message.copier': 'Copy this message',
  'message.attente.commande':
    '⏸ Waiting for the end of the turn — read as the “{commande}” command, which does not join a running turn',
  'message.attente.lot':
    '⏸ Next batch of the selection — it will go by itself at the end of the running turn',
  'message.attente.lotQuota':
    '⏸ Next batch of the selection — held: the previous batch was cut off by the quota limit. Resume it when the limit is lifted, this one will go at the end of the resume',
  'message.attente.horsTour':
    '⏸ Waiting for the end of the turn — the turn was ending, it will go right after',
  'message.attente.defaut':
    '⏸ Waiting for the end of the turn — it could not join the running turn, it will go right after',
  'message.attente.annuler': '✕ Cancel',
  'message.attente.annuler.titre': 'Remove this message from the queue: it will not be sent',
  'message.recu.reponseEnvoi': 'Answer…',
  'message.recu.orientationEnvoi': 'Steering…',
  'message.recu.repondu': '✓ Answered',
  'message.recu.recue': '✓ Received — the agent finishes what it is doing, then answers it',
  'message.recu.differee': '⏸ Received — the agent will read it at the next step of the run',
  'message.recu.erreur': '⚠ Send error — it waits for the end of the turn and will go right after',
  'erreur.cause.envoi': 'Could not send',
  'erreur.cause.tour': 'The turn failed',
  'erreur.reconnexion.titre': 'Open the Claude sign-in — the session expired',
  'erreur.reconnexion': '🔑 Sign in again',
  'erreur.renvoyer.titre': 'Resend: {prompt}',
  'erreur.renvoyer': '↻ Resend',
  'erreur.preciser.titre':
    'Prefill the input with this prompt and the failure reason, without sending',
  'erreur.preciser': '✎ Resume with more detail…',
  'message.orientation.titre':
    'Sent during a running turn: this text joined the current answer instead of opening a new turn',
  'message.orientation': 'steered during the turn',
  'message.image.nom': 'image sent',
  'message.image.provenance': 'Image sent',
  'message.image.source': 'Sent · {nom}',
  'message.image.nonConservee': 'Original image not kept · storage unavailable',
  'message.brancher': 'Create a branch from this message',
  'message.modifier.titre':
    'Edit and rerun: starts again from a copy of the thread just before this message, with its text in the input',
  'message.modifier': 'Edit and rerun this message',
  'message.revenir.titre':
    'Go back to this turn: the code as it was at its start in a separate copy, the thread just before this message',
  'message.revenir': 'Go back to this turn, code and thread',
  'message.lectureRetenue': 'understood',
  'message.orchestrationIndisponible': 'orchestration unavailable',
  'reponse.echec': 'Answer failed',
  'reponse.annulee': 'Answer cancelled',
  'reponse.interrompue': 'Answer interrupted before the end',
  'reponse.inspecter.titre': 'Inspect this turn in the Observatory',
  'reponse.inspecter': 'Inspect this turn',
  'reponse.brancher': 'Create a branch from this turn',

  // chat-view-model.ts
  'etat.enCours': 'Running',
  'etat.enCours.detail': 'Answer being generated',
  'etat.sansReponse': 'No answer',
  'etat.sansReponse.detail': 'The last user message has no answer',
  'etat.erreur': 'Error',
  'etat.erreur.detail': 'The last turn failed',
  'etat.interrompue': 'Interrupted',
  'etat.interrompue.detail': 'The last turn was interrupted',
  'etat.arretee': 'Stopped',
  'etat.arretee.detail': 'The last turn was stopped',
  'etat.question': 'Your answer expected',
  'etat.question.detail': 'The last turn asks a multiple-choice question that is still open',
  'etat.nonLu': 'Done, unread',
  'etat.nonLu.detail': 'The turn is done and the conversation has not been opened since',
  'etat.aJour': 'Up to date',
  'etat.aJour.detail': 'The last turn is done',
  'etat.vide': 'Empty',
  'etat.vide.detail': 'No message',
  'modele.erreurInconnue': 'Unknown error',
  'modele.coutDuTour': 'turn cost: {cout} $',
  'modele.alias': '{texte} (alias of /{skill})',
  'modele.selectionAuto': 'Automatic selection',
  'modele.autres': 'Others',
  'modele.tourLeger': 'Light last turn (~{k}k)',
  'modele.tourMoyen': 'Medium last turn (~{k}k)',
  'modele.tourLourd': 'Heavy last turn (~{k}k)',
  'modele.coutVariable': 'Variable cost (auto route)',
  'modele.cher': 'Expensive model',
  'modele.pasCher': 'Cheap model',
  'modele.coutMoyen': 'Medium cost',
  'modele.coutInconnu': 'Unknown cost',
  'modele.indisponible': '{provider} · {modele} (unavailable)',
  'etape.sousAgent': 'sub-agent',
  'etape.juge': 'judge',
  'phase.cadrage': 'framing',
  'phase.nettoyage': 'cleanup',
  'phase.juge': 'judge',
  'phase.sousAgent': 'sub-agent · {phase}',
  'modele.parDefaut': '{provider} · default model',
  'densite.compacte': 'compact',
  'densite.normale': 'normal',
  'densite.detaillee': 'detailed',

  // ChatView.parts.tsx
  'commande.conversationCreee': 'Conversation created',
  'commande.conversationRenommee': 'Conversation renamed',
  'commande.conversationSupprimee': 'Conversation deleted',
  'commande.roleRegle': 'Role set',
  'commande.decisionResolue': 'Decision resolved',
  'commande.grapheCharge': 'Graph loaded',
  'commande.lectureEtat': 'State read',
  'commande.skillChargee': 'Skill loaded',
  'pipeline.replier': 'Collapse {nom}',
  'pipeline.deplierSansAccent': 'Expand the details of {nom}',
  'pipeline.deplier': 'Expand the details of {nom}',
  'pipeline.etapeSansAccent': 'step',
  'pipeline.promptEnvoye': 'prompt sent',
  'pipeline.raisonnement': 'reasoning',
  'pipeline.decisionEtMotif': 'decision and reason',
  'pipeline.rendu': 'what the step returned',
  'capsule.etape': 'step',
  'capsule.promptEnvoyeA': 'prompt sent to {nom}',
  'capsule.raisonnementDirect': 'reasoning · live',
  'capsule.rendu': 'returned',
  'capsule.pasEncore': 'not yet — shows up here when {nom} finishes',
  'sortie.replier': 'Collapse the output',
  'sortie.deplier': 'Expand the output',
  'prompt.voir': 'See the prompt sent',
  'prompt.systeme': 'System · instructions + injected skills/context',
  'prompt.aucunSysteme': 'No system block.',
  'prompt.messages': 'Messages sent',
  'prompt.options': 'Transport options',
  'sousAgent.echec': 'failed',
  'sousAgent.annule': 'cancelled',
  'sousAgent.coutNonChiffre': 'Cost not reported by the provider',
  'sousAgent.raisonnement': 'Reasoning',
  'cout.parModele': 'Cost per model',
  'cout.nonChiffre': '{volume} not reported',
  'cout.nonChiffres': '{volume} not reported',
  'preuve.fichierModifie': 'file changed',
  'preuve.codeDeSortie': 'exit code {code}',
  'activite.terminee': '{actions} done',
  'activite.terminees': '{actions} done',
  'activite.enCours': '{actions} running',
  'activite.sansEffet': '{actions} with no effect',
  'activite.avecErreur': '{actions} with an error',
  'activite.interrompue': '{actions} interrupted',
  'activite.interrompues': '{actions} interrupted',
  'activite.voirTrace': 'See the full trace in Workflows',
  'reprise.repriseEnCours': 'Resuming: {tache}',
  'reprise.relanceEnCours': 'Rerunning: {tache}',
  'reprise.repriseEchouee': 'Resume failed: {erreur} — click to retry',
  'reprise.relanceEchouee': 'Rerun failed: {erreur} — click to retry',
  'reprise.reprendre': 'Resume: {tache}',
  'reprise.relancer': 'Rerun: {tache}',
  'reprise.refusee': 'resume refused',
  'reprise.boutonReprise': '↻ Resuming…',
  'reprise.boutonRelance': '↻ Rerunning…',
  'reprise.boutonReessayer': '↻ Retry',
  'reprise.boutonReprendre': '↻ Resume',
  'reprise.boutonRelancer': '↻ Rerun',
  'capsule.enCours': 'in progress',
  'capsule.travailDemande': 'requested work',
  'capsule.demandeEtResultat': 'request and result of the run',
  'activite.actionLocale': 'Local action: its detail is shown right here (no run to open)',
  'activite.ouvrirEnCours': 'Open this running action in Workflows',
  'activite.voirDetail': 'See the detail of this action in Workflows',

  // ChatView.tsx
  'liste.filtre.toutes': 'All',
  'liste.filtre.actives': 'Active',
  'liste.filtre.archivees': 'Archived',
  'liste.etat': 'Conversation state: {etat}',
  'liste.lot': 'batch {rang}/{total}',
  'liste.selectionner': 'Select “{titre}”',
  'liste.lot.titre': 'Batch of a plan, filed under its lead thread',
  'liste.prive': 'private',
  'liste.prive.titre': 'Private thread: teammates see its tanuki, not its title',
  'liste.modele.titre': 'Model: {modele}',
  'liste.modele.titreAvecSousAgents': 'Model: {modele} · Subagents: {sousAgents}',
  'liste.superConv.compte': '{finis} of {total} batches done',
  'liste.superConv.question': 'Batch {rang} is waiting for your answer — open it',
  'liste.mosaiqueOuverte': '“{titre}” open in the mosaic — click to close',
  'liste.mosaiqueFermee': '“{titre}” closed — click to open',
  'liste.ouverte': 'Open',
  'liste.fermee': 'Closed',
  'liste.actions': 'Conversation actions',
  'modele.nonEnregistreNouveauFil': 'Model not saved on the new thread: {raison}',
  'modele.sousAgentsNonEnregistreNouveauFil':
    'Subagent model not saved on the new thread: {raison}',
  'modele.creationRefusee': 'Conversation creation refused: {raison}',
  'modele.redemarrer': 'restart Autowin to enable the per-conversation model',
  'modele.changementNonEnregistre': 'Change not saved: {raison}',
  'modele.studioNonMisAJour':
    'Model kept for this thread, but the default model for new conversations did not change: {raison}',
  'pj.maximum': 'Maximum {max} files per message.',
  'pj.tropGros': '{nom} exceeds the 10 MB limit.',
  'pj.imageVide':
    '{nom} arrived empty (0 bytes): the clipboard delivered no image. Copy it again, then paste it again.',
  'pj.totalTropGros': 'The attachments add up to more than 20 MB.',
  'pj.lectureImpossible': 'Could not read: {raison}',
  'orientation.apresFin':
    '⚠️ “{titre}”: {n} steering message(s) arrived after the end of the turn: {suite}.',
  'orientation.remises': 'put back in the input (Stop requested)',
  'orientation.gardees': 'kept in the queue behind the batches held by the quota limit',
  'orientation.renvoyees': 'resent as a new message',
  'fil.tache': 'task',
  'fil.introuvableStore': 'conversation not found in the store',
  'run.conversationIntrouvable': 'Conversation not found for this RUN',
  'copie.creee':
    'Copy “{titre}” created with your message to edit. The running turn continues here — it is waiting for you in the list.',
  'revenir.titre': 'Back to the first turn',
  'revenir.brancheRefusee':
    'Code restored to its state at the start of this turn in {chemin}, but the thread’s branch could not be attached to this copy ({raison}). Nothing was opened: it would have worked in the shared folder.',
  'revenir.fait':
    'Code restored to its state at the start of this turn, in a separate copy: {chemin}. This thread works there; the shared folder has not moved. Dependencies (node_modules) are not linked there: install them before running the tests there.',
  'branche.refusee': 'branch refused',
  'branche.dossierNonPose': 'working folder not set',
  'fils.origineIntrouvable': 'original thread not found',
  'fils.aLaSuite':
    '{n} tasks in a row in this thread: the first one goes, the others wait their turn. Cost: {n} turns.',
  'fils.origineIllisible': 'original thread unreadable ({raison})',
  'fils.reponseIntrouvable': 'the card’s answer was not found in the saved thread',
  'fils.messageIntrouvable': 'original message not found in the thread',
  'fils.brancheRefusee': 'thread {rang} “{titre}” (branch refused)',
  'fils.refus': 'thread {rang} “{titre}” ({raison})',
  'fils.rienParti': 'Nothing went: {raisons}.',
  'fils.aucuneBranche': 'no branch created',
  'fils.lance': '{n} thread launched at the same time: {fils}.',
  'fils.lances': '{n} threads launched at the same time: {fils}.',
  'fils.memesFichiers': 'Tasks that touch the same files go one after another in the same thread.',
  'fils.cout': 'Cost: {n} turn.',
  'fils.couts': 'Cost: {n} turns.',
  'fils.nonParti': 'Not launched: {refus}.',
  'auto.verifFilIndisponible':
    'Auto mode: I cannot check whether the turn of {fil} is finished (checker unavailable — restart the app). The next step is waiting.',
  'auto.filToujoursPasFini':
    'Auto mode: the turn of {fil} is still not finished after {heures} h. I stop waiting — relaunch the next step whenever you want.',
  'auto.verifFichierIndisponible':
    'Auto mode: I cannot check whether {fichier} exists (checker unavailable — restart the app). The next step is waiting.',
  'auto.fichierToujoursAbsent':
    'Auto mode: {fichier} still does not exist after {heures} h of checking. I stop waiting — relaunch the next step whenever you want.',
  'auto.attendFichier':
    'Auto mode: the proposed next step waits for {fichier}. I check every 5 min, at no cost, and relaunch it myself as soon as it exists (turn ∞ off or write a message to cancel).',
  'auto.attendFil':
    'Auto mode: the proposed next step waits for the end of the turn of {fil}. I check every minute, at no cost, and relaunch it myself as soon as it is finished (turn ∞ off or write a message to cancel).',
  'auto.attendMoment':
    'Auto mode: the proposed next step is waiting for its moment. I will relaunch it myself {quand} (turn ∞ off or write a message to cancel).',
  'envoi.impossible': 'Could not send: {raison}',
  'fil.aucuneReponse': '_(no answer)_',
  'quota.repriseFaite': '{n} conversation resumed.',
  'quota.reprisesFaites': '{n} conversations resumed.',
  'quota.etat.imminenteUne': '{n} conversation resumes on its own shortly.',
  'quota.etat.imminentePlusieurs': '{n} conversations resume on their own, the first one shortly.',
  'quota.etat.attenteUne': '{n} conversation resumes on its own at {heure}.',
  'quota.etat.attentePlusieurs': '{n} conversations resume on their own, from {heure}.',
  'quota.etat.attenteUneJour': '{n} conversation resumes on its own on {jour} at {heure}.',
  'quota.etat.attentePlusieursJour':
    '{n} conversations resume on their own, from {jour} at {heure}.',
  'quota.etat.essaiRate': 'Automatic resume failed: {n} to restart by hand.',
  'quota.etat.manuelle': 'To restart by hand ({n}): {raison}.',
  'quota.raison.aucuneHeure': 'no return time announced',
  'quota.raison.coupureAncienne': 'cut off too long ago',
  'quota.raison.run': 'a run is waiting for its own resume',
  'quota.raison.planDeLots': 'batch plan, never restarted on its own',
  'quota.raison.inactive': 'conversation marked inactive',
  'quota.raison.horsDuChat': 'turn started outside the chat, or of unknown origin',
  'quota.raison.branche': 'branch of a cut-off conversation',
  'quota.raison.relaisPossible': 'another account can take over',
  'pj.agrandirNom': 'Enlarge {nom}',
  'pj.agrandir': 'Enlarge',
  'pj.retirerNom': 'Remove {nom}',
  'pj.retirer': 'Remove',
  'saisie.auto': 'Auto mode for this conversation',
  'saisie.pageReact': 'Dynamic mode',
  'saisie.pageReact.titre':
    'Dynamic mode: this thread answers with a live page (tables, charts, 3D scenes), shown while it is being written. A link in the page makes the next one get written.',
  'saisie.pageReact.eteindre': 'Back to text replies',
  'pageReact.erreur': 'The page could not be displayed: {erreur}',
  'pageReact.clicSansGeste':
    'A link in the page tried to send a message without a click: nothing was sent.',
  'pageReact.saisieAbsente': 'Link “{texte}”: no input to fill here.',
  'pageReact.barre': 'Dynamic page actions',
  'pageReact.navigation': 'Pages already written in this thread',
  'pageReact.precedente': '‹ Previous page',
  'pageReact.suivante': 'Next page ›',
  'pageReact.position': 'Page {rang} / {total}',
  'pageReact.dejaEcrite': 'already written, shown again without AI',
  'pageReact.revenir': 'Back to this reply',
  'pageReact.corrigerMessage': 'Fix the displayed React page: {probleme}',
  'saisie.auto.mosaique':
    'Auto mode for THIS conversation: sends the proposed next step by itself.',
  'saisie.arreterTour': 'Stop this turn',
  'statut.indisponible': 'Status unavailable: restart Autowin OS to enable “Archive”.',
  'statut.nonEnregistre': 'The status could not be saved: {raison}',
  'prive.indisponible': 'Private thread unavailable: restart Autowin OS to enable it.',
  'surlignage.indisponible':
    'Highlighting unavailable: this version of the app does not expose saving the marker yet. Restart Autowin OS to enable it.',
  'surlignage.nonEnregistre': 'The highlight could not be saved: {raison}',

  // ChatView.tsx
  'avis.fermer': 'Close the warning',
  'mosaique.fermerTout.titre': 'Close all open windows',
  'mosaique.fermerTout': 'Close all',
  'liste.recherche': 'Search everywhere…',
  'liste.recherche.aria': 'Search the conversations',
  'liste.recherche.effacer': 'Clear the search',
  'liste.nouveau.titre': 'Start a new conversation',
  'liste.nouveau': 'New thread',

  // chat-view-panneau-liste.tsx — the colleagues row above the search
  'collegues.aria': 'See the threads of',
  'collegues.moi': 'Me',
  'collegues.fil': '{n} shared thread',
  'collegues.fils': '{n} shared threads',
  'collegues.activite': 'active on {date}',
  'collegues.liste.aria': 'Threads of {nom}',
  'collegues.lots.question': 'Batch {rang} is waiting for {nom}’s answer — open it',
  'collegues.menu.titre':
    '{nom}’s thread: renaming, filing, archiving or deleting it happens on their computer.',
  'collegues.menu.ouvrir': 'Open their thread',
  'collegues.menu.importer': 'Import to my list',
  'collegues.menu.importer.titre':
    'Copy this thread of {nom} into your list, to continue it with your agent: their thread stays as it is.',
  'collegues.menu.copier': 'Copy the identifier',
  'collegues.nouveau': 'New thread for {nom}',
  'collegues.nouveau.titre':
    'Write to {nom} in a new thread: the request goes to them and waits for their approval',
  'collegues.choix': 'Threads of {nom} — switch person',
  'collegues.quota': '{fenetre} quota: {n}% left',
  'collegues.quota.recharge': '{fenetre} quota: {n}% left, resets at {heure}',

  'selection.annuler': 'Clear selection',
  'liste.desarchiver': 'Unarchive',
  'liste.archiver': 'Archive',
  'liste.rangerCategorie': 'File in a category…',
  'selection.supprimer': 'Delete ({n})',
  'quota.masquer': 'Hide',
  'quota.masquer.titre': 'Hide (comes back if another conversation is cut off)',
  'quota.reprendre.titre':
    'Relaunches the conversations whose last turn was cut off by an exhausted quota',
  'quota.reprendre': 'Resume the conversations cut off by the quota ({n})',
  'quota.limiteModele.une':
    '{n} conversation stopped by the {modele} limit: no other account or model took over, pick another model.',
  'quota.limiteModele.plusieurs':
    '{n} conversations stopped by the {modele} limit: no other account or model took over, pick another model.',
  'quota.limiteModele.choisir': 'Another model…',
  'quota.limiteModele.choisir.libelle': 'Model to resume the conversations blocked by {modele} on',
  'quota.limiteModele.reprendre': 'Resume on this model ({n})',
  'quota.limiteModele.refuse': '{modele} was not accepted: no conversation resumed.',
  'quota.limiteModele.reprendre.titre':
    'Switches these conversations to the chosen model, then resumes them. During a turn the switch is automatic: another account with the same model, then Claude, then ChatGPT.',
  'liste.vide': 'No conversation — write a message to start one.',
  'liste.aucunResultat': 'No message or title found.',
  'liste.filtre.titre': 'Status shown: {statut} — click to change',
  'liste.filtre.aria': 'Filter by status: {statut}',
  'liste.filtre.activesPied': '● Active',
  'liste.filtre.archiveesPied': '○ Archived',
  'densite.titre': 'List density: {densite} — click to make it {suivante}',
  'densite.aria': 'List density: {densite}',
  'vue.mosaique.aria': 'Mosaic view',
  'vue.revenirListe': 'Back to the list',
  'vue.passerMosaique': 'Switch to mosaic',
  'vue.mosaique': 'Mosaic',
  'menu.renommer': 'Rename',
  'menu.sortirDossier': 'Remove from folder',
  'menu.retirerSurlignage': 'Remove highlight',
  'menu.surligner': 'Highlight',
  'menu.marquerPrive': 'Mark private in the village',
  'menu.retirerPrive': 'Unmark private',
  'menu.prive.titre': 'Teammates still see its tanuki, but no longer the title of this thread',
  'menu.signaler': 'Report a problem with this thread',
  'menu.signaler.titre':
    'Opens a new thread prefilled with /kaizen and this thread’s number: write what went wrong, then send',
  'selection.signaler': 'Report a problem ({n})',
  'selection.signaler.titre':
    'Opens a new thread prefilled with /kaizen and the numbers of the selected threads',
  'menu.selectionner': 'Select',
  'menu.supprimer': 'Delete',
  'branches.aria': 'Repository branches',
  'branches.lecture.aria': 'Reading branches',
  'branches.lecture': 'Reading branches…',
  'branches.aucune': 'No branch read',
  'branches.refusee': 'Switch refused.',
  'branches.courante': ' · current',
  'dossiers.categories.aria': 'Conversation categories',
  'dossiers.repertoires.aria': 'Working folders',
  'dossiers.cetOrdinateur.titre': 'Work on this computer, without a project: {chemin}',
  'dossiers.parDefaut': '{nom} · default',
  'dossiers.aucun': 'No conversation folder',
  'dossiers.retirerNom': 'Remove {chemin} from the list',
  'dossiers.retirer': 'Remove from the list',
  'dossiers.parcourir': 'Browse…',
  'dossiers.categories': 'Categories',
  'dossiers.nouvelleCategorie': 'New category…',
  'dossiers.nomNouvelleCategorie': 'Name of the new category',
  'dossiers.nomCategorie': 'Category name',
  'liste.redimensionner': 'Resize the conversation library',
  'depot.titre': 'Drop your files here',
  'depot.detail': 'They will be attached to the next message',
  'entete.nouvelle': 'New conversation',
  'entete.connexion': 'connecting…',
  'entete.compte.titre': 'This conversation is using tokens from the {compte} account.',
  'entete.compte.remplace':
    'This conversation is using tokens from the {compte} account, in place of {remplace}.',
  'entete.modeleApplication': 'app model',
  'entete.sousAgents.rappel': 'subagents: {modele}',
  'entete.sousAgents.titre': 'Subagents for this conversation: {modele}. Click to change.',
  'entete.vitesseIndisponible':
    'Standard · Fast unavailable or unverified for this account and model',
  'entete.identifiant':
    'Identifier of this conversation: {id}. This is the name the agent uses when it talks about a conversation. Click to copy it.',
  'entete.identifiantCopie': '{id} copied to the clipboard',
  'entete.aucuneOuverte': 'No conversation open',
  'entete.aucune': 'no conversation',
  'entete.dossierAssigne': 'Working folder assigned to this conversation: {chemin}',
  'entete.dossierProchainFil': 'Working folder of the next thread: {chemin}',
  'entete.dossierRacine': 'Agent’s default root folder: {chemin}',
  'entete.racineDepot': 'repository root',
  'entete.dossier.titre': '{titre}\nClick to change the working folder.',
  'entete.branche.titre':
    'Current git branch of the repository: {branche}\nClick to choose another branch.',
  'entete.dossierCopie': 'This thread works on {projet}, in its own copy: {copie}',
  'entete.copieDuFil.titre':
    'This thread works in its own copy of {projet}.\nIts changes go into the {branche} branch of {projet} at the end of each turn, and the copy receives those of the other threads at the start of the next turn.',
  'entete.details.titre': 'Run details',
  'entete.details': 'Details',
  'contexte.jauge':
    'Context: {utilises} tokens out of {limite} ({pourcent}%), of which {cache} read from the cache.',
  'integration.controles':
    'Your work is entering its project: checks running{depuis}, often fifteen minutes. No need to restart.',
  'integration.depuis': ' for {minutes} min',
  'integration.file.un':
    'Your work is waiting to enter its project: 1 other goes first. No need to restart.',
  'integration.file.plusieurs':
    'Your work is waiting to enter its project: {n} others go first. No need to restart.',
  'nonPublie.traiter.titre': 'Open a new conversation with a prompt ready to send',
  'nonPublie.traiter': 'Handle',
  'nonPublie.liste.titre': 'List this work and read its diff',
  'nonPublie.liste': 'See the list',
  'nonPublie.fermer': 'Close this warning',
  'nonPublie.masquer': 'Hide until the next change',
  'auto.fermerArret': 'Close the auto mode warning',
  'auto.ouvrirSeuils': 'Open Settings › Behaviour',
  'auto.ouvrirSeuils.titre': 'The thresholds that stop auto mode are set in Behaviour',
  'auto.quotaInconnu':
    'Auto mode: the weekly Claude quota could not be read. Only the threshold of {tours} automatic turns in a row can stop the chain.',
  'renommer.surtitre': 'RENAME',
  'renommer.titre': 'New title',
  'renommer.champ': 'New title of the conversation',
  'dialogue.annuler': 'Cancel',
  'run.pieceJointe': 'EXTERNAL ATTACHMENT',
  'run.irreversible': 'IRREVERSIBLE ACTION',
  'run.detacherTitre': 'Detach this RUN?',
  'run.supprimerTitre': 'Delete this RUN?',
  'run.detacherDetail':
    'will be removed from this conversation. Its external file will stay intact.',
  'run.supprimerDetail': 'and its local trace will be deleted from this device.',
  'run.traitement': 'Processing…',
  'run.detacher': 'Detach',
  'run.supprimer': 'Delete permanently',
  'fil.chargement': 'Loading the thread…',
  'fil.illisible': '⚠️ Unreadable conversation: {erreur}',
  'fil.reessayer': '↻ Retry',
  'accueil.titre': 'Talk to the agent',
  'accueil.detail':
    'It answers AND can act on the app (navigate, create a conversation, set a role, open a graph…). Its actions show up live.',
  'fil.derniereReponse': '↓ Latest answer',
  'fil.dernierMessage': '↓ Latest message',
  'saisie.auto.arreter': 'Stop auto mode for this conversation',
  'saisie.auto.tous': 'Auto mode is already on for ALL threads (button in the conversation list)',
  'saisie.auto.titre':
    'Auto mode for THIS conversation: sends the proposed next step by itself, until “Recommandé : rien”',
  'saisie.joindre': 'Attach files',
  // QuestionACote.tsx — side question
  'question.titre': 'Side question',
  'question.note': 'Nothing is kept in the thread',
  'question.ouvrir': 'Side question (Ctrl+;)',
  'question.champ': 'A question about this thread…',
  'question.envoyer': 'Ask',
  'question.fermer': 'Close (Esc)',
  'question.enCours': 'Answering…',
  'question.precedentes': 'Earlier questions',
  'question.revoir': 'See this answer again',
  'question.outilRefuse': 'A tool was requested and refused: nothing was run.',
  'question.motif.sans-session':
    'This thread has no session yet: send a message first, then ask again.',
  'question.motif.autre-modele':
    'This thread runs on another AI model: side questions only exist with Claude or Gemini.',
  'question.motif.compte-absent':
    'The account that opened this thread was removed: its session is out of reach.',
  'question.motif.session-introuvable':
    'This thread’s session cannot be found: the next message will open a new one.',
  'question.motif.outil-requis':
    'This question needs a tool: nothing was run. Ask it in the thread.',
  'question.motif.delai': 'No answer after two minutes: the question was stopped.',
  'question.motif.echec': 'The question failed: {detail}',
  'saisie.arreterReponse': 'Stop the answer',
  'saisie.arreterReponse.titre': 'Stop the current answer (whatever is typed)',
  'saisie.arret': 'Stopping…',
  'saisie.aide': 'Enter to send · Shift + Enter for a new line · 8 files max',
  'apercu.aria': 'Preview of {nom}',
  'apercu.fermer': 'Close the preview'
}

/** Clé → raison pour laquelle son anglais reste identique au français. */
export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<keyof typeof TEXTES_FR, string>>> = {
  'pageReact.position': '« Page » : le même mot en anglais',
  'vue.age.minutes': '« min » : la même abréviation en anglais',
  'vue.age.heures': '« h » : la même abréviation en anglais'
}

export const { useTextes: useTextesChatFil, traduire: traduireChatFil } = tableDeTextes(
  TEXTES_FR,
  TEXTES_EN
)
