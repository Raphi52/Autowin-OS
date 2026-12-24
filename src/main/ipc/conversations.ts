/**
 * LES CANAUX DES CONVERSATIONS (le fil lui-même), sortis de `src/main/index.ts`.
 *
 * Dix canaux : lister, chercher par contenu, lire un fil, créer, router un message, renommer,
 * ranger dans un dossier, dupliquer, supprimer — à l'unité et en lot.
 *
 * Déplacement MÉCANIQUE depuis `index.ts` : corps identiques, gardes d'expéditeur inchangés, et
 * surtout les deux protections que ces canaux portent et qui ont chacune une histoire — la
 * validation AVANT écriture de `create` (le 2026-08-24, un appel mal formé a rendu l'application
 * définitivement non démarrable) et le plafond de `removeMany`.
 *
 * Ce qui reste dans `index.ts`, faute d'appartenir à cette famille : les lectures d'autres magasins
 * qui se trouvent seulement PORTER un identifiant de conversation (`os:conversationFileTraces`,
 * `os:conversationRuns`, `os:conversationRuns:delete`, `os:conversationActivity`), et les canaux
 * `os:chatArtifact:*` qui étaient intercalés ici. Les déplacer serait mélanger des domaines.
 *
 * Deux points de forme, aucun changement de comportement :
 *  - le compteur de lectures en instance de test reste dans `index.ts` (un autre canal le lit et le
 *    remet à zéro) ; ce module le fait avancer par `compterLectureIsolee()`.
 *  - le sélecteur de dossier natif est reçu comme fonction : il ouvre une fenêtre, il n'a rien à
 *    faire ici.
 */
import { ipcMain } from 'electron'
import { readSessionForImport, resolveListedSessionAsync } from '../activity/transcripts'
import {
  LOT_SUPPRESSION_MAX,
  type ModeleDeConversation,
  type Conversation,
  type ConversationSummary
} from '../store/conversations'
import { estMurDeQuota, type EtatDeRepriseDuFil } from '../../shared/reprise-quota'
import { oublierGenes } from '../runs/genes-store'
import { removeConversationTurnJournals } from '../runs/turn-journal'
import { removeConvActivity } from '../activity/conv-activity'
import { deletePromptCalls } from '../activity/prompt-observability'
import { assertTrustedRendererSender } from './ipc-senders'
import { guardString } from './ipc-guards'
import { validerModeleDeConversation } from '../chat/modele-de-conversation'
import { estCheminDeDossier } from '../../shared/project-path'
import { removeConversationArtifacts } from '../store/chat-artifact-store'
import { oublierFaitRetenu, rememberedFacts } from '../brain/session-memory-echo'
import { revenirAuCodeDuTour } from '../git/photo-du-code'
import type { AutowinOS } from '../app/os'
import type { ImportedModel } from '../modeles/models'
import type { ActiveChatTurns } from '../chat/active-chat-turns'
import { arreterLesTravauxDuFil } from '../gardes/arret-avant-suppression'
import type { TraceStore } from '../activity/trace-store'
import type { AppEvent } from '../commands/commands'

/** Ce que les canaux de conversations prenaient dans `index.ts` — désormais passé explicitement. */
export type ConversationsIpcDeps = {
  os: AutowinOS
  activeChatTurns: ActiveChatTurns
  causalTrace: TraceStore
  turnJournalRoot: string
  isolatedTestInstance: boolean
  broadcast: (e: AppEvent) => void
  /** Ouvre le sélecteur de dossier natif : une fenêtre, pas un chemin fourni par le renderer. */
  pickDirectory: (sender: Electron.WebContents) => Promise<string | null>
  /** Fait avancer le compteur de lectures lu par `app:test:conversation-read-count`. */
  compterLectureIsolee: () => void
  /** Le dossier ou travaillent les tours de ce fil (le sien, ou celui de l'application). */
  dossierDuFil: (conversationId: string) => string
  /** Ou s'ouvrent les copies « revenir a ce tour » : hors du dossier partage, jamais dedans. */
  dossierDesRetours: () => string
  /**
   * Où en est un fil coupé par le quota. Même règle que le réveil : l'écran dit ce qui partira.
   *
   * fix-ok: posé après `couperLeRun`, ce champ touchait l'ajout voisin d'`origin/main` : 1 conflit
   * compté par `git merge-tree`, 0 une fois placé ici.
   */
  etatDeReprise: (fil: Conversation) => EtatDeRepriseDuFil | undefined
  /**
   * Réveille la reprise des fils coupés : réactiver un fil le fait passer à « repart seule », et une
   * personne regarde ce changement. Il n'attend pas la relecture du quart d'heure.
   *
   * fix-ok: ce canal changeait la situation d'un fil sans rien replanifier : fil réactivé, `attente` à
   * l'écran, 0 minuterie et 0 départ (essai du contrôle final sur le vrai réveil).
   */
  relireLesFilsCoupes: () => void
  /**
   * Coupe le run de developpement d'un fil (`bus.abortOrchestration`) : supprimer un fil l'arrete
   * comme le bouton Stop, au lieu d'attendre sa fin (`arret-avant-suppression.ts`).
   */
  couperLeRun: (conversationId: string, motif: string) => boolean
  /** Les RUN.md légers du fil partent avec lui, comme ses autres fichiers. */
  retirerLesFiches: (conversationId: string) => Promise<void>
  /**
   * Une branche (« façon 1/3 », « revenir à ce tour ») : ses demandes recopiées pointent sur la fiche
   * de leur original. Rend le nombre de demandes rattachées.
   */
  rattacherLesFiches: (branche: Conversation, source: Conversation) => Promise<number>
  /** La découverte des modèles au démarrage : attendue avant de valider un modèle à la création. */
  agentModelsReady?: Promise<unknown>
  /** Le catalogue courant, LU à l'instant de l'appel (il est réassigné ailleurs). */
  lireModeles?: () => ImportedModel[]
}

/**
 * La liste, plus l'état de reprise des SEULS fils coupés par le quota. Le filtre passe avant toute
 * lecture : cette liste se relit à chaque tour, et l'état coûte une lecture des runs.
 */
export function resumesAvecReprise(
  resumes: ConversationSummary[],
  lireFil: (id: string) => Conversation | undefined,
  etatDeReprise: ConversationsIpcDeps['etatDeReprise']
): ConversationSummary[] {
  return resumes.map((resume) => {
    if (resume.lastAssistantStatus !== 'failed' || !estMurDeQuota(resume.lastAssistantError))
      return resume
    const fil = lireFil(resume.id)
    const repriseQuota = fil ? etatDeReprise(fil) : undefined
    return repriseQuota ? { ...resume, repriseQuota } : resume
  })
}

export function registerConversationsIpc({
  os,
  activeChatTurns,
  causalTrace,
  turnJournalRoot,
  isolatedTestInstance,
  broadcast,
  pickDirectory,
  compterLectureIsolee,
  etatDeReprise,
  relireLesFilsCoupes,
  dossierDuFil,
  dossierDesRetours,
  couperLeRun,
  retirerLesFiches,
  rattacherLesFiches,
  agentModelsReady,
  lireModeles = () => os.roles.getCatalog() ?? []
}: ConversationsIpcDeps): void {
  const oublierLesFiches = (id: string): void => {
    void retirerLesFiches(id).catch((erreur) => console.warn('[fiches] fil non retiré :', erreur))
  }
  // Jamais attendu : la branche s'ouvre tout de suite, un échec ne la touche pas.
  const rattacherALaSource = (branche: Conversation): Conversation => {
    const source = branche.forkedFrom && os.conversations.get(branche.forkedFrom.conversationId)
    if (source)
      void Promise.resolve()
        .then(() => rattacherLesFiches(branche, source))
        .catch((erreur) => console.warn('[fiches] branche non rattachée :', erreur))
    return branche
  }
  // --- Conversations catégorisées ---
  ipcMain.handle('os:conversations', (event) => {
    assertTrustedRendererSender(event, 'Conversations')
    return resumesAvecReprise(
      os.conversations.listSummaries(),
      (id) => os.conversations.get(id),
      etatDeReprise
    )
  })
  // Recherche par CONTENU pour la barre laterale : la liste envoyee au renderer n'a pas les
  // messages, seul le processus principal peut dire quelles conversations portent le terme.
  ipcMain.handle('os:conversations:searchContent', async (event, rawTerme: unknown) => {
    assertTrustedRendererSender(event, 'Conversations content search')
    const terme = typeof rawTerme === 'string' ? rawTerme : ''
    if (terme.trim().length === 0) return []
    return os.conversations.rechercherParContenuAsync(terme)
  })
  ipcMain.handle('os:conversation', (event, rawId: unknown) => {
    assertTrustedRendererSender(event, 'Conversation detail')
    if (isolatedTestInstance) compterLectureIsolee()
    return os.conversations.get(guardString(rawId, 'conversationId')) ?? null
  })
  ipcMain.handle(
    'os:conversations:create',
    (
      event,
      p: {
        title: string
        /** Contrat renderer INCHANGE : encore accepte, mais plus persiste — `provider` fait foi. */
        category?: string
        provider: string
        modeleChoisi?: ModeleDeConversation
        modeleSousAgents?: ModeleDeConversation
        /**
         * Dossier de travail dès la création : le fil neuf de « revenir au premier tour » naît dans
         * sa copie séparée. Un rangement après coup pouvait échouer sans être lu.
         */
        projectPath?: string
      }
    ): Conversation | Promise<Conversation> => {
      assertTrustedRendererSender(event, 'Conversation create')
      /*
       * VALIDER AVANT D'ECRIRE, comme le voisin `routeMessage` le fait deja.
       *
       * VECU le 2026-08-24 : un appel passant une CHAINE au lieu de l'objet attendu a cree une
       * conversation sans `title` ni `provider`, persistee dans le journal — que `isConversation`
       * refuse ensuite. L'application est devenue DEFINITIVEMENT inbootable, 1175 conversations
       * inaccessibles, jusqu'a retrait manuel de la ligne.
       *
       * Un ecrivain et un lecteur qui n'appliquent pas le meme contrat sur le meme fichier, c'est
       * une bombe a retardement. `guardString` etait deja la, dix lignes plus bas.
       */
      const title = guardString((p as { title?: unknown } | undefined)?.title, 'title')
      const provider = guardString((p as { provider?: unknown } | undefined)?.provider, 'provider')
      const brut = (p as { projectPath?: unknown } | undefined)?.projectPath
      const projectPath = brut === undefined ? undefined : guardString(brut, 'projectPath')
      // Le store IGNORE un non-chemin ; demandé explicitement, il refuse ici le fil entier — sinon le
      // fil naîtrait sans dossier, donc dans le dossier partagé, alors que l'appelant l'isolait.
      // fix-ok: cause mesurée (rejeu du 2026-10-21) — create passait un non-chemin au store, qui l'ignore sans rien dire, et fork n'avait pas d'options. Entrées qui font rougir une version fausse (conversations.dossier-branche.test.ts) : projectPath « Factures » ou « retours/relatif » sans ce refus (2 rouges), dossier ignoré par fork (3 rouges).
      if (projectPath !== undefined && !estCheminDeDossier(projectPath))
        throw new Error(`IPC projectPath: chemin absolu attendu (${projectPath})`)
      // Aucun fil partiel dans le journal si le deuxième choix est refusé.
      const validerChoix = (
        champ: 'modeleChoisi' | 'modeleSousAgents'
      ): ModeleDeConversation | undefined => {
        const brut = p[champ]
        if (brut === undefined) return undefined
        const provider = guardString(brut?.provider, `${champ}.provider`).trim()
        if (!provider) throw new Error(`IPC ${champ} : fournisseur manquant`)
        const model =
          brut.model === undefined ? undefined : guardString(brut.model, `${champ}.model`).trim()
        const reasoningEffort =
          brut.reasoningEffort === undefined
            ? undefined
            : guardString(brut.reasoningEffort, `${champ}.reasoningEffort`).trim()
        return validerModeleDeConversation({ provider, model, reasoningEffort }, lireModeles())
      }
      const creer = (): Conversation => {
        const modeleChoisi = validerChoix('modeleChoisi')
        const modeleSousAgents = validerChoix('modeleSousAgents')
        const conversation = os.conversations.create({
          title,
          provider,
          ...(modeleChoisi ? { modeleChoisi } : {}),
          ...(modeleSousAgents ? { modeleSousAgents } : {}),
          ...(projectPath ? { projectPath } : {})
        })
        broadcast({ type: 'refresh', scope: 'conversations' })
        return conversation
      }
      // Sans modèle, rien à valider : la création n'attend pas la découverte des modèles.
      if (p.modeleChoisi === undefined && p.modeleSousAgents === undefined) return creer()
      return Promise.resolve(agentModelsReady).then(creer)
    }
  )
  ipcMain.handle('os:conversations:rename', (event, id: string, title: string) => {
    assertTrustedRendererSender(event, 'Conversation rename')
    return os.conversations.rename(id, guardString(title, 'title'))
  })
  /**
   * Ranger une conversation dans un dossier de travail. `null` la remet dans « Divers ».
   *
   * Le sélecteur natif est ouvert ICI et non côté renderer : le renderer n'a pas accès au disque, et
   * lui laisser passer un chemin arbitraire ferait de ce canal une écriture non contrôlée. Il envoie
   * soit un chemin déjà connu (glisser-déposer vers un groupe existant), soit `undefined` pour
   * demander l'ouverture du sélecteur.
   */
  ipcMain.handle(
    'os:conversations:setProject',
    async (event, rawId: string, rawPath?: string | null) => {
      assertTrustedRendererSender(event, 'Conversations')
      const id = guardString(rawId, 'id')
      let chemin: string | null
      if (rawPath === undefined) {
        chemin = await pickDirectory(event.sender)
        if (chemin === null) return null
      } else {
        chemin = rawPath === null ? null : guardString(rawPath, 'projectPath')
      }
      const updated = os.conversations.rangerDansDossier(id, chemin)
      if (updated) broadcast({ type: 'refresh', scope: 'conversations' })
      return updated?.projectPath ?? null
    }
  )
  /**
   * Poser ou retirer le repère visuel d'une conversation. Rend l'état retenu (`true`/`false`),
   * jamais `undefined` : le renderer n'a pas à distinguer « id inconnu » de « non surligné ».
   */
  ipcMain.handle('os:conversations:setHighlight', (event, rawId: string, rawOn: unknown) => {
    assertTrustedRendererSender(event, 'Conversations')
    const id = guardString(rawId, 'id')
    const updated = os.conversations.surligner(id, rawOn === true)
    if (updated) broadcast({ type: 'refresh', scope: 'conversations' })
    return updated?.surlignee === true
  })
  /** Statut manuel active/inactive d'une conversation. Rend l'état retenu (`true` = inactive). */
  ipcMain.handle('os:conversations:setInactive', (event, rawId: string, rawOn: unknown) => {
    assertTrustedRendererSender(event, 'Conversations')
    const id = guardString(rawId, 'id')
    const updated = os.conversations.marquerInactive(id, rawOn === true)
    if (updated) {
      relireLesFilsCoupes()
      broadcast({ type: 'refresh', scope: 'conversations' })
    }
    return updated?.inactive === true
  })
  /**
   * Fil privé pour le village commun (D6) : son tanuki part chez les collègues SANS titre.
   * Rend l'état retenu (`true` = privé). Le rafraîchissement relit les résumés, et le registre des
   * tanukis renvoie l'instantané au processus principal, qui réécrit `presence.json`.
   */
  ipcMain.handle('os:conversations:setPrive', (event, rawId: string, rawOn: unknown) => {
    assertTrustedRendererSender(event, 'Conversations')
    const id = guardString(rawId, 'id')
    const updated = os.conversations.marquerPrive(id, rawOn === true)
    if (updated) broadcast({ type: 'refresh', scope: 'conversations' })
    return updated?.prive === true
  })
  /**
   * Réponses en page React pour CE fil (interrupteur de la saisie du chat). Rend l'état retenu ;
   * seul `true` allume, toute autre valeur éteint. Le rafraîchissement relit les résumés, qui portent
   * le champ jusqu'à la saisie.
   */
  ipcMain.handle('os:conversations:setUiGenerative', (event, rawId: string, rawOn: unknown) => {
    assertTrustedRendererSender(event, 'Conversations')
    const id = guardString(rawId, 'id')
    const updated = os.conversations.marquerUiGenerative(id, rawOn === true)
    if (updated) broadcast({ type: 'refresh', scope: 'conversations' })
    return updated?.uiGenerative === true
  })
  /**
   * Choisir le compte Claude d'UNE conversation. Rend l'id retenu, ou null si aucun choix propre
   * (id inconnu, ou retour au compte de l'application) : le renderer n'a pas a distinguer les deux.
   */
  ipcMain.handle(
    'os:conversations:setClaudeAccount',
    (event, rawId: string, rawAccount: unknown) => {
      assertTrustedRendererSender(event, 'Conversations')
      const id = guardString(rawId, 'id')
      const accountId = rawAccount === null ? null : guardString(rawAccount, 'accountId')
      const updated = os.conversations.choisirCompteClaude(id, accountId)
      if (updated) broadcast({ type: 'refresh', scope: 'conversations' })
      return updated?.claudeAccountId ?? null
    }
  )
  /**
   * IMPORTE une session Claude (`~/.claude/projects/<projet>/<session>.jsonl`) en conversation.
   *
   * Même autorisation que les canaux d'activité : la référence doit être RECONNUE par l'inventaire
   * (`resolveListedSessionAsync`) — aucun chemin fourni par la fenêtre n'est ouvert tel quel.
   * La lecture est plein texte et streaming côté main (`readSessionForImport`) ; le retour est un
   * RÉSUMÉ, jamais la conversation entière : renvoyer des mégaoctets de messages sur ce canal
   * gèlerait le renderer pour rien — il rechargera le fil par `os:conversation` s'il l'ouvre.
   */
  ipcMain.handle('os:conversations:importSession', async (event, ref: unknown) => {
    assertTrustedRendererSender(event, 'Conversation import')
    if (!ref || typeof ref !== 'object') throw new Error('Référence de session invalide')
    const raw = ref as Record<string, unknown>
    const session = await resolveListedSessionAsync({
      id: guardString(raw.id, 'session.id'),
      project: guardString(raw.project, 'session.project')
    })
    if (!session) throw new Error('Session non autorisée ou hors inventaire')
    const transcript = await readSessionForImport(session.path)
    if (transcript.messages.length === 0) throw new Error('Session sans message importable')
    const conversation = os.conversations.importerTranscript({
      title: transcript.title ?? `Import ${session.id}`,
      provider: 'claude',
      ...(transcript.cwd ? { projectPath: transcript.cwd } : {}),
      messages: transcript.messages
    })
    broadcast({ type: 'refresh', scope: 'conversations' })
    return {
      id: conversation.id,
      title: conversation.title,
      messageCount: conversation.messages.length,
      ...(conversation.projectPath ? { projectPath: conversation.projectPath } : {})
    }
  })
  ipcMain.handle(
    'os:conversations:fork',
    (event, rawId: string, rawMessageId: string, rawOptions?: unknown) => {
      assertTrustedRendererSender(event, 'Conversation fork')
      // `dossier` : la copie séparée où la branche travaille DÈS sa création — le store
      // refuse un non-chemin avant de créer quoi que ce soit.
      const dossier = (rawOptions as { dossier?: unknown } | undefined)?.dossier
      return rattacherALaSource(
        os.conversations.fork(
          guardString(rawId, 'id'),
          guardString(rawMessageId, 'messageId'),
          dossier === undefined ? {} : { dossier: guardString(dossier, 'dossier') }
        )
      )
    }
  )
  /*
   * LA MEMOIRE DU FIL, VUE ET CORRIGEE PAR L'UTILISATEUR (2026-10-21 — carnet du fil).
   * L'echo (`session-memory-echo.ts`) n'etait relu que par l'agent : invisible, donc incorrigeable.
   * Lecture : titre, corps et sort du depot, rien d'autre. Oubli : le fait barre sort de l'echo et
   * l'agent ne le relit plus au tour suivant.
   */
  ipcMain.handle('os:conversations:memoire', (event, rawId: unknown) => {
    assertTrustedRendererSender(event, 'Conversation memory')
    return rememberedFacts(guardString(rawId, 'id')).map(({ title, body, state }) => ({
      title,
      body,
      ...(state ? { state } : {})
    }))
  })
  ipcMain.handle('os:conversations:oublierFait', (event, rawId: unknown, rawTitle: unknown) => {
    assertTrustedRendererSender(event, 'Conversation memory forget')
    return oublierFaitRetenu(guardString(rawId, 'id'), guardString(rawTitle, 'title'))
  })
  /*
   * « REVENIR A CE TOUR » (2026-10-21) : la photo du code prise au debut du tour d'un
   * message, rouverte dans une COPIE SEPAREE (decision « branches-rewind », etape 2). Le dossier
   * partage n'est jamais touche. La branche du fil qui y travaille est creee par l'interface.
   */
  ipcMain.handle(
    'os:conversations:revenirAuTour',
    async (event, rawId: unknown, rawMessageId: unknown) => {
      assertTrustedRendererSender(event, 'Conversation rewind')
      const id = guardString(rawId, 'id')
      const conversation = os.conversations.get(id)
      if (!conversation) return { ok: false, raison: 'Conversation inconnue.' }
      return revenirAuCodeDuTour({
        conversationId: id,
        messages: conversation.messages,
        messageId: guardString(rawMessageId, 'messageId'),
        dossier: dossierDuFil(id),
        dossierDesRetours: dossierDesRetours()
      }).catch((erreur: unknown) => ({
        ok: false as const,
        raison: erreur instanceof Error ? erreur.message : String(erreur)
      }))
    }
  )
  ipcMain.handle('os:conversations:remove', async (event, rawId: string) => {
    assertTrustedRendererSender(event, 'Conversations')
    const id = guardString(rawId, 'id')
    await arreterLesTravauxDuFil(id, { couperLeRun, tours: activeChatTurns })
    const removed = os.conversations.remove(id)
    if (removed) {
      removeConversationArtifacts(id)
      causalTrace.deleteConversation(id)
      deletePromptCalls(id)
      removeConversationTurnJournals(turnJournalRoot, id)
      removeConvActivity(id)
      oublierLesFiches(id)
      oublierGenes(id)
      broadcast({ type: 'refresh', scope: 'conversations' })
    }
    return removed
  })
  /**
   * Purge en LOT. Même travail que `os:conversations:remove` par conversation (abandon du tour en
   * vol, artefacts, trace causale, appels de prompt), mais UN SEUL broadcast à la fin : à 200 ids,
   * un rafraîchissement par suppression écroulerait la liste latérale.
   */
  ipcMain.handle('os:conversations:removeMany', async (event, rawIds: unknown) => {
    assertTrustedRendererSender(event, 'Conversations')
    if (!Array.isArray(rawIds)) throw new Error('ids: tableau attendu')
    const ids = rawIds.map((id, index) => guardString(id, `ids[${index}]`))
    if (ids.length > LOT_SUPPRESSION_MAX) {
      throw new Error(`lot de suppression trop grand : ${ids.length} > ${LOT_SUPPRESSION_MAX}`)
    }
    for (const id of ids) await arreterLesTravauxDuFil(id, { couperLeRun, tours: activeChatTurns })
    const removed = os.conversations.removeMany(ids)
    for (const id of removed) {
      removeConversationArtifacts(id)
      causalTrace.deleteConversation(id)
      deletePromptCalls(id)
      removeConversationTurnJournals(turnJournalRoot, id)
      removeConvActivity(id)
      oublierLesFiches(id)
      oublierGenes(id)
    }
    if (removed.length > 0) broadcast({ type: 'refresh', scope: 'conversations' })
    return removed
  })
}
