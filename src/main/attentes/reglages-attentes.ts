/**
 * Les seuils des attentes, tous ici. Ce fichier n'importe rien : tout module peut le lire sans cycle.
 * `seuils-centralises.test.ts` refuse un seuil de silence écrit ailleurs dans `src/main`.
 *
 * Un seuil porte toujours sur un SILENCE, jamais sur une durée totale : une attente qui avance n'a pas
 * de plafond.
 */

interface Seuil {
  /** Variable d'environnement qui remplace la valeur par défaut. */
  variable: string
  defaut: number
  maximum: number
}

const SEUILS = {
  /**
   * Commande sans sortie, ni processeur, ni disque : figée au-delà. L'agent a la main en 2 min AU PLUS :
   * le regard (5 s), la mesure de contrôle et l'arrêt tiennent dans les 15 s restantes.
   */
  commandeFigeeMs: {
    variable: 'AUTOWIN_ATTENTE_COMMANDE_FIGEE_MS',
    defaut: 105_000,
    maximum: 20 * 60_000
  },
  /** Modèle muet, aucun outil ouvert : figé au-delà. Relancé en 4 min AU PLUS, regard compris. */
  modeleMuetMs: {
    variable: 'AUTOWIN_ATTENTE_MODELE_MUET_MS',
    defaut: 230_000,
    maximum: 20 * 60_000
  },
  /** Processus disparu ou résultat déjà écrit : laisse le temps à la dernière sortie d'arriver. */
  processusMortMs: {
    variable: 'AUTOWIN_ATTENTE_PROCESSUS_MORT_MS',
    defaut: 30_000,
    maximum: 5 * 60_000
  },
  /** Silence du flux avant la première sonde : elle coûte un PowerShell. */
  silenceAvantSondeMs: {
    variable: 'AUTOWIN_ATTENTE_SILENCE_AVANT_SONDE_MS',
    defaut: 60_000,
    maximum: 10 * 60_000
  },
  /** Écart entre deux sondes d'une même attente. */
  intervalleSondeMs: {
    variable: 'AUTOWIN_ATTENTE_INTERVALLE_SONDE_MS',
    defaut: 20_000,
    maximum: 5 * 60_000
  },
  /** Au-delà, la sonde est abandonnée et l'état est inconnu. */
  delaiSondeMs: { variable: 'AUTOWIN_ATTENTE_DELAI_SONDE_MS', defaut: 15_000, maximum: 60_000 },
  /** Durée que deux mesures doivent encadrer pour prouver une immobilité. */
  fenetreMesureMs: {
    variable: 'AUTOWIN_ATTENTE_FENETRE_MESURE_MS',
    defaut: 30_000,
    maximum: 10 * 60_000
  },
  /** Une mesure plus vieille ne dit plus rien de l'instant présent. */
  mesurePerimeeMs: {
    variable: 'AUTOWIN_ATTENTE_MESURE_PERIMEE_MS',
    defaut: 45_000,
    maximum: 10 * 60_000
  },
  /** Processeur cumulé qu'un programme au repos consomme sans avancer (minuteurs, ramasse-miettes). */
  processeurNegligeableMs: {
    variable: 'AUTOWIN_ATTENTE_PROCESSEUR_NEGLIGEABLE_MS',
    defaut: 100,
    maximum: 5_000
  },
  /** Écart entre deux regards qui trahit une sortie de veille ou une app gelée. */
  sautHorlogeMs: {
    variable: 'AUTOWIN_ATTENTE_SAUT_HORLOGE_MS',
    defaut: 90_000,
    maximum: 10 * 60_000
  },

  // LES FILETS : ils ne servent que là où le surveillant est éteint, en panne, ou sans réponse sûre.

  /** Flux muet d'un programme (Claude, Codex) que le surveillant ne couvre pas : programme arrêté. */
  filetDuFluxMs: {
    variable: 'AUTOWIN_SUBAGENT_INACTIVITY_MS',
    defaut: 5 * 60_000,
    maximum: 60 * 60_000
  },
  /** Tour de chat sans aucun signe, ni du modèle, ni d'une commande de l'app, ni du surveillant. */
  filetDuTourMs: {
    variable: 'AUTOWIN_ATTENTE_FILET_DU_TOUR_MS',
    defaut: 20 * 60_000,
    maximum: 2 * 60 * 60_000
  },
  /**
   * Dernier recours, commun aux quatre modèles : l'adaptateur lui-même ne rend plus la main, ou
   * l'activité est restée impossible à vérifier tout ce temps.
   */
  filetDeLAppelMs: {
    variable: 'AUTOWIN_SUBAGENT_CEILING_MS',
    defaut: 45 * 60_000,
    maximum: 4 * 60 * 60_000
  },
  /** Travail retrouvé après un redémarrage, sans écriture ni preuve d'avancement. */
  repriseMuetteMs: {
    variable: 'AUTOWIN_ATTENTE_REPRISE_MUETTE_MS',
    defaut: 10 * 60_000,
    maximum: 2 * 60 * 60_000
  },
  /** Appel de chat retrouvé sans reçu de sortie : au-delà, il est tenu pour orphelin. */
  repriseSansRecuMs: {
    variable: 'AUTOWIN_ATTENTE_REPRISE_SANS_RECU_MS',
    defaut: 2 * 60 * 60_000,
    maximum: 24 * 60 * 60_000
  },
  /** Travail affiché « en cours » sans aucun programme : on le dit, on n'arrête rien. */
  travailSansProgrammeMs: {
    variable: 'AUTOWIN_ATTENTE_TRAVAIL_SANS_PROGRAMME_MS',
    defaut: 5 * 60_000,
    maximum: 60 * 60_000
  },

  // LES SILENCES ADMIS, là où le CLI ou la suite de tests se tait en travaillant.

  /** Chantier `Workflow` de Claude : un agent qui attend un outil se tait (167 s mesurées). */
  chantierMuetMs: {
    variable: 'AUTOWIN_CHANTIER_SILENCE_MAX_MS',
    defaut: 30 * 60_000,
    maximum: 4 * 60 * 60_000
  },
  /** Surveillance `Monitor` : le CLI la clôt lui-même à 10 min, plus une minute de marge. */
  surveillanceMuetteMs: {
    variable: 'AUTOWIN_CLAUDE_LIMITE_SURVEILLANCE_MS',
    defaut: 11 * 60_000,
    maximum: 2 * 60 * 60_000
  },
  /** Claude a rendu son résultat mais ne sort pas : 7 fois le plus long mesuré (4,1 s). */
  finApresResultatMs: {
    variable: 'AUTOWIN_CLAUDE_FIN_APRES_RESULTAT_MS',
    defaut: 30_000,
    maximum: 10 * 60_000
  },
  /** Suite de tests de l'app : un fichier n'écrit parfois qu'à sa fin, 3 fois le plus long mesuré. */
  suiteDeTestsMuetteMs: {
    variable: 'AUTOWIN_ATTENTE_SUITE_DE_TESTS_MUETTE_MS',
    defaut: 15 * 60_000,
    maximum: 2 * 60 * 60_000
  }
} satisfies Record<string, Seuil>

export type ReglagesAttentes = Record<keyof typeof SEUILS, number>

function lireSeuil(brut: unknown, seuil: Seuil, dire: (message: string) => void): number {
  const lisible = typeof brut === 'number' || (typeof brut === 'string' && brut.trim() !== '')
  const valeur = lisible ? Number(brut) : NaN
  if (Number.isNaN(valeur) || valeur <= 0) return seuil.defaut
  if (valeur <= seuil.maximum) return valeur
  dire(`[attentes] ${seuil.variable}=${valeur} ramené au maximum ${seuil.maximum}`)
  return seuil.maximum
}

/** Valeur vide, nulle, négative ou non numérique : défaut. Valeur énorme : maximum, dit au journal. */
export function lireReglagesAttentes(
  source: Record<string, unknown> = process.env,
  dire: (message: string) => void = (message) => console.warn(message)
): ReglagesAttentes {
  return Object.fromEntries(
    Object.entries(SEUILS).map(([nom, seuil]) => [
      nom,
      lireSeuil(source[seuil.variable], seuil, dire)
    ])
  ) as ReglagesAttentes
}

export const REGLAGES_ATTENTES: Readonly<ReglagesAttentes> = lireReglagesAttentes()
