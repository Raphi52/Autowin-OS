/**
 * LE CHEMIN D'UN PROJET : ses prochaines quêtes, dans l'ordre où un bon projet se construit, trouvées par
 * un modèle qui l'a étudié. Partagé par l'étude et l'enchaînement (`src/main/board/`), le pont et l'écran.
 *
 * Distinct de `quetes.ts`, qui projette le travail DÉJÀ demandé, sans modèle.
 */

export const EFFORTS = ['court', 'moyen', 'long'] as const
export type EffortDeQuete = (typeof EFFORTS)[number]

/**
 * L'ordre d'un projet bien mené. Un besoin flou coûte des dizaines de retouches s'il se découvre après le
 * code : on l'éclaircit donc d'abord. Le dernier moment n'est pas dû, c'est ce que personne n'attendait.
 */
export const MOMENTS = [
  'eclaircir',
  'bases',
  'coeur',
  'solidite',
  'finition',
  'depassement'
] as const
export type MomentDuProjet = (typeof MOMENTS)[number]

/** Où en est une quête lancée. `a-toi` : son fil attend l'utilisateur. `bloquee` : relancée en vain. */
export type EtatDuSuivi = 'en-cours' | 'a-toi' | 'bloquee'

export interface QueteProposee {
  id: string
  titre: string
  moment: MomentDuProjet
  /** Ce que l'étude a vu, et ce que la quête change pour ceux qui se servent du projet. */
  pourquoi: string
  etapes: string[]
  /** Le pourquoi et le comment de chaque étape, au même rang ; absent des études qui ne les donnaient pas. */
  details?: { pourquoi: string; comment: string }[]
  effort: EffortDeQuete
  /** Les quêtes dont le résultat lui est nécessaire ; les autres peuvent se mener en même temps. */
  apres?: string[]
  /** Elle rompt avec ce que le projet fait aujourd'hui. */
  audacieuse?: true
  /** L'endroit du projet qui l'a inspirée, relu avant de la garder ; absent quand elle vient d'un message. */
  preuve?: { fichier: string; citation: string }
  /** Les mots de l'utilisateur qui l'ont fait naître, dans un fil ordinaire. */
  demande?: { fil: string; extrait: string }
  /** Une étape que l'app pose elle-même : montrer l'allure, ou essayer le projet avant de le dire fini. */
  sorte?: 'allure' | 'recette'
  /** Les promesses de `PROJET.md` qu'elle sert : R1, R2… */
  promesses?: string[]
  /** Elle est lancée, ou un fil ordinaire s'en est chargé : son fil, et où il en est. */
  suivi?: { fil: string; etat: EtatDuSuivi }
}

/** Un projet du poste, son chemin, et où en est son étude. */
export interface ProjetAQuetes {
  /** Son dossier : la clé de groupe de la liste des fils. */
  cle: string
  libelle: string
  /** La meilleure version de ce projet, en une phrase : ce que visent ses quêtes. */
  ideal?: string
  /** Dans l'ordre à suivre : les quêtes lancées, puis les suivantes. */
  quetes: QueteProposee[]
  finies: number
  /** Ses quêtes se lancent sans clic, ensemble quand elles sont indépendantes. */
  enchaine: boolean
  /**
   * Plus rien à faire avant les idées en plus. Un projet qui a des promesses n'y arrive qu'après sa
   * recette ; les autres, quand l'étude ne trouve plus rien.
   */
  abouti: boolean
  /** Les promesses que seul l'utilisateur peut essayer. */
  aEssayer?: number
  etude: 'jamais' | 'attente' | 'en-cours' | 'faite' | 'echec'
  etudieLe?: number
}

/** Les idées en plus sont un goût, pas un dû : seul l'utilisateur les lance. */
export const seLanceSeule = (quete: Pick<QueteProposee, 'moment'>): boolean =>
  quete.moment !== 'depassement'
