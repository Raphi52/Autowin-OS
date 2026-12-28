/**
 * LA VILLE DE L'ACCUEIL — ce que le processus principal en dit à la vue.
 *
 * Une ville par projet. Un bâtiment est un FICHIER, un étage une classe ou une fonction, un tanuki une
 * DEMANDE : la montrer allume, dans chaque bâtiment, la part des lignes qui vient d'elle. Rien n'est créé pour elle : les
 * demandes viennent de la carte des besoins, les fichiers du journal des écritures.
 */
import type { StatutDemande } from './carte-des-besoins'
import { estDansLesDonneesDeLApp } from './copie-du-fil'

export interface PersonneDeVille {
  cle: string
  nom: string
}

/** Un fichier du projet, mesuré : ses lignes qui disent quelque chose, et les blocs qui le composent. */
export interface BatimentDeVille {
  lignes: number
  /** Au plus cinq, dans l'ordre du fichier : une classe, une fonction, ou plusieurs petites réunies. */
  blocs: { nom: string; lignes: number }[]
}

/** Une demande faite dans le projet, qu'elle ait écrit des fichiers ou non. */
export interface DemandeDeVille {
  /** Unique dans la ville : le fil et le message, préfixés du poste pour celle d'un collègue. */
  cle: string
  conversationId: string
  titreDuFil: string
  titre: string
  statut: StatutDemande
  debut?: number
  /** Quand son agent a donné signe de vie pour la dernière fois (ms epoch). */
  dernierSigne?: number
  personne: PersonneDeVille
  /** Relatifs au projet, avec des `/`. */
  fichiers: string[]
  /**
   * Les lignes de chaque fichier (chemin en minuscules) qui viennent d'elle et y sont encore, bloc par
   * bloc. Un fichier absent d'ici n'est pas « zéro » : le journal ne dit pas quelles lignes elle y a mises.
   */
  ecrites?: Record<string, number[]>
  /** Les relances écrites par l'app qui l'ont poursuivie, nommées comme `cle` : leur travail est le sien. */
  suites?: string[]
  /** Le poste du collègue dont vient la demande, lue dans le dossier partagé du Board. */
  collegue?: string
}

export interface ProjetDeVille {
  cle: string
  nom: string
  /** De la plus ancienne à la plus récente : l'ordre dans lequel la ville s'est bâtie. */
  demandes: DemandeDeVille[]
  /** Les fichiers mesurés, par chemin en minuscules. */
  batiments?: Record<string, BatimentDeVille>
}

export interface VilleDuPoste {
  /** Le projet le plus récemment touché d'abord. */
  projets: ProjetDeVille[]
  /** Où ranger un fil de ce poste, même s'il n'a encore rien écrit : ses gestes en direct y vont. */
  fils: Record<string, { projet: string; dossier: string; titre: string }>
}

const barres = (chemin: string): string => chemin.trim().replace(/\\/g, '/').replace(/\/+$/, '')

/** Ce que les outils fabriquent, et les brouillons d'agents : jamais une brique du projet. */
const HORS_DU_PROJET =
  /(^|\/)(node_modules|dist|out|coverage|\.git|\.autowin[^/]*)(\/|$)|\.tsbuildinfo$/i

/**
 * Le chemin d'un fichier dans son projet, ou `null` s'il n'en fait pas partie.
 *
 * `racine` est le dossier où le tour travaillait : le projet, un dossier au-dessus, ou la copie de
 * travail du fil (dans les données de l'app), dont les chemins sont déjà ceux du projet.
 */
export function cheminDansLeProjet(racine: string, chemin: string, projet: string): string | null {
  const base = barres(racine)
  const cible = barres(projet)
  const fichier = barres(chemin).replace(/^\.\//, '')
  const absolu = /^([a-z]:)?\//i.test(fichier)
  let relatif: string
  if (estDansLesDonneesDeLApp(base)) {
    if (!absolu) relatif = fichier
    else if (fichier.toLowerCase().startsWith(`${base.toLowerCase()}/`))
      relatif = fichier.slice(base.length + 1)
    else return cheminDansLeProjet(cible, fichier, cible)
    // La copie d'un dépôt qui range plusieurs projets garde le dossier de celui-ci en tête.
    const nom = `${cible.slice(cible.lastIndexOf('/') + 1).toLowerCase()}/`
    if (nom.length > 1 && relatif.toLowerCase().startsWith(nom)) relatif = relatif.slice(nom.length)
  } else {
    const entier = absolu ? fichier : `${base}/${fichier}`
    if (!entier.toLowerCase().startsWith(`${cible.toLowerCase()}/`)) return null
    relatif = entier.slice(cible.length + 1)
  }
  return !relatif || relatif.startsWith('../') || HORS_DU_PROJET.test(relatif) ? null : relatif
}

/** La copie de travail (d'un fil, d'une exécution) qui contient ce fichier, ou `null` s'il n'est dans aucune. */
const COPIE_DE_TRAVAIL =
  /^.*\/\.autowin-data\/(?:.*\/)?(?:copies-de-taches|copies-de-fil|retours-de-tour|worktrees)\/[^/]+(?=\/)/i

/** Le chemin dans le projet d'un fichier qu'un agent touche EN CE MOMENT : le geste n'en dit que le chemin. */
export function cheminDuGeste(chemin: string, projet: string): string | null {
  const fichier = barres(chemin)
  return cheminDansLeProjet(COPIE_DE_TRAVAIL.exec(fichier)?.[0] ?? projet, fichier, projet)
}
