import {
  cleDuTexte,
  estCochee,
  estVecue,
  type EtapeDeQuete,
  type IdeeDeQuete,
  type Quete
} from '../../../shared/quetes'
import type { Langue } from '../../../shared/langue'
import { traduireQuetes } from '../textes-ecrans/quetes'
import { grouperConversations, ordonnerGroupes } from './conversation-groups'
import { grouperParJour, type VueDesFils } from './vue-des-fils'

/**
 * CE QUE L'UTILISATEUR DÉCIDE PAR-DESSUS LES QUÊTES CALCULÉES : sa quête principale, celles qu'il
 * déclare finies, les étapes qu'il coche, les idées qu'il garde ou écarte. Gardé sur ce poste, comme le
 * classement de la liste. Le calcul (`src/main/board/quetes.ts`) n'en sait rien et reste vrai sans lui.
 *
 * Logique PURE : l'heure qu'il est se passe en argument.
 */
export interface ChoixDesQuetes {
  principale?: string
  /** Quête déclarée finie → quand. Une activité plus récente la rouvre. */
  finies: Record<string, number>
  /** `quête|étape` cochée à la main → quand. */
  cochees: Record<string, number>
  /** Étape ou idée écartée → quand. */
  ecartees: Record<string, number>
  /** Idées gardées, par quête : des étapes à faire. */
  gardees: Record<string, (IdeeDeQuete & { quand: number })[]>
}

export const CLE_CHOIX_DES_QUETES = 'autowin.chat.quetes'
export const CHOIX_VIDE: ChoixDesQuetes = { finies: {}, cochees: {}, ecartees: {}, gardees: {} }

const objet = (valeur: unknown): Record<string, unknown> =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : {}
const dates = (valeur: unknown): Record<string, number> =>
  Object.fromEntries(
    Object.entries(objet(valeur)).filter((e): e is [string, number] => typeof e[1] === 'number')
  )

/** Le choix relu du stockage local ; ce qui est illisible est ignoré, jamais fatal. */
export function lireChoixDesQuetes(brut: string | null | undefined): ChoixDesQuetes {
  let lu: Record<string, unknown> = {}
  try {
    lu = objet(JSON.parse(brut || '{}'))
  } catch {
    return CHOIX_VIDE
  }
  const gardees: ChoixDesQuetes['gardees'] = {}
  for (const [quete, idees] of Object.entries(objet(lu.gardees)))
    if (Array.isArray(idees))
      gardees[quete] = idees.filter(
        (i) =>
          typeof i?.cle === 'string' &&
          typeof i.texte === 'string' &&
          typeof i.conversationId === 'string' &&
          typeof i.quand === 'number'
      )
  return {
    ...(typeof lu.principale === 'string' ? { principale: lu.principale } : {}),
    finies: dates(lu.finies),
    cochees: dates(lu.cochees),
    ecartees: dates(lu.ecartees),
    gardees
  }
}

/** Une étape telle qu'elle s'affiche : `parToi` dit que la coche, ou l'étape, vient de l'utilisateur. */
export type EtapeAffichee = EtapeDeQuete & { parToi?: 'cochee' | 'gardee' | 'question' }

export interface QueteAffichee extends Omit<Quete, 'etapes'> {
  etapes: EtapeAffichee[]
  faites: number
  finie: boolean
  /** Finie parce que l'utilisateur l'a dit : elle peut se rouvrir. */
  finieParToi: boolean
}

export interface TableauDesQuetes {
  principale: QueteAffichee | null
  secondaires: QueteAffichee[]
  idees: (IdeeDeQuete & { quete: string; titreDeLaQuete: string })[]
  /** Finies depuis le début du mois. */
  finies: QueteAffichee[]
}

const cleDeCoche = (quete: string, etape: string): string => `${quete}|${etape}`

/** Applique les choix de l'utilisateur et répartit les quêtes dans les quatre parties du panneau. */
export function tableauDesQuetes(entree: {
  quetes: readonly Quete[]
  choix: ChoixDesQuetes
  /** Les fils de lots : leur travail est celui de leur chef, jamais une quête à part. */
  estUnLot: (conversationId: string) => boolean
  /** Le fil attend une réponse de l'utilisateur. */
  questionEnAttente: (conversationId: string) => boolean
  texteDeLaQuestion: string
  maintenant: number
}): TableauDesQuetes {
  const { choix, estUnLot, questionEnAttente, maintenant } = entree
  const envoyes = new Set(entree.quetes.flatMap((q) => q.etapes.map((e) => e.message)))
  const filsVus = new Set<string>()
  const affichees = entree.quetes
    .filter((q) => q.etapes.some((e) => estVecue(e) && !estUnLot(e.conversationId)))
    .map((q): QueteAffichee => {
      const gardees = (choix.gardees[q.cle] ?? []).filter((i) => !envoyes.has(i.cle))
      const etapes: EtapeAffichee[] = [
        ...q.etapes,
        ...gardees
          .filter((i) => !q.etapes.some((e) => e.cle === i.cle))
          .map((i): EtapeAffichee => ({
            cle: i.cle,
            titre: i.texte,
            etat: 'a-faire',
            quand: i.quand,
            conversationId: i.conversationId,
            parToi: 'gardee'
          }))
      ].flatMap((e): EtapeAffichee[] => {
        if (estVecue(e)) return [e]
        const cle = cleDeCoche(q.cle, e.cle)
        if (choix.ecartees[cle]) return []
        const quand = choix.cochees[cle]
        return [quand ? { ...e, etat: 'faite', quand, parToi: 'cochee' } : e]
      })
      // La question posée en carte n'est dans aucune rubrique : sans elle, une quête arrêtée là semblerait finie.
      const premiereDuFil = !filsVus.has(q.conversationId)
      filsVus.add(q.conversationId)
      if (
        premiereDuFil &&
        questionEnAttente(q.conversationId) &&
        !etapes.some((e) => e.etat === 'en-cours')
      )
        etapes.push({
          cle: 'question',
          titre: entree.texteDeLaQuestion,
          etat: 'a-toi',
          conversationId: q.conversationId,
          parToi: 'question'
        })
      const dernierGeste = Math.max(q.derniere, ...gardees.map((i) => i.quand))
      const finieParToi = (choix.finies[q.cle] ?? 0) >= dernierGeste
      const faites = etapes.filter(estCochee).length
      return { ...q, etapes, faites, finieParToi, finie: finieParToi || faites === etapes.length }
    })
  const ouvertes = affichees.filter((q) => !q.finie)
  const principale = ouvertes.find((q) => q.cle === choix.principale) ?? ouvertes[0] ?? null
  const debutDuMois = new Date(maintenant)
  debutDuMois.setDate(1)
  debutDuMois.setHours(0, 0, 0, 0)
  const ideesVues = new Set<string>()
  return {
    principale,
    secondaires: ouvertes.filter((q) => q !== principale),
    idees: affichees.flatMap((q) =>
      q.finieParToi
        ? []
        : q.idees
            .filter((i) => {
              const connue =
                ideesVues.has(i.cle) ||
                envoyes.has(i.cle) ||
                Boolean(choix.ecartees[cleDeCoche(q.cle, i.cle)]) ||
                (choix.gardees[q.cle] ?? []).some((g) => g.cle === i.cle)
              ideesVues.add(i.cle)
              return !connue
            })
            .map((i) => ({ ...i, quete: q.cle, titreDeLaQuete: q.titre }))
    ),
    finies: affichees.filter((q) => q.finie && q.derniere >= debutDuMois.getTime())
  }
}

/** Les groupes de la vue « État », dans l'ordre d'affichage : ce qui t'attend d'abord. */
const ETATS_DE_QUETE = ['a-toi', 'en-cours', 'a-reprendre', 'a-poursuivre'] as const
type EtatDeQuete = (typeof ETATS_DE_QUETE)[number]

/** Où en est une quête ouverte. Sans étape à venir, ce qui la tient ouverte est un échec à reprendre. */
export function etatDeLaQuete({ etapes }: Pick<QueteAffichee, 'etapes'>): EtatDeQuete {
  const a = (etat: EtapeAffichee['etat']): boolean => etapes.some((e) => e.etat === etat)
  if (a('en-cours')) return 'en-cours'
  if (a('a-toi')) return 'a-toi'
  if (!a('a-faire') || etapes.filter(estVecue).at(-1)?.etat === 'refusee') return 'a-reprendre'
  return 'a-poursuivre'
}

export interface GroupeDeQuetes {
  cle: string
  nom: string
  quetes: QueteAffichee[]
}

/** Les quêtes rangées par le classement de la liste, celui des fils. L'ordre reçu se garde dans chaque groupe. */
export function grouperLesQuetes(
  quetes: readonly QueteAffichee[],
  vue: VueDesFils,
  maintenant: number,
  langue: Langue
): GroupeDeQuetes[] {
  if (vue === 'etat')
    return ETATS_DE_QUETE.map((etat) => ({
      cle: etat,
      nom: traduireQuetes(`groupe.${etat}`, langue),
      quetes: quetes.filter((q) => etatDeLaQuete(q) === etat)
    })).filter((groupe) => groupe.quetes.length > 0)
  const entrees = quetes.map((quete) => ({ id: quete.cle, categorie: quete.projet, quete }))
  const groupes =
    vue === 'jour'
      ? grouperParJour(entrees, (e) => e.quete.derniere, maintenant, langue)
      : ordonnerGroupes(
          grouperConversations(entrees, undefined, langue),
          (groupe) => groupe.items[0].quete.derniere,
          'desc'
        )
  return groupes.map(({ key, label, items }) => ({
    cle: key,
    nom: label,
    quetes: items.map((e) => e.quete)
  }))
}

const sans = <T>(table: Record<string, T>, cle: string): Record<string, T> =>
  Object.fromEntries(Object.entries(table).filter(([c]) => c !== cle))

export type GesteSurLesQuetes =
  | { geste: 'principale' | 'terminer' | 'rouvrir'; quete: string }
  | { geste: 'cocher' | 'decocher' | 'ecarter'; quete: string; etape: string }
  | { geste: 'garder'; quete: string; idee: IdeeDeQuete }

export function appliquerLeGeste(
  choix: ChoixDesQuetes,
  g: GesteSurLesQuetes,
  maintenant: number
): ChoixDesQuetes {
  switch (g.geste) {
    case 'principale':
      return { ...choix, principale: g.quete }
    case 'terminer':
      return { ...choix, finies: { ...choix.finies, [g.quete]: maintenant } }
    case 'rouvrir':
      return { ...choix, finies: sans(choix.finies, g.quete) }
    case 'cocher':
      return {
        ...choix,
        cochees: { ...choix.cochees, [cleDeCoche(g.quete, g.etape)]: maintenant }
      }
    case 'decocher':
      return { ...choix, cochees: sans(choix.cochees, cleDeCoche(g.quete, g.etape)) }
    case 'ecarter':
      return {
        ...choix,
        ecartees: { ...choix.ecartees, [cleDeCoche(g.quete, g.etape)]: maintenant },
        gardees: {
          ...choix.gardees,
          [g.quete]: (choix.gardees[g.quete] ?? []).filter((i) => i.cle !== g.etape)
        }
      }
    case 'garder': {
      const { cle, texte, conversationId } = g.idee
      const deja = (choix.gardees[g.quete] ?? []).filter((i) => i.cle !== cle)
      return {
        ...choix,
        gardees: {
          ...choix.gardees,
          [g.quete]: [...deja, { cle: cleDuTexte(cle), texte, conversationId, quand: maintenant }]
        }
      }
    }
  }
}
