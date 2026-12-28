/**
 * CARTE DES BESOINS — le calcul du lot 1 (2026-10-22).
 *
 * Il tourne dans le processus PRINCIPAL parce que c'est là que vivent tous les fils (~20 Mo le
 * 2026-10-22, 940 conversations) : les envoyer à la vue pour qu'elle calcule aurait fait passer tout
 * l'historique par l'IPC à chaque ouverture. La vue ne reçoit que la projection.
 *
 * AUCUNE règle neuve : l'état d'une demande est celui de la carte du fil (`carteDuFil`), le projet
 * est celui de la barre latérale (`groupeDe`), le fil relu est celui que l'affichage relit
 * (`hydrateStoredAssistant`). La carte ne peut donc pas dire autre chose que le fil ouvert.
 *
 * Lot 2 : QUI A PROMPTÉ vient de `besoins.jsonl` (identité git relevée au tour) ; une demande plus
 * ancienne que le journal reçoit l'identité git ACTUELLE du dossier de son fil, marquée déduite.
 *
 * RUN.md légers : chaque demande porte la FICHE qui la range (`demandes/index.jsonl`),
 * relue à chaque calcul — elle s'écrit en fin de tour, souvent sans que le fil bouge ensuite. C'est
 * elle qui fait le post-it (`src/shared/taches-du-board.ts`) ; l'état, lui, reste celui du fil.
 */
import {
  aModificationDansReponses,
  carteDuFil,
  CONSTAT_DISCUSSION_OU_SUIVI
} from '../../renderer/src/components/carte-du-fil'
import {
  hydrateStoredAssistant,
  type StoredAssistantMessage
} from '../../renderer/src/components/chat-view-model'
import type { AsstMsg, Msg } from '../../renderer/src/components/chat-view-types'
import { groupeDe } from '../../renderer/src/components/conversation-groups'
import {
  comptesVides,
  type CarteDesBesoins,
  type DemandeDeLaCarte,
  type DemandeurAuCompte,
  type DemandeurDeLaCarte,
  type EtapesDuCalcul,
  type NatureDuProjet,
  type ProjetDeLaCarte,
  type RunBloqueDeLaCarte
} from '../../shared/carte-des-besoins'
import { dossierDeLectureDuFil } from '../conversations/bascule-dossier-conversation'
import { cleDuJournal, type EntreeDuJournal, type IdentiteGit } from './journal-des-besoins'
import { arbitrerParLArrivee, type ArriveeDuTour } from './arrivee-sur-main'
import {
  etatVide,
  lierLesDemandesDuFil,
  referencesDuPrompt,
  type EtatDesLiens
} from '../tickets/liens-work-items'
import { fichiersDeLaDemande, type EcrituresParTour } from './fichiers-des-demandes'
import { phraseDuRefusDans } from '../../shared/echec-publication'
import { redigerTexte } from '../../shared/trace-redact'

/** Le message tel qu'il est stocké — le strict nécessaire, pour rester testable sans le store. */
export type MessageStockePourLaCarte = Partial<StoredAssistantMessage> & {
  role: string
  content?: string
  messageId?: string
  orientation?: boolean
  ts?: number
}

export interface ConversationPourLaCarte {
  id: string
  title: string
  projectPath?: string
  categorie?: string
  autoKaizen?: unknown
  runPaths?: readonly string[]
  messages: readonly MessageStockePourLaCarte[]
  updatedAt?: number
}

export interface RunPourLaCarte {
  subject: string
  session: string
  path: string
  mtime: number
  summary: { status: string; decisionAttendue?: boolean }
  blocked: boolean
  conversationId?: string
}

const MAX_CONSTAT = 160

function borner(texte: string, max: number): string {
  return texte.length > max ? `${texte.slice(0, max - 1)}…` : texte
}

/**
 * Le fil stocké relu comme l'affichage le relit. La coupe des réponses aux consignes écrites pendant
 * un tour (`couperAuxConsignes` de ChatView) est volontairement absente : une consigne n'est jamais
 * une étape de la carte, et les deux moitiés d'une réponse coupée tombent dans la MÊME étape.
 */
export function filPourLaCarte(messages: readonly MessageStockePourLaCarte[]): Msg[] {
  return messages.map((m): Msg => {
    if (m.role === 'user')
      return {
        role: 'user',
        content: m.content ?? '',
        ...(m.messageId ? { messageId: m.messageId } : {}),
        ...(typeof m.ts === 'number' ? { ts: m.ts } : {}),
        ...(m.orientation ? { orientation: true } : {})
      } as Msg
    return {
      ...hydrateStoredAssistant({ ...m, content: m.content ?? '' } as StoredAssistantMessage),
      ...(m.messageId ? { messageId: m.messageId } : {})
    }
  })
}

/**
 * Le refus d'envoi posé dans le tour d'une demande. Le tour court de la demande jusqu'au message suivant
 * de l'utilisateur : une phrase posée après ce message appartient à la demande suivante.
 * fix-ok: cause mesurée — `demandesDuFil` ne lisait que la décision de la demande, jamais le refus d'envoi
 * écrit dans son tour : la fiche ne pouvait pas le montrer.
 */
function envoiRefuseDuTour(
  messages: readonly MessageStockePourLaCarte[],
  rang: number
): string | undefined {
  let refus: string | undefined
  for (let i = rang + 1; i < messages.length; i++) {
    const message = messages[i]
    if (message?.role === 'user') break
    if (message?.role === 'assistant') refus = phraseDuRefusDans(message.content ?? '') ?? refus
  }
  return refus
}

/**
 * Quand l'agent a donné signe de vie pour la dernière fois sur cette demande. Une réponse porte l'heure
 * où elle COMMENCE : sa durée s'y ajoute. Celle qui s'écrit encore n'a pas de durée ; la dernière
 * écriture du fil la date. Un fil rangé ou renommé bouge aussi : hors de ce cas, elle ne prouve rien.
 */
function dernierSigneDuTour(
  { messages, updatedAt }: ConversationPourLaCarte,
  rang: number
): number | undefined {
  const signes: number[] = []
  for (let i = rang; i < messages.length; i++) {
    const { role, orientation, ts, reasoningMs, status } = messages[i]
    if (i > rang && role === 'user' && !orientation) break
    if (ts !== undefined) signes.push(ts + (reasoningMs ?? 0))
    if (status === 'streaming' && updatedAt !== undefined) signes.push(updatedAt)
  }
  return signes.length ? Math.max(...signes) : undefined
}

/**
 * Les demandes RÉELLES d'un fil : ni le compactage, ni l'étape « à venir » proposée par l'agent.
 * `arrivee` dit si le travail d'un tour est arrivé sur main ; sans lui, l'état est celui du fil.
 */
export function demandesDuFil(
  conversation: ConversationPourLaCarte,
  arrivee?: ArriveeDuTour
): DemandeDeLaCarte[] {
  const { etapes } = carteDuFil({ fil: filPourLaCarte(conversation.messages) })
  const demandes: DemandeDeLaCarte[] = []
  for (const etape of etapes) {
    if (etape.rang === null || etape.compactage || etape.statut === 'a-venir') continue
    // fix-ok: cause mesurée — sans l'heure de la demande, le fil ne pouvait pas dire si un commit était
    // postérieur à la demande ; `etape.debut` vaut l'horodatage du message (mesuré sur le rejeu : 1793972302227).
    const decision = arbitrerParLArrivee(
      conversation,
      etape.rang,
      etape.statut,
      etape.constat,
      etape.debut,
      arrivee
    )
    // Les work items que le prompt NOMME : lus ici, avec le fil, pour rester en cache
    // avec lui ; le lien lui-même est posé à l'assemblage, d'après `liens-work-items.jsonl`.
    const texte = conversation.messages[etape.rang]?.content
    const references = typeof texte === 'string' ? referencesDuPrompt(texte) : []
    const envoiRefuse = envoiRefuseDuTour(conversation.messages, etape.rang)
    const dernierSigne = dernierSigneDuTour(conversation, etape.rang)
    demandes.push({
      conversationId: conversation.id,
      conversationTitre: redigerTexte(conversation.title),
      rang: etape.rang,
      ...(etape.messageId ? { messageId: etape.messageId } : {}),
      titre: redigerTexte(etape.titre),
      ...(etape.texte ? { texte: etape.texte } : {}),
      statut: decision.statut,
      constat: borner(decision.constat, MAX_CONSTAT),
      ...(etape.motifArret && decision.statut === etape.statut
        ? { motifArret: etape.motifArret }
        : {}),
      ...(etape.debut === undefined ? {} : { debut: etape.debut }),
      ...(dernierSigne === undefined ? {} : { dernierSigne }),
      ...(references.length ? { references } : {}),
      ...(envoiRefuse ? { envoiRefuse } : {})
    })
  }
  return demandes
}

function demandeurDe(
  identite: IdentiteGit,
  origine: DemandeurDeLaCarte['origine']
): DemandeurDeLaCarte {
  return {
    cle: (identite.email ?? identite.nom).toLowerCase(),
    nom: identite.nom,
    ...(identite.email ? { email: identite.email } : {}),
    origine
  }
}

/**
 * Le dossier où git est interrogé pour un fil : celui où ses tours TRAVAILLENT
 * (`dossierDeLectureDuFil`, le même que celui du journal), donc la même identité que ses commits.
 */
export function dossierGitDuFil(
  conversation: Pick<ConversationPourLaCarte, 'projectPath'>,
  dossierParDefaut: string | undefined,
  dossierExiste?: (chemin: string) => boolean
): string | undefined {
  const dossier = dossierDeLectureDuFil(
    conversation.projectPath,
    dossierParDefaut ?? '',
    dossierExiste
  )
  return dossier || undefined
}

/**
 * Indique si le segment d'une demande comporte une écriture de fichier ou une action de
 * modification. Sert de garde-fou lors de l'enrichissement par le journal : un tour classé
 * « aucun besoin » ne quitte « sans preuve » que s'il n'a réellement rien modifié.
 */
function aModificationDansLeSegment(
  messages: readonly MessageStockePourLaCarte[],
  rang: number
): boolean {
  const reponses: AsstMsg[] = []
  for (let i = rang + 1; i < messages.length; i += 1) {
    const message = messages[i]
    if (message?.role === 'user' && !message.orientation) break
    if (message?.role === 'assistant') {
      reponses.push(
        hydrateStoredAssistant({
          ...message,
          content: message.content ?? ''
        } as StoredAssistantMessage)
      )
    }
  }
  return aModificationDansReponses(reponses)
}

/**
 * Pose sur une demande QUI a prompté et ce que l'agent a déclaré. Copie, jamais mutation : les
 * demandes viennent de la mémoire du calculateur, que le journal ne doit pas figer.
 *
 * Une simple question ou discussion (`besoin.nature === 'aucun'`) terminée sans écriture ni action
 * de modification sort de « sans preuve » afin de ne plus noyer les vraies modifications non vérifiées.
 */
export function enrichirDemande(
  demande: DemandeDeLaCarte,
  entree: EntreeDuJournal | undefined,
  identiteDeduite: IdentiteGit | null | undefined,
  aModification = false
): DemandeDeLaCarte {
  const demandeur = entree?.demandeur
    ? demandeurDe(entree.demandeur, 'journal')
    : identiteDeduite
      ? demandeurDe(identiteDeduite, 'git-du-dossier')
      : undefined
  const simpleDiscussion =
    entree?.besoin?.nature === 'aucun' &&
    !aModification &&
    demande.statut === 'sans-preuve' &&
    demande.constat === 'fini sans vérification'
  if (!demandeur && !entree?.besoin && !simpleDiscussion) return demande
  return {
    ...demande,
    ...(demandeur ? { demandeur } : {}),
    ...(entree?.besoin ? { besoin: { ...entree.besoin } } : {}),
    ...(simpleDiscussion ? { statut: 'prouve' as const, constat: CONSTAT_DISCUSSION_OU_SUIVI } : {})
  }
}

/** La conversation d'un run : celle qu'il nomme, celle dont il porte l'id de session, ou celle qui l'a attaché. */
function conversationDuRun(
  run: RunPourLaCarte,
  parId: ReadonlyMap<string, ConversationPourLaCarte>,
  parChemin: ReadonlyMap<string, ConversationPourLaCarte>
): ConversationPourLaCarte | undefined {
  return (
    (run.conversationId ? parId.get(run.conversationId) : undefined) ??
    parId.get(run.session) ??
    parChemin.get(run.path)
  )
}

/**
 * Assemble la carte. `demandesParConversation` est fourni par l'appelant pour qu'il puisse garder en
 * cache les fils qui n'ont pas bougé (`demandesDuFil` est le seul calcul coûteux).
 */
export function assemblerLaCarte(entree: {
  conversations: readonly ConversationPourLaCarte[]
  demandesParConversation: ReadonlyMap<string, readonly DemandeDeLaCarte[]>
  runs: readonly RunPourLaCarte[]
  runsNonOuverts?: number
  /** Le dépôt de la barre du haut : même repli que la barre latérale pour un fil sans dossier. */
  dossierParDefaut?: string
  /** `besoins.jsonl` relu (lot 2) ; absent = aucune demande journalisée. */
  journal?: ReadonlyMap<string, EntreeDuJournal>
  /** Identité git ACTUELLE par dossier (`dossierGitDuFil`), pour les demandes antérieures au journal. */
  identitesParDossier?: ReadonlyMap<string, IdentiteGit | null>
  /** `liens-work-items.jsonl` relu ; absent = seuls les liens écrits par la vue Tickets. */
  liens?: EtatDesLiens
  /** La fiche de chaque demande rangée (`cleDuJournal` → RUN.md relatif). */
  fiches?: ReadonlyMap<string, string>
  /** Le journal des écritures par tour ; absent = aucune demande ne dit ses fichiers. */
  ecritures?: EcrituresParTour
  calculeeA: number
  dureeMs: number
}): CarteDesBesoins {
  const liens = entree.liens ?? etatVide()
  const projets = new Map<string, ProjetDeLaCarte>()
  const projetDe = (conversation: ConversationPourLaCarte | undefined): ProjetDeLaCarte => {
    const groupe = conversation
      ? groupeDe(conversation, entree.dossierParDefaut)
      : { key: 'divers', label: 'Divers', kind: 'divers' as const }
    const existant = projets.get(groupe.key)
    if (existant) return existant
    const neuf: ProjetDeLaCarte = {
      cle: groupe.key,
      libelle: groupe.label,
      nature: groupe.kind as NatureDuProjet,
      conversations: 0,
      demandes: [],
      runsBloques: [],
      comptes: comptesVides()
    }
    projets.set(groupe.key, neuf)
    return neuf
  }
  const activite = (projet: ProjetDeLaCarte, instant: number | undefined): void => {
    if (instant === undefined || !Number.isFinite(instant)) return
    if (projet.derniereActivite === undefined || instant > projet.derniereActivite)
      projet.derniereActivite = instant
  }

  const parId = new Map<string, ConversationPourLaCarte>()
  const parChemin = new Map<string, ConversationPourLaCarte>()
  for (const conversation of entree.conversations) {
    parId.set(conversation.id, conversation)
    for (const chemin of conversation.runPaths ?? []) parChemin.set(chemin, conversation)
  }

  const comptes = comptesVides()
  let total = 0
  let journalisees = 0
  const demandeurs = new Map<string, DemandeurAuCompte>()
  for (const conversation of entree.conversations) {
    const demandes = entree.demandesParConversation.get(conversation.id) ?? []
    // Un fil sans aucune demande (vide, ou fait seulement de consignes) n'ouvre pas de projet.
    if (demandes.length === 0) continue
    const projet = projetDe(conversation)
    projet.conversations += 1
    const dossierGit = dossierGitDuFil(conversation, entree.dossierParDefaut)
    const identiteDeduite = dossierGit ? entree.identitesParDossier?.get(dossierGit) : undefined
    const dossierDuProjet = projet.nature === 'dossier' ? projet.cle : conversation.projectPath
    const enrichies = demandes.map((brute) => {
      const cle = brute.messageId ? cleDuJournal(conversation.id, brute.messageId) : undefined
      const journalisee = cle ? entree.journal?.get(cle) : undefined
      const aModification =
        journalisee?.besoin?.nature === 'aucun' &&
        brute.statut === 'sans-preuve' &&
        brute.constat === 'fini sans vérification'
          ? aModificationDansLeSegment(conversation.messages, brute.rang)
          : false
      const enrichie = enrichirDemande(brute, journalisee, identiteDeduite, aModification)
      const fiche = cle ? entree.fiches?.get(cle) : undefined
      // Copie : la demande brute vit dans la mémoire du calculateur, la fiche change sans le fil.
      const fichiers =
        entree.ecritures && dossierDuProjet
          ? fichiersDeLaDemande(conversation, brute.rang, entree.ecritures, dossierDuProjet)
          : []
      return fiche || fichiers.length
        ? { ...enrichie, ...(fiche ? { fiche } : {}), ...(fichiers.length ? { fichiers } : {}) }
        : enrichie
    })
    // Les work items APRÈS la ligne de besoin : une demande `suite` hérite du lien de la précédente.
    for (const demande of lierLesDemandesDuFil(conversation.id, enrichies, liens)) {
      if (demande.demandeur?.origine === 'journal') journalisees += 1
      if (demande.demandeur) {
        const connu = demandeurs.get(demande.demandeur.cle)
        if (connu) connu.demandes += 1
        else
          demandeurs.set(demande.demandeur.cle, {
            cle: demande.demandeur.cle,
            nom: demande.demandeur.nom,
            ...(demande.demandeur.email ? { email: demande.demandeur.email } : {}),
            demandes: 1
          })
      }
      projet.demandes.push(demande)
      projet.comptes[demande.statut] += 1
      comptes[demande.statut] += 1
      total += 1
      activite(projet, demande.debut)
    }
  }

  let bloques = 0
  let enAttente = 0
  for (const run of entree.runs) {
    if (!run.blocked) continue
    const conversation = conversationDuRun(run, parId, parChemin)
    const projet = projetDe(conversation)
    const bloque: RunBloqueDeLaCarte = {
      sujet: run.subject,
      statut: run.summary.status,
      chemin: run.path,
      mtime: run.mtime,
      ...(conversation
        ? { conversationId: conversation.id, conversationTitre: conversation.title }
        : {})
    }
    // Un run validé qui attend une réponse de l'utilisateur n'est pas une panne, mais le
    // retirer sans rien à la place l'effaçait du Board (contrôle final). Rangé par projet
    // pour que les comptes refaits après un filtre (`carteDesProjetsPartages`) disent la même chose.
    if (run.summary.decisionAttendue) {
      ;(projet.runsEnAttenteDeDecision ??= []).push(bloque)
      enAttente += 1
    } else {
      projet.runsBloques.push(bloque)
      bloques += 1
    }
    activite(projet, run.mtime)
  }

  const plusRecentDAbord = (a?: number, b?: number): number =>
    (b ?? Number.NEGATIVE_INFINITY) - (a ?? Number.NEGATIVE_INFINITY)
  for (const projet of projets.values()) {
    // Tri STABLE : à date égale ou absente, l'ordre des fils (le plus récent d'abord) est gardé.
    projet.demandes.sort((a, b) => plusRecentDAbord(a.debut, b.debut))
    projet.runsBloques.sort((a, b) => plusRecentDAbord(a.mtime, b.mtime))
    projet.runsEnAttenteDeDecision?.sort((a, b) => plusRecentDAbord(a.mtime, b.mtime))
  }

  return {
    projets: [...projets.values()].sort((a, b) =>
      plusRecentDAbord(a.derniereActivite, b.derniereActivite)
    ),
    comptes,
    demandes: total,
    runsBloques: bloques,
    ...(enAttente ? { runsEnAttenteDeDecision: enAttente } : {}),
    conversationsLues: entree.conversations.length,
    demandeurs: [...demandeurs.values()].sort((a, b) => b.demandes - a.demandes),
    demandesJournalisees: journalisees,
    ...(entree.runsNonOuverts ? { runsNonOuverts: entree.runsNonOuverts } : {}),
    calculeeA: entree.calculeeA,
    dureeMs: entree.dureeMs
  }
}

/** `git config` lancés ensemble pour relever les identités des dossiers. */
const GITS_EN_PARALLELE = 6

/** Fils recalculés entre deux pauses rendues à la boucle d'événements du processus principal. */
const FILS_PAR_PAQUET = 20

/**
 * Le calcul AVEC sa mémoire. Mesuré le 2026-10-22 sur le poste : 921 fils, 4 795 demandes, 2,2 s à
 * froid dans un seul bloc — de quoi figer toute l'application, dont les tours de chat en cours.
 * D'où deux règles : un fil qui n'a pas bougé (même `updatedAt`, même nombre de messages) n'est pas
 * recalculé, et le calcul rend la main tous les `FILS_PAR_PAQUET` fils. Deux ouvertures simultanées
 * partagent le même calcul.
 */
export function creerCalculateurDeCarte(deps: {
  lireConversations: () => readonly ConversationPourLaCarte[]
  lireRuns: () => Promise<readonly RunPourLaCarte[] & { horsFenetre?: number }>
  dossierParDefaut?: () => string | undefined
  /** Lot 2 : `besoins.jsonl` relu, et l'identité git d'un dossier (avec sa propre mémoire). */
  lireJournal?: () =>
    ReadonlyMap<string, EntreeDuJournal> | Promise<ReadonlyMap<string, EntreeDuJournal>>
  identiteDuDossier?: (dossier: string) => Promise<IdentiteGit | null>
  /**
   * `liens-work-items.jsonl` relu. Un FICHIER, jamais la source de tickets : le calcul
   * de la carte ne fait aucun appel réseau.
   */
  lireLiens?: () => EtatDesLiens
  /**
   * La fiche de chaque demande rangée, lue dans `demandes/index.jsonl`. Son échec ne
   * prive le Board que de ses fiches : chaque demande retombe alors sur le post-it de son fil.
   */
  lireFiches?: () => Promise<ReadonlyMap<string, string>>
  /** Le journal des écritures par tour. Son échec ne prive les demandes que de leurs fichiers. */
  lireEcritures?: () => Promise<EcrituresParTour>
  calculerDemandes?: (conversation: ConversationPourLaCarte) => DemandeDeLaCarte[]
  /** Lit, au moment du calcul, si le travail d'un tour est arrivé sur main (`arrivee-sur-main.ts`). */
  arrivee?: () => ArriveeDuTour
  ceder?: () => Promise<void>
  maintenant?: () => number
}): { calculer: () => Promise<CarteDesBesoins> } {
  const calculerDemandes =
    deps.calculerDemandes ??
    ((conversation: ConversationPourLaCarte): DemandeDeLaCarte[] =>
      demandesDuFil(conversation, deps.arrivee?.()))
  const ceder = deps.ceder ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  const maintenant = deps.maintenant ?? Date.now
  const memoire = new Map<string, { empreinte: string; demandes: DemandeDeLaCarte[] }>()
  let enCours: Promise<CarteDesBesoins> | null = null

  /** Un `git config` par DOSSIER distinct (une trentaine), jamais par demande ; échec = inconnu. */
  async function identitesDesFils(
    conversations: readonly ConversationPourLaCarte[],
    demandesParConversation: ReadonlyMap<string, readonly DemandeDeLaCarte[]>,
    dossierParDefaut: string | undefined
  ): Promise<Map<string, IdentiteGit | null>> {
    const identites = new Map<string, IdentiteGit | null>()
    const identiteDuDossier = deps.identiteDuDossier
    if (!identiteDuDossier) return identites
    const dossiers = new Set<string>()
    for (const conversation of conversations) {
      if (!demandesParConversation.get(conversation.id)?.length) continue
      const dossier = dossierGitDuFil(conversation, dossierParDefaut)
      if (dossier) dossiers.add(dossier)
    }
    // Par paquets : une première ouverture ne lance pas soixante `git` d'un coup.
    const liste = [...dossiers]
    for (let debut = 0; debut < liste.length; debut += GITS_EN_PARALLELE)
      await Promise.all(
        liste.slice(debut, debut + GITS_EN_PARALLELE).map(async (dossier) => {
          identites.set(dossier, await identiteDuDossier(dossier).catch(() => null))
        })
      )
    return identites
  }

  async function calculer(): Promise<CarteDesBesoins> {
    const debut = maintenant()
    // La lecture des runs part D'ABORD (2026-10-29) : c'est de l'attente disque (111 ms
    // en médiane dans l'app), qui avance pendant que les fils se relisent au lieu de s'y ajouter.
    // Son échec est capté tout de suite (pas de rejet orphelin) et relevé plus bas, comme avant.
    const runsEnCours = (async () => {
      try {
        const runs = await deps.lireRuns()
        return { runs, ms: maintenant() - debut }
      } catch (erreur) {
        return { erreur }
      }
    })()
    // Les fiches aussi, pendant que les fils se relisent : un fichier, jamais le texte des RUN.md.
    const fichesEnCours = deps.lireFiches
      ? deps.lireFiches().catch((erreur: unknown) => {
          console.warn('[besoins] index des fiches illisible :', erreur)
          return undefined
        })
      : Promise.resolve(undefined)
    const ecrituresEnCours = deps.lireEcritures
      ? deps.lireEcritures().catch((erreur: unknown) => {
          console.warn('[besoins] journal des écritures illisible :', erreur)
          return undefined
        })
      : Promise.resolve(undefined)
    const conversations = deps.lireConversations()
    const vivantes = new Set<string>()
    const demandesParConversation = new Map<string, DemandeDeLaCarte[]>()
    let recalcules = 0
    for (const conversation of conversations) {
      vivantes.add(conversation.id)
      const empreinte = `${conversation.updatedAt ?? ''}:${conversation.messages.length}`
      const connue = memoire.get(conversation.id)
      if (connue?.empreinte === empreinte) {
        demandesParConversation.set(conversation.id, connue.demandes)
        continue
      }
      const demandes = calculerDemandes(conversation)
      memoire.set(conversation.id, { empreinte, demandes })
      demandesParConversation.set(conversation.id, demandes)
      recalcules += 1
      if (recalcules % FILS_PAR_PAQUET === 0) await ceder()
    }
    // Un fil supprimé ne doit pas rester en mémoire pour toujours.
    for (const id of memoire.keys()) if (!vivantes.has(id)) memoire.delete(id)
    const finDesFils = maintenant()
    // Journal et liens : deux fichiers, lus pendant que les runs attendent le disque.
    const journal = await deps.lireJournal?.()
    const avantLiens = maintenant()
    const liens = deps.lireLiens?.()
    const avantIdentites = maintenant()
    const dossierParDefaut = deps.dossierParDefaut?.()
    const identitesEnCours = identitesDesFils(
      conversations,
      demandesParConversation,
      dossierParDefaut
    ).then((identites) => ({ identites, ms: maintenant() - avantIdentites }))
    const [lus, identitesLues, fiches, ecritures] = await Promise.all([
      runsEnCours,
      identitesEnCours,
      fichesEnCours,
      ecrituresEnCours
    ])
    if ('erreur' in lus) throw lus.erreur
    const { runs } = lus
    const avantAssemblage = maintenant()
    const carte = assemblerLaCarte({
      conversations,
      demandesParConversation,
      runs,
      // fix-ok: cause mesurée — `horsFenetre` est le total des RUN.md non ouverts par la borne, pas le compte à regarder : le Board le garde sous `runsNonOuverts`, et `runsNonExamines` ne désigne plus que le compte du chat.
      ...(runs.horsFenetre ? { runsNonOuverts: runs.horsFenetre } : {}),
      ...(dossierParDefaut ? { dossierParDefaut } : {}),
      ...(journal ? { journal } : {}),
      ...(liens ? { liens } : {}),
      ...(fiches ? { fiches } : {}),
      ...(ecritures ? { ecritures } : {}),
      identitesParDossier: identitesLues.identites,
      calculeeA: avantAssemblage,
      dureeMs: 0
    })
    const fin = maintenant()
    const etapesMs: EtapesDuCalcul = {
      fils: finDesFils - debut,
      runs: lus.ms,
      identites: identitesLues.ms,
      journal: avantLiens - finDesFils,
      liens: avantIdentites - avantLiens,
      assemblage: fin - avantAssemblage
    }
    // `dureeMs` compte désormais l'assemblage, qui se calculait APRÈS sa mesure.
    return { ...carte, dureeMs: fin - debut, etapesMs }
  }

  return {
    calculer: () => {
      enCours ??= calculer().finally(() => {
        enCours = null
      })
      return enCours
    }
  }
}
