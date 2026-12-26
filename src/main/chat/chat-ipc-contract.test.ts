import { readFileSync } from 'node:fs'
import {
  sourceProcessPrincipal,
  zoneDuTourDeChat
} from '../app/source-process-principal.test-helpers'
import { describe, expect, it } from 'vitest'

const LEGACY_CHAT_MARKERS = [
  "ipcMain.handle('chat:send'",
  "ipcRenderer.invoke('chat:send'",
  "ipcRenderer.on('chat:delta'",
  'guardMessages',
  'listProviders',
  'chat:providers',
  'router:delete-credential'
] as const

function findLegacyChatMarkers(sources: Record<string, string>): string[] {
  return LEGACY_CHAT_MARKERS.filter((marker) =>
    Object.values(sources).some((source) => source.includes(marker))
  )
}

function readChatContractSources(): Record<string, string> {
  return {
    /*
     * « main » = LE PROCESS PRINCIPAL, pas `index.ts` seul. Le tour pilote a ete extrait vers
     * `src/main/chat/` le 2026-09-02 : 5 controles de ce fichier sont devenus rouges alors que le
     * cablage IPC etait INTACT. Les canaux restent dans `index.ts`, lu en premier, donc les
     * tranches bornees par deux `ipcMain.handle` ci-dessous ne changent pas de sens.
     */
    main: sourceProcessPrincipal(),
    preload: readFileSync(new URL('../../preload/index.ts', import.meta.url), 'utf8'),
    preloadTypes: readFileSync(new URL('../../preload/index.d.ts', import.meta.url), 'utf8')
  }
}

function extractIpcHandler(source: string, channel: string): string {
  const channelIndex = source.indexOf(`'${channel}'`)
  if (channelIndex < 0) throw new Error(`IPC handler absent: ${channel}`)
  const handlerStart = source.lastIndexOf('ipcMain.handle', channelIndex)
  const nextHandler = source.indexOf('ipcMain.handle', channelIndex + channel.length + 2)
  return source.slice(handlerStart, nextHandler < 0 ? undefined : nextHandler)
}

describe('renderer chat IPC contract', () => {
  it('keeps conversation lists lightweight and loads one history on demand', () => {
    const sources = readChatContractSources()
    expect(sources.main).toMatch(/'os:conversations'[\s\S]*?listSummaries\(\)/)
    expect(sources.main).toMatch(/'os:conversation'[\s\S]*?conversations\.get/)
    expect(sources.preload).toMatch(/conversation:\s*\(id: string\)[\s\S]*?'os:conversation'/)
  })

  it('detects the legacy direct-chat discriminant', () => {
    expect(
      findLegacyChatMarkers({ fixture: "ipcMain.handle('chat:send', () => undefined)" })
    ).toEqual(["ipcMain.handle('chat:send'"])
  })

  it('keeps AgentPilot as the renderer chat path without legacy IPC surfaces', () => {
    const sources = readChatContractSources()

    expect(sources.preload).toContain('pilotChat: (')
    expect(sources.preload).toContain("ipcRenderer.invoke('os:pilotChat'")
    expect(sources.preloadTypes).toContain('pilotChat: (')
    expect(sources.main).toMatch(/ipcMain\.handle\(\s*'os:pilotChat'/)
    expect(findLegacyChatMarkers(sources)).toEqual([])
  })

  it('persiste les reglements tardifs du superviseur sur le chemin de chat renderer', () => {
    const { main } = readChatContractSources()
    const pilotChat = zoneDuTourDeChat()

    // Le MODULE importe, pas son chemin relatif : depuis `src/main/chat/` le meme import s'ecrit
    // `../activity/...`. Un prefixe fige ne dit rien du cablage, il dit d'ou on regarde.
    expect(main).toMatch(/from '[./]*activity\/chat-usage-settlement'/)
    expect(pilotChat).toContain('persistChatUsageSettlement({')
    expect(pilotChat).toMatch(/os\.runChatTurn\([\s\S]*?onSupervisedUsageSettlement/)
    // Chaque appel au modèle relit le compteur du superviseur et l'enregistre aussitôt.
    expect(pilotChat).toMatch(
      /event\.kind === 'prompt-call'\) \{[^}]*\}?[^}]*depenses\.surAppel\(event\)/
    )
    expect(pilotChat).toMatch(
      /surAppel\(pilotEvent: PilotEvent\): void \{[\s\S]{0,1200}executionSupervisor\.currentSnapshot\(\)[\s\S]{0,120}this\.persister\(usage\)/
    )
    expect(pilotChat).toContain('os.executionSupervisor.currentSignal()')
    expect(pilotChat).toContain(
      'const watchdogReadOnlyProfile = policy?.readOnly && policy.background'
    )
    expect(pilotChat).toContain("systemProfile: 'watchdog-read-only' as const")
    expect(pilotChat).toContain("broadcast({ type: 'refresh', scope: 'workflows' })")
  })

  it('journalise les pieces jointes de commande sans les exposer au renderer', () => {
    const pilotChat = zoneDuTourDeChat()

    expect(pilotChat).toContain('guardAttachments(event.attachments)')
    expect(pilotChat.match(/delete\s+\w+\.attachments/g)).toHaveLength(2)
  })

  it('conserve le checkpoint et persiste le règlement tardif sur os:orchestrate', () => {
    const { main } = readChatContractSources()
    const directRun = extractIpcHandler(main, 'os:orchestrate')
    const runTaskAt = directRun.indexOf('os.runTask(')
    const lifecycleAt = directRun.indexOf('(lifecycle) =>')
    const forgetAt = directRun.indexOf('os.forgetResumableOrchestration')

    expect(runTaskAt).toBeGreaterThanOrEqual(0)
    expect(lifecycleAt).toBeGreaterThan(runTaskAt)
    expect(forgetAt).toBeGreaterThan(lifecycleAt)
    expect(directRun).toContain('reconcileLateRunLifecycle(')
    expect(directRun).toContain("broadcast({ type: 'orchestrate-usage', convId: conversationId })")
  })

  it('la lignee directe passe le dossier du fil au run : sa copie vit dans le dépôt de ce dossier', () => {
    const { main } = readChatContractSources()
    const directRun = extractIpcHandler(main, 'os:orchestrate')
    // `runTask` reçoit ce dossier en 18ᵉ position, après deux emplacements réservés à la suite de `runtimeSnapshot`.
    expect(directRun).toMatch(
      /runtimeSnapshot,\s*undefined,\s*undefined,\s*(\/\/[^\n]*\n\s*)*\{ workspace: dossierDuTour\(conversationId\) \}/
    )
  })

  it('la lignée directe refuse un fil dont le dossier rangé a disparu, avant de lancer le run', () => {
    const { main } = readChatContractSources()
    const directRun = extractIpcHandler(main, 'os:orchestrate')
    expect(directRun.indexOf('refuserTourSiDossierDisparu(')).toBeGreaterThanOrEqual(0)
    expect(directRun.indexOf('refuserTourSiDossierDisparu(')).toBeLessThan(
      directRun.indexOf('os.runTask(')
    )
  })

  /**
   * Le handler direct est un monolithe qu'aucun harnais ne pilote : le COMPORTEMENT de la projection
   * est teste sur `executionCostCoverageFields` (`shared/orchestration-outcome.test.ts`), et cette
   * assertion-ci ne verifie qu'une chose, assumee comme telle — que la lignee directe l'appelle.
   * Sans elle, ce chemin retombe sur `costUsd` et un run non tarife affiche « 0.00 $ ».
   */
  it('la lignee directe PROJETTE la couverture de cout, comme la lignee commands', () => {
    const { main } = readChatContractSources()
    const directRun = extractIpcHandler(main, 'os:orchestrate')
    const deliveredAt = directRun.indexOf('const delivered = {')
    const coverageAt = directRun.indexOf('executionCostCoverageFields(')

    expect(deliveredAt).toBeGreaterThanOrEqual(0)
    expect(coverageAt).toBeGreaterThan(deliveredAt)
    // La projection est posee AVANT `learning`, donc dans l'objet livre, pas apres son usage.
    expect(directRun.indexOf('...(learning ? { learning } : {})')).toBeGreaterThan(coverageAt)
  })

  it('serves the cached model catalog immediately, then notifies the renderer after boot refresh', () => {
    const sources = readChatContractSources()
    // Le canal a quitte `index.ts` pour `ipc/models.ts` le 2026-09-02 : on borne la tranche par le
    // canal SUIVANT quel qu'il soit, plutot que par un commentaire voisin qui demenage aussi.
    const debutModele = sources.main.indexOf("ipcMain.handle('os:models:list'")
    const suivantModele = sources.main.indexOf('ipcMain.handle(', debutModele + 1)
    const modelHandler = sources.main.slice(
      debutModele,
      suivantModele < 0 ? sources.main.length : suivantModele
    )
    const catalogSetup = sources.main.slice(
      sources.main.indexOf('const modelCatalog ='),
      sources.main.indexOf('const agentModelsReady =')
    )

    expect(debutModele).toBeGreaterThanOrEqual(0)
    // Le catalogue en cache est servi TOUT DE SUITE quand rien n'est force : la lecture est un
    // lecteur depuis l'extraction (`lireModeles()`), l'invariant est l'absence d'attente.
    expect(modelHandler).toMatch(/if \(!force\) return (agentModels|lireModeles\(\))/)
    expect(catalogSetup).toContain('applyFabricSummaries(')
    expect(modelHandler).toContain('const refresh = modelCatalog.refresh(true)')
    expect(modelHandler).toContain('os.setTaskReadiness(')
    expect(sources.preload).toContain("ipcRenderer.invoke('os:models:list', force)")
    expect(catalogSetup).toContain("broadcast({ type: 'refresh', scope: 'roles' })")
  })

  it('transporte le refus du workflow actif jusqu’au chat au lieu de le laisser dans la console', () => {
    const { main, preload, preloadTypes } = readChatContractSources()
    const applyActive = main.slice(
      main.indexOf('const appliquerWorkflowActif'),
      main.indexOf("ipcMain.handle('os:workflowProfiles:get'")
    )

    expect(applyActive).toMatch(
      /broadcast\(\{[\s\S]*?type: 'toast',[\s\S]*?text: refus\.message,[\s\S]*?noticeId:/
    )
    expect(main).toContain("ipcMain.handle('os:workflowProfiles:notice'")
    expect(main).toContain("ipcMain.handle('os:workflowProfiles:acknowledgeNotice'")
    expect(preload).toContain("ipcRenderer.invoke('os:workflowProfiles:notice')")
    expect(preloadTypes).toContain('workflowProfileNotice')
    expect(preloadTypes).toContain('workflowProfileAcknowledgeNotice')
  })

  /*
   * PLUS AUCUN TRI DE SUJET AVANT L'ENVOI (retire le 2026-10-17, « enleve le mecanisme
   * qui redirige vers une autre conv quand on change de sujet c invasif je sais gerer »).
   * Un modele decidait a chaque envoi si le message ouvrait un autre sujet, creait un fil neuf et y
   * emmenait l'utilisateur. Ce temoin garde le canal ferme : le message reste dans le fil ecrit.
   */
  it('n expose plus de tri de sujet qui deplacerait un message vers un fil neuf', () => {
    const sources = readChatContractSources()

    expect(sources.preload).not.toContain('routeConversationMessage')
    expect(sources.preloadTypes).not.toContain('routeConversationMessage')
    expect(sources.main).not.toContain("'os:conversations:routeMessage'")
  })

  it('does not let a live directive outlive the chat turn that accepted it', () => {
    const { main } = readChatContractSources()
    /*
     * La zone est bornee par la FIN de la fonction, plus par la declaration voisine.
     * Mesure du 2026-09-02 : la borne etait `const questionWindows`, qui a demenage dans
     * `src/main/app/window.ts` avec le fenetrage. `indexOf` rendait -1, la tranche avalait tout le
     * fichier, et le controle rougissait alors que `drainPendingDirectives` n'avait pas bouge.
     */
    const debutDrain = main.indexOf('function drainPendingDirectives')
    const drain = main.slice(debutDrain, main.indexOf('\n}', debutDrain) + 2)
    const handler = extractIpcHandler(main, 'os:pilotChat:inject')
    const activeTurnGuard = handler.indexOf(
      'if (!(await activeChatTurns.waitForActive(conversationId, 500)))'
    )
    const pendingDirectiveWrite = handler.indexOf('pendingDirectives.set(conversationId, queued)')
    const turnCleanup = main.indexOf('activeChatTurns.delete(conversationId, controller)')
    const staleDirectiveCleanup = main.indexOf(
      'rendreOrientations(deps, conversationId)',
      turnCleanup
    )
    const debutRendu = main.indexOf('function rendreOrientations')
    const rendu = main.slice(debutRendu, main.indexOf('\n}', debutRendu))

    expect(drain).toMatch(/pendingDirectives\.delete\(conversationId\)[\s\S]*?return queued/)
    expect(activeTurnGuard).toBeGreaterThanOrEqual(0)
    expect(pendingDirectiveWrite).toBeGreaterThan(activeTurnGuard)
    expect(turnCleanup).toBeGreaterThanOrEqual(0)
    expect(staleDirectiveCleanup).toBeGreaterThan(turnCleanup)
    expect(rendu).toContain('pendingDirectives.delete(conversationId)')
  })

  it('carries attachments of a live directive into the running turn (2026-09-23)', () => {
    const { main } = readChatContractSources()
    const handler = extractIpcHandler(main, 'os:pilotChat:inject')
    const garde = handler.indexOf('guardAttachments(rawAttachments)')
    const ecriture = handler.indexOf('materializeClaudeAttachments(jointes).promptSuffix')
    const empile = handler.indexOf('queued.push(')

    expect(garde).toBeGreaterThanOrEqual(0)
    expect(ecriture).toBeGreaterThan(garde)
    expect(empile).toBeGreaterThan(ecriture)
    expect(handler.slice(empile)).toContain('+ suffixe)')
    // Une image SANS texte est un message : elle ne doit pas etre refusee comme vide.
    // Le refus porte un motif depuis b6d2a3fc. L'instruction ENTIÈRE est figée, comme
    // avant b6d2a3fc : une version qui ne gardait que la condition laissait passer un mauvais motif.
    expect(handler).toContain(
      "if (!directive && jointes.length === 0) return { ok: false, motif: 'vide' as const }"
    )
  })

  it('refuse d injecter une commande de skill en texte (conv-843, turn 6d0e352f)', () => {
    const { main } = readChatContractSources()
    const handler = extractIpcHandler(main, 'os:pilotChat:inject')
    // Depuis b6d2a3fc, le test `routeSkillRequest(...)?.reason === 'explicit-skill'` vit
    // dans `commandeNonInjectable` (skill-routing.ts, couvert par son propre test). Ce contrat garde
    // ce que ce test-la ne peut pas voir : le refus est RENDU, et avant la mise en file.
    // fix-ok: 2 rouges sur main 26c58dcd (texte d'avant b6d2a3fc), puis une version trop lâche qui
    // restait verte (16/16) avec un mauvais motif et sans la garde des pièces jointes réinjectés.
    // Instructions ENTIÈRES : la lecture de la commande ne vaut que sans pièce jointe, et le refus
    // rend son motif et la commande lue.
    const refus = handler.indexOf(
      'const commande = jointes.length === 0 ? commandeNonInjectable(directive) : undefined'
    )
    const rendu = handler.indexOf(
      "if (commande) return { ok: false, motif: 'commande' as const, commande }",
      refus
    )
    expect(refus).toBeGreaterThanOrEqual(0)
    expect(rendu).toBeGreaterThan(refus)
    expect(rendu).toBeLessThan(handler.indexOf('queued.push('))
  })

  it('acknowledges a live directive immediately after the bounded active-turn guard', () => {
    const { main } = readChatContractSources()
    // Borne = la FIN de la fonction, plus la declaration voisine : `const questionWindows` a
    // demenage dans `src/main/app/window.ts` le 2026-09-02, `indexOf` rendait -1 et la tranche avalait
    // tout le fichier — rouge alors que `drainPendingDirectives` n'avait pas bouge.
    const debutDrain = main.indexOf('function drainPendingDirectives')
    const drain = main.slice(debutDrain, main.indexOf('\n}', debutDrain) + 2)
    const turnCleanup = main.slice(
      main.indexOf('activeChatTurns.delete(conversationId, controller)'),
      main.indexOf('resolveCompletion()')
    )
    const handler = extractIpcHandler(main, 'os:pilotChat:inject')

    expect(drain).not.toContain('.resolve(')
    expect(turnCleanup).not.toContain('.resolve(')
    expect(handler).toMatch(
      /pendingDirectives\.set\(conversationId, queued\)[\s\S]*?return \{ ok: true \}/
    )
    expect(handler).not.toContain('return new Promise')
  })

  it('crée sans mode d’autorité et rafraîchit la liste des conversations', () => {
    const sources = readChatContractSources()

    expect(sources.preload).not.toContain('authorityMode')
    expect(sources.preloadTypes).not.toContain('authorityMode')
    expect(sources.main).toMatch(
      // `create(p)` est devenu `create({ title, provider })` : le champ persiste `category`,
      // doublon en ecriture seule de `provider`, n'est plus transmis au store (il reste accepte
      // dans la charge utile IPC — contrat renderer inchange).
      //
      // ASSERTION RESSERREE le 2026-08-24, pas desserree. Avant, elle figeait
      // `create({ title: p.title, provider: p.provider })` — la charge utile passait telle quelle,
      // NON VALIDEE. Un appel mal forme a ainsi persiste une conversation sans `title` ni
      // `provider`, que le chargeur refuse ensuite : l'app est devenue inbootable, 1175
      // conversations inaccessibles. On exige donc desormais que les deux champs traversent
      // `guardString` AVANT d'atteindre le store.
      //
      // Depuis a77507ed (2026-10-21) l'appel passe aussi un `projectPath` optionnel,
      // lui-meme gardé (`guardString` + chemin absolu) : l'objet s'ecrit sur plusieurs lignes. On
      // exige toujours `title` et `provider` gardés, en tete de l'objet transmis.
      /'os:conversations:create'[\s\S]*?guardString\([\s\S]*?'title'\)[\s\S]*?guardString\([\s\S]*?'provider'\)[\s\S]*?os\.conversations\.create\(\{\s*title,\s*provider\b[\s\S]*?scope: 'conversations'/
    )
    expect(sources.main).toMatch(
      /'os:conversations:remove'[\s\S]*?corbeille\.jeter\(id\)[\s\S]*?scope: 'conversations'/
    )
    // Un seul effaceur, pour l'écran et pour l'agent : rien d'un fil ne doit survivre aux 30 jours.
    const effaceur = /new CorbeilleDesConversations\(\{[\s\S]*?\n\}\)/.exec(sources.main)?.[0] ?? ''
    for (const geste of [
      'removeConversationArtifacts(id)',
      'causalTrace.deleteConversation(id)',
      'deletePromptCalls(id)',
      'removeConversationTurnJournals(turnJournalRoot, id)',
      'removeConvActivity(id)',
      'oublierGenes(id)',
      'fichesDeDemande.retirerLeFil(id)'
    ])
      expect(effaceur).toContain(geste)
    expect(sources.main).toContain('bus.corbeille = corbeilleDesConversations')
    expect(sources.main).toMatch(/corbeille: corbeilleDesConversations/)
    expect(sources.main).toMatch(/corbeilleDesConversations\.programmerPurge\(/)
    expect(sources.main).toMatch(
      /activeChatTurns\.delete\(conversationId, controller\)[\s\S]*?scope: 'conversations'/
    )
  })

  it("l'envoi d'un message rafraichit la LISTE, pas seulement le fil", () => {
    // Defaut constate le 2026-08-30 : « j'ecris dans cette conversation, ca ne la met pas tout en
    // haut ». Seul `scope: 'chat'` etait diffuse au debut du tour ; la barre laterale gardait donc
    // un `lastUserMessageAt` perime jusqu'a la FIN du tour. Le tri etait juste, la donnee arrivait
    // tard. On exige que les DEUX portees partent au meme endroit, dans cet ordre.
    expect(readChatContractSources().main).toMatch(
      /scope: 'chat', convId: conversationId \}\)[\s\S]{0,700}?broadcast\(\{ type: 'refresh', scope: 'conversations' \}\)/
    )
  })
})
