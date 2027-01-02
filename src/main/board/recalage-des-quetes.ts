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
  /** La demande a passé un contrôle ; `refusee` : elle a été arrêtée ou refusée. */
  prouvee: boolean
  refusee: boolean
}

type Contenu = Pick<QueteProposee, 'titre' | 'pourquoi' | 'etapes'>
export interface RecalageLu {
  quetes: { id: string; effet: string; extrait: string; contenu: Partial<Contenu> }[]
  neuves: (Contenu & { moment: MomentDuProjet; effort: QueteProposee['effort']; extrait: string })[]
}

export type ChangementDeQuete =
  | { id: string; effet: 'rattachee' | 'finie' | 'inutile' }
  | { id: string; effet: 'changee'; contenu: Partial<Contenu> }

/** Les quêtes que ce fil peut faire bouger : celles à prendre, et les siennes. */
export const recalables = <Q extends QueteARecaler>(quetes: readonly Q[], fil: string): Q[] =>
  quetes.filter((q) => !q.choix || (q.choix === 'prise' && q.adoptee && q.fil === fil))

export function decider(
  lu: RecalageLu,
  message: MessageRecu,
  quetes: readonly QueteARecaler[]
): { changements: ChangementDeQuete[]; neuves: RecalageLu['neuves'] } {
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
    const controlee = message.prouvee || (quete.moment === 'eclaircir' && !message.refusee)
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
  return { changements, neuves }
}

/** `cleDuTexte` s'arrête à 160 caractères : un long message y perdrait sa fin. */
const cleEntiere = (texte: string): string =>
  texte
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .toLowerCase()
