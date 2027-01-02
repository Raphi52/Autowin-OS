import {
  cleDuTexte,
  estProuvee,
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
 * CE QUE L'UTILISATEUR DÉCIDE PAR-DESSUS LES QUÊTES CALCULÉES : sa quête principale, celles qu'il met
 * de côté, les étapes qu'il lance dans un fil neuf, les idées qu'il garde ou écarte. Rien ici ne déclare
 * un travail fait : comme sur le Board, seule une preuve le fait. Gardé sur ce poste, comme le
 * classement de la liste. Le calcul (`src/main/board/quetes.ts`) n'en sait rien et reste vrai sans lui.
 *
 * Logique PURE : l'heure qu'il est se passe en argument.
 */
export interface ChoixDesQuetes {
  principale?: string
  /** Quête mise de côté → quand. Une activité plus récente la rouvre. */
  rangees: Record<string, number>
  /** `quête|étape` lancée → le fil neuf qui la traite. */
  lancees: Record<string, { fil: string; quand: number }>
  /** Étape ou idée écartée → quand. */
  ecartees: Record<string, number>
  /** Idées gardées, par quête : des étapes à faire. */
  gardees: Record<string, (IdeeDeQuete & { quand: number })[]>
}

export const CLE_CHOIX_DES_QUETES = 'autowin.chat.quetes'
export const CHOIX_VIDE: ChoixDesQuetes = {
  rangees: {},
  lancees: {},
  ecartees: {},
  gardees: {}
}

/** Un fil neuf n'a pas encore de quête tant que son premier tour n'est pas lu : jusque-là, il travaille. */
const DEMARRAGE_DU_FIL_MS = 2 * 60_000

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
    // `finies` : le nom d'avant, quand ce geste déclarait la quête finie sans preuve.
    rangees: dates(lu.rangees ?? lu.finies),
    lancees: Object.fromEntries(
      Object.entries(objet(lu.lancees)).filter(
        (e): e is [string, { fil: string; quand: number }] => {
          const { fil, quand } = objet(e[1])
          return typeof fil === 'string' && typeof quand === 'number'
        }
      )
    ),
    ecartees: dates(lu.ecartees),
    gardees
  }
}

/** Une étape telle qu'elle s'affiche : `parToi` dit qu'elle vient de l'utilisateur. */
export type EtapeAffichee = EtapeDeQuete & {
  parToi?: 'gardee' | 'question'
  /** Traitée dans un autre fil, ouvert d'ici ou par un plan de lots : son état est celui de ce fil. */
  lancee?: boolean
}

export interface QueteAffichee extends Omit<Quete, 'etapes'> {
  etapes: EtapeAffichee[]
  faites: number
  finie: boolean
  /** Mise de côté par l'utilisateur, sans rien dire de ce qui est fait : elle peut se rouvrir. */
  rangee: boolean
}

export interface TableauDesQuetes {
  principale: QueteAffichee | null
  secondaires: QueteAffichee[]
  idees: (IdeeDeQuete & { quete: string; titreDeLaQuete: string })[]
  /** Finies depuis le début du mois. */
  finies: QueteAffichee[]
  /** Mises de côté, tant que rien n'y bouge. */
  rangees: QueteAffichee[]
}

const cleDEtape = (quete: string, etape: string): string => `${quete}|${etape}`

/** L'étape lancée dans un autre fil prend l'état, et la preuve, de la quête que ce fil a ouverte. */
function suivreLeLancement(
  etape: EtapeAffichee,
  lancement: { fil: string; quand: number } | undefined,
  queteDuFil: Quete | undefined,
  maintenant: number
): EtapeAffichee {
  if (!lancement || estProuvee(etape)) return etape
  const suivie = { ...etape, conversationId: lancement.fil, lancee: true }
  const issue = queteDuFil?.etapes.findLast(estVecue)
  if (!queteDuFil || !issue)
    return maintenant - lancement.quand < DEMARRAGE_DU_FIL_MS
      ? { ...suivie, etat: 'en-cours', preuve: 'en-cours', quand: lancement.quand }
      : etape
  const { preuve, constat, quand } = issue
  const reste = queteDuFil.etapes.filter((e) => !estVecue(e))
  if (estProuvee(issue) && reste.length)
    return { ...suivie, etat: reste.some((e) => e.etat === 'a-toi') ? 'a-toi' : 'a-faire' }
  return { ...suivie, etat: issue.etat, preuve, constat, quand }
}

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
  const queteDuFil = (fil: string, sauf: string): Quete | undefined =>
    entree.quetes.find((q) => q.cle !== sauf && q.etapes.some((e) => e.conversationId === fil))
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
      ]
        .filter((e) => estVecue(e) || !choix.ecartees[cleDEtape(q.cle, e.cle)])
        .map((e) => {
          const lancement = choix.lancees[cleDEtape(q.cle, e.cle)]
          const suite = lancement && queteDuFil(lancement.fil, q.cle)
          const suivie = suivreLeLancement(e, lancement, suite, maintenant)
          return !suivie.lancee && e.suivi ? { ...e, ...e.suivi, lancee: true } : suivie
        })
      // La question posée en carte n'est dans aucune rubrique : sans elle, une quête arrêtée là semblerait finie.
      const premiereDuFil = !filsVus.has(q.conversationId)
      filsVus.add(q.conversationId)
      if (
        premiereDuFil &&
        questionEnAttente(q.conversationId) &&
        // Un lot au travail n'empêche pas son chef d'attendre une réponse.
        !etapes.some((e) => e.etat === 'en-cours' && !e.suivi)
      )
        etapes.push({
          cle: 'question',
          titre: entree.texteDeLaQuestion,
          etat: 'a-toi',
          conversationId: q.conversationId,
          parToi: 'question'
        })
      const dernierGeste = Math.max(q.derniere, ...gardees.map((i) => i.quand))
      const rangee = (choix.rangees[q.cle] ?? 0) >= dernierGeste
      // La règle du Board : la dernière demande porte la preuve de celles d'avant.
      const vecues = new Set(q.etapes.filter(estVecue).map((e) => e.cle))
      const derniereDemande = etapes.findLast((e) => vecues.has(e.cle))
      // Écarter ce qui restait n'est pas le faire : la quête n'en devient pas finie.
      const ecartee = q.etapes.some((e) => !estVecue(e) && choix.ecartees[cleDEtape(q.cle, e.cle)])
      const finie =
        !ecartee &&
        !!derniereDemande &&
        estProuvee(derniereDemande) &&
        etapes.every((e) => vecues.has(e.cle) || estProuvee(e))
      const faites = etapes.filter(estProuvee).length
      return { ...q, etapes, faites, rangee, finie }
    })
  const ouvertes = affichees.filter((q) => !q.finie && !q.rangee)
  const principale = ouvertes.find((q) => q.cle === choix.principale) ?? ouvertes[0] ?? null
  const debutDuMois = new Date(maintenant)
  debutDuMois.setDate(1)
  debutDuMois.setHours(0, 0, 0, 0)
  const ideesVues = new Set<string>()
  return {
    principale,
    secondaires: ouvertes.filter((q) => q !== principale),
    idees: affichees.flatMap((q) =>
      q.rangee
        ? []
        : q.idees
            .filter((i) => {
              const connue =
                ideesVues.has(i.cle) ||
                envoyes.has(i.cle) ||
                Boolean(choix.ecartees[cleDEtape(q.cle, i.cle)]) ||
                (choix.gardees[q.cle] ?? []).some((g) => g.cle === i.cle)
              ideesVues.add(i.cle)
              return !connue
            })
            .map((i) => ({ ...i, quete: q.cle, titreDeLaQuete: q.titre }))
    ),
    finies: affichees.filter(
      (q) =>
        q.finie &&
        Math.max(q.derniere, ...q.etapes.map((e) => e.quand ?? 0)) >= debutDuMois.getTime()
    ),
    rangees: affichees.filter((q) => q.rangee && !q.finie)
  }
}

/** Les groupes de la vue « État », dans l'ordre d'affichage : ce qui t'attend d'abord. */
const ETATS_DE_QUETE = ['a-toi', 'en-cours', 'a-reprendre', 'a-verifier', 'a-poursuivre'] as const
type EtatDeQuete = (typeof ETATS_DE_QUETE)[number]

/** Où en est une quête ouverte. Sans étape à venir, ce qui la tient ouverte est un échec ou une preuve absente. */
export function etatDeLaQuete({ etapes }: Pick<QueteAffichee, 'etapes'>): EtatDeQuete {
  const a = (etat: EtapeAffichee['etat']): boolean => etapes.some((e) => e.etat === etat)
  if (a('en-cours')) return 'en-cours'
  if (a('a-toi')) return 'a-toi'
  const derniere = etapes.findLast(estVecue)?.etat
  if (derniere === 'refusee') return 'a-reprendre'
  return !a('a-faire') && derniere === 'sans-preuve' ? 'a-verifier' : 'a-poursuivre'
}

/** Ce qu'un clic sur la quête lance : tout ce qui reste à l'agent, sinon le dernier échec à reprendre. */
export function etapesALancer({ etapes }: Pick<QueteAffichee, 'etapes'>): EtapeAffichee[] {
  if (etapes.some((e) => e.etat === 'en-cours')) return []
  const aFaire = etapes.filter((e) => e.etat === 'a-faire' && !e.lancee)
  if (aFaire.length) return aFaire
  const derniere = etapes.findLast(estVecue)
  return derniere?.etat === 'refusee' && !derniere.lancee ? [derniere] : []
}

/** Ce qu'un clic fait vérifier : l'étape finie sans preuve, sur laquelle la quête s'est arrêtée. */
export const etapeAVerifier = (quete: Pick<QueteAffichee, 'etapes'>): EtapeAffichee | undefined =>
  etatDeLaQuete(quete) === 'a-verifier' ? quete.etapes.findLast(estVecue) : undefined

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
  | { geste: 'principale' | 'ranger' | 'rouvrir'; quete: string }
  | { geste: 'ecarter'; quete: string; etape: string }
  | { geste: 'lancer'; quete: string; etapes: readonly string[]; fil: string }
  | { geste: 'garder'; quete: string; idee: IdeeDeQuete }

export function appliquerLeGeste(
  choix: ChoixDesQuetes,
  g: GesteSurLesQuetes,
  maintenant: number
): ChoixDesQuetes {
  switch (g.geste) {
    case 'principale':
      return { ...choix, principale: g.quete }
    case 'ranger':
      return { ...choix, rangees: { ...choix.rangees, [g.quete]: maintenant } }
    case 'rouvrir':
      return { ...choix, rangees: sans(choix.rangees, g.quete) }
    case 'lancer':
      return {
        ...choix,
        lancees: {
          ...choix.lancees,
          ...Object.fromEntries(
            g.etapes.map((e) => [cleDEtape(g.quete, e), { fil: g.fil, quand: maintenant }])
          )
        }
      }
    case 'ecarter':
      return {
        ...choix,
        ecartees: { ...choix.ecartees, [cleDEtape(g.quete, g.etape)]: maintenant },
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
