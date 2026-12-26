import { tableDeTextes } from '../textes'

/**
 * TEXTES — LA VILLE DE L'ACCUEIL. Mêmes règles que les autres tables, vérifiées par `tables.test.ts` :
 * le français fait foi, l'anglais a les mêmes clés et les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  'mode.aria': 'Ce que montre l’accueil',
  'mode.village': 'Village',
  'mode.ville': 'Ville',
  'mode.villeAide': 'La ville du projet : chaque étage est posé par une demande',
  'ville.aria': 'La ville du projet {projet}',
  'ville.projet': 'Projet',
  'ville.personne': 'Personne',
  'ville.tous': 'Tout le monde',
  'ville.moi': 'Moi',
  'ville.lecture': 'Lecture des demandes…',
  'ville.vide':
    'Aucune demande n’a encore écrit de fichier : la ville sortira de l’eau avec la première.',
  'ville.erreur': 'La ville n’a pas pu être lue : {raison}',
  'ville.redemarrer': 'La ville arrive au prochain redémarrage de l’application.',
  'ville.sans3d':
    'La vue 3D n’est pas disponible sur ce poste ; la liste des demandes reste lisible.',
  'ville.racine': 'Racine',
  'ville.autres': 'Autres dossiers',
  'ville.bilan': '{demandes} demandes · {fichiers} fichiers',
  'ville.auTravail': '{n} au travail',
  'ville.recadrer': 'Recentrer la ville',
  'ville.lire': 'Revoir la construction',
  'ville.pause': 'Pause',
  'ville.maintenant': 'Maintenant',
  'ville.debut': 'Avant la première demande',
  'ville.temps': 'Avancement de la construction',
  'ville.ouvrirFil': 'Ouvrir le fil',
  'ville.toutMontrer': 'Tout montrer',
  'ville.fichiers': '{n} fichiers',
  'ville.fichier': '1 fichier',
  'ville.reste': 'et {n} autres',
  'ville.filNonPartage': '{nom} ne partage pas ce fil.',
  'ville.autresDemandes': '{n} demandes plus anciennes : reculez dans le temps pour les voir.',
  'statut.prouve': 'Prouvé',
  'statut.sans-preuve': 'Sans preuve',
  'statut.refuse': 'Refusé',
  'statut.en-cours': 'En cours'
}

export type CleVille = keyof typeof TEXTES_FR

export const TEXTES_EN: Record<CleVille, string> = {
  'mode.aria': 'What the home screen shows',
  'mode.village': 'Village',
  'mode.ville': 'City',
  'mode.villeAide': 'The project’s city: each floor is laid by a request',
  'ville.aria': 'The city of project {projet}',
  'ville.projet': 'Project',
  'ville.personne': 'Person',
  'ville.tous': 'Everyone',
  'ville.moi': 'Me',
  'ville.lecture': 'Reading requests…',
  'ville.vide':
    'No request has written a file yet: the city will rise from the water with the first one.',
  'ville.erreur': 'The city could not be read: {raison}',
  'ville.redemarrer': 'The city arrives the next time the application restarts.',
  'ville.sans3d':
    'The 3D view is not available on this computer; the list of requests still works.',
  'ville.racine': 'Root',
  'ville.autres': 'Other folders',
  'ville.bilan': '{demandes} requests · {fichiers} files',
  'ville.auTravail': '{n} at work',
  'ville.recadrer': 'Recenter the city',
  'ville.lire': 'Replay the construction',
  'ville.pause': 'Pause it',
  'ville.maintenant': 'Now',
  'ville.debut': 'Before the first request',
  'ville.temps': 'Construction progress',
  'ville.ouvrirFil': 'Open the thread',
  'ville.toutMontrer': 'Show everything',
  'ville.fichiers': '{n} files',
  'ville.fichier': '1 file',
  'ville.reste': 'and {n} more',
  'ville.filNonPartage': '{nom} does not share this thread.',
  'ville.autresDemandes': '{n} older requests: go back in time to see them.',
  'statut.prouve': 'Proven',
  'statut.sans-preuve': 'No proof',
  'statut.refuse': 'Refused',
  'statut.en-cours': 'In progress'
}

/** Clé → raison pour laquelle son anglais reste identique au français. */
export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<CleVille, string>>> = {
  'mode.village': 'le mot s’écrit pareil dans les deux langues'
}

export const { useTextes: useTextesVille, traduire: traduireVille } = tableDeTextes(
  TEXTES_FR,
  TEXTES_EN
)
