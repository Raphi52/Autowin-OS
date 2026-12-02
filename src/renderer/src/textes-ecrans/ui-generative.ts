import { tableDeTextes } from '../textes'

/**
 * TEXTES — ÉCRAN « UI GÉNÉRATIVE ».
 *
 * Écran couvert : `UiGenerativeView.tsx`, où chaque page est écrite par un modèle à la demande. Règles
 * communes, vérifiées par `tables.test.ts` : le FRANÇAIS fait foi ; l'anglais a les MÊMES clés, n'est
 * jamais vide, diffère du français et garde les mêmes `{valeurs}`.
 */
export const TEXTES_FR = {
  'ui.eyebrow': 'Expérience',
  'ui.titre': 'UI générative',
  'ui.description':
    'Demande ce que tu veux voir : un modèle écrit la page en React, sous tes yeux. Chaque lien de la page fait écrire la suivante.',
  'ui.champ': 'Que veux-tu voir ?',
  'ui.exemple': 'ex. le tableau de bord des ventes 2026 d’une librairie, avec le détail par rayon',
  'ui.generer': 'Générer',
  'ui.retour': '← Retour',
  'ui.chemin': 'Pages parcourues',
  'ui.enCours': 'Le modèle écrit la page « {demande} »…',
  'ui.vide': 'Aucune page pour l’instant. Tape une demande ci-dessus.',
  'ui.erreur': 'La page n’a pas pu être écrite : {erreur}',
  'ui.erreurPage': 'La page écrite ne s’affiche pas : {erreur}',
  'ui.ecrits': '{nombre} caractères écrits',
  'ui.coupee':
    'La page « {demande} » n’a pas fini de s’écrire : Autowin s’est relancé pendant l’écriture.',
  'ui.relancer': 'Relancer',
  'ui.ignorer': 'Ignorer',
  'ui.indisponible': 'La génération n’est pas disponible dans cette fenêtre.',
  'ui.ecritePar': 'Page écrite par {modele}'
} as const

export const TEXTES_EN: Record<keyof typeof TEXTES_FR, string> = {
  'ui.eyebrow': 'Experiment',
  'ui.titre': 'Generative UI',
  'ui.description':
    'Ask for what you want to see: a model writes the page in React, before your eyes. Every link on the page has the next one written.',
  'ui.champ': 'What do you want to see?',
  'ui.exemple': 'e.g. the 2026 sales dashboard of a bookshop, with the detail per section',
  'ui.generer': 'Generate',
  'ui.retour': '← Back',
  'ui.chemin': 'Visited pages',
  'ui.enCours': 'The model is writing the page “{demande}”…',
  'ui.vide': 'No page yet. Type a request above.',
  'ui.erreur': 'The page could not be written: {erreur}',
  'ui.erreurPage': 'The written page does not display: {erreur}',
  'ui.ecrits': '{nombre} characters written',
  'ui.coupee':
    'The page “{demande}” was not finished: Autowin restarted while it was being written.',
  'ui.relancer': 'Retry',
  'ui.ignorer': 'Dismiss',
  'ui.indisponible': 'Generation is not available in this window.',
  'ui.ecritePar': 'Page written by {modele}'
}

/** Clé → raison pour laquelle son anglais reste identique au français. */
export const IDENTIQUES_AU_FRANCAIS: Readonly<Partial<Record<keyof typeof TEXTES_FR, string>>> = {}

export const { useTextes: useTextesUiGenerative } = tableDeTextes(TEXTES_FR, TEXTES_EN)
