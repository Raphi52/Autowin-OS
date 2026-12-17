// Outils directs du modèle (`chat-mcp.ts`) pendant un tour de chat, et la comptabilité commune à
// toute commande exécutée — texte `<cmd>` comme appel direct. Sortis tels quels de
// AgentPilot.chat() (lot 3) : ils lisent et écrivent l'état du tour qu'on leur passe
// (`etat-du-tour.ts`) au lieu de capturer ses `let`.
import { cleAppelNatif } from '../chat/chat-mcp'
import {
  COMMANDES_DE_CAPTURE,
  cleDEchec,
  commandeAObserveLeReel,
  issueDuVerify,
  signatureDEchec,
  statusEstUneAction
} from '../chat/chat-turn-messages'
import { defautDeCloture } from '../../shared/rubriques-de-cloture'
import type { CommandResult } from '../commands/commands'
import type { CommandSpec } from '../commands/types'
import { fluxDuBloc, texteDuBlocDansLeFil } from '../commands/montrer-bloc-command'
import { cleDeVideo } from '../media/videos-livrees'
import { enregistrerMur } from '../runs/murs-store'
import type { ExecutionDeCommande } from './commandes-du-tour'
import type { EtatDuTour } from './etat-du-tour'
import type { PilotEventVariant } from './evenements'
import { commandResultSucceeded, motifDepotMemoireNonAbouti } from './issue-des-commandes'
import { ajouterLesCaptures } from './pieces-jointes-du-fil'
import { imageDOutilMontreeDansLeFil } from '../bureau/captures-de-bureau-cache'

/**
 * CARTES DU FIL RENDUES PAR UNE COMMANDE (`show_video`) — une seule pose pour `<cmd>` et l'appel
 * direct. Champ distinct d'`attachments` : elles s'affichent dans le fil et ne partent JAMAIS au
 * modèle IA (une vidéo dans `commandAttachments` serait envoyée au prochain appel). Seul le chemin
 * `<cmd>` les publiait : un `show_video` appelé en direct répondait « montré » sans lecteur.
 * La vidéo est notée montrée pour que la fin du tour (`videosLivreesDuTour`) ne la redouble pas.
 */
export function publierLesCartesDeCommande(
  etat: EtatDuTour,
  r: CommandResult,
  iteration: number,
  emit: (e: PilotEventVariant) => void
): void {
  for (const artifact of r.artifacts ?? []) {
    if (etat.artefactsDejaEmis.has(artifact.id)) continue
    etat.artefactsDejaEmis.add(artifact.id)
    if (artifact.kind === 'video' && artifact.path)
      etat.videosDejaMontrees.add(cleDeVideo(artifact.path))
    emit({ kind: 'artifact', iteration, artifact })
  }
}

/**
 * `montrer_bloc` et `composer_reponse` : le bloc entre dans la réponse du fil, sur son propre flux,
 * sans repasser par le modèle IA. Une seule pose pour `<cmd>` et l'appel direct. Un bloc qui porte le
 * bloc de fin le note : le modèle n'a pas à le réécrire sous la page.
 */
export function publierLesBlocs(
  etat: EtatDuTour,
  r: CommandResult,
  actionId: string,
  iteration: number,
  emit: (e: PilotEventVariant) => void
): void {
  for (const [index, bloc] of (r.blocs ?? []).entries()) {
    if (!defautDeCloture(bloc)) etat.cloturePoseeDansLeFil = true
    emit({
      kind: 'delta',
      streamId: fluxDuBloc(`${actionId}:${index}`),
      text: texteDuBlocDansLeFil(bloc),
      iteration
    })
  }
}

/** La commande ne fait-elle que LIRE ? Annotation `readOnlyHint` du catalogue, seule source. */
export function estUneLectureDuCatalogue(nom: string, catalogue: readonly CommandSpec[]): boolean {
  return catalogue.find((commande) => commande.name === nom)?.annotations?.readOnlyHint === true
}

/**
 * Lecture seule, mais qui ne CONSTATE rien sur ce qui est demandé : elle affiche, charge une
 * procédure, ou rend un aperçu partiel (`get_state`, dont l'agent tirait ses chiffres faux). Un nombre
 * donné après elles reste une supposition.
 */
const N_APPUIENT_AUCUN_CHIFFRE: ReadonlySet<string> = new Set([
  'get_state',
  'skill_charger',
  'ask',
  'navigate',
  'show_video',
  'montrer_bloc',
  'composer_reponse'
])

/**
 * UN APPEL D'OUTIL PART — ce que le tour en retient, pareil pour `<cmd>` et l'appel direct : il a
 * appelé un outil, il a lu le disque, il a piloté l'écran, il a tenté de CHANGER quelque chose.
 *
 * Lecture ou changement se lit sur la commande elle-même (`readOnlyHint` du catalogue), jamais dans
 * une liste à part. Sans fiche ni annotation, elle compte comme un changement. `run` lance un
 * programme quelconque : sa ligne est jugée comme un Bash du modèle.
 */
export function noterLAppel(
  etat: EtatDuTour,
  nom: string,
  args: Record<string, unknown>,
  catalogue: readonly CommandSpec[]
): void {
  etat.anyActionExecuted = true
  if (nom === 'desktop_act' || nom === 'desktop_observe') etat.bureauUtilise = true
  // Les commandes qui OBSERVENT reellement le disque. `get_state` n'en est pas : c'est
  // l'apercu partiel dont l'agent tirait justement ses chiffres faux.
  if (nom === 'list_files' || nom === 'read_file' || nom === 'find_in_files')
    etat.anyReadExecuted = true
  const litSeulement =
    nom === 'run'
      ? !statusEstUneAction(`Bash · ${String(args.commande ?? '')}`)
      : estUneLectureDuCatalogue(nom, catalogue)
  if (!litSeulement) etat.changementCeTour = true
}

export interface AppelsNatifsDuTour {
  comptabiliserCommande: (
    nom: string,
    args: Record<string, unknown>,
    r: CommandResult,
    actionId: string
  ) => { reussie: boolean; rejeu: boolean }
  noterUnGeste: () => void
  executerAppelNatif: (nom: string, args: Record<string, unknown>) => Promise<CommandResult>
}

export function appelsNatifsDuTour(entree: {
  etat: EtatDuTour
  catalogue: readonly CommandSpec[]
  conversationId: string | undefined
  provider: string
  signal: AbortSignal | undefined
  emit: (e: PilotEventVariant) => void
  execCommandTolerante: ExecutionDeCommande
}): AppelsNatifsDuTour {
  const { etat, catalogue, conversationId, provider, signal, emit, execCommandTolerante } = entree
  /**
   * LA COMPTABILITE D'UNE COMMANDE EXECUTEE — commune au texte `<cmd>` et aux outils directs.
   *
   * Extraite telle quelle du chemin `<cmd>` pour que l'appel direct (`chat-mcp.ts`) soit COMPTE
   * exactement pareil : depot de memoire refuse (`refusRememberAuxiliaire`, dit a la cloture),
   * echec non rattrape (bilan `echecs-abandonnes`, reprise apres echec), mur deja rencontre. Une
   * seconde copie de ce bloc divergerait au premier correctif — d'ou une seule fonction.
   * Rend l'issue pour que l'appel direct la reporte sur son iteration (voir plus bas).
   */
  const comptabiliserCommande = (
    nom: string,
    args: Record<string, unknown>,
    r: CommandResult,
    actionId: string
  ): { reussie: boolean; rejeu: boolean } => {
    const commandSucceeded = commandResultSucceeded(r)
    // Ici et pas dans un seul des deux chemins : `<cmd>` et outil direct passent tous deux par
    // cette comptabilite, et une commande en echec (code de sortie non nul) a pu observer.
    if (
      commandeAObserveLeReel(nom, r) ||
      (commandSucceeded &&
        estUneLectureDuCatalogue(nom, catalogue) &&
        !N_APPUIENT_AUCUN_CHIFFRE.has(nom))
    )
      etat.sortieDeCommandeObservee = true
    if (nom === 'orchestrate') etat.orchestrationLanceeCeTour = true
    if (COMMANDES_DE_CAPTURE.has(nom)) etat.captureRegardeeCeTour = true
    if (nom === 'verify') {
      const issue = issueDuVerify(r.data)
      if (issue) etat.verificationsDuTour.push({ ...issue, at: Date.now() })
      else etat.verifyRefuseCeTour = true
    }
    if (nom === 'remember') {
      // Sur `stored`, PAS sur la reussite du transport : voir motifDepotMemoireNonAbouti.
      // Assignation INCONDITIONNELLE : un depot REJOUE avec succes doit EFFACER le refus
      // precedent, sinon la cloture porterait un « NON deposee » dementi par la reprise.
      etat.refusRememberAuxiliaire = motifDepotMemoireNonAbouti(r)
      if (!etat.refusRememberAuxiliaire) etat.depotMemoireCeTour = true
    }
    /*
     * La clef porte le nom ET LA CIBLE. Avec le nom seul, un `edit_file` reussi sur `b.ts`
     * purgeait l'echec jamais rejoue sur `a.ts` — defaut mesure le 2026-08-22 par deux juges
     * externes independants, et mon commentaire revendiquait alors une garantie que la clef ne
     * pouvait pas donner. `cleDEchec` ne retient que les arguments IDENTIFIANTS, pour qu'une
     * reprise du meme fichier avec un contenu corrige rende la MEME clef.
     */
    const cleCible = cleDEchec(nom, args)
    /*
     * UN CONTROLE SANS OBJET N'EST PAS UN ECHEC : `verify` dans un projet sans tests declares n'a rien
     * a corriger. Compte comme tel, il relancait deux fois un tour deja fini (« ta dernière action a
     * ÉCHOUÉ », 14 min et trois comptes rendus, 2026-12-15). La carte dit toujours le refus, et
     * `verifyRefuseCeTour` garde la demande de preuve.
     */
    const verification =
      nom === 'verify' && r.ok
        ? (r.data as { allowed?: unknown; sansObjet?: unknown; exitCode?: unknown } | null)
        : null
    const sansObjet =
      verification?.allowed === false &&
      verification.sansObjet === true &&
      verification.exitCode === null
    // Rejouee avec succes sur la MEME cible : l'echec est repare, il ne pese plus sur la cloture.
    if (commandSucceeded || sansObjet) {
      etat.commandesEnEchecNonRattrape.delete(cleCible)
      etat.actionIdParEchec.delete(cleCible)
      etat.echecsASignaler.delete(cleCible)
      return { reussie: true, rejeu: false }
    }
    etat.anyActionFailed = true
    etat.echecDeLaDerniereIteration = true
    etat.commandesEnEchecNonRattrape.add(cleCible)
    etat.actionIdParEchec.set(cleCible, actionId)
    const erreur = String(r.ok ? JSON.stringify(r.data) : (r.error ?? ''))
    etat.echecsASignaler.set(cleCible, erreur)
    const signature = signatureDEchec(nom, erreur)
    // Le test d'appartenance passe AVANT l'enregistrement, sinon le mur courant serait
    // toujours « deja vu » et la premiere rencontre declencherait l'escalade a tort.
    // AGREGE sur l'iteration : si AU MOINS UN echec de cette iteration est un rejeu connu,
    // l'escalade est due. Ne garder que le dernier perdait silencieusement l'escalade quand
    // une iteration enchainait un mur deja connu PUIS un mur neuf (audit du 2026-08-21).
    const rejeu = etat.signaturesDEchecVues.includes(signature)
    etat.dernierEchecEstUnRejeu = etat.dernierEchecEstUnRejeu || rejeu
    etat.derniereSignatureDEchec = signature
    etat.signaturesDEchecVues.push(signature)
    if (conversationId) {
      try {
        enregistrerMur(conversationId, signature)
      } catch {
        /* best-effort : c'est un cache d'indice, il ne doit jamais casser le tour */
      }
    }
    return { reussie: false, rejeu }
  }
  const noterUnGeste = (): void => {
    etat.gesteDansLAppel = true
    etat.texteDepuisLeDernierGeste = ''
  }
  /**
   * UN APPEL DIRECT S'AFFICHE ET COMPTE EXACTEMENT COMME UN `<cmd>` : carte, progression, resultat,
   * capture et carte rendue (`show_video`) publiees dans le fil, drapeaux du tour (action, lecture, bureau) et comptabilite commune.
   * Sans eux, les gardes de cloture (« rien execute », « echec tu », « fais le geste ») mordaient a
   * tort ou se taisaient. Seule difference : la capture n'est pas rejointe au message suivant, le
   * modele l'a deja recue en bloc `image` dans le resultat de l'outil.
   */
  const executerAppelNatif = async (
    nom: string,
    args: Record<string, unknown>
  ): Promise<CommandResult> => {
    signal?.throwIfAborted()
    // Marquee AVANT l'execution : un `<cmd>` identique ne doit pas la rejouer, meme en echec.
    etat.executesParCanalNatif.add(cleAppelNatif(nom, args))
    const actionId = `natif:${etat.iterationNatif}:${etat.appelNatifIndex++}`
    noterLAppel(etat, nom, args, catalogue)
    emit({ kind: 'command', actionId, name: nom, args })
    noterUnGeste()
    const r = await execCommandTolerante(nom, args, (text) =>
      emit({ kind: 'action-progress', actionId, text })
    )
    // La session en cours l'a reçue ; un compte qui prendrait la suite, non.
    etat.capturesDuTour = ajouterLesCaptures(etat.capturesDuTour, r.attachments)
    let indexCapture = 0
    for (const piece of r.attachments ?? []) {
      if (piece.kind !== 'image' || !piece.content) continue
      // Capture d'un bureau caché : l'onglet Bureaux cachés la montre en direct, pas le fil.
      if (!imageDOutilMontreeDansLeFil(nom)) continue
      emit({
        kind: 'artifact',
        iteration: etat.iterationNatif,
        artifact: {
          id: `tool-capture-${actionId}-${indexCapture++}-${piece.name}`,
          name: piece.name,
          mimeType: piece.mimeType,
          kind: 'image',
          size: piece.size,
          createdAt: Date.now(),
          encoding: 'base64',
          content: piece.content,
          source: { provider, tool: nom }
        }
      })
    }
    publierLesCartesDeCommande(etat, r, etat.iterationNatif, emit)
    const echecRattrape = commandResultSucceeded(r)
      ? etat.actionIdParEchec.get(cleDEchec(nom, args))
      : undefined
    emit({
      kind: 'result',
      actionId,
      name: nom,
      ok: commandResultSucceeded(r),
      data: r.ok ? r.data : r.error,
      ...(echecRattrape ? { retryOf: echecRattrape } : {}),
      ...(r.attachments?.length ? { attachments: r.attachments } : {})
    })
    publierLesBlocs(etat, r, actionId, etat.iterationNatif, emit)
    const compte = comptabiliserCommande(nom, args, r, actionId)
    if (compte.reussie) etat.echecsNatifsNonRattrapes.delete(cleDEchec(nom, args))
    else {
      etat.echecsNatifsNonRattrapes.add(cleDEchec(nom, args))
      if (compte.rejeu) etat.rejeuNatifCetteIteration = true
    }
    etat.echecNatifCetteIteration = etat.echecsNatifsNonRattrapes.size > 0
    // `comptabiliserCommande` leve aussi le drapeau de l'iteration au premier rouge. Pendant
    // l'envoi, il ne porte que les appels directs (remis a plat au debut de l'iteration) : il suit
    // donc le meme registre, sinon le vert d'une reprise sur place ne le baisserait jamais.
    etat.echecDeLaDerniereIteration = etat.echecNatifCetteIteration
    return r
  }
  return { comptabiliserCommande, noterUnGeste, executerAppelNatif }
}
