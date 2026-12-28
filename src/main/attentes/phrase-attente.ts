import type { EtatAffiche } from '../../shared/attente-du-tour'
import type { Attente, VerdictAttente } from './verdict-attente'

/**
 * CE QUE LE FIL DIT D'UNE ATTENTE, en français simple : qui, depuis quand, dernier signe.
 *
 * Les durées sont en minutes entières : une phrase qui change chaque seconde ne se lit pas.
 */

/** Même liste que la file des tests du poste, plus les lanceurs courants des autres projets. */
const LANCE_DES_TESTS =
  /\b(?:vitest|jest|pytest|playwright)\b|\b(?:npm|pnpm|yarn) (?:run )?test|\bdotnet test/u
const NOMS_DES_MODELES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  agy: 'Antigravity',
  grok: 'Grok'
}
const LONGUEUR_DU_NOM = 40

export const nomDuModele = (provider: string): string => NOMS_DES_MODELES[provider] ?? provider
export const lanceDesTests = (nom: string): boolean => LANCE_DES_TESTS.test(nom)

export function dureeEnMots(ms: number): string {
  const minutes = Math.floor(Math.max(0, ms) / 60_000)
  if (minutes === 0) return "moins d'1 min"
  if (minutes < 60) return `${minutes} min`
  const reste = minutes % 60
  return `${Math.floor(minutes / 60)} h${reste ? ` ${reste} min` : ''}`
}

/** Première ligne utile de la commande, sans le `cd …` qui la précède presque toujours. */
export function nomCourt(nom: string): string {
  const ligne = nom
    .replace(/^\s*cd\s+(?:"[^"]*"|\S+)\s*(?:&&|;)\s*/u, '')
    .split('\n')[0]!
    .replace(/\s+/gu, ' ')
    .trim()
  return ligne.length > LONGUEUR_DU_NOM ? `${ligne.slice(0, LONGUEUR_DU_NOM - 1)}…` : ligne
}

function quiOnAttend(attente: Attente): string {
  switch (attente.qui) {
    case 'commande':
      if (lanceDesTests(attente.nom)) return 'les tests'
      return attente.enArrierePlan ? 'une tâche de fond' : 'une commande'
    case 'outil-app':
      return `l'outil ${nomCourt(attente.nom)}`
    case 'fichier-reserve':
      return 'un fichier réservé par un autre fil'
    case 'humain':
      return 'ta réponse'
    case 'modele':
      return attente.nom
  }
}

const NOMBRE = new Intl.NumberFormat('fr-FR')

/** Ce que fait le modèle quand rien ne s'affiche. Sans `activite`, il n'a encore rien envoyé. */
export function phraseDuTravailInvisible(
  nom: string,
  activite?: { outil?: string; caracteres: number }
): string {
  if (!activite) return `${nom} prépare sa réponse`
  if (activite.outil === undefined) return `${nom} réfléchit`
  // Espace ordinaire : celle d'Intl est une espace fine insécable.
  const taille = NOMBRE.format(activite.caracteres).replace(/\s/gu, ' ')
  return `${nom} écrit sa prochaine action (${nomCourt(activite.outil)}), ${taille} caractères`
}

/** `precision` : ce qu'une autre source sait de cette attente (le rang dans la file des tests). */
export function phraseDAttente(
  { etat, motif, attente }: VerdictAttente,
  maintenant: number,
  precision?: string
): { etat: EtatAffiche; phrase: string } {
  const depuis = dureeEnMots(maintenant - attente.depuis)
  const silence = dureeEnMots(maintenant - attente.dernierAvancement.a)
  const tests = attente.qui === 'commande' && lanceDesTests(attente.nom)
  // En fin de phrase : le fil n'a qu'une ligne étroite, et le nom en cacherait la durée.
  const nom = attente.qui === 'commande' && !tests ? ` (${nomCourt(attente.nom)})` : ''
  const base = `Attend ${quiOnAttend(attente)} depuis ${depuis}`
  // Après un redémarrage, l'instant du dernier vrai signe est perdu : ne pas en inventer un.
  const repris = attente.dernierAvancement.nature === 'reprise'
  const dernierSigne = `${repris ? 'suivi repris' : 'dernier signe'} il y a ${silence}`
  // Le lancement n'est pas une preuve de travail : il faut une sortie ou une mesure.
  const prouve = !repris && attente.dernierAvancement.nature !== 'debut'

  if (precision) return { etat: 'attente-legitime', phrase: `${base}, ${precision}${nom}` }
  switch (etat) {
    case 'avance':
      return {
        etat,
        phrase:
          attente.qui === 'commande' && prouve
            ? `${base}, ${tests ? 'ils travaillent' : 'elle travaille'}, ${dernierSigne}${nom}`
            : `${base}, ${dernierSigne}${nom}`
      }
    case 'attente-legitime':
      return attente.qui === 'commande'
        ? {
            etat: attente.enArrierePlan ? 'fond' : etat,
            phrase: `${base}, ${motif}, ${dernierSigne}${nom}`
          }
        : { etat, phrase: base }
    case 'inconnu':
      return { etat, phrase: `${base}, activité impossible à vérifier, ${dernierSigne}${nom}` }
    case 'fige':
      if (attente.qui === 'modele') {
        return { etat, phrase: `${attente.nom} ne donne plus signe depuis ${silence}` }
      }
      return {
        etat,
        phrase:
          `${tests ? 'Tests' : 'Commande'} sans aucune activité depuis ${silence}` +
          `${motif === 'attend une saisie au clavier' ? ', attend une saisie au clavier' : ''}` +
          `, attendu${tests ? 's' : 'e'} depuis ${depuis}${nom}`
      }
    case 'mort': {
      const fin = dureeEnMots(maintenant - (attente.fin?.a ?? maintenant))
      return {
        etat,
        phrase:
          attente.qui === 'modele'
            ? `${attente.nom} a fini depuis ${fin}, la clôture du tour tarde`
            : `${tests ? 'Tests terminés' : 'Commande terminée'} depuis ${fin}, résultat pas arrivé`
      }
    }
  }
}
