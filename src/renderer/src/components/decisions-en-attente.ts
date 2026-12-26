/**
 * TOUT CE QUI ATTEND UNE DÉCISION DE L'UTILISATEUR, tous fils confondus : la liste que montrent le
 * compteur « À décider » (chat et accueil) et la tuile « Conversations » de l'accueil.
 *
 * SOURCE : les résumés du processus principal (`os:conversations`), recalculés depuis l'historique
 * enregistré. Une question posée il y a dix jours, ou avant un redémarrage, y est donc toujours. Un
 * fil de lot y est un fil comme un autre.
 */
import { useEffect, useSyncExternalStore } from 'react'
import type { AskDecision } from './ask-choices'
import { choisirCollegue } from './chat-collegue-choisi'
import type { Conv } from './chat-view-types'
import { etatDuFil } from './lots-dans-la-liste'
import { deposerOuvertureConversation } from './pending-conversation-open'
import { oublierPositionLecture } from './position-lecture'
import { traceSilentFailure } from './chat-view-outils'

export interface DecisionEnAttente {
  /** Le fil qui attend. */
  id: string
  titre: string
  question: string
  /** Heure de la question (ms depuis l'époque). */
  depuis: number
  /** Les réponses possibles ; absentes, on répond dans le fil. */
  decision?: AskDecision
}

/** Pur : les questions encore ouvertes, la plus ancienne d'abord, une par fil. */
export function decisionsEnAttente(fils: readonly Conv[]): DecisionEnAttente[] {
  const parFil = new Map<string, DecisionEnAttente>()
  for (const fil of fils) {
    // Relu à chaque changement de la liste entière : écarter d'abord les fils sans question.
    if (!fil.lastAssistantAsksUser || fil.inactive) continue
    // La règle de la pastille de la liste : un tour en cours, coupé ou échoué n'est pas une question.
    if (etatDuFil(fil, false, false).key !== 'asking') continue
    const ouverte = fil.questionOuverte
    parFil.set(fil.id, {
      id: fil.id,
      titre: fil.title,
      question: ouverte?.question ?? '',
      depuis: ouverte?.depuis ?? fil.updatedAt,
      ...(ouverte?.decision ? { decision: ouverte.decision } : {})
    })
  }
  return [...parFil.values()].sort((a, b) => a.depuis - b.depuis)
}

// ── La liste partagée : une seule lecture pour le chat et l'accueil, donc un seul nombre ────────

/** Un tour qui écrit rafraîchit la liste en continu : au plus une relecture par seconde. */
export const RELECTURE_MIN_MS = 1000

const AUCUNE: readonly DecisionEnAttente[] = Object.freeze([])
const abonnes = new Set<() => void>()
/** Fil → question dont la réponse est partie : cachée sans attendre que le fil soit enregistré. */
const enEnvoi = new Map<string, string>()
let lues: readonly DecisionEnAttente[] = AUCUNE
/** `useSyncExternalStore` compare les références : refait seulement quand la liste change. */
let instantane: readonly DecisionEnAttente[] = AUCUNE
let demande = 0
let derniereLecture = 0
let minuterie: ReturnType<typeof setTimeout> | null = null
let couperLesEvenements: (() => void) | null = null

const cleDe = (d: DecisionEnAttente): string => `${d.depuis} ${d.question}`

function publier(): void {
  const suivant = lues.filter((d) => enEnvoi.get(d.id) !== cleDe(d))
  if (JSON.stringify(suivant) === JSON.stringify(instantane)) return
  instantane = suivant
  for (const abonne of abonnes) abonne()
}

async function relire(): Promise<readonly DecisionEnAttente[]> {
  // Une lecture lente ne doit pas écraser la plus récente.
  const mienne = ++demande
  derniereLecture = Date.now()
  const fils = (await window.api.conversations()) as Conv[]
  const decisions = decisionsEnAttente(fils)
  if (mienne !== demande) return decisions
  lues = decisions
  publier()
  return decisions
}

function relireBientot(): void {
  if (minuterie) return
  const attente = Math.max(0, derniereLecture + RELECTURE_MIN_MS - Date.now())
  minuterie = setTimeout(() => {
    minuterie = null
    relire().catch((erreur: unknown) => traceSilentFailure('decisions-en-attente', erreur))
  }, attente)
}

/** Abonnés sans liste à eux (l'accueil), et abonnés qui apportent la leur (le chat ouvert). */
let sansListe = 0
let avecListe = 0

/** Lit et suit les changements quand quelqu'un regarde et que le chat ne le fait pas déjà. */
function reglerLaLecture(): void {
  const doitLire = sansListe > 0 && avecListe === 0
  if (doitLire === (couperLesEvenements !== null)) return
  if (!doitLire) {
    couperLesEvenements?.()
    couperLesEvenements = null
    if (minuterie) clearTimeout(minuterie)
    minuterie = null
    return
  }
  if (typeof window.api?.conversations !== 'function') return
  couperLesEvenements =
    window.api.onAppEvent?.((e) => {
      if (e.type === 'refresh' && e.scope === 'conversations') relireBientot()
    }) ?? (() => undefined)
  relire().catch((erreur: unknown) => traceSilentFailure('decisions-en-attente', erreur))
}

function souscrireEtLire(abonne: () => void): () => void {
  abonnes.add(abonne)
  sansListe += 1
  reglerLaLecture()
  return () => {
    abonnes.delete(abonne)
    sansListe -= 1
    reglerLaLecture()
  }
}

function souscrireAvecSaListe(abonne: () => void): () => void {
  abonnes.add(abonne)
  avecListe += 1
  reglerLaLecture()
  return () => {
    abonnes.delete(abonne)
    avecListe -= 1
    reglerLaLecture()
  }
}

/** `fils` : la liste que l'appelant tient déjà à jour ; elle évite de la relire une seconde fois. */
export function useDecisionsEnAttente(fils?: readonly Conv[]): readonly DecisionEnAttente[] {
  useEffect(() => {
    // Vide au montage du chat, le temps de sa première lecture : ne rien effacer d'ici là.
    if (!fils?.length) return
    // Une lecture encore en route est plus ancienne que cette liste.
    demande += 1
    lues = decisionsEnAttente(fils)
    publier()
  }, [fils])
  return useSyncExternalStore(fils ? souscrireAvecSaListe : souscrireEtLire, () => instantane)
}

/** Tests seulement : ce module garde sa liste d'un montage à l'autre. */
export function oublierLesDecisions(): void {
  demande += 1
  lues = instantane = AUCUNE
  derniereLecture = 0
  enEnvoi.clear()
  aRemettre.length = 0
}

// ── La réponse, remise au chat ─────────────────────────────────────────────────────────────────

/** Finit quand le tour lancé par la réponse est fini, ou n'a pas pu partir. */
type EnvoyerAuFil = (conversationId: string, texte: string) => Promise<void>

let envoyer: EnvoyerAuFil | null = null
let monterLeChat: (() => void) | null = null
const aRemettre: Array<(envoyer: EnvoyerAuFil) => void> = []

/** Posé par `ChatView`, qui seul sait envoyer : il reçoit d'abord ce qui l'attendait. */
export function ecouterLesReponses(envoi: EnvoyerAuFil): () => void {
  envoyer = envoi
  for (const remettre of aRemettre.splice(0)) remettre(envoi)
  return () => {
    if (envoyer === envoi) envoyer = null
  }
}

/** Posé par `App` : le chat n'existe pas tant qu'on ne l'a pas ouvert une fois. */
export function quandUneReponseAttendLeChat(monter: () => void): () => void {
  monterLeChat = monter
  return () => {
    if (monterLeChat === monter) monterLeChat = null
  }
}

function remettreAuChat(conversationId: string, texte: string): Promise<void> {
  if (envoyer) return envoyer(conversationId, texte)
  return new Promise((resolve, reject) => {
    aRemettre.push((envoi) => void envoi(conversationId, texte).then(resolve, reject))
    monterLeChat?.()
  })
}

/**
 * Répond à la question, dans SON fil, une seule fois. `false` : rien n'est parti, la question a déjà
 * sa réponse (donnée dans le fil, ou par un premier clic).
 *
 * Rend la main dès que la réponse part ; si l'envoi échoue, la question revient dans la liste.
 */
export async function repondreALaDecision(d: DecisionEnAttente, texte: string): Promise<boolean> {
  const cle = cleDe(d)
  if (enEnvoi.get(d.id) === cle) return false
  enEnvoi.set(d.id, cle)
  publier()
  const rouvrir = (): void => {
    if (enEnvoi.get(d.id) === cle) enEnvoi.delete(d.id)
    publier()
  }
  try {
    // La liste affichée peut avoir une seconde de retard sur le fil.
    const ouvertes = await relire()
    if (!ouvertes.some((autre) => autre.id === d.id && cleDe(autre) === cle)) {
      rouvrir()
      return false
    }
  } catch (erreur) {
    rouvrir()
    throw erreur
  }
  void remettreAuChat(d.id, texte)
    .then(relire)
    .catch((erreur: unknown) => traceSilentFailure('decisions-en-attente', erreur))
    .finally(rouvrir)
  return true
}

/** Ouvre le fil sur sa question, qui est en bas. L'appelant affiche le chat s'il n'y est pas. */
export function ouvrirLeFilDeLaDecision(conversationId: string): void {
  oublierPositionLecture(conversationId)
  choisirCollegue(null)
  // Le chat qui écoute retient l'événement ; sinon la demande attend son montage.
  const personne = window.dispatchEvent(
    new CustomEvent('autowin:open-conversation', { detail: conversationId, cancelable: true })
  )
  if (personne) deposerOuvertureConversation(conversationId)
}
