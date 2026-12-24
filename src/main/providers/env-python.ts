/**
 * PYTHON EN UTF-8 CHEZ TOUS LES AGENTS — la valeur vit ici, les six lancements la reprennent.
 *
 * Sous Windows, Python affiche et écrit dans l'ancien encodage du poste (cp1252) : un agent qui
 * imprimait « → » plantait (`UnicodeEncodeError`), et un fichier UTF-8 lu sans encodage donnait
 * « cafÃ© ». `PYTHONIOENCODING` ne réglait que l'affichage : l'écriture d'un fichier plantait encore.
 *
 * Effet accepté : un vieux fichier Windows accentué, lu sans préciser son encodage, échoue au lieu
 * d'être lu. À poser APRÈS l'environnement hérité, pour l'emporter sur la valeur du poste.
 * Garde : `env-python.test.ts`.
 */
export const ENV_PYTHON: Readonly<Record<string, string>> = { PYTHONUTF8: '1' }
