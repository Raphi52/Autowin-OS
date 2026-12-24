/**
 * LES GÊNES DES AGENTS, telles que Réglages › Diagnostic les affiche : ce que l'app a mesuré (les
 * outils sur lesquels des fils ont buté) et ce qu'un agent a signalé lui-même en une phrase.
 */

/** Longueur maximale d'une gêne signalée, en caractères. */
export const GENE_MAX = 200

/** La période affichée : au-delà, une gêne corrigée sort du classement. */
export const JOURS_DES_GENES = 7

/** Combien de lignes montre chaque liste. */
export const GENES_AFFICHEES = 5

export interface GeneMesuree {
  outil: string
  /** Nombre de fils qui ont buté sur cet outil. */
  fils: number
  /** L'erreur vue dans le plus de fils, telle que le registre la garde (abrégée, en minuscules). */
  message: string
}

export interface GeneSignalee {
  gene: string
  conversationId: string
  /** Date ISO du dernier signalement. */
  derniereFois: string
}

export interface GenesDesAgents {
  mesurees: GeneMesuree[]
  signalees: GeneSignalee[]
}
