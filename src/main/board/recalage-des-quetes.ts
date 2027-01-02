/**
 * LE CHEMIN SUIT CE QUE L'UTILISATEUR DEMANDE : après un message dans n'importe quel fil du projet, un
 * petit modèle dit ce qu'il change aux quêtes, et ce module décide ce qu'on en garde. Sans effet :
 * `quetes-proposees.ts` guette les fils, appelle et garde.
 *
 * Un petit modèle se trompe parfois. Il ne peut donc ni finir une quête que rien ne prouve, ni en ajouter,
 * changer ou retirer une sans recopier les mots de l'utilisateur qui le demandent.
 */
import { cleDuTexte } from '../../shared/quetes'
import type { MomentDuProjet, QueteProposee } from '../../shared/quetes-proposees'

/** Au-delà, un message en ajoute plus qu'il n'en demande vraiment. */
const NEUVES_PAR_MESSAGE = 2
/** Trop court pour montrer une intention : « oui » justifierait n'importe quoi. */
const EXTRAIT_MIN = 8

/** Ce qu'une quête gardée montre à ce module. */
export interface QueteARecaler extends QueteProposee {
  choix?: string
  fil?: string
  /** Rattachée à un fil que l'utilisateur menait déjà, et non lancée par l'app. */
  adoptee?: boolean
}

export interface MessageRecu {
  fil: string
  texte: string
  /** `debut` : l'agent commence. `fin` : il a répondu. */
  passe: 'debut' | 'fin'
  /** Quand il l'a écrit. */
  ts: number
  /** La demande a passé un contrôle ; `refusee` : elle a été arrêtée ou refusée. */
  prouvee: boolean
  refusee: boolean
  /** La fiche du projet est-elle prête ? Absent : ce projet n'a pas de fiche à contrôler. */
  eclairci?: boolean
  /** Les promesses qui attendent son essai : son oui ne vaut que pour elles. */
  aEssayer?: readonly string[]
}

type Contenu = Pick<QueteProposee, 'titre' | 'pourquoi' | 'etapes' | 'details'>
export interface RecalageLu {
  quetes: { id: string; effet: string; extrait: string; contenu: Partial<Contenu> }[]
  neuves: (Contenu & {
    moment: MomentDuProjet
    effort: QueteProposee['effort']
    extrait: string
    /** Ce souhait dit en « geste → ce qu'on voit », pour la fiche du projet. */
    promesse?: string
  })[]
  /** Une promesse de la fiche qu'il a changée, ou retirée quand `texte` manque. */
  promesses?: { id: string; texte?: string; extrait: string }[]
  /** Ce qu'il dit avoir essayé lui-même. */
  essais?: { id: string; marche: boolean; vu: string; extrait: string }[]
}

export type ChangementDeQuete =
  | { id: string; effet: 'rattachee' | 'finie' | 'inutile' }
  | { id: string; effet: 'changee'; contenu: Partial<Contenu> }

/** Les quêtes que ce fil peut faire bouger : celles à prendre, et les siennes. */
export const recalables = <Q extends QueteARecaler>(quetes: readonly Q[], fil: string): Q[] =>
  // Les étapes posées par l'app se finissent sur un constat, jamais sur ce qu'un message en laisse croire.
  quetes.filter(
    (q) => !q.sorte && (!q.choix || (q.choix === 'prise' && q.adoptee && q.fil === fil))
  )

export function decider(
  lu: RecalageLu,
  message: MessageRecu,
  quetes: readonly QueteARecaler[]
): Required<Omit<RecalageLu, 'quetes'>> & { changements: ChangementDeQuete[] } {
  const dit = cleEntiere(message.texte)
  const demande = (extrait: string): boolean => {
    const cle = cleEntiere(extrait)
    return cle.length >= EXTRAIT_MIN && dit.includes(cle)
  }
  const permises = new Map(recalables(quetes, message.fil).map((q) => [q.id, q]))
  const changements: ChangementDeQuete[] = []
  for (const { id, effet, extrait, contenu } of lu.quetes) {
    const quete = permises.get(id)
    if (!quete) continue
    // Une réponse du modèle ne vaut qu'une fois par quête.
    permises.delete(id)
    const controlee =
      quete.moment === 'eclaircir'
        ? !message.refusee && message.eclairci !== false
        : message.prouvee
    if (effet === 'finie' && message.passe === 'fin' && controlee)
      changements.push({ id, effet: 'finie' })
    else if (effet === 'finie' || effet === 'commencee')
      changements.push({ id, effet: 'rattachee' })
    else if (effet === 'inutile' && demande(extrait)) changements.push({ id, effet })
    else if (effet === 'changee' && demande(extrait) && Object.keys(contenu).length)
      changements.push({ id, effet, contenu })
  }
  const connues = new Set(quetes.map((q) => cleDuTexte(q.titre)))
  const neuves = lu.neuves
    // Au départ du tour, l'agent s'occupe peut-être déjà de ce qui semble rester à faire.
    .filter(
      (q) => message.passe === 'fin' && demande(q.extrait) && !connues.has(cleDuTexte(q.titre))
    )
    .slice(0, NEUVES_PAR_MESSAGE)
  // Comme les neuves : en cours de tour, l'agent écrit peut-être déjà dans la fiche.
  const fin = message.passe === 'fin'
  const promesses = (lu.promesses ?? []).filter((p) => fin && demande(p.extrait))
  const essais = (lu.essais ?? []).filter(
    (e) => fin && demande(e.extrait) && (!e.marche || message.aEssayer?.includes(e.id))
  )
  return { changements, neuves, promesses, essais }
}

/** `cleDuTexte` s'arrête à 160 caractères : un long message y perdrait sa fin. */
const cleEntiere = (texte: string): string =>
  texte
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
