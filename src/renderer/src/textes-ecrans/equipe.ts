import { tableDeTextes } from '../textes'

/**
 * TEXTES — LA VUE « ÉQUIPE » (plan « Vue Équipe »).
 *
 * Écran couvert : `EquipeView`, les fils que les collègues partagent dans le dossier du Board, lus
 * en lecture seule, et l'interrupteur « Partager mes fils ». Table à part : la vue est neuve et les
 * lots suivants du plan (écrire chez un collègue, répondre aux demandes) y ajoutent leurs textes.
 * Mêmes règles, vérifiées par `tables.test.ts` : le français fait foi, l'anglais a les mêmes clés et
 * les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  'entete.aide':
    'Les fils que vos collègues partagent dans le dossier du Board, en lecture seule. Relus toutes les 10 secondes.',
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
  'liste.aria': 'Collègues et leurs fils',
  'collegues.titre': 'Collègues',
  'collegue.fil': '{n} fil',
  'collegue.fils': '{n} fils',
  'collegue.activite': 'Actif le {date}',
  'collegue.coupe': 'Partage coupé',
  'collegue.illisible': 'Fils illisibles : {erreur}',
  'fils.titre': 'Fils de {nom}',
  'fils.aucun': 'Aucun fil partagé ces 14 derniers jours.',
  'fils.coupe': '{nom} a coupé le partage de ses fils.',
  'fils.choisirCollegue': 'Choisissez un collègue pour voir ses fils.',
  'fil.choisir': 'Choisissez un fil à gauche pour le lire.',
  'fil.chargement': 'Ouverture du fil…',
  'fil.absent': 'Ce fil n’est plus partagé, ou son fichier est illisible.',
  'fil.origine': 'Partagé par le dossier {compte} · {n} messages · enregistré le {date}',
  'fil.vide': 'Aucun message recopié dans ce fil.',
  'fil.lectureSeule': 'Lecture seule : ce fil vit sur le poste de {nom}.',
  'message.agent': 'Agent',
  'message.image': '[image non chargée : {alt}]'
}

export type CleEquipe = keyof typeof TEXTES_FR

export const TEXTES_EN: Record<CleEquipe, string> = {
  'entete.aide':
    'The threads your colleagues share in the Board folder, read-only. Refreshed every 10 seconds.',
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
  'liste.aria': 'Colleagues and their threads',
  'collegues.titre': 'Colleagues',
  'collegue.fil': '{n} thread',
  'collegue.fils': '{n} threads',
  'collegue.activite': 'Active on {date}',
  'collegue.coupe': 'Sharing off',
  'collegue.illisible': 'Unreadable threads: {erreur}',
  'fils.titre': '{nom}’s threads',
  'fils.aucun': 'No thread shared in the last 14 days.',
  'fils.coupe': '{nom} turned off sharing their threads.',
  'fils.choisirCollegue': 'Choose a colleague to see their threads.',
  'fil.choisir': 'Choose a thread on the left to read it.',
  'fil.chargement': 'Opening the thread…',
  'fil.absent': 'This thread is no longer shared, or its file is unreadable.',
  'fil.origine': 'Shared by the {compte} folder · {n} messages · saved on {date}',
  'fil.vide': 'No message copied in this thread.',
  'fil.lectureSeule': 'Read-only: this thread lives on {nom}’s computer.',
  'message.agent': 'Agent',
  'message.image': '[image not loaded: {alt}]'
}

/** Clé → raison pour laquelle son anglais reste identique au français. */
export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<CleEquipe, string>>> = {
  'message.agent': 'même mot dans les deux langues, comme dans le fil du chat'
}

export const { useTextes: useTextesEquipe, traduire: traduireEquipe } = tableDeTextes(
  TEXTES_FR,
  TEXTES_EN
)
