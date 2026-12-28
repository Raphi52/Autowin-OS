/**
 * Les seuils des attentes, tous ici. Ce fichier n'importe rien : tout module peut le lire sans cycle.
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
  /** Commande sans sortie, ni processeur, ni disque : figée au-delà. */
  commandeFigeeMs: {
    variable: 'AUTOWIN_ATTENTE_COMMANDE_FIGEE_MS',
    defaut: 2 * 60_000,
    maximum: 20 * 60_000
  },
  /** Modèle muet, aucun outil ouvert : figé au-delà. */
  modeleMuetMs: {
    variable: 'AUTOWIN_ATTENTE_MODELE_MUET_MS',
    defaut: 4 * 60_000,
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
