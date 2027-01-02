/**
 * LE GUIDE D'UN PROJET : où il en est, ce qui s'y passe et qui a la main, en une ligne. Composé depuis
 * sa fiche (`PROJET.md`) et son chemin. Sans accès disque ni mots d'écran : chaque situation est un code,
 * traduit par `textes-ecrans/guide-du-projet.ts`.
 */
import type { EtatDePromesse, FicheDuProjet } from './fiche-projet'

export const MOMENTS_DU_GUIDE = [
  'eclaircir',
  'bases',
  'coeur',
  'solidite',
  'finition',
  'depassement'
] as const
export type MomentDuGuide = (typeof MOMENTS_DU_GUIDE)[number]

/** Ce que le guide lit d'un projet suivi par l'onglet Quêtes : un projet de cet onglet convient tel quel. */
export interface EtatDuChemin {
  cle: string
  quetes: readonly {
    titre: string
    moment: MomentDuGuide
    suivi?: { fil: string; etat: 'en-cours' | 'a-toi' | 'bloquee' }
  }[]
  finies: number
  enchaine: boolean
  /** Plus rien à faire avant les idées en plus. */
  abouti: boolean
  etude: 'jamais' | 'attente' | 'en-cours' | 'faite' | 'echec'
}

/** Ce que chaque situation demande à l'utilisateur ; `rien` : Autowin a la main. */
export const MAIN_PAR_SITUATION = {
  travaille: 'rien',
  question: 'repondre',
  bloquee: 'debloquer',
  etude: 'rien',
  'etude-ratee': 'quetes',
  'va-lancer': 'rien',
  prete: 'quetes',
  'promesse-a-essayer': 'essayer',
  'promesses-ouvertes': 'dire',
  parcouru: 'rien',
  'sans-suite': 'dire'
} as const
export type SituationDuGuide = keyof typeof MAIN_PAR_SITUATION
export type MainDuGuide = (typeof MAIN_PAR_SITUATION)[SituationDuGuide]

export interface EtapeDuGuide {
  moment: MomentDuGuide
  etat: 'fait' | 'ici' | 'apres'
  quetes: string[]
}

export interface GuideDuProjet {
  cle: string
  /** Absent tant qu'aucune quête ne dit où en est le projet. */
  rang?: number
  total: number
  moment?: MomentDuGuide
  situation: SituationDuGuide
  /** La quête ou la promesse dont parle la situation. */
  sujet: string
  main: MainDuGuide
  /** Le fil où agir, quand ce n'est pas celui qu'on regarde. */
  autreFil?: string
  etapes: EtapeDuGuide[]
  promesses: { id: string; texte: string; etat: EtatDePromesse }[]
  essayable: boolean
}

export const peutSEssayer = (fiche: FicheDuProjet | null): boolean =>
  fiche !== null && Boolean(fiche.essai.commande || fiche.essai.adresse || fiche.essai.fichier)

type QueteDuChemin = EtatDuChemin['quetes'][number]

/** La quête dont la ligne parle : celle qui attend l'utilisateur passe avant celles qui avancent seules. */
function queteDuMoment(quetes: readonly QueteDuChemin[]): QueteDuChemin | undefined {
  for (const etat of ['a-toi', 'bloquee', 'en-cours'] as const) {
    const trouvee = quetes.find((quete) => quete.suivi?.etat === etat)
    if (trouvee) return trouvee
  }
  return quetes[0]
}

const SITUATION_DU_SUIVI = {
  'a-toi': 'question',
  bloquee: 'bloquee',
  'en-cours': 'travaille'
} as const

function situer(
  fiche: FicheDuProjet | null,
  chemin: EtatDuChemin,
  quete: QueteDuChemin | undefined
): { situation: SituationDuGuide; sujet: string } {
  const sujet = quete?.titre ?? ''
  if (quete?.suivi) return { situation: SITUATION_DU_SUIVI[quete.suivi.etat], sujet }
  if (chemin.etude === 'en-cours' || chemin.etude === 'attente')
    return { situation: 'etude', sujet }
  if (chemin.abouti) {
    // Un chemin parcouru ne vaut pas un projet fini : une promesse sans preuve passe d'abord.
    const aEssayer = fiche?.promesses.find((p) => p.etat === 'a-essayer')
    if (aEssayer) return { situation: 'promesse-a-essayer', sujet: aEssayer.texte }
    const ouverte = fiche?.promesses.find((p) => p.etat === 'a-faire')
    return ouverte
      ? { situation: 'promesses-ouvertes', sujet: ouverte.texte }
      : { situation: 'parcouru', sujet }
  }
  // Une idée en plus est un goût : seul l'utilisateur la lance, même quand le chemin s'enchaîne.
  if (quete)
    return {
      situation: chemin.enchaine && quete.moment !== 'depassement' ? 'va-lancer' : 'prete',
      sujet
    }
  return { situation: chemin.etude === 'echec' ? 'etude-ratee' : 'sans-suite', sujet }
}

/** `null` : ce projet ne suit pas de chemin, rien ne s'affiche. */
export function composerLeGuide(
  fiche: FicheDuProjet | null,
  chemin: EtatDuChemin | null | undefined,
  fil: string
): GuideDuProjet | null {
  if (!chemin) return null
  if (chemin.etude === 'jamais' && !chemin.quetes.length && !chemin.finies) return null
  const quete = queteDuMoment(chemin.quetes)
  const ici = quete ? MOMENTS_DU_GUIDE.indexOf(quete.moment) : undefined
  const { situation, sujet } = situer(fiche, chemin, quete)
  const main = MAIN_PAR_SITUATION[situation]
  const filDeLaQuete = quete?.suivi?.fil
  return {
    cle: chemin.cle,
    total: MOMENTS_DU_GUIDE.length,
    ...(quete && ici !== undefined ? { rang: ici + 1, moment: quete.moment } : {}),
    situation,
    sujet,
    main,
    ...(filDeLaQuete && filDeLaQuete !== fil ? { autreFil: filDeLaQuete } : {}),
    etapes: MOMENTS_DU_GUIDE.map((moment, i) => {
      const quetes = chemin.quetes.filter((q) => q.moment === moment).map((q) => q.titre)
      const avant = ici !== undefined ? i < ici : chemin.abouti && moment !== 'depassement'
      return {
        moment,
        quetes,
        etat: avant && !quetes.length ? 'fait' : avant || i === ici ? 'ici' : 'apres'
      }
    }),
    promesses: (fiche?.promesses ?? []).map(({ id, texte, etat }) => ({ id, texte, etat })),
    essayable: peutSEssayer(fiche)
  }
}

/** L'essai du projet d'un fil, poussé du principal vers l'écran. */
export interface EtatDeLEssai {
  /**
   * `accord` : rien n'est lancé, l'utilisateur doit accepter `aAccepter`. `ouvert` : le projet tourne ou
   * son fichier est montré. `termine` : la commande est allée au bout, sans rien à montrer.
   */
  statut: 'arrete' | 'accord' | 'demarre' | 'ouvert' | 'termine' | 'echec'
  /** Mot pour mot ce qui sera lancé ou ouvert, et où. */
  aAccepter?: string
  dossier?: string
  /** La page à montrer dans le navigateur du fil. */
  adresse?: string
  /** Un processus est encore là : il y a quelque chose à arrêter. */
  tourne: boolean
  /** `muet` : la commande tourne, mais l'adresse annoncée ne répond pas. */
  raison?: 'commande' | 'muet' | 'fichier' | 'illisible'
  commande?: string
  code?: number | null
  lignes: string[]
}

/** Ce que l'écran reçoit pour un fil. */
export interface LectureDuGuide {
  fiche: FicheDuProjet | null
  chemin: EtatDuChemin | null
  essai: EtatDeLEssai
}
