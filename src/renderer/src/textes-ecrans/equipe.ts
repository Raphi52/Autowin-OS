import { tableDeTextes } from '../textes'

/**
 * TEXTES — LA VUE « ÉQUIPE » (plan « Vue Équipe »).
 *
 * Écrans couverts : `EquipeView`, les fils que les collègues partagent dans le dossier du Board, lus
 * en lecture seule, et l'interrupteur « Partager mes fils » ; `EquipeDemandes`, écrire chez un
 * collègue, répondre à ses demandes, et la pastille de l'entrée Équipe dans la navigation.
 * Mêmes règles, vérifiées par `tables.test.ts` : le français fait foi, l'anglais a les mêmes clés et
 * les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  'entete.aide':
    'Les fils que vos collègues partagent dans le dossier du Board, et les demandes échangées avec eux. Relus toutes les 10 secondes.',
  'partage.libelle': 'Partager mes fils',
  'partage.aide':
    'Recopie dans le dossier du Board vos fils touchés depuis 14 jours, ceux des projets que le Board partage : seulement vos messages et les réponses des agents, sans sortie d’outil ni pièce jointe. Un fil marqué privé ne part jamais.',
  'partage.indisponible': 'Redémarrez Autowin pour régler le partage de vos fils.',
  'partage.envoye': 'Vos fils partagés : {n}, envoyés à {heure}.',
  'partage.attente': 'Partage actif : premier envoi en attente.',
  'partage.coupe': 'Vos fils ne sont pas partagés.',
  'partage.echec': 'Le dernier envoi de vos fils a échoué : {erreur}',
  'partage.sansDossier':
    'Aucun dossier du Board choisi : rien n’est partagé ni relu. Choisissez-le dans le Board (bouton 📁).',
  'etat.apiAbsente':
    'Cette fenêtre date d’avant la vue Équipe : redémarrez Autowin pour lire les fils de vos collègues.',
  'etat.chargement': 'Lecture du dossier partagé…',
  'etat.injoignable': 'Dossier partagé injoignable : {erreur}. Nouvel essai dans 10 secondes.',
  'etat.echecLecture': 'Lecture des fils impossible : {erreur}. Nouvel essai dans 10 secondes.',
  'etat.aucunCollegue': 'Aucun collègue ne partage encore ses fils dans ce dossier.',
  'liste.aria': 'Fils des collègues',
  'collegues.titre': 'Collègues',
  'personnes.aria': 'Choisir un collègue',
  'personnes.tous': 'Tous',
  'collegue.fil': '{n} fil',
  'collegue.fils': '{n} fils',
  'collegue.activite': 'Actif le {date}',
  'collegue.coupe': 'Partage coupé',
  'collegue.illisible': 'Fils illisibles : {erreur}',
  'fils.titre': 'Fils de {nom}',
  'fils.titreElide': 'Fils d’{nom}',
  'fils.titreTous': 'Fils de toute l’équipe',
  'fils.aucun': 'Aucun fil partagé ces 14 derniers jours.',
  'fils.coupe': '{nom} a coupé le partage de ses fils.',
  'fil.choisir': 'Choisissez un fil à gauche pour le lire.',
  'fil.chargement': 'Ouverture du fil…',
  'fil.absent': 'Ce fil n’est plus partagé, ou son fichier est illisible.',
  'fil.origine': 'Partagé par le dossier {compte} · {n} messages · enregistré le {date}',
  'fil.vide': 'Aucun message recopié dans ce fil.',
  'message.agent': 'Agent',
  'message.image': '[image non chargée : {alt}]',
  'ecrire.libelle': 'Écrire dans ce fil',
  'ecrire.aide':
    'Votre message part dans l’Autowin de {nom} : il ne part chez un agent qu’une fois accepté sur son poste.',
  'ecrire.aideElide':
    'Votre message part dans l’Autowin d’{nom} : il ne part chez un agent qu’une fois accepté sur son poste.',
  'ecrire.envoyer': 'Envoyer',
  'ecrire.envoi': 'Envoi…',
  'ecrire.indisponible': 'Redémarrez Autowin pour écrire chez vos collègues.',
  'ecrire.echec': 'Demande non envoyée : {erreur}',
  'nouveau.bouton': 'Nouveau fil chez {nom}',
  'nouveau.projet': 'Projet',
  'nouveau.aide':
    'Un fil neuf s’ouvre dans ce projet chez {nom}, s’il accepte. Projets proposés : ceux de ses fils partagés.',
  'envois.titre': 'Vos demandes',
  'envois.echec': 'Suivi de vos demandes illisible : {erreur}',
  'envoi.date': 'Envoyée le {date}',
  'envoi.envoyee': 'En attente de son accord',
  'envoi.acceptee': 'Acceptée le {date}',
  'envoi.refusee': 'Refusée le {date}',
  'envoi.voirFil': 'Voir le fil',
  'recues.titre': 'Demandes reçues',
  'recues.origine': '{nom} · de la part du dossier {compte}',
  'recues.date': 'reçue le {date}',
  'recues.cibleFil': 'Dans votre fil {fil}',
  'recues.cibleProjet': 'Dans un fil neuf du projet {projet}',
  'recues.accepter': 'Accepter',
  'recues.refuser': 'Refuser',
  'recues.toujours': 'Toujours accepter de {nom}',
  'recues.toujoursElide': 'Toujours accepter d’{nom}',
  'recues.toujoursAide':
    'Les prochaines demandes du dossier {compte} partiront sans vous demander. Liste gardée sur ce poste seulement.',
  'recues.erreurLancement': 'Dernier essai refusé : {erreur}',
  'recues.echecReleve': 'Relève des demandes impossible : {erreur}',
  'recues.echecGeste': 'Action impossible : {erreur}',
  'recues.acceptee': 'Demande de {nom} acceptée : le tour est parti dans votre fil {fil}.',
  'recues.accepteeElide': 'Demande d’{nom} acceptée : le tour est parti dans votre fil {fil}.',
  'recues.refusee': 'Demande de {nom} refusée : rien n’est parti.',
  'recues.refuseeElide': 'Demande d’{nom} refusée : rien n’est parti.',
  'recues.autorises': 'Acceptés sans vous demander :',
  'recues.retirer': 'Ne plus accepter sans demander les demandes du dossier {compte}',
  'pastille.une': '{n} demande d’un collègue en attente de votre accord',
  'pastille.plusieurs': '{n} demandes de collègues en attente de votre accord'
}

export type CleEquipe = keyof typeof TEXTES_FR

export const TEXTES_EN: Record<CleEquipe, string> = {
  'entete.aide':
    'The threads your colleagues share in the Board folder, and the requests exchanged with them. Refreshed every 10 seconds.',
  'partage.libelle': 'Share my threads',
  'partage.aide':
    'Copies to the Board folder your threads touched in the last 14 days, from the projects the Board shares: only your messages and the agents’ replies, no tool output or attachment. A thread marked private is never copied.',
  'partage.indisponible': 'Restart Autowin to set the sharing of your threads.',
  'partage.envoye': 'Your shared threads: {n}, sent at {heure}.',
  'partage.attente': 'Sharing on: first copy pending.',
  'partage.coupe': 'Your threads are not shared.',
  'partage.echec': 'The last copy of your threads failed: {erreur}',
  'partage.sansDossier':
    'No Board folder chosen: nothing is shared or read. Choose it in the Board (📁 button).',
  'etat.apiAbsente':
    'This window predates the Team view: restart Autowin to read your colleagues’ threads.',
  'etat.chargement': 'Reading the shared folder…',
  'etat.injoignable': 'Shared folder unreachable: {erreur}. Retrying in 10 seconds.',
  'etat.echecLecture': 'Could not read the threads: {erreur}. Retrying in 10 seconds.',
  'etat.aucunCollegue': 'No colleague shares their threads in this folder yet.',
  'liste.aria': 'Colleagues’ threads',
  'collegues.titre': 'Colleagues',
  'personnes.aria': 'Choose a colleague',
  'personnes.tous': 'All',
  'collegue.fil': '{n} thread',
  'collegue.fils': '{n} threads',
  'collegue.activite': 'Active on {date}',
  'collegue.coupe': 'Sharing off',
  'collegue.illisible': 'Unreadable threads: {erreur}',
  'fils.titre': '{nom}’s threads',
  'fils.titreElide': '{nom}’s threads',
  'fils.titreTous': 'Threads from the whole team',
  'fils.aucun': 'No thread shared in the last 14 days.',
  'fils.coupe': '{nom} turned off sharing their threads.',
  'fil.choisir': 'Choose a thread on the left to read it.',
  'fil.chargement': 'Opening the thread…',
  'fil.absent': 'This thread is no longer shared, or its file is unreadable.',
  'fil.origine': 'Shared by the {compte} folder · {n} messages · saved on {date}',
  'fil.vide': 'No message copied in this thread.',
  'message.agent': 'Agent',
  'message.image': '[image not loaded: {alt}]',
  'ecrire.libelle': 'Write in this thread',
  'ecrire.aide':
    'Your message goes to {nom}’s Autowin: it reaches an agent only once accepted on their computer.',
  'ecrire.aideElide':
    'Your message goes to {nom}’s Autowin: it reaches an agent only once accepted on their computer.',
  'ecrire.envoyer': 'Send',
  'ecrire.envoi': 'Sending…',
  'ecrire.indisponible': 'Restart Autowin to write to your colleagues.',
  'ecrire.echec': 'Request not sent: {erreur}',
  'nouveau.bouton': 'New thread for {nom}',
  'nouveau.projet': 'Project',
  'nouveau.aide':
    'A new thread opens in this project on {nom}’s computer, if they accept. Projects offered: those of their shared threads.',
  'envois.titre': 'Your requests',
  'envois.echec': 'Could not read the follow-up of your requests: {erreur}',
  'envoi.date': 'Sent on {date}',
  'envoi.envoyee': 'Waiting for their approval',
  'envoi.acceptee': 'Accepted on {date}',
  'envoi.refusee': 'Declined on {date}',
  'envoi.voirFil': 'See the thread',
  'recues.titre': 'Requests received',
  'recues.origine': '{nom} · from the {compte} folder',
  'recues.date': 'received on {date}',
  'recues.cibleFil': 'In your thread {fil}',
  'recues.cibleProjet': 'In a new thread of the {projet} project',
  'recues.accepter': 'Accept',
  'recues.refuser': 'Decline',
  'recues.toujours': 'Always accept from {nom}',
  'recues.toujoursElide': 'Always accept from {nom}',
  'recues.toujoursAide':
    'The next requests from the {compte} folder will go through without asking you. List kept on this computer only.',
  'recues.erreurLancement': 'Last attempt refused: {erreur}',
  'recues.echecReleve': 'Could not collect the requests: {erreur}',
  'recues.echecGeste': 'Action failed: {erreur}',
  'recues.acceptee': 'Request from {nom} accepted: the turn started in your thread {fil}.',
  'recues.accepteeElide': 'Request from {nom} accepted: the turn started in your thread {fil}.',
  'recues.refusee': 'Request from {nom} declined: nothing was started.',
  'recues.refuseeElide': 'Request from {nom} declined: nothing was started.',
  'recues.autorises': 'Accepted without asking you:',
  'recues.retirer': 'Stop accepting without asking the requests from the {compte} folder',
  'pastille.une': '{n} request from a colleague awaiting your approval',
  'pastille.plusieurs': '{n} requests from colleagues awaiting your approval'
}

/** Clé → raison pour laquelle son anglais reste identique au français. */
export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<CleEquipe, string>>> = {
  'message.agent': 'même mot dans les deux langues, comme dans le fil du chat'
}

export const { useTextes: useTextesEquipe, traduire: traduireEquipe } = tableDeTextes(
  TEXTES_FR,
  TEXTES_EN
)
