/**
 * LE CANAL DE LA CARTE DES BESOINS (2026-10-22) — lecture seule, aucun appel de modèle.
 *
 * La vue demande la carte ; le processus principal la calcule à partir des fils qu'il a déjà en
 * mémoire et des runs du scan borné de `get_state` (`runsWithGate`), puis ne renvoie que la
 * projection (~1,5 Mo mesurés pour 4 795 demandes), jamais l'historique.
 *
 * Lot 2 : il relit aussi `besoins.jsonl` (qui a prompté, ligne de besoin) et, pour les demandes
 * antérieures au journal, l'identité git actuelle du dossier de chaque fil.
 *
 * Work items (2026-10-23) : trois canaux de plus, pour lier un prompt à une task.
 * `os:carte:lierWorkItem` et `os:carte:delierWorkItem` écrivent dans `liens-work-items.jsonl`, sur ce
 * poste ; `os:carte:verifierMentions` lit les fiches que des prompts nomment (`#1234`). Les trois ne
 * reçoivent du fournisseur de tickets que sa LECTURE (`get`) : aucune écriture chez lui n'est
 * possible d'ici. Le calcul de la carte, lui, ne lit que le fichier — jamais le réseau.
 *
 * Dossier du Board (2026-10-28) : `os:carteDesBesoins` reçoit en plus les états posés à
 * la main (rangés dans la vue) et, si un dossier est choisi sur ce poste, y recopie le Board SANS
 * attendre (`board-dossier.ts`). Trois canaux le règlent : `os:board-dossier` (lecture),
 * `…:choisir` (sélecteur natif, aucun chemin reçu de la vue) et `…:effacer`.
 *
 * Collègues et fin de tour (2026-10-28) : `os:board-collegues` rend les Boards que les
 * AUTRES postes ont écrits dans le même dossier (`board-collegues.ts`), et `recopierLeBoard`,
 * rendu à `index.ts`, recopie le Board à chaque fin de tour, vue fermée.
 */
import { ipcMain } from 'electron'
import { assertTrustedRendererSender } from './ipc-senders'
import { creerCalculateurDeCarte, type ConversationPourLaCarte } from '../board/carte-des-besoins'
import {
  creerLecteurDeDemandes,
  quetesDeLaCarte,
  type ConversationPourLesQuetes
} from '../board/quetes'
import type { PlanDeLots } from '../../shared/plan-de-lots-contrats'
import type { Quete } from '../../shared/quetes'
import { creerLecteurDesEcritures, creerTriDesPresents } from '../board/fichiers-des-demandes'
import { villeDuPoste } from '../board/ville'
import { creerMesureDeVille } from '../board/lignes-de-ville'
import { creerVilleGardee } from '../board/ville-gardee'
import type { VilleDuPoste } from '../../shared/ville'
import { arriveesDuPoste } from '../board/arrivees-du-poste'
import { creerIdentitesEnCache, type EntreeDuJournal } from '../board/journal-des-besoins'
import {
  creerLiensWorkItems,
  detacher,
  etatVide,
  rattacherALaMain,
  verifierLesMentions,
  type EtatDesLiens
} from '../tickets/liens-work-items'
import type { BilanDesMentions, ResultatDuRattachement } from '../../shared/carte-des-besoins'
import { etatManuelLisible, type EtatManuelDuBoard } from '../../shared/board-dossier'
import type { DossierDuBoard } from '../board/board-dossier'
import { creerLecteurDesCollegues, lireFicheDUnCollegue } from '../board/board-collegues'
import { creerCopieDeFinDeTour } from '../board/board-copie-fin-de-tour'
import { projetsPartagesLisibles } from '../../shared/board-projets-partages'
import {
  carteDesDossiersDuChat,
  dossiersDuBoard,
  dossiersDuChatLisibles
} from '../../shared/board-dossiers-du-chat'
import { creerDossiersDuChat } from '../board/board-dossiers-du-chat'
import { carteAuNomDuPoste, nomDuPosteLisible } from '../../shared/board-nom-du-poste'
import type { CarteDesBesoins } from '../../shared/carte-des-besoins'
import { homedir } from 'node:os'
import { basename } from 'node:path'
import type { BoardsDesCollegues } from '../../shared/board-collegues'
import type { TicketItem, TicketSourceProfile } from '../../shared/tickets'
import type { TicketGetRequest } from '../ticket-providers/provider-contract'
import type { AutowinOS } from '../app/os'
import { interfaceVisible } from '../app/startup-gate'

/** La lecture des fiches, et elle seule : le type n'offre aucune écriture chez le fournisseur. */
export interface LectureDesTickets {
  listSources: () => readonly TicketSourceProfile[]
  get: (request: TicketGetRequest) => Promise<TicketItem>
}

const BILAN_VIDE: BilanDesMentions = {
  lues: 0,
  liees: 0,
  introuvables: 0,
  injoignable: false,
  restantes: 0
}

/** La demande nommée par la vue existe-t-elle vraiment dans ce fil ? (id de message, ou `rang:N`) */
function demandeExiste(
  conversations: readonly ConversationPourLaCarte[],
  conversationId: unknown,
  demande: unknown
): boolean {
  if (typeof conversationId !== 'string' || typeof demande !== 'string') return false
  const fil = conversations.find((c) => c.id === conversationId)
  if (!fil) return false
  const rang = /^rang:(\d+)$/.exec(demande)
  if (rang) return fil.messages[Number(rang[1])]?.role === 'user'
  return fil.messages.some((m) => m.role === 'user' && m.messageId === demande)
}

const objet = (valeur: unknown): Record<string, unknown> =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : {}

/** Plafond des états manuels relus : un par fil, bien au-delà du nombre de fils d'un poste. */
const ETATS_MANUELS_MAX = 20_000

/** Les états posés à la main que la vue joint au calcul : seuls les bien formés passent. */
function etatsManuelsLisibles(valeur: unknown): Record<string, EtatManuelDuBoard> {
  const lus: Record<string, EtatManuelDuBoard> = {}
  let n = 0
  for (const [id, brut] of Object.entries(objet(valeur))) {
    if (n >= ETATS_MANUELS_MAX) break
    if (!/^[\w.-]{1,80}$/.test(id)) continue
    const etat = etatManuelLisible(brut)
    if (etat) {
      lus[id] = etat
      n += 1
    }
  }
  return lus
}

export function registerCarteDesBesoinsIpc({
  os,
  journal,
  racineDesLiens,
  tickets,
  dossierDuBoard,
  choisirDossier,
  racineDuPoste,
  prechauffageApres,
  lireFiches,
  lirePlans,
  apresChoixDesProjets
}: {
  os: Pick<AutowinOS, 'conversations' | 'runsWithGate' | 'executionWorkspace'>
  journal?: { lireHorsFil: () => Promise<ReadonlyMap<string, EntreeDuJournal>> }
  /** Dossier de `liens-work-items.jsonl` ; absent = aucun lien gardé. */
  racineDesLiens?: string
  tickets?: LectureDesTickets
  /** Le dossier où le Board est recopié ; absent = aucune copie. */
  dossierDuBoard?: DossierDuBoard
  /** Le sélecteur de dossier natif (`pickDirectory` de `index.ts`). */
  choisirDossier?: (sender: Electron.WebContents) => Promise<string | null>
  /** Dossier de données du poste, où la copie de fin de tour garde les états posés à la main
   *  (`board-etats-manuels.json`) ; absent = aucune copie de fin de tour. */
  racineDuPoste?: string
  /** Quand lancer le calcul à froid sans la vue ; défaut : fenêtre affichée ET
   *  archives dans le store. */
  prechauffageApres?: Promise<unknown>
  /** La fiche de chaque demande (`fiches-de-demande.ts`) : un post-it par RUN.md léger. */
  lireFiches?: () => Promise<ReadonlyMap<string, string>>
  /** Les plans de lots : un « reste à faire » confié à un lot n'est pas à relancer. */
  lirePlans?: () => readonly PlanDeLots[]
  /** Les projets cochés ont changé : la présence des tanukis (`quartier-presence.ts`) les suit. */
  apresChoixDesProjets?: () => void
}): {
  /** Recopie le Board vers le dossier sans la vue : appelée à chaque fin de tour. */
  recopierLeBoard: () => void
  /**
   * La carte complète, avant tout filtre d'affichage : la mesure des écarts avec les RUN.md légers
   * la lit, en partageant le calcul et la mémoire du Board.
   */
  lireLaCarte: () => Promise<CarteDesBesoins>
} {
  // Valeur expirée servie pendant sa relecture : l'ouverture n'attend plus les `git`.
  const identiteDuDossier = creerIdentitesEnCache(undefined, undefined, undefined, true)
  const liens = racineDesLiens ? creerLiensWorkItems({ racine: racineDesLiens }) : null
  // Le type du store et celui de la carte décrivent le même JSON ; seul le typage des parts diffère.
  // fix-ok: cause mesurée — `listAvecMessages` ne rend plus les fils archivés non relus (conversations.ts ;
  // test conversations.archives-au-resume) : la carte lit leurs messages, elle prend donc la version texte.
  const lireConversations = (): readonly (ConversationPourLaCarte & { updatedAt?: number })[] =>
    os.conversations.listAvecTexte() as unknown as readonly (ConversationPourLaCarte & {
      updatedAt?: number
    })[]
  const lireLiens = (): EtatDesLiens => {
    try {
      return liens ? liens.lire() : etatVide()
    } catch (erreur) {
      // Un fichier de liens illisible prive la carte de ses tasks, pas de la carte.
      console.warn('[besoins] liens des work items illisibles :', erreur)
      return etatVide()
    }
  }
  const ecritures = racineDuPoste ? creerLecteurDesEcritures({ racine: racineDuPoste }) : null
  const mesurerLaVille = racineDuPoste ? creerMesureDeVille({ racine: racineDuPoste }) : null
  const villeGardee = racineDuPoste ? creerVilleGardee({ racine: racineDuPoste }) : null
  const calculateur = creerCalculateurDeCarte({
    arrivee: () => arriveesDuPoste(() => os.executionWorkspace),
    lireConversations,
    lireRuns: () => os.runsWithGate(),
    dossierParDefaut: () => os.executionWorkspace,
    ...(journal
      ? {
          lireJournal: async () => {
            try {
              return await journal.lireHorsFil()
            } catch (erreur) {
              // Un journal illisible prive la carte des demandeurs relevés, pas de la carte.
              console.warn('[besoins] journal illisible :', erreur)
              return new Map<string, EntreeDuJournal>()
            }
          }
        }
      : {}),
    lireLiens,
    ...(lireFiches ? { lireFiches } : {}),
    ...(ecritures ? { lireEcritures: ecritures.lire } : {}),
    identiteDuDossier
  })
  // Le Board ne montre que les dossiers du Chat, plus ceux que le Chat propose toujours
  // — le dépôt par défaut et « This computer » —, sauf si une croix les a retirés ; « This computer »
  // ne se retire jamais. Même réduction pour l'affichage et pour la copie vers le
  // dossier du Board : ce qui part est ce que la vue montre.
  const dossiersDuChat = creerDossiersDuChat(racineDuPoste ? { racine: racineDuPoste } : {})
  const trierLesPresents = racineDuPoste ? creerTriDesPresents({ racine: racineDuPoste }) : null
  const calculerLeBoard = async (): Promise<CarteDesBesoins> => {
    const calculee = await calculateur.calculer()
    const carte = trierLesPresents ? await trierLesPresents(calculee) : calculee
    const liste = dossiersDuChat.lire()
    const reduite = carteDesDossiersDuChat(
      carte,
      liste === null
        ? null
        : dossiersDuBoard(liste.dossiers, [os.executionWorkspace, homedir()], liste.retires, [
            homedir()
          ])
    )
    // Un seul nom pour ce poste, sur l'écran comme dans la copie partagée : celui
    // choisi dans Settings · Interface, sinon le compte Windows — plus l'identité git du dossier.
    return dossierDuBoard ? carteAuNomDuPoste(reduite, dossierDuBoard.nomDuPoste()) : reduite
  }
  const lecture = tickets
    ? {
        sources: () => tickets.listSources(),
        lireFiche: (source: TicketSourceProfile, id: string) => tickets.get({ source, id })
      }
    : null
  // Les collègues : les AUTRES sous-dossiers du dossier choisi, le nôtre étant la cible.
  const collegues = dossierDuBoard
    ? creerLecteurDesCollegues({
        ou: () => {
          const { dossier, cible } = dossierDuBoard.etat()
          return dossier && cible ? { dossier, poste: basename(cible) } : null
        }
      })
    : null
  // La copie de fin de tour : même calcul que la vue, lancé sans elle.
  const copieDeFinDeTour =
    dossierDuBoard && racineDuPoste
      ? creerCopieDeFinDeTour({
          racine: racineDuPoste,
          dossierDuBoard,
          calculer: calculerLeBoard
        })
      : null

  ipcMain.handle('os:carteDesBesoins', async (event, options: unknown) => {
    assertTrustedRendererSender(event, 'CarteDesBesoins')
    const carte = await calculerLeBoard()
    // Copie vers le dossier du Board, sans attendre : un partage lent ou injoignable ne
    // retarde jamais l'affichage. Les états posés à la main vivent dans la vue, qui les joint ici.
    const manuels = etatsManuelsLisibles(objet(options).etatsManuels)
    // Gardés pour la copie de fin de tour, qui part sans la vue.
    copieDeFinDeTour?.retenirManuels(manuels)
    dossierDuBoard?.enregistrer(carte, manuels)
    return carte
  })

  // L'onglet « Quêtes » de la liste des fils : la même carte, lue en checklists. Aucun argument.
  // La carte ENTIÈRE, pas celle du Board : un fil rangé sous une catégorie n'a pas de dossier, et sa
  // liste le montre.
  const lireDemande = creerLecteurDeDemandes()
  ipcMain.handle('os:quetes', async (event): Promise<Quete[]> => {
    assertTrustedRendererSender(event, 'Quêtes')
    return quetesDeLaCarte({
      carte: await calculateur.calculer(),
      conversations: lireConversations() as readonly ConversationPourLesQuetes[],
      maintenant: Date.now(),
      lire: lireDemande,
      ...(lirePlans ? { plans: lirePlans() } : {})
    })
  })

  // Le dossier du Board. Le chemin vient du sélecteur natif, jamais d'un texte de la vue.
  ipcMain.handle('os:board-dossier', (event) => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    return dossierDuBoard?.etat() ?? { dossier: null, cible: null, enCours: false }
  })

  ipcMain.handle('os:board-dossier:choisir', async (event) => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    if (!dossierDuBoard || !choisirDossier) return { dossier: null, cible: null, enCours: false }
    const choisi = await choisirDossier(event.sender)
    return choisi ? dossierDuBoard.choisir(choisi) : dossierDuBoard.etat()
  })

  ipcMain.handle('os:board-dossier:effacer', async (event) => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    return dossierDuBoard
      ? dossierDuBoard.effacer()
      : { dossier: null, cible: null, enCours: false }
  })

  // Les projets recopiés dans le dossier : `null` = tous ; la liste reçue de la vue est
  // relue par `projetsPartagesLisibles` avant d'être gardée, illisible = rien ne change.
  // Le nom de ce poste sur le Board : texte relu par `nomDuPosteLisible`, `null` ou vide
  // = revenir au compte Windows, illisible = rien ne change.
  ipcMain.handle('os:board-dossier:nom', (event, brut: unknown) => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    if (!dossierDuBoard) return { dossier: null, cible: null, enCours: false }
    const nom = nomDuPosteLisible(brut)
    if (nom === undefined)
      return { ...dossierDuBoard.etat(), erreur: 'Nom illisible ou trop long : rien n’a changé.' }
    return dossierDuBoard.choisirNom(nom)
  })

  ipcMain.handle('os:board-dossier:projets', async (event, brute: unknown) => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    if (!dossierDuBoard) return { dossier: null, cible: null, enCours: false }
    const projets = projetsPartagesLisibles(brute)
    if (projets === undefined)
      return {
        ...dossierDuBoard.etat(),
        erreur: 'Choix des projets illisible : rien n’a changé.'
      }
    const etat = await dossierDuBoard.choisirProjets(projets)
    apresChoixDesProjets?.()
    return etat
  })

  // La liste des dossiers du Chat et ses retraits, transmis par la vue à chaque
  // changement : relus par `dossiersDuChatLisibles` avant d'être gardés, illisible = rien ne change.
  // Retraits absents = vue d'avant leur ajout : aucun retrait.
  ipcMain.handle(
    'os:board-dossiers-du-chat',
    (event, brute: unknown, retiresBruts: unknown = []): boolean => {
      assertTrustedRendererSender(event, 'Dossiers du Chat')
      const liste = dossiersDuChatLisibles(brute)
      const retires = dossiersDuChatLisibles(retiresBruts)
      if (liste === undefined || retires === undefined) return false
      dossiersDuChat.retenir(liste, retires)
      return true
    }
  )

  // Les Boards des collègues : les AUTRES sous-dossiers du dossier du Board, relus à
  // part de la carte pour qu'un partage lent ne retarde jamais notre Board. Aucun argument : le
  // dossier est celui réglé sur ce poste, jamais un chemin reçu de la vue.
  ipcMain.handle('os:board-collegues', (event): Promise<BoardsDesCollegues> => {
    assertTrustedRendererSender(event, 'Dossier du Board')
    return collegues ? collegues.lire() : Promise.resolve({ collegues: [] })
  })

  // La ville de l'Accueil : la même carte que le Board, avec les demandes des collègues et la
  // part de chaque fichier que chacune a écrite. Un partage injoignable, ou une mesure ratée, ne prive
  // pas de sa propre ville. `gardee` : la dernière mesurée, sans rien calculer, ou `null` ; elle occupe
  // l'écran pendant que la neuve se mesure.
  ipcMain.handle('os:ville', async (event, gardee: unknown): Promise<VilleDuPoste | null> => {
    assertTrustedRendererSender(event, 'Ville de l’Accueil')
    if (gardee === true) return villeGardee ? villeGardee.lire() : null
    // Avant les archives, la ville n'aurait que les fils récents, et remplacerait la complète gardée.
    const complete = await Promise.resolve(os.conversations.archivesChargees).then(
      () => true,
      () => false
    )
    const [carte, autres] = await Promise.all([
      calculerLeBoard(),
      collegues ? collegues.lire().catch(() => ({ collegues: [] })) : { collegues: [] }
    ])
    const ville = villeDuPoste(carte, autres.collegues)
    if (!ecritures || !mesurerLaVille) return ville
    try {
      const mesuree = await mesurerLaVille(ville, lireConversations(), await ecritures.lire())
      if (complete) void villeGardee?.retenir(mesuree)
      return mesuree
    } catch (erreur) {
      console.warn('[ville] lignes écrites non mesurées :', erreur)
      return ville
    }
  })

  // Le RUN.md d'un post-it de collègue, lu dans le dossier réglé sur CE poste.
  ipcMain.handle(
    'os:board-fiche-collegue',
    (event, poste: unknown, fiche: unknown): Promise<string | null> => {
      assertTrustedRendererSender(event, 'Dossier du Board')
      const dossier = dossierDuBoard?.etat().dossier
      return dossier ? lireFicheDUnCollegue(dossier, poste, fiche) : Promise.resolve(null)
    }
  )

  ipcMain.handle(
    'os:carte:lierWorkItem',
    async (event, brute: unknown): Promise<ResultatDuRattachement> => {
      assertTrustedRendererSender(event, 'CarteDesBesoins')
      const cible = objet(brute)
      if (!liens || !lecture)
        return {
          ok: false,
          raison: 'Rattachement indisponible : la source de tickets n’est pas câblée.'
        }
      if (!demandeExiste(lireConversations(), cible.conversationId, cible.demande))
        return { ok: false, raison: 'Cette demande n’existe plus dans son fil.' }
      return rattacherALaMain(
        { ...lecture, etat: lireLiens(), ajouter: liens.ajouter },
        {
          conversationId: cible.conversationId,
          demande: cible.demande,
          saisie: cible.saisie,
          sourceId: cible.sourceId
        }
      )
    }
  )

  ipcMain.handle('os:carte:delierWorkItem', (event, brute: unknown) => {
    assertTrustedRendererSender(event, 'CarteDesBesoins')
    const cible = objet(brute)
    if (!liens) return { ok: false, raison: 'Liens indisponibles sur ce poste.' }
    if (!demandeExiste(lireConversations(), cible.conversationId, cible.demande))
      return { ok: false, raison: 'Cette demande n’existe plus dans son fil.' }
    return detacher(
      { ajouter: liens.ajouter },
      {
        conversationId: cible.conversationId,
        demande: cible.demande,
        sourceId: cible.sourceId,
        id: cible.id
      }
    )
  })

  // Aucun argument : les numéros à lire viennent des fils, jamais de la vue.
  ipcMain.handle('os:carte:verifierMentions', async (event): Promise<BilanDesMentions> => {
    assertTrustedRendererSender(event, 'CarteDesBesoins')
    if (!liens || !lecture) return BILAN_VIDE
    const carte = await calculateur.calculer()
    return verifierLesMentions(
      { ...lecture, etat: lireLiens(), ajouter: liens.ajouter },
      carte.projets.flatMap((p) => p.demandes)
    )
  })

  /*
   * LE CALCUL À FROID FAIT SANS LA VUE (« accélère un max le loading du board ») : la
   * première ouverture relisait les ~1 100 fils pendant que la vue affichait « Chargement… » — 2,0 s
   * mesurées, 1,0 s après le raccourci Markdown. Fait ici une fois la fenêtre affichée et les
   * archives dans le store, il laisse en mémoire ce que l'ouverture relit ensuite en ~20 ms ; une
   * ouverture pendant ce calcul partage le même (`enCours`). Un échec ne coûte que le gain :
   * l'ouverture refait le calcul et dit l'erreur, elle.
   */
  void (prechauffageApres ?? Promise.all([interfaceVisible, os.conversations.archivesChargees]))
    .then(() => calculateur.calculer())
    .catch((erreur: unknown) =>
      console.warn('[besoins] préchauffage du Board impossible :', erreur)
    )

  return {
    // Le calcul n'est lancé qu'au moment d'écrire, et jamais sans dossier choisi.
    recopierLeBoard: () => copieDeFinDeTour?.recopier(),
    lireLaCarte: () => calculateur.calculer()
  }
}
