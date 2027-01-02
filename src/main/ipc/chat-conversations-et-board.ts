import { nomUtilisateurCourant } from '../profil/identite-utilisateur'
import { registerConversationsIpc } from './conversations'
import { registerCarteDesBesoinsIpc } from './carte-des-besoins'
import { registerQuetesProposeesIpc } from './quetes-proposees'
import { brancherLeChemin } from './guide-du-projet'
import { surNaissanceDeProjet } from '../projets/naissance-du-projet'
import {
  creerAppelDeLEtude,
  creerAppelDuRecalage,
  creerQuetesProposees
} from '../board/quetes-proposees'
import { limiteDuMateriel } from '../app/limite-du-materiel'
import { bindingSousAgentsPourAppelCourt } from '../profil/roles'
import { creerDossierDuBoard, sousDossierDuPoste } from '../board/board-dossier'
import { creerPublicationDeLaPresence } from '../mascotte/quartier-presence'
import { groupeDe } from '../../renderer/src/components/conversation-groups'
import { ANIMAL_PAR_DEFAUT } from '../../shared/quartier-presence'
import { registerQuartierPresenceIpc } from './quartier-presence'
import { registerFilsPartagesIpc } from './fils-partages'
import { dossierIciSansDemander } from './export-de-fil'
import { quotaDuReleve, reglagesDuPostePartages } from '../board/fils-partages'
import { validerModeleDeConversation } from '../chat/modele-de-conversation'
import { etatPartageDuLot } from '../../shared/fils-partages'
import { dernierReleveAffiche } from '../modeles/model-quotas'
import { registerDemandesEntrePostesIpc } from './demandes-entre-postes'
import { registerApparenceIpc } from './apparence'
import { registerLangueIpc } from './langue'
import { registerCaptureElementIpc } from './capture-element'
import { creerMesureDesEcarts } from '../board/ecarts-des-fiches'
import type { ConversationPourLaCarte } from '../board/carte-des-besoins'
import { type BranchePourLaFiche, messagesRecopies } from '../board/fiches-de-demande'
import { lireDossiersProjetsClaude } from '../providers/dossiers-claude-cli'
import { registerChatArtifactsIpc } from './chat-artifacts'
import { app, ipcMain } from 'electron'
import { join } from 'path'
import { assertTrustedRendererSender } from './ipc-senders'
import { ensureAutowinAppData } from '../app/app-data'
import { homedir } from 'node:os'
import { canonicalProjectPath } from '../../shared/project-path'
import { DOSSIER_DES_COPIES_DE_FIL } from '../../shared/copie-du-fil'
import { branchesARattacher, resumeDuFil } from '../store/conversations'
import type { SuiviDesFilsCoupes, SuiviDesPlans } from './chat-boites'
import type { ContexteIpcChat } from '../index'

/**
 * LES CONVERSATIONS ET LE BOARD : canaux des fils, artefacts, langue, capture d’élément, Board du
 * poste, présence du quartier, carte des besoins, écarts des fiches, dossiers Claude.
 *
 * Appelé par `registerChatIpc` (src/main/ipc/chat.ts), à sa place dans l’ordre du démarrage.
 * L’état du démarrage arrive par `ctx` : les `let` d’index.ts s’y lisent par accesseur (`ctx.x`)
 * pour rester vivants.
 * Ce que construit un autre module du chat arrive par `deps`.
 */

/** Ce que `registerConversationsEtBoardIpc` reçoit de `registerChatIpc`, construit avant ou à côté de lui. */
export interface DependancesConversationsEtBoard {
  suiviDesFilsCoupes: SuiviDesFilsCoupes
  /** Les plans de lots, démarrés plus tard : le partage des fils y lit le rangement des lots. */
  suiviDesPlans: SuiviDesPlans
}

/** Ce que `registerConversationsEtBoardIpc` rend à `registerChatIpc`, qui le passe aux modules suivants. */
export interface ConversationsEtBoard {
  rattacherLaBranche: ContexteIpcChat['rattacherLaBrancheAuxFiches']
  dossierDesRetours: () => string
  dossierDesCopiesDeFil: () => string
  boardDuPoste: ReturnType<typeof registerCarteDesBesoinsIpc>
  mesureDesEcarts: ReturnType<typeof creerMesureDesEcarts>
  /** Le réglage du Board : l'envoi d'un fil à un collègue passe par son dossier. */
  dossierDuBoard: ReturnType<typeof creerDossierDuBoard>
}

/** IPC : conversations, Board et carte des besoins. */
export function registerConversationsEtBoardIpc(
  ctx: ContexteIpcChat,
  deps: DependancesConversationsEtBoard
): ConversationsEtBoard {
  const {
    activeChatTurns,
    agentModelsReady,
    appDataRoot,
    broadcast,
    bus,
    claudeAccounts,
    corbeilleDesConversations,
    dossierDuTour,
    fichesDeDemande,
    isolatedTestInstance,
    journalDesBesoins,
    os,
    pickDirectory,
    rattacherLaBrancheAuxFiches,
    repriseDesFilsActive,
    ticketSources,
    tickets
  } = ctx
  const { suiviDesFilsCoupes } = deps
  /*
   * UNE BRANCHE REPREND LE JOURNAL ET LES FICHES DE SA SOURCE. Le journal d'abord : une
   * question recopiée y redevient une question, au lieu d'une demande sans fiche. Fail-open, comme
   * le journal : un échec ici ne retient jamais le rattachement des fiches.
   */
  const rattacherLaBranche = (
    branche: Parameters<typeof rattacherLaBrancheAuxFiches>[0],
    source: Parameters<typeof rattacherLaBrancheAuxFiches>[1]
  ): Promise<number> => {
    try {
      journalDesBesoins.recopierLaBranche({
        branche: (branche as BranchePourLaFiche).id,
        source: (source as ConversationPourLaCarte).id,
        paires: messagesRecopies(branche as BranchePourLaFiche, source as ConversationPourLaCarte)
      })
    } catch (error) {
      console.warn('[besoins] branche non recopiée au journal :', error)
    }
    return rattacherLaBrancheAuxFiches(branche, source)
  }
  /** Les copies des essais et des retours à un tour : « Garder » ne reconnaît une façon que dedans. */
  const dossierDesRetours = (): string => join(ensureAutowinAppData(appDataRoot), 'retours-de-tour')
  /**
   * Les copies d'avant (`copies-de-fil/<fil>`), encore là jusqu'à leur retrait : une nouvelle copie ne s'y
   * ouvre plus (elle va sous la racine unique). La porte de fin de tour part de la copie notée sur le fil,
   * jamais de son nom.
   */
  const dossierDesCopiesDeFil = (): string =>
    join(ensureAutowinAppData(appDataRoot), DOSSIER_DES_COPIES_DE_FIL)
  os.filEnCorbeille = (fil) => corbeilleDesConversations.lire(fil)
  // Les canaux des conversations vivent dans src/main/ipc/conversations.ts.
  registerConversationsIpc({
    os,
    activeChatTurns,
    isolatedTestInstance,
    broadcast,
    pickDirectory,
    compterLectureIsolee: () => {
      ctx.isolatedConversationReadCount += 1
    },
    etatDeReprise: (fil) => suiviDesFilsCoupes.reprise?.etatDuFil(fil),
    relireLesFilsCoupes: () => {
      if (repriseDesFilsActive) suiviDesFilsCoupes.reprise?.replanifier()
    },
    dossierDuFil: (id) => dossierDuTour(id),
    dossierDesRetours: () => join(ensureAutowinAppData(appDataRoot), 'retours-de-tour'),
    couperLeRun: (id, motif) => bus.abortOrchestration(id, motif),
    corbeille: corbeilleDesConversations,
    rattacherLesFiches: rattacherLaBranche,
    agentModelsReady,
    lireModeles: () => ctx.agentModels
  })
  // Les canaux des artefacts du chat vivent dans src/main/ipc/chat-artifacts.ts.
  registerChatArtifactsIpc({ os })
  // La langue de Settings · Interface : l'agent répond dans celle qui est choisie.
  registerLangueIpc()
  registerApparenceIpc()
  // La capture de l'élément désigné par Alt+clic, jointe au brouillon du fil.
  registerCaptureElementIpc()
  // La carte des besoins : lecture seule, calculée ici où vivent tous les fils.
  // Work items : les liens prompt → task dans `liens-work-items.jsonl`, et la seule
  // LECTURE des fiches — aucune écriture chez le fournisseur n'est transmise.
  // Le dossier où le Board est recopié : réglé sur ce poste, rangé sous userData. Partagé
  // avec la présence du village commun, qui écrit à côté de `board.json`.
  const dossierDuBoard = creerDossierDuBoard({
    racine: app.getPath('userData'),
    utilisateur: nomUtilisateurCourant()
  })
  // La présence de ce poste dans le village commun : les tanukis de la vue, filtrés, dans
  // `<dossier du Board>\<compte>\presence.json`. Le réglage est relu à chaque écriture.
  const publicationDeLaPresence = creerPublicationDeLaPresence({
    poste: sousDossierDuPoste(nomUtilisateurCourant()),
    reglage: () => {
      const etat = dossierDuBoard.etat()
      return {
        dossier: etat.dossier,
        nom: dossierDuBoard.nomDuPoste().nom,
        partager: etat.partagerPresence !== false,
        // Toujours écrit, même sans choix : le réglage de l'Accueil montre l'animal que
        // les collègues voient, pas celui d'un tirage sur le nom du poste.
        animal: etat.animal ?? ANIMAL_PAR_DEFAUT,
        // La couleur de leur tenue ; absente = la tenue d'origine, rien à écrire.
        ...(etat.tenue ? { tenue: etat.tenue } : {}),
        // « Afficher mes agents à » des réglages de l'Accueil.
        masquesPour: etat.masquerPresencePour ?? [],
        // Les projets cochés dans le Board : seuls leurs tanukis partent. Absent = tous.
        projets: etat.projets ?? null
      }
    },
    // Le projet du fil, calculé comme sur le Board (`carte-des-besoins.ts`) : même clé, même repli.
    projetDuFil: (id) => {
      const fil = os.conversations.get(id)
      return fil ? groupeDe(fil, os.executionWorkspace).key : undefined
    }
  })
  registerQuartierPresenceIpc({ dossierDuBoard, publication: publicationDeLaPresence })
  // Mes fils recopiés à côté de `board.json`, ceux des collègues relus (vue Équipe). Ici, où vit
  // le seul réglage du Board : une seconde instance ne verrait pas l'interrupteur changé.
  registerFilsPartagesIpc({
    dossierDuBoard,
    sousDossier: sousDossierDuPoste(nomUtilisateurCourant()),
    conversations: os.conversations,
    // Le projet du fil calculé comme sur le Board : même clé que les projets cochés.
    projetDuFil: (fil) => {
      const groupe = groupeDe(fil, os.executionWorkspace)
      return { cle: groupe.key, libelle: groupe.label }
    },
    filsCharges: os.conversations.archivesChargees,
    quota: () => quotaDuReleve(dernierReleveAffiche()),
    // Le plan que le fil montre, comme la liste des fils de ce poste : un lot, pas son chef. Son état
    // dans le plan colore son segment dans la jauge du chef, chez les collègues.
    lotDuFil: (id) => {
      const vu = deps.suiviDesPlans.coordinateur?.planDuFil(id)
      if (vu?.role !== 'enfant' || vu.rang === undefined || vu.plan.chef === id) return undefined
      const lot = vu.plan.lots.find((l) => l.rang === vu.rang)
      return {
        chef: vu.plan.chef,
        rang: vu.rang,
        total: vu.plan.lots.length,
        ...(lot ? { etat: etatPartageDuLot(lot.etat) } : {})
      }
    },
    // « Importer chez moi » : son dossier pris ICI comme pour un fil qu'il m'envoie.
    dossierIci: (chemin) => dossierIciSansDemander(chemin, os.conversations),
    fournisseur: () => os.roles.all().orchestrator.provider,
    importerUnFil: (copie) => {
      const fil = os.conversations.importerTranscript(copie)
      broadcast({ type: 'refresh', scope: 'conversations' })
      return fil
    },
    // Le modèle et le compte que le fil s'est choisis : l'en-tête de mon fil chez un collègue.
    reglageDuFil: (fil) => ({
      ...(fil.modeleChoisi ? { modele: fil.modeleChoisi } : {}),
      ...(fil.claudeAccountId ? { compte: fil.claudeAccountId } : {})
    }),
    reglagesDuPoste: () => {
      const etat = claudeAccounts.current()
      return reglagesDuPostePartages({
        orchestrateur: os.roles.all().orchestrator,
        comptes: etat.accounts,
        compteActif: etat.activeId,
        // `ctx.agentModels` relu à chaque passage : le catalogue se rafraîchit en route.
        fournisseurs: ctx.agentModels.map((m) => m.provider)
      })
    },
    donnees: ensureAutowinAppData(appDataRoot),
    // Le choix d'un collègue pour un de MES fils, par le même chemin que mon en-tête
    // (`os:conversations:setModel`) : validé contre mon catalogue, rien d'autre ne change.
    appliquerModele: async (id, modele) => {
      let binding: ReturnType<typeof validerModeleDeConversation> | null = null
      if (modele) {
        await agentModelsReady
        binding = validerModeleDeConversation(modele, ctx.agentModels)
      }
      if (!os.conversations.choisirModele(id, binding)) throw new Error(`fil inconnu : ${id}`)
      broadcast({ type: 'refresh', scope: 'conversations' })
    },
    appliquerCompte: (id, compte) => {
      if (compte !== null && !claudeAccounts.find(compte))
        throw new Error(`compte inconnu sur ce poste : ${compte}`)
      if (!os.conversations.choisirCompteClaude(id, compte)) throw new Error(`fil inconnu : ${id}`)
      broadcast({ type: 'refresh', scope: 'conversations' })
    }
  })
  // Les demandes entre postes : écrire dans l'Autowin d'un collègue, répondre aux siennes. Ici aussi,
  // pour le même réglage du Board ; une demande acceptée lance un vrai tour dans le fil visé.
  registerDemandesEntrePostesIpc({
    dossierDuBoard,
    donnees: ensureAutowinAppData(appDataRoot),
    conversations: os.conversations,
    // Même clé que celle des fils recopiés : la demande vise un projet lu dans mon index.
    groupeDuFil: (fil) => groupeDe(fil, os.executionWorkspace),
    // Câblé plus loin au démarrage (`chat-plans-et-taches.ts`) : relu à chaque acceptation.
    lancer: (conversationId, prompt) =>
      bus.lancerDansConversation
        ? bus.lancerDansConversation(conversationId, prompt)
        : Promise.resolve({ ok: false, error: 'lancement dans un fil non câblé' }),
    filsCharges: os.conversations.archivesChargees,
    filOuvert: () => broadcast({ type: 'refresh', scope: 'conversations' })
  })
  // Rend la copie du Board de fin de tour, appelée par l'observateur de fin de tour.
  const boardDuPoste = registerCarteDesBesoinsIpc({
    os,
    journal: journalDesBesoins,
    racineDesLiens: app.getPath('userData'),
    tickets: {
      listSources: () => ticketSources.list(),
      get: (request) => tickets.get(request)
    },
    dossierDuBoard,
    choisirDossier: pickDirectory,
    // Où la copie de fin de tour garde les états posés à la main.
    racineDuPoste: app.getPath('userData'),
    // Un post-it par RUN.md léger : la fiche de chaque demande rangée.
    lireFiches: fichesDeDemande.fichesParDemande,
    // Câblé plus loin au démarrage : relu à chaque lecture des quêtes.
    lirePlans: () => bus.plansDeLots?.plans?.() ?? [],
    // Un projet coché ou décoché : les tanukis suivent dans les 5 s, sans attendre le battement.
    apresChoixDesProjets: () => publicationDeLaPresence.reglageChange()
  })
  const quetesProposees = creerQuetesProposees({
    racine: app.getPath('userData'),
    lireLaCarte: boardDuPoste.lireLaCarte,
    demander: creerAppelDeLEtude({
      registry: os.registry,
      cost: os.cost,
      roles: () => os.roles.all()
    }),
    situer: creerAppelDuRecalage({
      registry: os.registry,
      cost: os.cost,
      modele: (fil) => bindingSousAgentsPourAppelCourt(os.roles, os.conversations, fil)
    }),
    prendrePlace: limiteDuMateriel.prendrePlace,
    apresChangement: () => broadcast({ type: 'refresh', scope: 'quetes' }),
    fils: {
      prets: os.conversations.archivesChargees,
      ouvrir: (titre, dossier) => {
        const { id } = os.conversations.create({
          title: titre,
          provider: os.roles.all().orchestrator?.provider ?? 'claude',
          projectPath: dossier
        })
        broadcast({ type: 'refresh', scope: 'conversations' })
        return id
      },
      // Câblé plus loin au démarrage, comme pour les demandes entre postes.
      lancer: (fil, message) =>
        bus.lancerDansConversation
          ? bus.lancerDansConversation(fil, message)
          : Promise.resolve({ ok: false, error: 'lancement dans un fil non câblé' }),
      lire: (id) => {
        const fil = os.conversations.get(id)
        if (!fil) return undefined
        const demande = [...fil.messages].reverse().find((m) => m.role === 'user')
        return {
          ...(demande ? { demande: { ts: demande.ts, texte: demande.content } } : {}),
          // Publier compte : la quête suivante part du projet où ce travail est arrivé.
          occupe: bus.filAuTravail(id) || bus.publicationEnVol?.(id) === true,
          question: resumeDuFil(fil).lastAssistantAsksUser === true,
          dernier: fil.messages.at(-1)
        }
      },
      messages: (id) => os.conversations.get(id)?.messages ?? [],
      dire: (id, texte) => {
        // Fermée juste après l'écriture, l'app la referait au démarrage suivant.
        if (os.conversations.get(id)?.messages.some((m) => m.content === texte)) return
        os.conversations.append(id, { role: 'assistant', content: texte })
        broadcast({ type: 'refresh', scope: 'conversations' })
        broadcast({ type: 'refresh', scope: 'chat', convId: id })
      },
      bouges: (depuis) =>
        os.conversations
          .list()
          .filter((fil) => fil.updatedAt >= depuis && !fil.enCoulisses)
          .map((fil) => fil.id)
    },
    // Une instance d'essai ne paie rien que personne n'a demandé.
    seule: repriseDesFilsActive
  })
  registerQuetesProposeesIpc(quetesProposees)
  surNaissanceDeProjet((projet) => {
    quetesProposees
      .naitre(projet)
      .catch((erreur: unknown) => console.warn('[quêtes] naissance non gardée :', erreur))
  })
  // Le dossier du fil peut être sa copie de travail : le chemin est rangé sous celui du projet.
  brancherLeChemin((id) => {
    const fil = os.conversations.get(id)
    return fil ? quetesProposees.chemin(groupeDe(fil, os.executionWorkspace).key) : null
  })
  if (repriseDesFilsActive) app.once('before-quit', quetesProposees.demarrer())
  // Les RUN.md légers comparés au Board : le Board est lu, jamais changé.
  const mesureDesEcarts = creerMesureDesEcarts({
    racine: app.getPath('userData'),
    lireLaCarte: boardDuPoste.lireLaCarte,
    lireLignes: fichesDeDemande.lignes,
    // Une fiche qui contredit le Board suit son état : la mesure ne fait que constater sinon.
    resynchroniser: fichesDeDemande.resynchroniser
  })
  /*
   * Les branches nées avant le rattachement (les « façon 1/3 », seules
   * demandes sans fiche de `ecarts.json`) : leurs demandes recopiées rejoignent la fiche d'origine,
   * une fois, quand tous les fils sont chargés. Rejoué au démarrage suivant, cela n'ajoute rien.
   */
  void os.conversations.archivesChargees
    .then(async () => {
      // fix-ok: la boucle tourne sur la liste prise avant la première attente : relire chaque fil
      // pendant l'attente ferait sauter une branche supprimée entre-temps.
      for (const branche of branchesARattacher(os.conversations)) {
        const source = branche.forkedFrom && os.conversations.get(branche.forkedFrom.conversationId)
        if (source) await rattacherLaBranche(branche, source)
      }
    })
    .catch((error) => console.warn('[fiches] branches non rattachées :', error))
    // Une interruption avant l'indexation laisse aussi des demandes sans fiche hors des branches.
    .finally(() => mesureDesEcarts.planifier())

  // fix-ok: cause mesurée — aucun code du dépôt ne lisait `~/.claude.json` (grep « claude.json »
  // vide dans src/ avant ce travail) : la liste des dossiers du Chat ne pouvait donc pas
  // s'enrichir des projets claude.exe. Sonde réelle sur le poste : 24 entrées `projects`,
  // 5 vrais projets après filtre.
  // Les projets déjà ouverts dans claude.exe : le main lit et FILTRE `~/.claude.json`,
  // le renderer ne reçoit que des chemins de dossiers — jamais le contenu du profil (jetons,
  // comptes). Relu à CHAQUE appel plutôt que mis en cache : le fichier bouge à chaque session
  // claude.exe, et le renderer n'appelle qu'une fois par montage du Chat.
  ipcMain.handle('os:dossiersClaudeCli', (event) => {
    assertTrustedRendererSender(event, 'Dossiers Claude CLI')
    return lireDossiersProjetsClaude()
  })
  // « This computer » dans le choix du dossier de travail : travailler sur la machine
  // sans projet, comme claude.exe lancé depuis le dossier personnel. Le renderer n'a pas le
  // disque : seul le main connaît ce dossier.
  ipcMain.handle('os:dossierPersonnel', (event) => {
    assertTrustedRendererSender(event, 'Dossier personnel')
    return canonicalProjectPath(homedir()) ?? homedir()
  })
  return {
    rattacherLaBranche,
    dossierDesRetours,
    dossierDesCopiesDeFil,
    boardDuPoste,
    mesureDesEcarts,
    dossierDuBoard
  }
}
