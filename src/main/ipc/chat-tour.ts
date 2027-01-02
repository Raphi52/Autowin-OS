import { registerCarteDesBesoinsIpc } from './carte-des-besoins'
import { creerMesureDesEcarts } from '../board/ecarts-des-fiches'
import type { ConversationPourLaCarte } from '../board/carte-des-besoins'
import {
  type ObservateurFinDeTour,
  suivreLaFinDuTour,
  annoncerLaFinDuTour,
  type RunPilotChat
} from '../chat/run-pilot-chat'
import { creerAvisAvantTour } from '../chat/avis-avant-tour'
import { viseCouncil } from '../chat/council-tour'
import { modeleDuTour } from '../chat/modele-de-conversation'
import { RelaisEntreTours, estLaisseAuSuivant, laisseAuSuivant } from '../chat/relais-entre-tours'
import {
  arreteParLaPersonne,
  decisionDeReparation,
  estUneReparationDuRefus,
  lancerLaReparationDuRefus
} from '../chat/reparation-du-refus'
import { annonceEnvoiRegle } from '../chat/annonce-commit-local'
import { SUITE_NOUVEL_ESSAI, TOUR_SUIVANT_ARRETE } from '../../shared/echec-publication'
import { estMurDeQuota } from '../../shared/reprise-quota'
import { relireLeGrosTour, type DependancesDeRelecture } from '../chat/relecture-gros-tour'
import { lireLesCommitsDuLot } from '../chat/commits-du-lot'
import { rendementEnFinDeTache } from '../chat/rendement-fin-de-tache'
import { controlerRetourDuLot } from '../chat/controle-lot-direct'
import { activiteDeLEnvoi } from '../../shared/plan-de-lots-preuves'
import { raisonDeLErreur } from '../../shared/raison-de-l-erreur'
import { jugementDuTour } from '../commands/jugement-plan'
import type { SuiviDuPlan } from '../runs/relaunch-resumable-run'
import { typerCeQuiPart, typeurTsc } from '../verify/typage-avant-publication'
import { reprisesDePublication, type TravailEnAttente } from '../verify/controles-de-publication'
import {
  revenirSiSaCopieADisparu,
  dossierDuFilOuvertPar,
  refuserTourSiDossierDisparu,
  type IssueDuPassage
} from '../conversations/bascule-dossier-conversation'
import { photographierDebutDeTour } from '../chat/chat-turn-publication'
import {
  lireAmont,
  autorisationDuFil,
  decisionGitApresFil,
  filDeLaPasse,
  commitsPublies,
  blocDuTour
} from '../git/git-apres-fil'
import { defaultGitRunner, type AutoCloseReport } from '../runs/run-autoclose'
import { creerNotifieurDeFinDeTour } from '../app/notification-fin-de-tour'
import { photographierLeCode } from '../git/photo-du-code'
import { noterLaDemandeFinie } from '../copies/demande-finie'
import { cleDuProjet } from '../git/file-par-projet'
import { inscrireCopieALaDemande } from '../copies/copie-a-la-demande-app'
import { ouvrirLesBrouillonsAPoser } from '../copies/brouillons-a-poser'
import { engagerLEnvoi, type DebutDuTour } from '../copies/copie-de-tache'
import { suivreLesGestes } from '../activity/gestes-en-direct'
import { join } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import { JOURNAL_DES_PASSAGES } from '../verify/passages-de-controle'
import { lireActiviteSansBloquer } from '../activity/conv-activity'
import { readConversationTurnFilePaths } from '../activity/conversation-file-trace-spool'
import { nativeSkills } from '../app/native-registry'
import { racineDeLApplication } from '../profil/identite-entreprise'
import { branchesARattacher } from '../store/conversations'
import type { DossierDuTourDuChat } from './chat-dossier-du-tour'
import type {
  SuiviGitApresFil,
  SuiviDesPlans,
  ReparationDuRefus,
  SuiviDesFilsCoupes
} from './chat-boites'
import type { ContexteIpcChat } from '../index'

/**
 * LE TOUR DE CHAT TEL QUE LE LANCENT LES CANAUX : compté dès la réception, passé dans sa copie,
 * photographié avant et après, suivi jusqu’à sa fin (plans de lots, Board, publication).
 *
 * Appelé par `registerChatIpc` (src/main/ipc/chat.ts), à sa place dans l’ordre du démarrage.
 * L’état du démarrage arrive par `ctx` : les `let` d’index.ts s’y lisent par accesseur (`ctx.x`)
 * pour rester vivants.
 * Ce que construit un autre module du chat arrive par `deps`.
 */

/** Ce que `creerLeTourDuChat` reçoit de `registerChatIpc`, construit avant ou à côté de lui. */
export interface DependancesTourDuChat {
  lancerTour: RunPilotChat
  avisAvantTour: ReturnType<typeof creerAvisAvantTour>
  alignerDossierSurLaDemande: DossierDuTourDuChat['alignerDossierSurLaDemande']
  avertirDossierSansEffet: DossierDuTourDuChat['avertirDossierSansEffet']
  passerLeFilDansSaCopie: DossierDuTourDuChat['passerLeFilDansSaCopie']
  rangerSurLePremierMessage: DossierDuTourDuChat['rangerSurLePremierMessage']
  ouvrirLaCopieEnPleinTour: DossierDuTourDuChat['ouvrirLaCopieEnPleinTour']
  noterLaCopieDejaOuverte: DossierDuTourDuChat['noterLaCopieDejaOuverte']
  rattacherLaBranche: ContexteIpcChat['rattacherLaBrancheAuxFiches']
  mesureDesEcarts: ReturnType<typeof creerMesureDesEcarts>
  notifierFinDeTour: ReturnType<typeof creerNotifieurDeFinDeTour>
  suiviGitApresFil: SuiviGitApresFil
  suiviDesPlans: SuiviDesPlans
  reparationDuRefus: ReparationDuRefus
  planifierLeMenageDesCopies: () => void
  suiviDesFilsCoupes: SuiviDesFilsCoupes
  boardDuPoste: ReturnType<typeof registerCarteDesBesoinsIpc>
  deposerCompteRendu: DependancesDeRelecture['deposerCompteRendu']
}

/** Ce que `creerLeTourDuChat` rend à `registerChatIpc`, qui le passe aux modules suivants. */
export interface TourDuChat {
  tourCompteDesReception: RunPilotChat
  observateurDesPlans: ObservateurFinDeTour
  runPilotChat: RunPilotChat
  suiviDuPlan: SuiviDuPlan
}

/** Le tour de chat câblé : ce que lancent `os:pilotChat`, la reprise et les tâches. */
export function creerLeTourDuChat(ctx: ContexteIpcChat, deps: DependancesTourDuChat): TourDuChat {
  const {
    activeChatTurns,
    agentModelsReady,
    broadcast,
    bus,
    dossierDuTour,
    fichesDeDemande,
    journalDesBesoins,
    mascotteDuBureau,
    os,
    publicationsEnVol,
    repriseDesFilsActive
  } = ctx
  const {
    lancerTour,
    avisAvantTour,
    alignerDossierSurLaDemande,
    avertirDossierSansEffet,
    passerLeFilDansSaCopie,
    rangerSurLePremierMessage,
    ouvrirLaCopieEnPleinTour,
    noterLaCopieDejaOuverte,
    rattacherLaBranche,
    mesureDesEcarts,
    notifierFinDeTour,
    suiviGitApresFil,
    suiviDesPlans,
    reparationDuRefus,
    planifierLeMenageDesCopies,
    suiviDesFilsCoupes,
    boardDuPoste,
    deposerCompteRendu
  } = deps
  const enArrierePlan = new Set<string>()
  const relaisEntreTours = new RelaisEntreTours()
  os.contextePublication = (fil) => ({
    chef: suiviDesPlans.coordinateur?.planDuFil(fil)?.plan.chef,
    deFond: enArrierePlan.has(fil)
  })
  /*
   * LA REPONSE PART TOUT DE SUITE, LE RANGEMENT SE FAIT A COTE (2026-09-26).
   *
   * Avant, le tour ATTENDAIT l'appel au modele qui range la conversation (~5 s au premier message) :
   * attente sans un mot, et faux « Reponse interrompue avant la fin » pendant ce trou.
   * Le rangement n'est plus attendu. Il demarre APRES la bascule par chemin cite (qui
   * prime et le rend inutile), et un rangement qui deplacerait le dossier de travail attend
   * `finDuTour` : un tour ne change jamais de dossier en cours de route.
   * La demande compte toujours comme EN COURS des sa reception (voir trackPreparation).
   */
  const tourCompteDesReception: typeof lancerTour = (...args) =>
    activeChatTurns.trackPreparation(args[2], () => tourRelaye(args))
  // Compté aussi pour l'envoi du tour d'avant, qui lui laisse la copie (`relais-entre-tours.ts`).
  const tourRelaye = (args: Parameters<typeof lancerTour>): ReturnType<typeof lancerTour> =>
    relaisEntreTours.suivre(args[2], async (relais) => {
      const conversationId = args[2]
      // Même réservation et même arrêt. Le classement du fil appellerait un quatrième
      // modèle et la publication interpréterait le compte rendu comme un travail à envoyer.
      if (viseCouncil(args[1], args[7])) return lancerTour(...args)
      if (typeof conversationId !== 'string' || !conversationId.trim()) return lancerTour(...args)
      reprisesDePublication.annuler(conversationId)
      /*
       * DOSSIER RANGÉ DISPARU : LE TOUR EST REFUSÉ, il ne part jamais dans le dépôt partagé. Le fil
       * reçoit la raison (chemin perdu + geste pour en choisir un autre) AVANT toute autre étape ;
       * l'erreur levée est celle des autres refus d'avant-tour (`suivreLaFinDuTour` la relaie), donc
       * sans plantage : l'issue du tour passe simplement en échec.
       */
      // Sauf pour SA copie de fil disparue (retirée par le ménage pendant que le fil dormait) : le fil
      // revient à son dossier d'avant, et son passage plus bas lui en rouvre une neuve. Un tour repris
      // après un redémarrage ne change jamais de dossier en route : lui reste refusé.
      if (
        args[4] === undefined &&
        revenirSiSaCopieADisparu(os.conversations.get(conversationId), () =>
          os.conversations.revenirDeLaCopie(conversationId)
        )
      )
        broadcast({ type: 'refresh', scope: 'conversations' })
      refuserTourSiDossierDisparu(os.conversations.get(conversationId)?.projectPath, (raison) => {
        os.conversations.append(conversationId, { role: 'assistant', content: raison })
        broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
      })
      // Les avis qui suivent (dossier basculé, copie ouverte, modèle indisponible) attendent le
      // début du tour, où le message envoyé est enregistré (`avis-avant-tour.ts`) : libérés là par
      // `run-pilot-chat.ts`, sinon dans le `finally` du tour, à côté de `finirTour()`.
      avisAvantTour.retenir(conversationId)
      alignerDossierSurLaDemande(conversationId, args[1])
      avertirDossierSansEffet(conversationId, os.conversations.get(conversationId)?.projectPath)
      /*
       * UNE COPIE PAR FIL D'AUTOWINOS, décidée ICI : après la bascule par chemin cité (qui prime),
       * avant que le dossier du tour soit lu (photos, cwd du CLI, clé de session). Un tour REPRIS
       * après un redémarrage (`args[4]`) a commencé avant : il ne change jamais de dossier en route.
       * fix-ok: cause mesurée — rien ne faisait passer un fil dans sa copie : les 10 cas de
       * `preparerLeDossierDuTour` (bascule-dossier-conversation.test.ts) et le passage sans reprise de
       * session (agent-pilot.session-resume.test.ts) étaient rouges sur le code d'avant.
       */
      const passage: IssueDuPassage =
        args[4] === undefined ? await passerLeFilDansSaCopie(conversationId, args[1]) : 'rien'
      /*
       * LE MODÈLE DU FIL (2026-10-11) : une conversation peut porter son propre modèle.
       * Un modèle imposé par l'appelant (reprise d'un tour coupé, qui rejoue SON modèle d'origine)
       * prime : on ne remplit que la place vide. Un choix devenu indisponible est DIT dans le fil,
       * puis le tour part sur le modèle par défaut au lieu d'échouer au premier appel.
       */
      if (args[3] === undefined) {
        await agentModelsReady.catch(() => undefined)
        const modele = modeleDuTour(
          os.conversations.get(conversationId)?.modeleChoisi,
          ctx.agentModels
        )
        // Ce choix règle le chat seul. Un modèle imposé de l'extérieur règle aussi les commandes.
        if (modele.kind === 'choisi') args[3] = { modeleDuFil: modele.binding }
        else if (modele.kind === 'indisponible') {
          // Même forme que la bascule de dossier (`alignerDossierSurLaDemande`) : avis retenu
          // jusqu'au départ du tour, sous le message envoyé.
          avisAvantTour.annoncer(
            conversationId,
            `⚠️ Le modèle choisi pour cette conversation (${modele.voulu.provider} · ${modele.voulu.model ?? 'modèle par défaut'}) n'est plus disponible : ${modele.motif}. Ce tour part sur le modèle par défaut de l'application.`
          )
        }
      }
      let finirTour!: () => void
      const finDuTour = new Promise<void>((resolve) => {
        finirTour = resolve
      })
      void rangerSurLePremierMessage(conversationId, args[1], finDuTour).catch((error) => {
        // Un rangement rate ne doit JAMAIS toucher la reponse : il est seulement journalise.
        console.warn('[rangement] premier message non range :', error)
      })
      /*
       * ENCHAINEMENT AUTO DU CHAT : l'interrupteur ne publiait que les taches d'agent.
       * Photo de l'arbre AVANT le tour (~65 ms), publication APRES un tour reussi, sans faire
       * attendre la reponse. Un tour arrete ou en echec ne publie rien.
       */
      // L'amont AVANT le tour : ses commits publiés (par lui ou par l'enchaînement) ont leur bloc à
      // la fin. Jamais attendu ici : une lecture lente ne retient pas la réponse.
      const amontAuDebut = defaultGitRunner()
        .then((git) => lireAmont(git, dossierDuTour(conversationId)))
        .catch(() => undefined)
      const departDuTour = Date.now()
      let finDesEnvois: Promise<unknown> = Promise.resolve()
      // Avant le relevé des fichiers déjà modifiés : ce qui changerait entre les deux n'aurait pas d'auteur.
      const gestesDuTour =
        passage === 'a-la-demande' || os.autoCloseEnabled()
          ? suivreLesGestes(conversationId)
          : undefined
      const suiviDesGestes = passage === 'a-la-demande' ? gestesDuTour : undefined
      let debutPublication = os.autoCloseEnabled()
        ? await photographierDebutDeTour(dossierDuTour(conversationId))
        : undefined
      /*
       * PHOTO DU CODE AU DEBUT DU TOUR (2026-10-21) : de quoi « revenir a ce tour » plus
       * tard, dans une copie separee (`photo-du-code.ts`, ~200 ms, jamais bloquante au-dela de 5 s).
       * Pas pour un tour REPRIS apres un redemarrage (`args[4]`) : il a commence avant, la photo
       * montrerait un etat a moitie ecrit sous le nom de son debut.
       */
      const filAvant = os.conversations.get(conversationId)
      // Lancé avant la photo et attendu après elle : la réponse n'attend pas deux fois.
      const etatFini = noterLaDemandeFinie({
        copie: filAvant?.copieDuFil?.chemin,
        conversationId,
        messages: filAvant?.messages ?? [],
        demande: args[1].findLast((m) => m.role === 'user')?.content,
        tourRepris: args[4] !== undefined
      })
      if (args[4] === undefined)
        await photographierLeCode({ dossier: dossierDuTour(conversationId), conversationId })
      const demandeFinie = await etatFini
      /*
       * LA COPIE À LA PREMIÈRE ÉCRITURE : le tour part dans le dossier partagé, et sa copie s'ouvre
       * quand le contrôle du CLI voit la première écriture dans le code. La photo de publication
       * passe alors sur la copie, neuve : c'est elle que la porte publiera à la fin du tour.
       */
      const depotDuPassage = dossierDuTour(conversationId)
      /*
       * Ce qui était déjà non commité dans le dossier partagé au départ du tour. Ce que CE fil y écrit ensuite,
       * avant l'ouverture (un script que le contrôle ne voit pas d'avance), est repris par la copie ; ce qu'un
       * autre fil y écrit au même moment ne l'est pas (`gestes-en-direct.ts`).
       * Sans état lisible (pas de dépôt, git trop lent), rien n'est repris, jamais le travail d'un autre.
       */
      const etatAuDebut =
        passage === 'a-la-demande'
          ? (debutPublication ?? (await photographierDebutDeTour(depotDuPassage)))
          : undefined
      const enPleinTour: DebutDuTour | undefined =
        suiviDesGestes && etatAuDebut?.repo
          ? {
              salesAuDebut: etatAuDebut.dirty,
              attribuer: (chemins) => suiviDesGestes.attribuer(depotDuPassage, chemins)
            }
          : undefined
      const retirerCopieALaDemande =
        passage === 'a-la-demande'
          ? inscrireCopieALaDemande(conversationId, {
              depot: depotDuPassage,
              salesAuDebut: enPleinTour?.salesAuDebut,
              ouvrir: async () => {
                const ouverte = await ouvrirLaCopieEnPleinTour(
                  conversationId,
                  depotDuPassage,
                  enPleinTour
                )
                if (ouverte.ok && debutPublication)
                  debutPublication = await photographierDebutDeTour(ouverte.chemin)
                return ouverte
              }
            })
          : () => undefined
      if (args[5]?.background) enArrierePlan.add(conversationId)
      try {
        // Une réparation remplace les restes du fil dans le dossier partagé : la garde n'accepte que ceux-là.
        const copieDuFil = os.conversations.get(conversationId)?.copieDuFil
        const fermerLesBrouillons =
          copieDuFil && estUneReparationDuRefus(args[1].findLast((m) => m.role === 'user')?.content)
            ? await ouvrirLesBrouillonsAPoser({
                conversationId,
                copie: copieDuFil.chemin,
                depot: copieDuFil.depot
              })
            : undefined
        const resultat = await lancerTour(...args).finally(() => fermerLesBrouillons?.())
        const commandesDuTour = gestesDuTour?.commandes() ?? []
        // Avant toute décision d'envoi : elle dépend de la copie que porte le fil.
        await noterLaCopieDejaOuverte(conversationId)
        const enCoulisses = os.conversations.get(conversationId)?.enCoulisses === true
        // Carte des besoins : jamais attendu, un échec n'atteint jamais la réponse.
        if (!enCoulisses)
          void journalDesBesoins
            .noterTour({
              conversationId,
              turnId: resultat.turnId,
              messages: os.conversations.get(conversationId)?.messages ?? [],
              dossier: dossierDuTour(conversationId),
              texteReponse: resultat.text
            })
            // RUN.md léger : même garantie, un échec n'atteint jamais la réponse.
            .then((evenement) =>
              evenement
                ? fichesDeDemande.noterTour({
                    evenement,
                    conversation: os.conversations.get(conversationId) as unknown as
                      ConversationPourLaCarte | undefined
                  })
                : null
            )
            .then(async (ligne) => {
              if (!ligne) return
              /*
               * Une branche née PENDANT ce tour n'a rien trouvé à
               * rattacher : la fiche de cette demande n'existait pas encore. Elle la rejoint maintenant,
               * sans attendre le prochain démarrage.
               */
              const source = os.conversations.get(conversationId)
              if (source)
                for (const branche of branchesARattacher(os.conversations, conversationId))
                  await rattacherLaBranche(branche, source)
              // Le panneau RUN.md du fil relit ses fiches : la nouvelle s'y montre sans rouvrir le fil.
              broadcast({ type: 'refresh', scope: 'workflows' })
            })
            .catch((error) => console.warn('[besoins] tour non noté :', error))
        // Un fil en coulisses n'est la demande de personne : ni carte au Board, ni notification.
        if (!enCoulisses) {
          notifierFinDeTour(conversationId, {
            ...resultat,
            tourDeFond: args[5]?.background === true,
            // Les gardes de publication des suites lisent la demande du tour (boutons de la bulle).
            demandeDuTour: [...args[1]].reverse().find((m) => m.role === 'user')?.content
          })
          mascotteDuBureau.finDeTour(conversationId, {
            ...resultat,
            tourDeFond: args[5]?.background === true
          })
        }
        let publicationDuTour: Promise<AutoCloseReport | undefined> = Promise.resolve(undefined)
        const lot = jugementDuTour(bus, conversationId, resultat.turnId) === 'lot'
        const demandeDuTour = [...args[1]].reverse().find((m) => m.role === 'user')?.content
        const deFond = args[5]?.background === true
        const lotDePlan =
          lot || suiviDesPlans.coordinateur?.planDuFil(conversationId)?.role === 'enfant'
        // Jamais attendue : la réponse est rendue, l'avis arrive ensuite dans le fil.
        void os.executionSupervisor
          .runOutsideCurrent(() =>
            relireLeGrosTour(
              {
                bus,
                fichiersDuTour: readConversationTurnFilePaths,
                annoncer: (fil, texte) => avisAvantTour.annoncer(fil, texte),
                deposerCompteRendu
              },
              {
                conversationId,
                resultat,
                demande: demandeDuTour,
                dossier: dossierDuTour(conversationId),
                lotDePlan,
                deFond
              }
            )
          )
          .catch((error) => console.warn('[relecture du gros tour] non faite :', error))
        // Jamais attendu non plus : la mesure est locale, et un éventuel passage a son propre fil, en coulisses.
        void rendementEnFinDeTache(
          {
            donnees: ensureAutowinAppData(),
            actif: () => nativeSkills().find((s) => s.id === 'rendement')?.enabled !== false,
            activite: (fil) => lireActiviteSansBloquer(fil),
            ouvrirUnFil: (titre) => {
              const depot = racineDeLApplication()
              if (!depot) return undefined
              const { provider } = os.roles.getBinding('orchestrator')
              const { id } = os.conversations.create({
                title: titre,
                provider,
                enCoulisses: true
              })
              os.conversations.rangerDansDossier(id, depot)
              broadcast({ type: 'refresh', scope: 'conversations' })
              return id
            },
            envoyerTour: reparationDuRefus.envoyerTour
          },
          {
            conversationId,
            turnId: resultat.turnId,
            ok: resultat.ok,
            annule: resultat.cancelled === true,
            lotDePlan,
            demande: demandeDuTour,
            reponse: resultat.text,
            travailRetenu: () =>
              os.tourLaisseDuTravail({
                conversationId,
                turnId: resultat.turnId,
                repo: debutPublication?.repo
              })
          }
        ).catch((error) => console.warn('[rendement] tâche non mesurée :', error))
        const autoriser = (): ReturnType<typeof autorisationDuFil> =>
          autorisationDuFil(os, conversationId, { demande: demandeDuTour, deFond })
        // La porte d'une copie n'envoie rien : un « sans push » ne retient que le dossier partagé.
        const refusDuPassage = (accord: ReturnType<typeof autoriser>): string | undefined =>
          os.conversations.get(conversationId)?.copieDuFil ? accord.refusLocal : accord.refus
        const accord = autoriser()
        const refus = refusDuPassage(accord)
        const { demande } = accord
        const signaler = async (motif: string): Promise<AutoCloseReport | undefined> => {
          const rapport = await os.refuserLaPublication(
            { conversationId, turnId: resultat.turnId, repo: debutPublication?.repo },
            motif
          )
          if (rapport) broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
          return rapport
        }
        const controlerLeLot = (
          publication: Promise<AutoCloseReport | undefined>
        ): ReturnType<typeof controlerRetourDuLot> =>
          controlerRetourDuLot(
            resultat,
            publication,
            (chemins) => {
              const depot = dossierDuFilOuvertPar(os.conversations.get(conversationId))
              return bus.verifierAvantPublication(depot ?? os.executionWorkspace, chemins, [
                conversationId
              ])
            },
            // Envoi éteint ou interdit : un commit resté local est alors ce qui était demandé, le chef examine.
            debutPublication?.repo && !refus
              ? async () =>
                  lireLesCommitsDuLot({
                    conversationId,
                    depuis: departDuTour,
                    depot:
                      dossierDuFilOuvertPar(os.conversations.get(conversationId)) ??
                      os.executionWorkspace,
                    commandes: commandesDuTour,
                    runGit: await defaultGitRunner()
                  })
              : undefined
          )
        // Le lot attend l'issue de la reprise : sans elle, il attendrait pour toujours.
        const direAuPlan = (retour: { echec?: string; prouve?: boolean }): void => {
          if (!lot) return
          suiviDesPlans.coordinateur?.surActiviteDesRuns([
            {
              agentId: activiteDeLEnvoi(conversationId),
              conversationId,
              ...(retour.echec === undefined
                ? { publication: 'published', verdict: retour.prouve ? 'green' : 'unknown' }
                : { publication: 'blocked', plusDeReprise: true, detail: retour.echec })
            }
          ])
        }
        const conclureLaReprise = async (
          envoi: Promise<AutoCloseReport | undefined>
        ): Promise<void> => {
          if (!lot) return
          const rapport = await envoi.catch((error) => {
            direAuPlan({ echec: raisonDeLErreur(error) })
            throw error
          })
          // Un tour plus récent porte ce travail : c'est sa fin qui conclura le lot.
          if (estLaisseAuSuivant(rapport)) return
          const { echecOrchestration, orchestrationReussie } = await controlerLeLot(
            Promise.resolve(rapport)
          )
          direAuPlan({ echec: echecOrchestration, prouve: orchestrationReussie })
        }
        const tourRefuse = (rapport: unknown): Parameters<typeof decisionDeReparation>[0] => ({
          rapport,
          // Le texte du TOUR, pas la dernière parole humaine : une réparation ne se relance pas.
          demande: demandeDuTour ?? '',
          deFond,
          lotDePlan,
          filOccupe: activeChatTurns.isInFlight(conversationId)
        })
        // La porte a refusé le travail du fil : l'app lance elle-même le tour qui règle la cause, une
        // fois la publication close. Sans lui, l'utilisateur devait lire le refus et le demander.
        const reparerSeul = (rapport: unknown): void => {
          const { envoyerTour } = reparationDuRefus
          if (!envoyerTour) return
          lancerLaReparationDuRefus(
            {
              envoyerTour,
              journal: (message, detail) =>
                console.warn('[reparation du refus]', message, detail ?? '')
            },
            { conversationId, ...tourRefuse(rapport) }
          )
        }
        /** L'envoi laissé à un tour qui s'est arrêté avant : dit dans le fil, puis réparé. */
        const direLeTravailLaisse = (): void => {
          void signaler(TOUR_SUIVANT_ARRETE)
            .then((rapport) => {
              const messages = os.conversations.get(conversationId)?.messages ?? []
              if (!refusDuPassage(autoriser()) && !arreteParLaPersonne(messages))
                reparerSeul(rapport)
            })
            .catch((error) => console.warn('[enchainement chat] refus non annoncé :', error))
        }
        let repriseManquee = false
        // Même sans photo de départ, les traces du tour permettent de signaler le travail retenu.
        if (resultat.ok && !resultat.cancelled && refus) {
          publicationDuTour = signaler(refus)
          relais.envoyer(publicationDuTour)
        } else if (debutPublication && resultat.ok && !resultat.cancelled) {
          const debut = debutPublication
          const publier = (reprise?: TravailEnAttente): Promise<AutoCloseReport | undefined> => {
            const finPublication = publicationsEnVol.debut(
              conversationId,
              os.tourLaisseDuTravail({ conversationId, turnId: resultat.turnId, repo: debut.repo }),
              cleDuProjet(
                os.conversations.get(conversationId)?.copieDuFil?.depot ??
                  debut.repo ??
                  dossierDuTour(conversationId)
              )
            )
            // Le redémarrage attend cet envoi, « Quitter » non : la fiche le fait reprendre à la réouverture.
            const finDeLEnvoi = engagerLEnvoi(
              ensureAutowinAppData(),
              conversationId,
              resultat.turnId
            )
            const rapportDuTour = os.publishChatTurn({
              conversationId,
              turnId: resultat.turnId,
              request: demande,
              lancePar: demandeDuTour,
              compteRendu: resultat.text,
              debut,
              demandeFinie,
              // Un fil encore en cours n'a rien au journal des fichiers : ses gestes disent ce qu'il a écrit.
              ecritsParUnAutreFil: gestesDuTour?.ecritsParUnAutre,
              seraRepare: (rapport) =>
                Boolean(reparationDuRefus.envoyerTour) &&
                decisionDeReparation(tourRefuse(rapport)).lancer,
              departsRetenus: () => activeChatTurns.departs.active,
              reprise,
              attendre: reprise
                ? undefined
                : (travail) => {
                    reprisesDePublication.attendre(
                      conversationId,
                      travail,
                      () => {
                        if (activeChatTurns.isInFlight(conversationId)) {
                          repriseManquee = true
                          return
                        }
                        const retrait = refusDuPassage(autoriser())
                        if (retrait) {
                          direAuPlan({ echec: retrait })
                          void signaler(retrait).catch((error) =>
                            console.warn('[enchainement chat] refus non annoncé :', error)
                          )
                        } else {
                          const envoi = publier(travail)
                          void conclureLaReprise(envoi).catch((error) =>
                            console.warn('[enchainement chat] reprise du lot non conclue :', error)
                          )
                          void envoi.then(reparerSeul, () => undefined)
                        }
                      },
                      () => {
                        const detail = `${travail.controle} : aucun contrôle n’a répondu en une heure`
                        direAuPlan({ echec: detail })
                        if (!refusDuPassage(autoriser()))
                          reparerSeul({
                            project: { status: 'skipped', reason: 'controle-indisponible', detail }
                          })
                      }
                    )
                  },
              tourPlusRecent: relais.plusRecent,
              // Un autre fil encore en cours n'a peut-être rien écrit au journal des fichiers.
              autresToursEnCours: () =>
                activeChatTurns
                  .inFlightConversations()
                  .filter((id) => id !== conversationId)
                  .map((id) => dossierDuTour(id)),
              journalDesPassages: join(ensureAutowinAppData(), JOURNAL_DES_PASSAGES),
              // Les tests des fichiers du tour sont rejoués AVANT de pousser : `b6d2a3fc`
              // a été poussé sans test et a laissé main rouge 20 h (mesuré le 2026-10-01).
              verifierAvantPublication: (repo, fichiers) =>
                bus.verifierAvantPublication(repo, fichiers, [conversationId]),
              // Le TYPAGE de ce qui part, avant les tests : `9d6bb850` a publié un fichier
              // sans son appelant, et main ne compilait plus alors que les tests de l'arbre étaient verts.
              typerAvantPublication: (repo, fichiers, ouvrirCopie, appliquer) =>
                typerCeQuiPart({
                  repo,
                  fichiers,
                  ouvrirCopie,
                  appliquer,
                  typer: typeurTsc(process.execPath)
                })
            })
            // Le travail refusé plus tôt est parti : un envoi réussi ne pose rien d'autre dans le fil, et
            // le refus dépassé en resterait le dernier mot.
            void rapportDuTour
              .then((rapport) => {
                const enCopie = Boolean(os.conversations.get(conversationId)?.copieDuFil)
                // Hors copie, seul le tour de réparation reprend le travail refusé ; un autre publie le sien.
                if (!enCopie && !estUneReparationDuRefus(demandeDuTour)) return
                if (annonceEnvoiRegle(os.conversations, conversationId, rapport?.project, enCopie))
                  broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
              })
              .catch((error) => console.warn('[reparation du refus] résultat non annoncé :', error))
            void rapportDuTour
              // Ce que l'enchaînement n'a pas pu rendre à son fil : `/git` s'en charge, si
              // l'utilisateur l'a accordé (voir git-apres-fil.ts).
              .then((rapport) => {
                const { demandesDuFil, lancePar, refus: retrait } = autoriser()
                const decision = decisionGitApresFil({
                  accord: os.gitApresFilActif() && !retrait,
                  deFond,
                  demande,
                  demandesDuFil,
                  lancePar,
                  rapport
                })
                // Un lot de plan : sa passe tourne dans le CHEF, à la fin du plan.
                if (decision.lancer)
                  suiviGitApresFil.file?.ajouter(
                    filDeLaPasse(
                      conversationId,
                      suiviDesPlans.coordinateur?.planDuFil(conversationId)
                    ),
                    decision.fichiers,
                    conversationId,
                    { commitsLocaux: decision.commitsLocaux === true }
                  )
              })
              .catch((error) => console.warn('[enchainement chat] publication impossible :', error))
              .finally(finPublication)
            // Laissé au tour suivant, l'envoi garde sa fiche : l'app fermée avant l'issue de ce tour, le fil l'apprend.
            void rapportDuTour.then(
              (rapport) => (estLaisseAuSuivant(rapport) ? undefined : finDeLEnvoi()),
              finDeLEnvoi
            )
            relais.envoyer(rapportDuTour, {
              oublier: finDeLEnvoi,
              direLeRefus: () => {
                finDeLEnvoi()
                direLeTravailLaisse()
              }
            })
            return rapportDuTour
          }
          const premier = publier()
          publicationDuTour = lot ? premier : premier.catch(() => undefined)
          if (!lot) void publicationDuTour.then(reparerSeul)
        } else if (
          !resultat.ok &&
          !resultat.cancelled &&
          estUneReparationDuRefus(demandeDuTour) &&
          !estMurDeQuota(resultat.error)
        ) {
          // Une réparation tombée en panne n'envoie rien, et personne n'attend ce tour lancé par l'app : sans suite,
          // le travail restait refusé jusqu'à ce que l'utilisateur le réclame (conv-603, 31/12/2026). Elle laisse son
          // envoi par le même relais : un tour plus récent le reprend, sinon la réparation suivante part, jusqu'à la
          // borne. Le quota a sa propre reprise.
          relais.envoyer(
            finDuTour.then(() => ({
              runId: conversationId,
              branch: '',
              at: new Date().toISOString(),
              project: laisseAuSuivant(TOUR_SUIVANT_ARRETE)
            })),
            { direLeRefus: direLeTravailLaisse, oublier: () => undefined }
          )
        }
        finDesEnvois = publicationDuTour.catch(() => undefined)
        // Le bloc git des commits que CE tour a publiés, par lui-même ou par l'enchaînement auto,
        // une fois l'enchaînement fini (Ces publications ne posaient aucun bloc).
        void Promise.all([amontAuDebut, publicationDuTour])
          .then(async ([depuis, rapport]) => {
            if (!depuis) return
            const dossier = dossierDuTour(conversationId)
            const commits = await commitsPublies(await defaultGitRunner(), dossier, depuis, [
              conversationId
            ])
            const messages = os.conversations.get(conversationId)?.messages ?? []
            const bloc = blocDuTour({
              commits,
              actionsLog:
                [...messages].reverse().find((m) => m.turnId === resultat.turnId)?.actionsLog ?? [],
              rapport,
              contenusDuFil: messages.map((m) => String(m.content ?? ''))
            })
            if (!bloc) return
            os.conversations.append(conversationId, { role: 'assistant', content: bloc })
            broadcast({ type: 'refresh', scope: 'chat', convId: conversationId })
            broadcast({ type: 'refresh', scope: 'conversations' })
          })
          .catch((error) => console.warn('[bloc git du tour] non posé :', error))
          // Après le bloc : c'est lui qui pose la dernière mise à jour du fil, donc le départ du calme.
          .finally(planifierLeMenageDesCopies)
        if (!lot) return resultat
        const retour = await controlerLeLot(publicationDuTour)
        // La reprise s'est présentée pendant que ce tour finissait : elle ne reviendra pas, le lot ne l'attend pas.
        return repriseManquee && retour.echecOrchestration?.endsWith(SUITE_NOUVEL_ESSAI)
          ? {
              ...retour,
              echecOrchestration: retour.echecOrchestration.slice(0, -SUITE_NOUVEL_ESSAI.length)
            }
          : retour
      } finally {
        enArrierePlan.delete(conversationId)
        retirerCopieALaDemande()
        finirTour()
        // Les gestes des autres fils sont relus à l'envoi, qui peut attendre son tour après la réponse.
        void finDesEnvois.finally(() => gestesDuTour?.fermer())
        // Un tour qui n'a pas commencé garde ses avis retenus : ils s'écrivent ici.
        avisAvantTour.liberer(conversationId)
      }
    })
  /*
   * LA FIN DU TOUR ANNONCÉE AUTOUR DU COMPTAGE, PAS DEDANS (2026-10-26).
   * Le coordinateur des plans de lots réveille un chef inactif à la fin de chaque tour. Annoncée
   * depuis `createRunPilotChat`, la fin partait de l'intérieur de `trackPreparation` : le chef était
   * encore compté « en cours » et son réveil était perdu (reproduit par le juge avec le vrai registre).
   * fix-ok: annonce de fin émise avant la sortie de `trackPreparation` (`isInFlight` vrai) — mesuré.
   * Garde : `plans-de-lots.fin-de-tour.test.ts` (vrai `ActiveChatTurns`, et cette composition).
   */
  const observateurDesPlans: ObservateurFinDeTour = (conversationId, issue) => {
    // Une reprise close sans rejouer le tour, ou un échec d'écriture, ne passe jamais
    // par le succès de noterTour. C'est précisément là que la mesure doit rattraper la fiche.
    mesureDesEcarts.planifier()
    suiviDesPlans.coordinateur?.surFinDeTour(conversationId, issue)
    // Ici et pas sur `os.onMurDeQuota` : ce crochet n'a qu'un écouteur, celui du réveil des runs. Un
    // tour en échec relit tout : seul un mur y trouve une heure, et rien n'est prévu sinon.
    if (!issue.ok && repriseDesFilsActive) suiviDesFilsCoupes.reprise?.replanifier()
    // LE BOARD RECOPIÉ À CHAQUE FIN DE TOUR (« que la copie du Board vers la GED se
    // mette à jour même quand le Board n'est pas affiché ») : sans attendre, ni calcul sans dossier
    // choisi ; une rafale de fins de tour ne calcule qu'une fois par délai (`board-dossier.ts`).
    boardDuPoste.recopierLeBoard()
  }
  const runPilotChat = suivreLaFinDuTour(tourCompteDesReception, observateurDesPlans)
  /** Rendu au démarrage : les runs repris y préviennent les plans de lots. */
  const suiviDuPlan: SuiviDuPlan = {
    agentRepris: (fil, tour) => suiviDesPlans.coordinateur?.agentRepris(fil, tour),
    repriseEnFile: (fil, tour) => suiviDesPlans.coordinateur?.repriseEnFile(fil, tour),
    repriseAbandonnee: (fil, tour) =>
      suiviDesPlans.coordinateur?.repriseAbandonnee(fil, tour) ?? false,
    finDuRun: (fil, issue) => annoncerLaFinDuTour(observateurDesPlans, fil, issue)
  }
  return { tourCompteDesReception, observateurDesPlans, runPilotChat, suiviDuPlan }
}
