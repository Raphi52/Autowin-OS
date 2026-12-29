import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { executerConversations } from '../commands/conversations'
import {
  attendreEcrituresConversations,
  conversationJournalPath,
  persistConversations
} from './conversations-disk'
import { ConversationStore } from './conversations'
import type { FinishedRunOutcome } from '../runs/run-interruption'
import { grouperConversations } from '../../renderer/src/components/conversation-groups'

/** Horloge de test : incrémente à chaque appel pour garantir des ts strictement croissants. */
function makeClock(start = 1000): () => number {
  let t = start
  return () => t++
}

describe('recherche et reprise des conversations', () => {
  it('rejoue le journal sur l’instantané et pagine les fils actifs et archivés dans le même ordre', async () => {
    const dossier = mkdtempSync(join(tmpdir(), 'aos-fils-'))
    const chemin = join(dossier, 'conversations.json')
    const maintenant = Date.UTC(2026, 8, 10)
    let date = maintenant - 10 * 86_400_000
    const store = new ConversationStore(() => date)
    const relu = new ConversationStore(() => maintenant)
    try {
      const sauvegarde = persistConversations(store, chemin)
      await sauvegarde.archivesChargees
      const ancien = store.create({ title: 'Ancien', provider: 'codex' })
      store.append(ancien.id, { role: 'user', content: 'Saphir, saphir' })
      date = maintenant
      const actif = store.create({ title: 'Actif', provider: 'codex' })
      store.append(actif.id, { role: 'user', content: 'Début du fil' })
      expect(await sauvegarde.archiver(maintenant)).toBe(1)
      await attendreEcrituresConversations()
      const instantane = readFileSync(chemin, 'utf8')
      expect(JSON.parse(instantane)).toMatchObject([{ id: actif.id, schemaVersion: 3 }])
      const runtime = { provider: 'codex', model: 'test', ouvertDepuisLeChat: true as const }
      store.beginTurn(actif.id, { content: 'Saphir' }, { turnId: 'repris', runtime })
      await attendreEcrituresConversations()
      expect(readFileSync(chemin, 'utf8')).toBe(instantane)
      expect(readFileSync(conversationJournalPath(chemin), 'utf8')).toContain('append-messages')

      const reprise = persistConversations(relu, chemin, { resumableTurnIds: new Set(['repris']) })
      expect(await reprise.archivesChargees).toBe(1)
      const [debut, question, reponse] = relu.messagesOf(actif.id)
      expect(debut.content).toBe('Début du fil')
      expect(question.content).toBe('Saphir')
      expect(question.messageId).toBeTruthy()
      expect(reponse).toMatchObject({
        parentMessageId: question.messageId,
        runtime,
        status: 'streaming'
      })

      const ordre = relu.search('saphir')
      expect(ordre.map((fil) => fil.id)).toEqual([ancien.id, actif.id])
      expect(ordre).toEqual(store.search('saphir'))
      expect(relu.listAvecMessages().map((fil) => fil.id)).toEqual([actif.id])
      const bus = { os: { conversations: relu } } as Parameters<typeof executerConversations>[0]
      const page = (decalage: number): Promise<unknown> =>
        executerConversations(bus, 'conversation_search', { terme: 'saphir', limite: 1, decalage })
      expect(await page(0)).toMatchObject({ conversations: [ordre[0]], restantes: 1 })
      expect(await page(1)).toMatchObject({ conversations: [ordre[1]], restantes: 0 })
      expect(await page(2)).toMatchObject({ conversations: [], restantes: 0 })
    } finally {
      await attendreEcrituresConversations()
      store.texteDesArchives.fermer()
      relu.texteDesArchives.fermer()
      rmSync(dossier, { recursive: true, force: true })
    }
  })

  it('repart de la nouvelle liste après une coupure et inclut les ajouts entre deux tranches', async () => {
    const store = new ConversationStore(makeClock())
    const creer = (mot: string): string =>
      store.importerTranscript({
        title: mot,
        provider: 'codex',
        messages: Array.from({ length: 100 }, (_, ts) => ({ role: 'user', content: mot, ts }))
      }).id
    const supprime = creer('améthyste')
    const garde = creer('jaspe')
    const recherche = store.searchAsync('améthyste')
    expect(store.tranchesCedees).toBeGreaterThan(0)
    store.remove(supprime)
    const seconde = store.searchAsync('topaze')
    store.append(garde, { role: 'user', content: 'topaze' })
    expect(await recherche).toEqual([])
    expect((await seconde).map((fil) => fil.id)).toEqual([garde])
    expect(store.search('topaze', { budgetMs: 0 })).toEqual([])
    expect(store.search('topaze')).toEqual(await seconde)
  })

  it('propage une erreur de lecture puis reconstruit les deux index sans perdre l’archive', async () => {
    const store = new ConversationStore(makeClock())
    const { id } = store.create({ title: 'Archive', provider: 'codex' })
    store.append(id, { role: 'user', content: 'Un grenat' })
    store.archiverFils([id])
    const lecture = vi.spyOn(store.texteDesArchives, 'lire').mockImplementationOnce(() => {
      throw new Error('lecture interrompue')
    })
    await expect(store.searchAsync('grenat')).rejects.toThrow('lecture interrompue')
    expect(store.indexPret()).toBe(false)
    lecture.mockRestore()
    expect(store.search('grenat')).toMatchObject([{ id, extraits: [{ extrait: 'Un grenat' }] }])
    expect(store.indexPret()).toBe(true)
  })
})

describe('ConversationStore', () => {
  it('create crée une conversation vide avec id déterministe', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'Titre', provider: 'anthropic' })

    expect(conv.id).toBe('conv-1')
    expect(conv.title).toBe('Titre')
    expect(conv.provider).toBe('anthropic')
    expect(conv.messages).toEqual([])
    expect(conv.createdAt).toBe(conv.updatedAt)
  })

  it("create incrémente le compteur d'id à chaque appel", () => {
    const store = new ConversationStore(makeClock())
    const c1 = store.create({ title: 'A', provider: 'p' })
    const c2 = store.create({ title: 'B', provider: 'p' })

    expect(c1.id).toBe('conv-1')
    expect(c2.id).toBe('conv-2')
  })

  it('append ajoute un message et met à jour updatedAt', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'p' })
    const before = conv.updatedAt

    const updated = store.append(conv.id, { role: 'user', content: 'Salut' })

    expect(updated.messages).toHaveLength(1)
    expect(updated.messages[0]).toMatchObject({ role: 'user', content: 'Salut' })
    expect(updated.updatedAt).toBeGreaterThan(before)
  })

  it('persiste les métadonnées des fichiers joints sans leur contenu', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'claude' })
    const updated = store.append(conv.id, {
      role: 'user',
      content: 'Analyse',
      attachments: [{ name: 'notes.md', mimeType: 'text/markdown', size: 7 }]
    })

    expect(updated.messages[0].attachments).toEqual([
      { name: 'notes.md', mimeType: 'text/markdown', size: 7 }
    ])
    expect(JSON.stringify(updated.messages[0])).not.toContain('# Notes')
  })

  it('append sur un id inconnu jette', () => {
    const store = new ConversationStore(makeClock())
    expect(() => store.append('conv-inconnue', { role: 'user', content: 'x' })).toThrow()
  })

  it('get retourne la conversation ou undefined', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'p' })

    expect(store.get(conv.id)).toBe(conv)
    expect(store.get('conv-inconnue')).toBeUndefined()
  })

  it('list retourne les conversations triées par updatedAt décroissant', () => {
    const store = new ConversationStore(makeClock())
    const c1 = store.create({ title: 'A', provider: 'p' })
    const c2 = store.create({ title: 'B', provider: 'p' })
    // Touche c1 en dernier pour qu'il passe devant c2.
    store.append(c1.id, { role: 'user', content: 'x' })

    const list = store.list()
    expect(list.map((c) => c.id)).toEqual([c1.id, c2.id])
  })

  it('rename change le titre', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'p' })

    store.rename(conv.id, 'Nouveau titre')

    expect(store.get(conv.id)?.title).toBe('Nouveau titre')
  })

  it("remove supprime la conversation et retourne true/false selon l'existence", () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'p' })

    expect(store.remove(conv.id)).toBe(true)
    expect(store.get(conv.id)).toBeUndefined()
    expect(store.remove(conv.id)).toBe(false)
  })
})

describe('ConversationStore structured turns', () => {
  it('starts a continuation with an assistant turn only', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'codex' })
    store.beginTurn(conv.id, { content: 'Inspecte le depot' }, { turnId: 'turn-1' })
    store.applyTurnEvent(conv.id, 'turn-1', { kind: 'cancelled' })
    store.beginContinuationTurn(conv.id, {
      turnId: 'turn-2',
      runtime: { provider: 'codex', model: 'terra' }
    })
    expect(conv.messages).toHaveLength(3)
    expect(conv.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'assistant'])
    expect(conv.messages[2]).toMatchObject({
      role: 'assistant',
      turnId: 'turn-2',
      status: 'streaming',
      parts: []
    })
    expect(conv.messages.some((message) => message.role === 'user' && message.content === '')).toBe(
      false
    )
  })

  it('creates a durable user + streaming assistant turn before provider execution', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'codex' })

    store.beginTurn(
      conv.id,
      {
        content: 'Explique-moi',
        attachments: [{ name: 'a.md', mimeType: 'text/markdown', size: 4 }]
      },
      {
        turnId: 'turn-1',
        runtime: { provider: 'codex', model: 'terra', reasoningEffort: 'ultra' }
      }
    )

    expect(conv.messages).toHaveLength(2)
    expect(conv.messages[0]).toMatchObject({ role: 'user', content: 'Explique-moi' })
    expect(conv.messages[1]).toMatchObject({
      role: 'assistant',
      turnId: 'turn-1',
      status: 'streaming',
      parts: []
    })
  })

  it('applies structured events and keeps content as a compatible projection', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.create({ title: 'A', provider: 'codex' })
    store.beginTurn(conv.id, { content: 'Go' }, { turnId: 'turn-1' })

    store.applyTurnEvent(conv.id, 'turn-1', {
      kind: 'delta',
      streamId: '0:0',
      text: 'Je vérifie.'
    })
    store.applyTurnEvent(conv.id, 'turn-1', {
      kind: 'command',
      actionId: 'a1',
      name: 'get_state',
      args: { target: 'chat' }
    })
    store.applyTurnEvent(conv.id, 'turn-1', {
      kind: 'result',
      actionId: 'a1',
      name: 'get_state',
      ok: true,
      data: { ready: true }
    })
    store.applyTurnEvent(conv.id, 'turn-1', { kind: 'done' })

    expect(conv.messages[1]).toMatchObject({
      status: 'completed',
      // La projection ne porte plus l'étiquette d'une action RÉUSSIE : elle masquait le texte que
      // l'utilisateur lit. Elle reste rendue quand AUCUN texte n'existe — jamais de bulle vide.
      content: 'Je vérifie.'
    })
    expect(conv.messages[1].parts).toHaveLength(2)
  })

  it('migrates legacy messages and marks recovered streaming turns interrupted', () => {
    const store = new ConversationStore(makeClock())
    store.hydrate([
      {
        id: 'conv-4',
        title: 'Legacy',
        provider: 'claude',
        createdAt: 1,
        updatedAt: 2,
        messages: [
          { role: 'assistant', content: 'Ancienne réponse', ts: 2 },
          {
            role: 'assistant',
            content: 'Partiel',
            ts: 3,
            turnId: 'turn-live',
            status: 'streaming',
            parts: [{ kind: 'text', text: 'Partiel', streamId: '0:0' }]
          }
        ]
      }
    ])

    expect(store.get('conv-4')?.messages[0]).toMatchObject({
      status: 'completed',
      parts: [{ kind: 'text', text: 'Ancienne réponse' }]
    })
    expect(store.get('conv-4')?.messages[1].status).toBe('interrupted')
  })
})

/**
 * Ranger une conversation dans un dossier de travail — ce qui la GROUPE dans la liste du Chat.
 * Repris de claude.exe, dont le mécanisme est purement déterministe : le groupe EST le dossier.
 */
describe('ConversationStore — le dossier de travail qui groupe', () => {
  const neuve = (store: ConversationStore): string =>
    store.create({ title: 'T', provider: 'anthropic' }).id

  it('une conversation naît SANS dossier — on ne devine pas son projet', () => {
    const store = new ConversationStore(makeClock())
    expect(store.get(neuve(store))?.projectPath).toBeUndefined()
  })

  it('poser un dossier le persiste sous sa forme canonique', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.rangerDansDossier(id, 'd:/projets/Autowin OS')
    // Canonique : separateurs `\\`, lettre de lecteur en majuscule. La casse du RESTE est intacte.
    expect(store.get(id)?.projectPath).toBe('D:\\projets\\Autowin OS')
  })

  it('trois ecritures du MEME dossier ne font qu’UN groupe', () => {
    const store = new ConversationStore(makeClock())
    for (const ecriture of ['C:/Clients', 'C:\\Clients\\', ' C:\\Clients ']) {
      store.rangerDansDossier(neuve(store), ecriture)
    }
    const groupes = grouperConversations(store.list()).filter((g) => g.kind === 'dossier')
    expect(groupes.map((g) => g.key)).toEqual(['C:\\Clients'])
    expect(groupes[0].items).toHaveLength(3)
  })

  it('GARDE — deux dossiers homonymes de chemins differents ne fusionnent JAMAIS', () => {
    // Cicatrice deliberee (conversation-groups.ts) : la canonisation ne doit pas la dissoudre.
    const store = new ConversationStore(makeClock())
    store.rangerDansDossier(neuve(store), 'C:\\Clients')
    store.rangerDansDossier(neuve(store), 'D:\\Clients')
    const groupes = grouperConversations(store.list()).filter((g) => g.kind === 'dossier')
    expect(groupes.map((g) => g.key).sort()).toEqual(['C:\\Clients', 'D:\\Clients'])
    expect(groupes.every((g) => g.label === 'Clients')).toBe(true)
  })

  it('`null` SORT du dossier et efface le champ, sans laisser de chaîne vide sur disque', () => {
    // Sans ce chemin de retour, un rangement serait définitif : la seule sortie serait de supprimer.
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.rangerDansDossier(id, 'D:/projets/p')
    store.rangerDansDossier(id, null)
    expect(store.get(id)?.projectPath).toBeUndefined()
    expect('projectPath' in (store.get(id) as object)).toBe(false)
  })

  it('un chemin fait d’espaces vaut « pas de dossier », pas un groupe fantôme', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.rangerDansDossier(id, '   ')
    expect(store.get(id)?.projectPath).toBeUndefined()
  })

  it('ranger ne fait PAS remonter la conversation en tête de liste', () => {
    // La liste est triée par `updatedAt`. Si ranger touchait cette date, un simple classement
    // ferait passer une vieille conversation devant celle sur laquelle on travaille.
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    const avant = store.get(id)!.updatedAt
    store.rangerDansDossier(id, 'D:/projets/p')
    expect(store.get(id)?.updatedAt).toBe(avant)
  })

  it('le dossier survit à un rechargement depuis le disque', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.rangerDansDossier(id, 'D:/projets/p')
    // `list()` EST ce qui part sur disque (`onChange?.(this.list(), …)`) : recharger depuis lui,
    // plutôt que depuis un objet fabriqué à la main, teste le vrai aller-retour.
    const recharge = new ConversationStore(makeClock())
    recharge.hydrate(store.list())
    expect(recharge.get(id)?.projectPath).toBe('D:\\projets\\p')
  })

  it('la projection envoyée à la liste porte le dossier — sinon l’UI ne peut pas grouper', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.rangerDansDossier(id, 'D:/projets/p')
    expect(store.listSummaries().find((s) => s.id === id)?.projectPath).toBe('D:\\projets\\p')
  })

  it('un id inconnu ne jette pas et ne crée rien', () => {
    const store = new ConversationStore(makeClock())
    expect(store.rangerDansDossier('conv-inexistante', 'D:/projets')).toBeUndefined()
  })
})

/**
 * RUN ZOMBIE — LA CONVERSATION NE DOIT JAMAIS RESTER EN ATTENTE D'UNE RÉPONSE QUI NE VIENDRA PAS.
 *
 * Mesuré sur l'état réel (`conv-1056`, 2026-08-07) : un tour assistant persisté `streaming` avec une
 * action `orchestrate` sans résultat, et un checkpoint de run qui ne le référence plus. `hydrate`
 * basculait bien le statut en `interrupted`, mais SANS RIEN DIRE : aucune trace dans le fil, donc
 * l'utilisateur attend une réponse qui n'arrivera jamais, et les actions restent « en cours ».
 *
 * Discriminant : un tour dont le run SURVIT (checkpoint reprenable) ne reçoit PAS l'avis — il va
 * réellement reprendre, l'annoncer interrompu serait un mensonge.
 */
describe('réconciliation au chargement des tours interrompus', () => {
  const zombie = (): Parameters<ConversationStore['hydrate']>[0] => [
    {
      id: 'conv-1056',
      title: 'run interrompu',
      provider: 'codex',
      createdAt: 1,
      updatedAt: 2,
      messages: [
        { role: 'user', content: 'lance le run', ts: 1 },
        {
          role: 'assistant',
          content: '',
          ts: 2,
          turnId: 'turn-zombie',
          status: 'streaming',
          parts: [{ kind: 'action', actionId: '0:orchestrate', name: 'orchestrate' }]
        }
      ]
    }
  ]

  it('un tour `streaming` sans run reprenable est clos ET annoncé dans la conversation', () => {
    const store = new ConversationStore(makeClock())
    store.hydrate(zombie())

    const message = store.get('conv-1056')!.messages.at(-1)!
    expect(message.status).toBe('interrupted')
    expect(message.content).toContain("run `turn-zombie` interrompu — l'application a été fermée")
    // L'action en vol n'est plus « en cours » : son issue ne viendra jamais.
    expect(message.parts?.[0]).toMatchObject({ name: 'orchestrate', interrupted: true })
  })

  it('un tour dont le run est REPRENABLE n’est pas annoncé interrompu', () => {
    const store = new ConversationStore(makeClock())
    store.hydrate(zombie(), { resumableTurnIds: new Set(['turn-zombie']) })

    const message = store.get('conv-1056')!.messages.at(-1)!
    expect(message.status).toBe('streaming')
    expect(message.content).not.toContain('interrompu')
    expect(message.parts?.[0]).not.toHaveProperty('interrupted')
  })

  it('un appel de chat reprenable est reconnu TOUR PAR TOUR, sans inventaire préalable', () => {
    // gels.jsonl 2026-09-26T09:30 : 8951 ms au chargement, dont l'inventaire COMPLET des journaux
    // de tours. Seuls les messages restés « en cours » ont besoin de la réponse : on la demande
    // pour eux, avec la conversation qui situe leur journal.
    const store = new ConversationStore(makeClock())
    const demandes: string[] = []
    store.hydrate(zombie(), {
      resumableTurnIds: new Set(),
      appelChatReprenable: (conversationId, turnId) => {
        demandes.push(`${conversationId}/${turnId}`)
        return true
      }
    })

    const message = store.get('conv-1056')!.messages.at(-1)!
    expect(demandes).toEqual(['conv-1056/turn-zombie'])
    expect(message.status).toBe('streaming')
    expect(message.content).not.toContain('interrompu')
  })

  it('un second chargement ne réempile pas l’avis', () => {
    const store = new ConversationStore(makeClock())
    store.hydrate(zombie())
    const once = store.get('conv-1056')!.messages.at(-1)!.content
    // Le rattachement au démarrage REROUVRE le tour (`resumed` → `streaming`) et le repersiste :
    // constaté, où quatre redémarrages ont empilé quatre fois le même récapitulatif.
    // Le second chargement retrouve donc bien un tour `streaming` déjà porteur de l'avis.
    const reouvert = store.list().map((conversation) => ({
      ...conversation,
      messages: conversation.messages.map((message) =>
        message.turnId === 'turn-zombie' ? { ...message, status: 'streaming' as const } : message
      )
    }))
    store.hydrate(reouvert)

    expect(store.get('conv-1056')!.messages.at(-1)!.content).toBe(once)
  })

  /**
   * RUN TERMINÉ APRÈS LA COUPURE — le fil restait MUET sur un travail pourtant fini.
   *
   * Le run n'est plus dans la liste des reprises pour deux raisons opposées : il est mort avec l'app,
   * OU il s'est terminé normalement. Le second cas recevait le même avis « interrompu » et rien
   * d'autre : le résultat (vert, publié, ses commits) n'atteignait jamais l'utilisateur, qui ne
   * pouvait le lire nulle part dans sa conversation.
   */
  const issueVerte = (): FinishedRunOutcome => ({
    runId: 'run-42',
    verdict: 'green',
    publication: 'published',
    publishedSha: 'abc1234def5678',
    task: 'restituer le fil',
    fileCount: 3
  })

  it('un tour clos alors que son run est TERMINÉ restitue le résultat dans le fil', () => {
    const store = new ConversationStore(makeClock())
    store.hydrate(zombie(), {
      finishedRunOutcome: (turnId) => (turnId === 'turn-zombie' ? issueVerte() : undefined)
    })

    const message = store.get('conv-1056')!.messages.at(-1)!
    expect(message.status).toBe('interrupted')
    expect(message.content).toContain('run `run-42`')
    expect(message.content).toContain('vert')
    expect(message.content).toContain('abc1234')
    expect(message.content).toContain('restituer le fil')
    // L'avis « l'app a été fermée » serait FAUX ici : le run, lui, est allé au bout.
    expect(message.content).not.toContain("l'application a été fermée")
  })

  it('un second chargement ne réempile pas la restitution du run terminé', () => {
    const store = new ConversationStore(makeClock())
    const options = {
      finishedRunOutcome: (turnId: string) => (turnId === 'turn-zombie' ? issueVerte() : undefined)
    }
    store.hydrate(zombie(), options)
    const once = store.get('conv-1056')!.messages.at(-1)!.content
    const reouvert = store.list().map((conversation) => ({
      ...conversation,
      messages: conversation.messages.map((message) =>
        message.turnId === 'turn-zombie' ? { ...message, status: 'streaming' as const } : message
      )
    }))
    store.hydrate(reouvert, options)

    expect(store.get('conv-1056')!.messages.at(-1)!.content).toBe(once)
  })

  /**
   * Defaut mesure (2026-08-18) : « quelle est la derniere conversation ? » n'avait aucune
   * reponse fiable. Le tri de la liste se fait sur `updatedAt`, que bougent aussi des ecritures qui
   * ne viennent PAS de l'utilisateur — d'ou une « plus recente » qui n'est pas la derniere utilisee.
   */
  it('expose la date du dernier message UTILISATEUR, distincte de la derniere touche', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    store.append(id, { role: 'user', content: 'ma question' })
    const apresUser = store.listSummaries().find((s) => s.id === id)!
    const dateUser = apresUser.lastUserMessageAt

    store.append(id, { role: 'assistant', content: 'ma reponse' })
    const resume = store.listSummaries().find((s) => s.id === id)!

    // Le tour assistant est POSTERIEUR : il ne doit pas se faire passer pour un tour utilisateur.
    expect(dateUser).toBeGreaterThan(0)
    expect(resume.lastUserMessageAt).toBe(dateUser)
    expect(resume.lastMessageRole).toBe('assistant')
    expect(resume.updatedAt).toBeGreaterThan(dateUser!)
  })

  /**
   * Defaut mesure (2026-09-09) : un collage ecrit PENDANT un tour est range en fin de fil
   * avec `orientation: true`. La pastille annoncait « Sans réponse » alors que la reponse etait la,
   * juste au-dessus : le statut ne regardait que le role du DERNIER message, sans egard pour les
   * consignes d'orientation qui ne reclament pas de reponse propre.
   */
  it("un dernier message d'orientation ne donne pas « Sans réponse »", () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    store.append(id, { role: 'user', content: 'ma question' })
    store.append(id, { role: 'assistant', content: 'ma reponse' })
    store.append(id, { role: 'user', content: 'collage pendant le tour', orientation: true })
    const resume = store.listSummaries().find((s) => s.id === id)!

    // L'attente est portee par la reponse deja donnee, pas par la consigne glissee pendant le tour.
    expect(resume.lastMessageRole).toBe('assistant')
  })

  it("une ecriture NON-utilisateur bouge updatedAt sans bouger le dernier tour de l'utilisateur", () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    store.append(id, { role: 'user', content: 'ma question' })
    const avant = store.listSummaries().find((s) => s.id === id)!

    // Attacher un RUN.md n'est pas un message de l'utilisateur — c'est pourtant ce genre d'ecriture
    // qui faisait remonter une conversation en tete de liste.
    store.attachRun(id, 'C:/runs/quelconque/RUN.md')
    const apres = store.listSummaries().find((s) => s.id === id)!

    expect(apres.updatedAt).toBeGreaterThan(avant.updatedAt)
    expect(apres.lastUserMessageAt).toBe(avant.lastUserMessageAt)
  })

  it("n'invente pas de date quand l'utilisateur n'a rien ecrit", () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id

    expect(store.listSummaries().find((s) => s.id === id)!.lastUserMessageAt).toBe(undefined)
  })

  it("expose l'etat reconcilie au resume que lit la liste des conversations", () => {
    const store = new ConversationStore(makeClock())
    store.hydrate(zombie())

    // `lastAssistantStatus` est exactement ce que `deriveConversationState` consomme cote vue :
    // tant qu'il valait `streaming`, la conversation s'affichait « En cours » pour toujours.
    expect(store.listSummaries()[0]).toMatchObject({
      id: 'conv-1056',
      lastAssistantStatus: 'interrupted'
    })
  })

  /**
   * Ces deux tests passaient par `store.append(... as never)` pour poser `parts` et `status`.
   * Ca ne pouvait PAS marcher : `append` reconstruit le message a partir d'une liste blanche de
   * champs (role, content, attachments) et jette silencieusement le reste. Le `as never` masquait
   * le refus du typage au lieu de le reveler. Le chemin REEL est `beginTurn` + `applyTurnEvent`,
   * ce que le code dit deja en toutes lettres a `beginTurn` : « Le chemin REEL des messages passe
   * ICI, pas par `append` ». C'est probablement pour ca que ce travail n'a jamais ete publie.
   */
  function poserUneQuestion(store: ConversationStore, id: string, options: string[]): void {
    store.beginTurn(id, { content: 'go' }, { turnId: 'turn-ask' })
    store.applyTurnEvent(id, 'turn-ask', { kind: 'command', actionId: 'a1', name: 'ask', args: {} })
    store.applyTurnEvent(id, 'turn-ask', {
      kind: 'result',
      actionId: 'a1',
      name: 'ask',
      ok: true,
      data: { question: 'On fait quoi ?', options }
    })
    store.applyTurnEvent(id, 'turn-ask', { kind: 'done' })
  }

  it('signale une conversation dont le DERNIER tour pose une question a choix a l’utilisateur', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    poserUneQuestion(store, id, ['A', 'B'])

    expect(store.listSummaries().find((s) => s.id === id)!.lastAssistantAsksUser).toBe(true)
  })

  it('porte la question elle-même, et la garde après un redémarrage', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    poserUneQuestion(store, id, ['A', 'B'])

    const lue = store.listSummaries().find((s) => s.id === id)!.questionOuverte
    expect(lue).toMatchObject({
      question: 'On fait quoi ?',
      decision: { options: [{ libelle: 'A' }, { libelle: 'B' }] }
    })
    expect(lue!.depuis).toBeGreaterThan(0)

    const apres = new ConversationStore(makeClock())
    apres.hydrate(JSON.parse(JSON.stringify(store.list())))
    expect(apres.listSummaries().find((s) => s.id === id)!.questionOuverte).toEqual(lue)

    apres.append(id, { role: 'user', content: 'A' })
    expect(apres.listSummaries().find((s) => s.id === id)!.questionOuverte).toBe(undefined)
  })

  it('deux questions dans le même tour : la première nommée, sans réponse sur place', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'A', provider: 'claude' }).id
    store.beginTurn(id, { content: 'go' }, { turnId: 't' })
    for (const n of ['1', '2']) {
      store.applyTurnEvent(id, 't', { kind: 'command', actionId: n, name: 'ask', args: {} })
      store.applyTurnEvent(id, 't', {
        kind: 'result',
        actionId: n,
        name: 'ask',
        ok: true,
        data: { question: `Question ${n} ?`, options: ['A', 'B'] }
      })
    }
    store.applyTurnEvent(id, 't', { kind: 'done' })
    const lue = store.listSummaries().find((s) => s.id === id)!.questionOuverte!
    expect(lue.question).toBe('Question 1 ?')
    expect(lue.decision).toBe(undefined)
  })

  it('ne signale PAS une question deja repondue ni un faux ask (une seule option)', () => {
    const store = new ConversationStore(makeClock())
    const repondue = store.create({ title: 'A', provider: 'claude' }).id
    poserUneQuestion(store, repondue, ['A', 'B'])
    // L'entree qui doit faire echouer une correction trop large : l'utilisateur A repondu.
    store.append(repondue, { role: 'user', content: 'A' })

    const uneSeule = store.create({ title: 'B', provider: 'claude' }).id
    // Une seule option n'est pas une question : `parseAskDecision` exige deux choix.
    poserUneQuestion(store, uneSeule, ['A'])

    const resumes = store.listSummaries()
    expect(resumes.find((s) => s.id === repondue)!.lastAssistantAsksUser).toBe(undefined)
    expect(resumes.find((s) => s.id === uneSeule)!.lastAssistantAsksUser).toBe(undefined)
  })

  /**
   * Défaut vécu (2026-11-05) : « pk cette conv m'affiche 3 points violets ». Après un
   * tour terminé, la publication auto (`git-apres-fil`) ajoute sa carte « GIT : 1 commit » en fin
   * de fil, écrite par `append` : rôle assistant, SANS statut ni `turnId`. Le résumé lisait le
   * statut du DERNIER message assistant, n'en trouvait aucun, et la pastille tombait dans son cas
   * par défaut « Sans réponse » (trois points). Une carte de l'app ne répond pas : l'état est celui
   * du dernier TOUR.
   */
  it("une carte de l'app en fin de fil ne masque pas l'état du dernier tour", () => {
    const store = new ConversationStore(makeClock())
    const fini = store.create({ title: 'A', provider: 'claude' }).id
    store.beginTurn(fini, { content: '/git' }, { turnId: 'turn-git' })
    store.applyTurnEvent(fini, 'turn-git', { kind: 'done' })
    store.append(fini, { role: 'assistant', content: '```html-render\nGIT : 1 commit\n```' })

    const question = store.create({ title: 'B', provider: 'claude' }).id
    poserUneQuestion(store, question, ['A', 'B'])
    store.append(question, { role: 'assistant', content: '```html-render\nGIT : 1 commit\n```' })

    const resumes = store.listSummaries()
    expect(resumes.find((s) => s.id === fini)!.lastAssistantStatus).toBe('completed')
    expect(resumes.find((s) => s.id === question)!.lastAssistantStatus).toBe('completed')
    expect(resumes.find((s) => s.id === question)!.lastAssistantAsksUser).toBe(true)
  })
})

describe('résumé IPC — motif de l’échec du dernier tour', () => {
  it('sert lastAssistantError quand le tour a ÉCHOUÉ, et rien sinon', () => {
    const store = new ConversationStore(makeClock())
    const casse = store.create({ title: 'cassée', provider: 'claude' }).id
    store.beginTurn(casse, { content: 'go' }, { turnId: 'turn-1' })
    store.applyTurnEvent(casse, 'turn-1', {
      kind: 'failed',
      error: 'Claude usage limit reached'
    })
    const ok = store.create({ title: 'ok', provider: 'claude' }).id
    store.beginTurn(ok, { content: 'go' }, { turnId: 'turn-2' })
    store.applyTurnEvent(ok, 'turn-2', { kind: 'done' })

    const resumes = store.listSummaries()
    expect(resumes.find((s) => s.id === casse)!.lastAssistantStatus).toBe('failed')
    expect(resumes.find((s) => s.id === casse)!.lastAssistantError).toBe(
      'Claude usage limit reached'
    )
    expect(resumes.find((s) => s.id === ok)!.lastAssistantError).toBeUndefined()
  })
})

/**
 * Surligner une conversation — un repère VISUEL posé à la main pour la retrouver dans la liste.
 * Le champ est optionnel et EFFACÉ quand on retire le repère : un `conversations.json` relu ne
 * doit garder aucune trace d'un surlignage annulé.
 */
describe('ConversationStore — le surlignage manuel', () => {
  const neuve = (store: ConversationStore): string =>
    store.create({ title: 'T', provider: 'anthropic' }).id

  it('une conversation naît SANS surlignage', () => {
    const store = new ConversationStore(makeClock())
    expect(store.get(neuve(store))?.surlignee).toBeUndefined()
  })

  it('surligner puis retirer efface le champ, sans laisser `false` sur disque', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    store.surligner(id, true)
    expect(store.get(id)?.surlignee).toBe(true)
    store.surligner(id, false)
    expect(store.get(id)?.surlignee).toBeUndefined()
  })

  /**
   * Surligner n'est pas TRAVAILLER : la liste est triée par `updatedAt`, un simple repère ne doit
   * pas faire remonter la conversation en tête comme si elle venait de servir (même règle que
   * `rangerDansDossier`).
   */
  it('ne touche PAS updatedAt', () => {
    const store = new ConversationStore(makeClock())
    const id = neuve(store)
    const avant = store.get(id)!.updatedAt
    store.surligner(id, true)
    expect(store.get(id)?.updatedAt).toBe(avant)
  })

  it('rend undefined sur un id inconnu, sans jeter', () => {
    const store = new ConversationStore(makeClock())
    expect(store.surligner('inconnu', true)).toBeUndefined()
  })
})

describe('nettoyage des imports claude.exe annulés (103ef113)', () => {
  it('retire à la relecture les fils portant claudeExe et demande la réécriture', () => {
    const store = new ConversationStore(makeClock())
    const base = { provider: 'claude', createdAt: 1, updatedAt: 2, messages: [] }
    const migrated = store.hydrate([
      { ...base, id: 'conv-1', title: 'Née dans Autowin' },
      {
        ...base,
        id: 'conv-2',
        title: 'Importée',
        claudeExe: { sessionId: 's1', statut: 'inactive' }
      } as never
    ])
    expect(migrated).toBe(true)
    expect(store.list().map((c) => c.id)).toEqual(['conv-1'])
  })
})

/**
 * Import d'un transcript Claude (session `~/.claude/projects/...jsonl`) en conversation Autowin.
 * Le calque est celui de `fork()` — la seule autre méthode qui crée une conversation AVEC messages —
 * mais ici la conversation est neuve : les ids déterministes (`message-<conv>-<n>`) sont exactement
 * ceux que `hydrate` allouerait, donc le validateur disque les accepte tels quels.
 *
 * fix-ok: cause mesurée des éditions répétées (jeton ré-écrit à la réparation 2 — le contrôle ne
 * crédite que les lignes déposées par la passe qu'il évalue) — tests écrits ROUGES d'abord (méthode absente),
 * puis deux corrections d'ATTENDU, pas de code : chemin canonique dont le heredoc avait mangé
 * les antislashs (valeur reçue correcte), et test de persistance ajouté APRÈS le gel de 2032 ms
 * mesuré par la sonde cdp-import-transcript-proof (l'urgence 'immediate' écrivait 25,5 Mo en
 * synchrone) → il fixe désormais 'checkpoint' pour le volume.
 */
describe('ConversationStore — importerTranscript', () => {
  it('crée une conversation complète : plein texte, ids déterministes, dossier canonisé', () => {
    const store = new ConversationStore(makeClock())
    const long = 'y'.repeat(600) // au-dessus du cap d'affichage (280) : le contenu importé est INTÉGRAL
    const conv = store.importerTranscript({
      title: 'SWLG v2  : Recherche Onglet Entreprises',
      provider: 'claude',
      projectPath: 'e:/SOURCES/GitLab/Edp/siteslocauxcore/',
      messages: [
        { role: 'user', content: 'question', ts: 100 },
        { role: 'assistant', content: long, ts: 200 }
      ]
    })

    expect(conv.title).toBe('SWLG v2  : Recherche Onglet Entreprises')
    expect(conv.provider).toBe('claude')
    expect(conv.messages).toHaveLength(2)
    expect(conv.messages[0]).toMatchObject({
      messageId: `message-${conv.id}-1`,
      role: 'user',
      content: 'question',
      ts: 100
    })
    expect(conv.messages[1].messageId).toBe(`message-${conv.id}-2`)
    expect(conv.messages[1].content).toHaveLength(600)
    // le cwd du transcript devient le dossier de travail, sous sa forme canonique
    expect(conv.projectPath).toBe('E:\\SOURCES\\GitLab\\Edp\\siteslocauxcore')
    expect(store.get(conv.id)).toBe(conv)
  })

  it("persiste le contenu importé en 'checkpoint' : jamais d'écriture synchrone de mégaoctets", () => {
    // Gel MESURÉ (2026-09-23, sonde cdp-import-transcript-proof) : 2032 ms sans réponse pendant
    // l'import de 25,5 Mo — l'urgence 'immediate' écrit la conversation ENTIÈRE au journal, en
    // synchrone (même cause que le gel de 2,1 s documenté dans conversations-disk.ts). La création
    // (vide, quelques octets) reste 'immediate' ; le contenu, lui, part en 'checkpoint' différé.
    const store = new ConversationStore(makeClock())
    const changements: Array<{ id: string; urgency: string }> = []
    store.onChange = (change) => changements.push({ id: change.id, urgency: change.urgency })
    const conv = store.importerTranscript({
      title: 'T',
      provider: 'claude',
      messages: [{ role: 'user', content: 'x'.repeat(1000), ts: 1 }]
    })
    const urgences = changements.filter((c) => c.id === conv.id).map((c) => c.urgency)
    expect(urgences[0]).toBe('immediate') // la création reste immédiatement reconstituable
    expect(urgences[urgences.length - 1]).toBe('checkpoint') // le volume, lui, ne bloque pas le main
  })

  it('le contenu importé est cherchable par la recherche de contenu', () => {
    const store = new ConversationStore(makeClock())
    // une recherche AVANT l'import construit les index : l'import doit les ALIMENTER, pas les rater
    store.rechercherParContenu('charpente')
    const conv = store.importerTranscript({
      title: 'T',
      provider: 'claude',
      messages: [{ role: 'user', content: 'la charpente du toit', ts: 1 }]
    })
    const hits = store.rechercherParContenu('charpente')
    expect(hits.map((h) => h.id)).toContain(conv.id)
  })

  it('sans projectPath, la conversation reste dans « Divers »', () => {
    const store = new ConversationStore(makeClock())
    const conv = store.importerTranscript({
      title: 'T',
      provider: 'claude',
      messages: [{ role: 'user', content: 'x', ts: 1 }]
    })
    expect(conv.projectPath).toBeUndefined()
  })
})

describe('résumé IPC — un tour encore en cours AILLEURS que dans le dernier message', () => {
  /*
   * VÉCU (2026-10-13) : deux runs rattachés au redémarrage de 10:26 travaillaient encore —
   * leurs réponses (message-conv-914-6 et -15) étaient remises `streaming` par `resumed`. Puis un
   * tour de chat « reprend » s'est ouvert et TERMINÉ après elles. Le résumé ne regardait que la
   * DERNIÈRE réponse (`completed`) : la liste n'affichait aucun spinner alors que le fil travaillait.
   */
  it('signale le tour en cours même quand un tour plus récent est terminé', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'deux runs', provider: 'claude' }).id
    store.beginTurn(id, { content: '1 3 4 5' }, { turnId: 'tour-run' })
    store.applyTurnEvent(id, 'tour-run', { kind: 'resumed' })
    store.beginTurn(id, { content: 'reprend' }, { turnId: 'tour-chat' })
    store.applyTurnEvent(id, 'tour-chat', { kind: 'delta', streamId: 'tour-chat:1', text: 'ok' })
    store.applyTurnEvent(id, 'tour-chat', { kind: 'done' })

    const resume = store.listSummaries().find((s) => s.id === id)!
    // Le sens de `lastAssistantStatus` ne change pas : c'est bien le DERNIER tour, terminé.
    expect(resume.lastAssistantStatus).toBe('completed')
    expect(resume.hasStreamingTurn).toBe(true)

    // Le run se ferme : plus rien ne tourne, le signal disparaît.
    store.applyTurnEvent(id, 'tour-run', { kind: 'done' })
    expect(store.listSummaries().find((s) => s.id === id)!.hasStreamingTurn).toBe(undefined)
  })

  it('n’ajoute pas le champ à un fil entièrement terminé', () => {
    const store = new ConversationStore(makeClock())
    const id = store.create({ title: 'fini', provider: 'claude' }).id
    store.beginTurn(id, { content: 'go' }, { turnId: 'tour-1' })
    store.applyTurnEvent(id, 'tour-1', { kind: 'failed', error: 'boom' })
    store.beginTurn(id, { content: 'encore' }, { turnId: 'tour-2' })
    store.applyTurnEvent(id, 'tour-2', { kind: 'done' })

    const resume = store.listSummaries().find((s) => s.id === id)!
    expect('hasStreamingTurn' in resume).toBe(false)
  })
})
