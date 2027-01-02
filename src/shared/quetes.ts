/**
 * LES QUÊTES : le travail de tous les fils, en checklists. Partagé par le calcul
 * (`src/main/board/quetes.ts`), le pont et le panneau.
 *
 * Rien ne s'y saisit : une quête est une fiche de demande, une étape cochée est une demande prouvée, et
 * ce qui reste vient de la clôture de la dernière réponse. Une liste tenue par l'agent lui-même
 * dépendrait de sa bonne volonté ; celle-ci suit le travail même quand il n'y pense pas.
 */

/**
 * `faite` : finie et prouvée. `sans-preuve` : finie, rien ne l'a vérifiée. `refusee` : arrêtée ou
 * refusée, à reprendre. `a-faire` : annoncée par l'agent. `a-toi` : elle attend l'utilisateur.
 */
export type EtatDEtape = 'faite' | 'sans-preuve' | 'en-cours' | 'refusee' | 'a-faire' | 'a-toi'

/** Ce qui justifie l'état d'une étape vécue ; l'écran en écrit les mots. */
export type NatureDePreuve =
  | 'tests'
  | 'controle'
  | 'reponse'
  | 'aucune'
  | 'rouge'
  | 'interrompue'
  | 'reprise'
  | 'en-cours'
  | 'plan'

export interface EtapeDeQuete {
  /** Stable d'un calcul à l'autre : la demande pour une étape vécue, son texte pour une étape à venir. */
  cle: string
  titre: string
  /** Le texte entier, quand `titre` en est un raccourci. */
  texte?: string
  etat: EtatDEtape
  preuve?: NatureDePreuve
  /** Le constat brut de la carte : « npm test → exit 0 ». */
  constat?: string
  /** Le message envoyé, replié par `cleDuTexte` : reconnaît une idée dont l'utilisateur a envoyé le texte. */
  message?: string
  /** Fin d'une étape vécue, apparition d'une étape à venir (ms epoch). */
  quand?: number
  conversationId: string
  detail?: DetailDEtape
  /** Étape à venir dont un lot, un plan ou un autre fil s'occupe déjà : rien à lancer. */
  suivi?: SuiviDEtape
}

/** Où en est le travail qui traite l'étape, et dans quel fil le voir. */
export interface SuiviDEtape {
  etat: 'en-cours' | 'faite'
  preuve: NatureDePreuve
  conversationId: string
  quand?: number
}

/** De quoi dire le pourquoi et le comment d'une étape, avec ce que le fil a vraiment écrit. */
export interface DetailDEtape {
  /** Étape vécue : les mots de l'utilisateur. */
  demande?: string
  /** Étape vécue : ce que la réponse dit avoir fait. */
  fait?: string[]
  /** Étape à venir : la demande qui l'a laissée, et où elle en était. */
  origine?: string
  situation?: string
}

export interface IdeeDeQuete {
  cle: string
  texte: string
  conversationId: string
}

export interface Quete {
  /** La fiche de la demande (`conv-12/slug/RUN.md`), ou le fil tant que son premier tour n'est pas rangé. */
  cle: string
  titre: string
  projet: string
  /** Le fil de la dernière demande : là où reprendre. */
  conversationId: string
  /** Les étapes vécues, de la plus ancienne à la plus récente, puis celles à venir. */
  etapes: EtapeDeQuete[]
  idees: IdeeDeQuete[]
  /** Dernier signe de vie (ms epoch). */
  derniere: number
}

export const estVecue = (etape: EtapeDeQuete): boolean =>
  etape.etat !== 'a-faire' && etape.etat !== 'a-toi'

/** Comme sur le Board : seule une preuve compte. Fini sans vérification reste à vérifier. */
export const estProuvee = (etape: EtapeDeQuete): boolean => etape.etat === 'faite'

/** Deux écritures du même texte ont la même clé : accents, casse et ponctuation ne comptent pas. */
export const cleDuTexte = (texte: string): string =>
  texte
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
    .slice(0, 160)

/** Le message qui fait vérifier UNE demande de son fil (`skills/check/SKILL.md`) ; `/check` seul vise la dernière. */
export const messageDeVerification = (demande: string): string => `/check « ${demande} »`

const VERIFICATION = /^\s*\/check(?:\s+«\s*([\s\S]+?)\s*»)?\s*$/u

/** La demande qu'un message fait vérifier, `''` pour la dernière du fil, `null` si ce n'est pas un `/check`. */
export function demandeAVerifier(message: string): string | null {
  const lu = VERIFICATION.exec(message)
  return lu && (lu[1] ?? '')
}
