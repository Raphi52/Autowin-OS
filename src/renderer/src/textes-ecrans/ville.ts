import { tableDeTextes } from '../textes'

/**
 * TEXTES — LA VILLE DE L'ACCUEIL. Mêmes règles que les autres tables, vérifiées par `tables.test.ts` :
 * le français fait foi, l'anglais a les mêmes clés et les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  'mode.aria': 'Ce que montre l’accueil',
  'mode.village': 'Village',
  'mode.ville': 'Ville',
  'mode.villeAide':
    'La ville du projet : un tanuki par demande du jour, un gros panda par plan de lots, et ce qu’ils ont écrit',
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
  'ville.lire': 'Revoir le jour',
  'ville.pause': 'Pause',
  'ville.jours': 'Choisir le jour',
  'ville.jour': 'Jours',
  'ville.heure': 'Heures',
  'ville.heures': 'Choisir une demande à l’heure de son dernier signe de vie',
  'ville.dernierSigne': 'Dernier signe de vie à {heure}',
  'ville.aujourdhui': 'Aujourd’hui',
  'ville.rienAujourdhui': 'Aucune demande aujourd’hui dans ce projet.',
  'ville.rienCeJour': 'Aucune demande ce jour-là.',
  'ville.dernierJour': 'Voir {jour}',
  'ville.lignes': '{n} lignes de code',
  'ville.tailleInconnue': 'Taille inconnue',
  'ville.part': '{part} du code touché · {lignes} lignes sur {total}',
  'ville.partInconnue': 'Nombre de lignes écrites inconnu',
  'ville.sansFichier': 'Aucun fichier écrit',
  'ville.ouvrirFil': 'Ouvrir le fil',
  'ville.toutMontrer': 'Tout montrer',
  'ville.lots': '{n} lots sur {total}',
  'ville.fichiers': '{n} fichiers',
  'ville.fichier': '1 fichier',
  'ville.reste': 'et {n} autres',
  'ville.filNonPartage': '{nom} ne partage pas ce fil.',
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
  'mode.villeAide':
    'The project’s city: one tanuki per request of the day, one big panda per batch plan, and what they wrote',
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
  'ville.lire': 'Replay the day',
  'ville.pause': 'Pause it',
  'ville.jours': 'Pick the day',
  'ville.jour': 'Days',
  'ville.heure': 'Hours',
  'ville.heures': 'Pick a request by the time of its last sign of life',
  'ville.dernierSigne': 'Last sign of life at {heure}',
  'ville.aujourdhui': 'Today',
  'ville.rienAujourdhui': 'No request today in this project.',
  'ville.rienCeJour': 'No request that day.',
  'ville.dernierJour': 'See {jour}',
  'ville.lignes': '{n} lines of code',
  'ville.tailleInconnue': 'Unknown size',
  'ville.part': '{part} of the touched code · {lignes} lines out of {total}',
  'ville.partInconnue': 'Number of written lines unknown',
  'ville.sansFichier': 'No file written',
  'ville.ouvrirFil': 'Open the thread',
  'ville.toutMontrer': 'Show everything',
  'ville.lots': '{n} of {total} batches',
  'ville.fichiers': '{n} files',
  'ville.fichier': '1 file',
  'ville.reste': 'and {n} more',
  'ville.filNonPartage': '{nom} does not share this thread.',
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
