import { tableDeTextes } from '../textes'

/**
 * TEXTES — « LE CHEMIN » DE L'ONGLET QUÊTES (QuetesProposees). Règles communes dans `tables.test.ts` :
 * le français fait foi, l'anglais a les mêmes clés et les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  proposees: 'Le chemin',
  ecarter: 'écarter',
  'proposees.actualiser': 'Actualiser',
  'proposees.actualiserAide':
    'Un modèle IA étudie {projet}, retire les quêtes dépassées et trace les suivantes',
  'proposees.projet': 'Projet',
  'proposees.enCours': 'Étude du projet en cours, une à trois minutes…',
  'proposees.attente': 'Étude en attente : un autre projet passe avant.',
  'proposees.jamais': 'Ce projet n’a pas encore été étudié.',
  'proposees.echec': 'La dernière étude n’a rien donné d’exploitable.',
  'proposees.aucune': 'Aucune quête en attente. Actualise pour en chercher.',
  'proposees.abouti': 'Chemin parcouru. Le reste est en plus, à ton goût.',
  'proposees.aEssayer': 'Il n’attend plus que toi. À essayer toi-même : {n}.',
  'proposees.guide': 'Remettre le guide dans les fils',
  'proposees.panne': 'Ce geste n’a pas abouti. Réessaie.',
  'proposees.audacieuse': 'audacieuse',
  'proposees.vuDans': 'vu dans {fichier}',
  'proposees.demandee': 'd’après tes mots : « {extrait} »',
  'proposees.lancer': 'Lancer',
  'proposees.voir': 'voir le fil',
  'proposees.etapes': 'Ses étapes · {n}',
  'proposees.ensuite': 'Ensuite · {n}',
  'proposees.sansComment':
    'Pas encore détaillé : ce pourquoi est celui de la quête. « Actualiser » demande le détail.',
  'proposees.etudieLe': 'Étudié le {date}',
  'proposees.enchainer': 'Enchaîner les quêtes',
  'proposees.enchainerAide':
    'Les quêtes partent seules, ensemble quand elles sont indépendantes ; les autres attendent celle dont elles ont besoin. Les idées en plus attendent ton clic.',
  'proposees.rang': '{moment}, {rang} sur {total}',
  'suivi.en-cours': 'en cours',
  'suivi.a-toi': 'elle t’attend',
  'suivi.bloquee': 'bloquée après plusieurs essais',
  'moment.eclaircir': 'Éclaircir',
  'moment.bases': 'Poser les bases',
  'moment.coeur': 'Construire le cœur',
  'moment.solidite': 'Solidifier',
  'moment.finition': 'Peaufiner',
  'moment.depassement': 'En plus',
  'effort.court': 'courte',
  'effort.moyen': 'moyenne',
  'effort.long': 'longue'
} as const

export const TEXTES_EN: Record<keyof typeof TEXTES_FR, string> = {
  proposees: 'The path',
  ecarter: 'dismiss',
  'proposees.actualiser': 'Refresh',
  'proposees.actualiserAide':
    'An AI model studies {projet}, drops outdated quests and maps the next ones',
  'proposees.projet': 'Project',
  'proposees.enCours': 'Studying the project, one to three minutes…',
  'proposees.attente': 'Study queued: another project goes first.',
  'proposees.jamais': 'This project has not been studied yet.',
  'proposees.echec': 'The last study gave nothing usable.',
  'proposees.aucune': 'No quest waiting. Refresh to look for some.',
  'proposees.abouti': 'Path complete. The rest is extra, up to you.',
  'proposees.aEssayer': 'It is only waiting for you. To try yourself: {n}.',
  'proposees.guide': 'Show the guide in threads again',
  'proposees.panne': 'That did not go through. Try again.',
  'proposees.audacieuse': 'bold',
  'proposees.vuDans': 'seen in {fichier}',
  'proposees.demandee': 'from your words: “{extrait}”',
  'proposees.lancer': 'Start',
  'proposees.voir': 'open thread',
  'proposees.etapes': 'Its steps · {n}',
  'proposees.ensuite': 'Next · {n}',
  'proposees.sansComment':
    'No detail yet: this reason is the quest’s own. “Refresh” asks for the detail.',
  'proposees.etudieLe': 'Studied on {date}',
  'proposees.enchainer': 'Chain the quests',
  'proposees.enchainerAide':
    'Quests start by themselves, together when they are independent; the others wait for the one they need. Extra ideas wait for your click.',
  'proposees.rang': '{moment}, {rang} of {total}',
  'suivi.en-cours': 'in progress',
  'suivi.a-toi': 'waiting for you',
  'suivi.bloquee': 'stuck after several attempts',
  'moment.eclaircir': 'Clarify',
  'moment.bases': 'Lay the groundwork',
  'moment.coeur': 'Build the core',
  'moment.solidite': 'Harden',
  'moment.finition': 'Polish',
  'moment.depassement': 'Extra',
  'effort.court': 'short',
  'effort.moyen': 'medium',
  'effort.long': 'long'
}

export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<keyof typeof TEXTES_FR, string>>> = {}

export const { useTextes: useTextesQuetesProposees } = tableDeTextes(TEXTES_FR, TEXTES_EN)
