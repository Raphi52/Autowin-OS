import { localeDeLangue, type Langue } from '../../../shared/langue'
import { traduireChatFil } from '../textes-ecrans/chat-fil'
import type { ConversationStateKey } from './chat-view-model'
import {
  GROUPE_DIVERS,
  groupeKaizen,
  type ConversationGroup,
  type ConversationLike
} from './conversation-groups'

/**
 * « MA VUE » : chacun choisit comment sa liste se classe — par état, par projet ou par jour — et l'app
 * s'en souvient. Le même choix classe les fils et les quêtes (`quetes-du-poste.ts`). Le classement par
 * projet vit dans `conversation-groups.ts` ; ce module porte les deux autres, le choix mémorisé, l'onglet
 * ouvert et la date écrite au bout de chaque ligne.
 *
 * Logique PURE : testable sans DOM ; l'heure qu'il est se passe en argument.
 */
export const VUES_DES_FILS = ['etat', 'projet', 'jour'] as const
export type VueDesFils = (typeof VUES_DES_FILS)[number]

export const CLE_VUE_DES_FILS = 'autowin.chat.vueDesFils'

/** Le choix relu du stockage local : tout ce qui n'est pas une vue connue retombe sur l'état. */
export function lireVueDesFils(brut: string | null | undefined): VueDesFils {
  return VUES_DES_FILS.find((vue) => vue === brut) ?? 'etat'
}

/** Ce que la liste montre, au-dessus du classement : les fils, ou les quêtes qu'ils font avancer. */
export const ONGLETS_DE_LA_LISTE = ['fils', 'quetes'] as const
export type OngletDeLaListe = (typeof ONGLETS_DE_LA_LISTE)[number]

export const CLE_ONGLET_DE_LA_LISTE = 'autowin.chat.ongletDeLaListe'

export function lireOngletDeLaListe(brut: string | null | undefined): OngletDeLaListe {
  return ONGLETS_DE_LA_LISTE.find((onglet) => onglet === brut) ?? 'fils'
}

// ———————————————————————————————————————————————————————————————— par état

/** Les groupes de la vue « État », dans l'ordre d'affichage : ce qui t'attend d'abord. */
const ETATS = ['question', 'cours', 'non-lu', 'reprendre', 'a-jour'] as const
export type GroupeDEtat = (typeof ETATS)[number]

const LIBELLE_DE_LETAT = {
  question: 'etat.question',
  cours: 'etat.enCours',
  'non-lu': 'etat.nonLu',
  reprendre: 'vue.aReprendre',
  'a-jour': 'etat.aJour'
} as const satisfies Record<GroupeDEtat, Parameters<typeof traduireChatFil>[0]>

/**
 * Le groupe où l'état d'une ligne la range. Erreur, interruption, arrêt et message resté sans réponse
 * partagent un groupe : les quatre disent la même chose, ce fil ne repartira pas sans toi. La perle de
 * la ligne garde le détail.
 */
const GROUPE_DE_LETAT: Record<ConversationStateKey, GroupeDEtat> = {
  asking: 'question',
  running: 'cours',
  unread: 'non-lu',
  failed: 'reprendre',
  interrupted: 'reprendre',
  cancelled: 'reprendre',
  waiting: 'reprendre',
  completed: 'a-jour',
  empty: 'a-jour'
}

export function groupeDeLEtat(etat: ConversationStateKey): GroupeDEtat {
  return GROUPE_DE_LETAT[etat]
}

/** Les fils par état. Un groupe vide ne s'affiche pas ; l'ordre reçu se garde dans chaque groupe. */
export function grouperParEtat<T extends ConversationLike>(
  fils: readonly T[],
  etatDe: (fil: T) => GroupeDEtat,
  langue: Langue
): ConversationGroup<T>[] {
  const par = new Map<GroupeDEtat, T[]>(ETATS.map((etat) => [etat, []]))
  for (const fil of fils) if (!fil.autoKaizen) par.get(etatDe(fil))?.push(fil)
  return [
    ...ETATS.map((etat): ConversationGroup<T> => ({
      key: `etat-${etat}`,
      label: traduireChatFil(LIBELLE_DE_LETAT[etat], langue),
      kind: 'etat',
      depth: 0,
      items: par.get(etat) ?? []
    })),
    groupeKaizen(fils)
  ].filter((groupe) => groupe.items.length > 0)
}

// ———————————————————————————————————————————————————————————————— par jour

const JOUR_MS = 24 * 60 * 60 * 1000

/** Minuit, heure du poste, du jour qui contient cet instant. */
export function debutDuJour(instant: number): number {
  return new Date(instant).setHours(0, 0, 0, 0)
}

/** Combien de jours de calendrier séparent `date` d'aujourd'hui ; arrondi, pour les jours de 23 et 25 h. */
function joursEcoules(date: number, aujourdhui: number): number {
  return Math.round((debutDuJour(aujourdhui) - debutDuJour(date)) / JOUR_MS)
}

/** En deçà, un nom de jour ne désigne qu'un seul jour : « mardi » n'est pas celui d'avant. */
const JOURS_NOMMES = 7

const formats = new Map<string, Intl.DateTimeFormat>()
function ecrire(date: number, langue: Langue, options: Intl.DateTimeFormatOptions): string {
  const cle = `${langue} ${JSON.stringify(options)}`
  let format = formats.get(cle)
  if (!format) formats.set(cle, (format = new Intl.DateTimeFormat(localeDeLangue(langue), options)))
  return format.format(date)
}

const majuscule = (texte: string): string => texte.charAt(0).toLocaleUpperCase() + texte.slice(1)

/**
 * Le jour où ranger un fil : aujourd'hui, hier, le nom du jour sur une semaine, puis le mois. La clé
 * sert au repli gardé : « Hier » replié reste replié demain, quel que soit le jour qu'il désigne.
 */
function groupeDuJour(
  date: number,
  aujourdhui: number,
  langue: Langue
): { key: string; label: string } {
  if (!(date > 0)) return { key: GROUPE_DIVERS, label: traduireChatFil('groupe.divers', langue) }
  const ecart = joursEcoules(date, aujourdhui)
  if (ecart <= 0) return { key: 'jour-0', label: traduireChatFil('vue.aujourdhui', langue) }
  if (ecart === 1) return { key: 'jour-1', label: traduireChatFil('vue.hier', langue) }
  if (ecart < JOURS_NOMMES)
    return { key: `jour-${ecart}`, label: majuscule(ecrire(date, langue, { weekday: 'long' })) }
  const jour = new Date(date)
  const memeAnnee = jour.getFullYear() === new Date(aujourdhui).getFullYear()
  return {
    key: `mois-${jour.getFullYear()}-${jour.getMonth() + 1}`,
    label: majuscule(
      ecrire(date, langue, { month: 'long', ...(memeAnnee ? {} : { year: 'numeric' }) })
    )
  }
}

/** Les fils par jour, du plus récent au plus ancien. */
export function grouperParJour<T extends ConversationLike>(
  fils: readonly T[],
  dateDe: (fil: T) => number,
  aujourdhui: number,
  langue: Langue
): ConversationGroup<T>[] {
  const par = new Map<string, ConversationGroup<T>>()
  const tries = fils.filter((fil) => !fil.autoKaizen).sort((a, b) => dateDe(b) - dateDe(a))
  for (const fil of tries) {
    const { key, label } = groupeDuJour(dateDe(fil), aujourdhui, langue)
    const groupe = par.get(key)
    if (groupe) groupe.items.push(fil)
    else par.set(key, { key, label, kind: 'jour', depth: 0, items: [fil] })
  }
  return [...par.values(), groupeKaizen(fils)].filter((groupe) => groupe.items.length > 0)
}

// ———————————————————————————————————————————————————————————————— la date d'une ligne

/**
 * La date au bout d'une ligne. Classée par jour, la liste dit déjà le jour : la ligne donne l'heure.
 * Ailleurs, c'est l'ancienneté, en un seul chiffre. Vide si la date est inconnue.
 */
export function dateDeLigne(
  date: number,
  vue: VueDesFils,
  maintenant: number,
  langue: Langue
): string {
  if (!(date > 0)) return ''
  if (vue === 'jour')
    return joursEcoules(date, maintenant) < JOURS_NOMMES
      ? ecrire(date, langue, { hour: '2-digit', minute: '2-digit' })
      : ecrire(date, langue, { day: 'numeric', month: 'short' })
  const minutes = Math.max(0, Math.floor((maintenant - date) / 60_000))
  if (minutes < 60) return traduireChatFil('vue.age.minutes', langue, { n: minutes })
  const heures = Math.floor(minutes / 60)
  if (heures < 24) return traduireChatFil('vue.age.heures', langue, { n: heures })
  const jours = Math.floor(heures / 24)
  if (jours < 31) return traduireChatFil('vue.age.jours', langue, { n: jours })
  return traduireChatFil('vue.age.mois', langue, { n: Math.floor(jours / 30.44) })
}

/** La date entière, pour l'infobulle de la ligne. */
export function dateEntiere(date: number, langue: Langue): string {
  return date > 0 ? ecrire(date, langue, { dateStyle: 'full', timeStyle: 'short' }) : ''
}
