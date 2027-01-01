import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ts from 'typescript'
import { appels, appelUnique, chercher, lireLeCode } from '../app/structure-du-code.test-helpers'
import type { PilotEvent } from '../agent-pilot/agent-pilot'
import { ConversationStore } from '../store/conversations'
import * as journal from '../runs/turn-journal'
import { recoverableChatProviderCallForTurn } from '../runs/chat-provider-recovery'
import * as observabilite from '../activity/prompt-observability'
import * as brain from '../activity/brain-trace-spool'
import type { TraceEventV1 } from '../activity/trace-event'
import { appendConvActivity } from '../activity/conv-activity'
import { rattacherSaisieAuTour } from '../store/journal-saisie'
import { REGLAGES_ATTENTES } from '../attentes/reglages-attentes'
import { ActiveChatTurns } from './active-chat-turns'
import { motifInactivite } from './chat-turn-arret'
import {
  annoncerFinDeTour,
  createRunPilotChat,
  type DirectChatRecovery,
  type RunPilotChatDeps,
  issueDeCloture,
  suivreLaFinDuTour,
  verdictVeilleurInactivite,
  type RunPilotChat
} from './run-pilot-chat'

/*
 * Candidat 3 : une règle `task_create` « quand le tour de conv-N est terminé » attend un
 * événement que personne n'émettait. L'entrée qui ferait échouer ces tests si la correction était
 * fausse : un tour qui finit sans rien annoncer, ou qui l'annonce AVANT de quitter les tours actifs
 * (l'agent réveillé lirait alors « il tourne encore » avec `pilotChatActive`).
 */
describe('annoncerFinDeTour', () => {
  it('annonce la fin du tour, avec son fil et son identifiant', () => {
    const notifyAppEvent = vi.fn(async () => {})
    annoncerFinDeTour({ notifyAppEvent }, 'conv-1065', 'tour-42')
    expect(notifyAppEvent).toHaveBeenCalledTimes(1)
    const [evenement, contexte, fil] = notifyAppEvent.mock.calls[0] as unknown as string[]
    expect(evenement).toBe('chat-turn-done')
    expect(fil).toBe('conv-1065')
    // L'identifiant du tour distingue deux fins successives (sinon l'anti-rafale les fusionne).
    expect(contexte).toContain('tour-42')
    expect(contexte).toContain('conv-1065')
  })
  it('sans moteur de réveil ou s’il échoue, le tour se ferme quand même', async () => {
    expect(() => annoncerFinDeTour(undefined, 'conv-1065', 'tour-42')).not.toThrow()
    const echec = vi.fn(async () => {
      throw new Error('moteur indisponible')
    })
    expect(() => annoncerFinDeTour({ notifyAppEvent: echec }, 'conv-1065', 'tour-42')).not.toThrow()
    await Promise.resolve()
    expect(echec).toHaveBeenCalledTimes(1)
  })
})

/*
 * Le coordinateur des plans de lots apprend la fin de CHAQUE tour, avec son issue.
 * L'entrée qui ferait échouer ces tests : une issue sans l'échec, l'arrêt ou le texte du tour, ou
 * un tour qui échoue sans être annoncé. OÙ l'annonce est branchée (autour de `trackPreparation`
 * dans index.ts) est gardé par `plans-de-lots.fin-de-tour.test.ts`.
 */
describe('issueDeCloture — tour repris clos sans rejeu (reprendreAppelChat, index.ts)', () => {
  it('sans signe de vie : agent PERDU (pas un résultat) ; arrêt, échec et fin gardent leur sens', () => {
    expect(issueDeCloture({ kind: 'interrupted' })).toMatchObject({ ok: false, perdu: true })
    expect(issueDeCloture({ kind: 'cancelled' })).toEqual({ ok: false, annule: true })
    expect(issueDeCloture({ kind: 'failed', error: 'code 1' })).toEqual({
      ok: false,
      erreur: 'code 1'
    })
    expect(issueDeCloture({ kind: 'done' })).toEqual({ ok: true })
  })
})

describe('suivreLaFinDuTour — l’issue du tour remise au coordinateur des plans', () => {
  it('un tour qui lève est annoncé en échec, puis l’erreur remonte intacte', async () => {
    const surFin = vi.fn()
    const leve: RunPilotChat = async () => {
      throw new Error('app pas prête')
    }
    const tour = suivreLaFinDuTour(leve, surFin)
    await expect(tour(undefined, [], 'conv-7')).rejects.toThrow('app pas prête')
    expect(surFin).toHaveBeenCalledWith('conv-7', { ok: false, erreur: 'app pas prête' })
  })

  it('rend l’issue complète : succès avec texte, échec, arrêt', async () => {
    const surFin = vi.fn()
    const issues: Array<Awaited<ReturnType<RunPilotChat>>> = [
      { ok: true, cancelled: false, turnId: 't1', text: 'Lot fait, code 0.' },
      { ok: false, cancelled: false, turnId: 't2', error: 'session limit' },
      { ok: false, cancelled: true, turnId: 't3' }
    ]
    for (const issue of issues) {
      const tour = suivreLaFinDuTour(async () => issue, surFin)
      expect(await tour(undefined, [], 'conv-8')).toBe(issue)
    }
    expect(surFin.mock.calls).toEqual([
      ['conv-8', { ok: true, tour: 't1', texte: 'Lot fait, code 0.' }],
      ['conv-8', { ok: false, tour: 't2', erreur: 'session limit' }],
      ['conv-8', { ok: false, tour: 't3', annule: true }]
    ])
  })

  it('sans fil, ou si l’observateur échoue, le tour rend son résultat intact', async () => {
    const issue = { ok: true, cancelled: false, turnId: 't1' }
    const casse = vi.fn(() => {
      throw new Error('coordinateur en panne')
    })
    const tour = suivreLaFinDuTour(async () => issue, casse)
    expect(await tour(undefined, [], 'conv-9')).toBe(issue)
    expect(await tour(undefined, [])).toBe(issue)
    expect(casse).toHaveBeenCalledTimes(1)
  })
})

// Seuls le modèle et les sorties annexes sont simulés. Le fil, le journal, la
// reprise et la diffusion passent par le même appel que dans l'application.
const direct = vi.hoisted(() => vi.fn())
vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: direct }))
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: vi.fn()
}))
vi.mock('../store/journal-saisie', () => ({ rattacherSaisieAuTour: vi.fn() }))
vi.mock('../scout/scout-memoire', () => ({ noterChoixScout: vi.fn() }))
vi.mock('../conversations/orientations-en-cours-app', () => ({
  solderOrientationsDuFil: () => []
}))

const dossiers: string[] = []
afterEach(async () => {
  await journal.attendreEcrituresJournal()
  if (vi.isMockFunction(journal.appendTurnEvent)) {
    for (const [racine, fil, tour] of vi.mocked(journal.appendTurnEvent).mock.calls) {
      if (dossiers.includes(racine)) journal.flushTurnJournal(racine, fil, tour)
    }
  }
  vi.restoreAllMocks()
  direct.mockClear()
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true })
})

function bancDuPilote() {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-pilote-'))
  dossiers.push(racine)
  const conversations = new ConversationStore(() => 1234)
  const { id } = conversations.create({ title: 'Rejeu', provider: 'codex' })
  const actifs = new ActiveChatTurns()
  const incident = vi.fn()
  const currentSignal = vi.fn((): AbortSignal | undefined => undefined)
  const notifyAppEvent = vi.fn(async (..._annonce: unknown[]) => {})
  const chat = vi.fn()
  const appliquer = vi.spyOn(conversations, 'applyTurnEvent')
  const ecrire = vi.spyOn(journal, 'appendTurnEvent')
  const traces: TraceEventV1[] = []
  const deps = {
    os: {
      waitUntilReady: async () => {},
      roles: {
        getBinding: () => ({ provider: 'codex', model: 'test' })
      },
      conversations,
      executionSupervisor: { currentSignal, currentSnapshot: () => undefined },
      runChatTurn: (_texte: string, _signal: AbortSignal, faire: () => unknown) => faire()
    },
    pilot: { chat },
    bus: { catalog: () => [] },
    activeChatTurns: actifs,
    causalTrace: {
      preparerEcriture: vi.fn(),
      nextSequence: () => traces.length,
      readConversationBestEffort: () => traces,
      append: (event: TraceEventV1) => traces.push(event)
    },
    pendingDirectives: new Map(),
    turnJournalRoot: racine,
    isolatedTestInstance: false,
    broadcast: vi.fn(),
    drainPendingDirectives: () => [],
    notifyWatchdogWorkflowIncident: incident,
    watchdogEngine: () => ({ notifyAppEvent })
  } as unknown as RunPilotChatDeps
  const lancer = createRunPilotChat(deps)
  async function jouer(
    sequence: PilotEvent[],
    reprise?: DirectChatRecovery,
    erreur?: Error,
    motif?: string
  ) {
    chat.mockImplementationOnce(async (_historique, emettre) => {
      for (const evenement of sequence) {
        if (evenement.kind === 'cancellation' && motif) actifs.abort(id, motif)
        emettre(evenement)
      }
      if (erreur) throw erreur
    })
    const resultat = await lancer(
      undefined,
      [{ role: 'user', content: 'Relis le bilan' }],
      id,
      undefined,
      reprise
    )
    await journal.attendreEcrituresJournal()
    journal.flushTurnJournal(racine, id, resultat.turnId)
    const lignes = journal.readTurnJournal(racine, id, resultat.turnId)
    return { resultat, lignes, reponse: conversations.messagesOf(id).at(-1)! }
  }
  return {
    jouer,
    appliquer,
    ecrire,
    incident,
    currentSignal,
    notifyAppEvent,
    chat,
    actifs,
    conversations,
    id,
    lancer,
    racine,
    traces
  }
}

const sequence: PilotEvent[] = [
  { kind: 'reasoning', text: 'Analyse', iteration: 0 },
  {
    kind: 'provider-status',
    text: 'Lecture',
    detail: { envoye: 'détail privé', retour: 'non diffusé' }
  },
  { kind: 'command', actionId: 'a', name: 'lire', args: { fichier: 'a' }, at: 41 },
  {
    kind: 'result',
    actionId: 'a',
    name: 'lire',
    ok: true,
    data: 'résultat',
    attachments: [
      { name: 'preuve.txt', kind: 'text', mimeType: 'text/plain', content: 'privé', size: 6 }
    ]
  },
  { kind: 'delta', streamId: '0:0', text: 'Début.', at: 42, iteration: 0 },
  { kind: 'fichiers-ecrits', data: ['a.ts'] },
  { kind: 'tests-du-terminal', data: [{ commande: 'npm test', codeDeSortie: 0 }], at: 43 },
  { kind: 'done', text: 'Début. Conclusion.' }
]

describe('séquences du pilote sur le fil et son journal', () => {
  it('annonce la fin du tour APRÈS sa sortie des tours actifs, même en erreur', async () => {
    const { jouer, notifyAppEvent, actifs, id } = bancDuPilote()
    const encoreActif: boolean[] = []
    notifyAppEvent.mockImplementation(async () => void encoreActif.push(actifs.isInFlight(id)))
    const { resultat } = await jouer([{ kind: 'done', text: 'Fin' }])
    await jouer([], undefined, new Error('panne'))
    expect(encoreActif).toEqual([false, false])
    expect(notifyAppEvent.mock.calls[0]).toEqual([
      'chat-turn-done',
      expect.stringContaining(resultat.turnId),
      id
    ])
  })

  it('remet au pilote le signal du superviseur, sinon celui du tour, et aucun mode d’autorité', async () => {
    const { jouer, chat, currentSignal } = bancDuPilote()
    const signalRecu = (): unknown => chat.mock.calls.at(-1)!.find((a) => a instanceof AbortSignal)
    const superviseur = new AbortController().signal
    currentSignal.mockReturnValueOnce(superviseur)
    await jouer([{ kind: 'done', text: 'Fin' }])
    expect(signalRecu()).toBe(superviseur)
    await jouer([{ kind: 'done', text: 'Fin' }])
    expect(signalRecu()).toBeInstanceOf(AbortSignal)
    expect(signalRecu()).not.toBe(superviseur)
    for (const argument of chat.mock.calls.flat())
      expect(Object.keys(Object(argument))).not.toContain('authorityMode')
  })

  it.each([
    ['celui que le fournisseur dit avoir servi', 'servi', 'servi'],
    ['à défaut, celui demandé', undefined, 'demandé']
  ])('journalise le modèle, %s, et son niveau de réflexion', async (_cas, resolvedModel, model) => {
    const { jouer, id } = bancDuPilote()
    vi.mocked(appendConvActivity).mockClear()
    vi.spyOn(brain, 'latestBrainTraceId').mockReturnValue(undefined)
    const enregistrer = vi
      .spyOn(observabilite, 'appendPromptCall')
      .mockImplementation((call) => ({ ...call, id: 'appel', ts: new Date().toISOString() }))
    const prompt = {
      provider: 'codex',
      model: 'demandé',
      transport: 'test',
      limitation: 'simulation',
      messages: [{ role: 'user' as const, content: 'Relis le bilan' }],
      options: { reasoningEffort: 'low' }
    }
    const { resultat } = await jouer([
      {
        kind: 'prompt-call',
        iteration: 0,
        status: 'completed',
        resolvedModel,
        prompt
      } as PilotEvent,
      { kind: 'done', text: 'Fin' }
    ])
    expect(resultat).toMatchObject({ ok: true })
    expect(enregistrer.mock.calls[0]![0]).toMatchObject({ resolvedModel })
    expect(vi.mocked(appendConvActivity).mock.calls).toContainEqual([
      id,
      expect.objectContaining({ kind: 'chat', provider: 'codex', model, reasoningEffort: 'low' })
    ])
  })

  it('rattache au tour la saisie qui l’a lancé', async () => {
    const { jouer, id } = bancDuPilote()
    vi.mocked(rattacherSaisieAuTour).mockClear()
    const { resultat } = await jouer([{ kind: 'done', text: 'Fin' }])
    expect(vi.mocked(rattacherSaisieAuTour).mock.calls).toEqual([
      [id, resultat.turnId, 'Relis le bilan']
    ])
  })

  it('le modèle du chat ne force pas les commandes, un choix externe les force', async () => {
    const { lancer, id, chat } = bancDuPilote()
    const gemini = { provider: 'agy', model: 'gemini' }
    const message = [{ role: 'user' as const, content: 'Corrige la faute' }]
    for (const choix of [{ modeleDuFil: gemini }, gemini]) {
      chat.mockImplementationOnce(async (_historique, emettre) => {
        emettre({ kind: 'done', text: 'Fin' })
      })
      const resultat = await lancer(undefined, message, id, choix)
      expect(resultat.ok).toBe(true)
      const appel = chat.mock.calls.at(-1)!
      expect(appel[9]).toMatchObject(gemini)
      expect(appel[7]).toEqual(choix === gemini ? gemini : undefined)
    }
  })

  it.each([false, true])(
    'une écriture par événement et une seule fin (reprise %s)',
    async (reprendre) => {
      const { jouer, ecrire, chat, actifs, id } = bancDuPilote()
      let reprise: DirectChatRecovery | undefined
      if (reprendre) {
        const coupe = await jouer(sequence.slice(0, 5))
        expect(coupe.reponse.status).toBe('streaming')
        expect(journal.isTurnFinished(coupe.lignes)).toBe(false)
        reprise = {
          turnId: coupe.resultat.turnId,
          call: { provider: 'codex', token: 'appel' },
          providerCall: {
            iteration: 0,
            attempt: 1,
            streamId: '0:0',
            streamedPrefix: 'Début.',
            result: { text: '' }
          }
        } as DirectChatRecovery
      }
      const { resultat, reponse, lignes } = await jouer(
        reprendre ? sequence.slice(5) : sequence,
        reprise
      )
      expect(resultat).toMatchObject({ ok: true, text: 'Début. Conclusion.' })
      expect(actifs.isInFlight(id)).toBe(false)
      expect(reponse).toMatchObject({
        status: 'completed',
        reasoning: 'Analyse',
        actionsLog: ['Lecture'],
        fichiersEcrits: ['a.ts'],
        testsDuTerminal: [{ commande: 'npm test', codeDeSortie: 0 }]
      })
      expect(reponse.parts?.map((p) => (p.kind === 'text' ? p.text : p.kind))).toEqual([
        'action',
        'Début.',
        'Conclusion.'
      ])
      const attendus = [
        'reasoning-step',
        'provider-status',
        'command',
        'result',
        'delta',
        ...(reprendre ? ['resumed'] : []),
        'fichiers-ecrits',
        'tests-du-terminal',
        'delta',
        'reasoning',
        'done'
      ]
      expect(lignes.map((e) => e.kind)).toEqual(attendus)
      expect(ecrire.mock.calls.map((c) => c[3].kind)).toEqual(attendus)
      expect(lignes.find((e) => e.kind === 'reasoning')?.text).toBe('Analyse')
      expect(lignes.find((e) => e.kind === 'result')?.attachments).toEqual(sequence[3].attachments)
      expect(JSON.stringify(lignes)).not.toContain('détail privé')
      expect(JSON.stringify(reponse)).not.toContain('privé')
      const recus = direct.mock.calls.map((c) => c[2])
      expect(recus.map((e) => e.kind)).toEqual([
        ...sequence.slice(0, -1).map((e) => e.kind),
        'delta',
        'done'
      ])
      expect(recus.every((e) => e.turnId === resultat.turnId && !e.detail && !e.attachments)).toBe(
        true
      )
      const emettre = chat.mock.calls.at(-1)![1]
      emettre({ kind: 'action-progress', text: 'tardif' })
      expect(direct).toHaveBeenCalledTimes(recus.length)
    }
  )

  it.each([
    ['user', 'cancelled'],
    [motifInactivite(1200000), 'failed']
  ])('une seule décision terminale pour %s', async (motif, fin) => {
    const { jouer, appliquer, ecrire, incident } = bancDuPilote()
    const { resultat, reponse, lignes } = await jouer(
      [
        { kind: 'reasoning', text: 'en cours' },
        { kind: 'cancellation', text: 'arrêt' }
      ],
      undefined,
      new Error('appel coupé'),
      motif
    )
    expect(resultat.cancelled).toBe(fin === 'cancelled')
    if (fin === 'failed') expect(resultat.error).toBe(motif)
    expect(incident).not.toHaveBeenCalled()
    expect(reponse.status).toBe(fin)
    expect(appliquer.mock.calls.map((c) => c[2].kind)).toEqual(['reasoning', fin])
    expect(ecrire.mock.calls.map((c) => c[3].kind)).toEqual(['reasoning-step', fin])
    expect(lignes.map((e) => e.kind)).toEqual(['reasoning-step', fin])
  })

  it('un arrêt du superviseur avant une erreur ne se fait pas passer pour le bouton Stop', async () => {
    const { jouer, ecrire } = bancDuPilote()
    const { resultat, reponse, lignes } = await jouer(
      [{ kind: 'cancellation', data: { reason: 'limite atteinte' } }],
      undefined,
      new Error('limite atteinte')
    )
    expect(resultat).toMatchObject({
      ok: false,
      cancelled: false,
      error: expect.stringContaining('limite atteinte')
    })
    expect(reponse).toMatchObject({ status: 'failed', error: 'limite atteinte' })
    expect(lignes.map((e) => e.kind)).toEqual(['failed'])
    expect(ecrire).toHaveBeenCalledTimes(1)
    expect(direct.mock.calls.map((c) => c[2].kind)).toEqual(['error'])
  })

  it('une panne avant la création du message garde sa cause et libère le fil', async () => {
    const { lancer, conversations, id, actifs, chat } = bancDuPilote()
    vi.spyOn(conversations, 'beginTurn').mockImplementationOnce(() => {
      throw new Error('création refusée')
    })
    const resultat = await lancer(undefined, [{ role: 'user', content: 'Relis le bilan' }], id)
    expect(resultat).toMatchObject({
      ok: false,
      error: expect.stringContaining('création refusée')
    })
    expect(chat).not.toHaveBeenCalled()
    expect(actifs.isInFlight(id)).toBe(false)
  })

  it('une répétition de la fin ne répète ni le texte ni la diffusion', async () => {
    const { jouer, ecrire } = bancDuPilote()
    const fin: PilotEvent = { kind: 'done', text: 'Fin unique.' }
    const { reponse, lignes } = await jouer([fin, fin])
    expect(reponse.content).toBe('Fin unique.')
    expect(lignes.map((e) => e.kind)).toEqual(['delta', 'done'])
    expect(ecrire).toHaveBeenCalledTimes(2)
    expect(direct.mock.calls.map((c) => c[2].kind)).toEqual(['delta', 'done'])
  })

  it.each([false, true])(
    '« go » ne reprend que le texte achevé, jamais le retour d’outil (arrêt %s)',
    async (arret) => {
      const { jouer, lancer, chat, conversations, id } = bancDuPilote()
      const reponseTexte = 'Résumé du contrôle.'
      const sortie = '👉 Recommandé Relance les outils.'
      const { reponse } = await jouer(
        [
          { kind: 'command', name: 'lecture', actionId: 'lire' },
          { kind: 'result', name: 'lecture', actionId: 'lire', ok: true, data: sortie },
          { kind: 'delta', streamId: '0:0', text: reponseTexte },
          arret ? { kind: 'cancellation' } : { kind: 'done', text: reponseTexte }
        ],
        undefined,
        arret ? new Error('stop') : undefined,
        arret ? 'user' : undefined
      )
      const source = conversations.messagesOf(id)[0]
      expect(reponse.parentMessageId).toBe(source.messageId)
      const historiqueDuFil = [source, reponse].map(({ role, content }) => ({ role, content }))
      await lancer(undefined, [...historiqueDuFil, { role: 'user', content: 'go' }], id)
      const [historique] = chat.mock.calls[1]
      const precedent = historique.at(-2)
      expect(precedent.content).toContain(sortie)
      expect(precedent.textePourRelance).toBe(arret ? '' : reponseTexte)
      expect(Boolean(precedent.arrete)).toBe(arret)
      expect(chat.mock.calls[1][15]).toBe(true)
    }
  )

  it('rattache le résultat à la commande interrompue sans redoubler l’appel rejoué', async () => {
    const { chat, racine, lancer, jouer, id, traces, ecrire } = bancDuPilote()
    vi.spyOn(brain, 'latestBrainTraceId').mockReturnValue(undefined)
    const enregistrer = vi.spyOn(observabilite, 'appendPromptCall').mockImplementation((call) => ({
      ...call,
      id: 'appel-' + traces.length,
      ts: new Date().toISOString()
    }))
    const messages = [{ role: 'user' as const, content: 'Relis le bilan' }]
    const appel: PilotEvent = {
      kind: 'prompt-call',
      iteration: 0,
      status: 'completed',
      sessionId: 'session-test',
      prompt: {
        provider: 'codex',
        transport: 'test',
        limitation: 'simulation',
        messages,
        options: {},
        system: 'Test'
      }
    }
    const commande: PilotEvent = { kind: 'command', actionId: '0:0', name: 'lecture' }
    chat.mockImplementationOnce(async (...args) => {
      args[11]({
        provider: 'codex',
        token: 'appel',
        journalPath: join(racine, 'appel.jsonl'),
        iteration: 0,
        attempt: 1,
        streamId: '0:0',
        requestId: 'requete'
      })
      args[1](appel)
      args[1](commande)
    })
    const ouverture = await lancer(undefined, messages, id)
    expect(ouverture).toMatchObject({ ok: true })
    const { turnId } = ouverture
    await journal.attendreEcrituresJournal()
    journal.flushTurnJournal(racine, id, turnId)
    const call = recoverableChatProviderCallForTurn(racine, id, turnId)
    if (!call) throw new Error('appel coupé introuvable')
    expect(call.settledActions).toBeUndefined()
    // Le pilote réémet le compte rendu du même appel et la commande encore
    // sans résultat. La seconde commande, de même nom, est réellement nouvelle.
    const { lignes, reponse } = await jouer(
      [
        appel,
        commande,
        { kind: 'result', actionId: '0:0', name: 'lecture', ok: true },
        { ...commande, actionId: '0:1' },
        { kind: 'result', actionId: '0:1', name: 'lecture', ok: true },
        { kind: 'done', text: 'Fini' }
      ],
      {
        turnId,
        call,
        providerCall: {
          iteration: 0,
          attempt: 1,
          streamId: '0:0',
          streamedPrefix: '',
          result: { text: '', provider: 'codex', systemInjected: true }
        }
      }
    )
    const genres = [
      'provider-journal',
      'user',
      'prompt-system',
      'prompt-call',
      'command',
      'resumed',
      'result',
      'command',
      'result',
      'delta',
      'done'
    ]
    expect(lignes.map((e) => e.kind)).toEqual(genres)
    expect(ecrire.mock.calls.map((c) => c[3].kind)).toEqual(genres)
    expect(enregistrer).toHaveBeenCalledTimes(1)
    expect(direct.mock.calls.map((c) => c[2].kind)).toEqual([
      'prompt-call',
      'command',
      'result',
      'command',
      'result',
      'delta',
      'done'
    ])
    expect(new Set(traces.map((e) => e.id)).size).toBe(traces.length)
    expect(traces.filter((e) => e.type === 'tool-call')).toHaveLength(2)
    expect(traces.filter((e) => e.type === 'tool-result')).toHaveLength(2)
    expect(traces.map((e) => e.sequence)).toEqual(traces.map((_, rang) => rang))
    expect(traces.find((e) => e.type === 'tool-result')?.parentId).toBe(
      traces.find((e) => e.type === 'tool-call')?.id
    )
    expect(reponse.parts?.filter((p) => p.kind === 'action').map((p) => p.ok)).toEqual([true, true])
  })

  it('conserve la cause, la pensée en attente et l’ordre en cas d’erreur', async () => {
    const { jouer, incident } = bancDuPilote()
    const { resultat, lignes, reponse } = await jouer(
      [
        { kind: 'error', text: 'incident de test' },
        { kind: 'reasoning', text: 'avant la panne' }
      ],
      undefined,
      new Error('incident de test')
    )
    expect(resultat).toMatchObject({
      ok: false,
      cancelled: false,
      error: expect.stringContaining('incident de test')
    })
    expect(lignes.map((e) => e.kind)).toEqual(['error', 'reasoning-step', 'failed'])
    expect(incident).toHaveBeenCalledTimes(1)
    expect(reponse).toMatchObject({
      reasoning: 'avant la panne',
      status: 'failed',
      error: 'incident de test'
    })
  })
})

describe('verdictVeilleurInactivite', () => {
  it('patiente tant que le plafond n est pas atteint', () => {
    expect(
      verdictVeilleurInactivite({ inactifDepuisMs: 999, commandesEnVol: 0, plafondMs: 1000 })
    ).toBe('patienter')
  })
  it('coupe quand le plafond est atteint sans commande en vol', () => {
    expect(
      verdictVeilleurInactivite({ inactifDepuisMs: 1000, commandesEnVol: 0, plafondMs: 1000 })
    ).toBe('couper')
    expect(
      verdictVeilleurInactivite({ inactifDepuisMs: 5000, commandesEnVol: 0, plafondMs: 1000 })
    ).toBe('couper')
  })
  it('signale une commande en vol meme au-dela du plafond', () => {
    expect(
      verdictVeilleurInactivite({ inactifDepuisMs: 5000, commandesEnVol: 1, plafondMs: 1000 })
    ).toBe('commande-en-vol')
  })
  it('signale une commande en vol meme sous le plafond', () => {
    expect(
      verdictVeilleurInactivite({ inactifDepuisMs: 0, commandesEnVol: 2, plafondMs: 1000 })
    ).toBe('commande-en-vol')
  })
})

/*
 * UN TOUR QUI NE FINIT JAMAIS NE RESTE PAS SILENCIEUX : deux fils sont restés figés, sans réponse ni erreur. Les
 * contrôles de forme s'arment à la FIN d'un tour ; ici on surveille l'absence de signe de vie. L'horloge est
 * simulée : le vrai tour est joué, sans attendre vingt minutes.
 */
describe('veilleur d’inactivité du tour de chat', () => {
  const MINUTE = 60_000
  afterEach(() => vi.useRealTimers())

  /** Un tour ouvert, sans fin : `emettre` lui envoie un évènement, `finir` le clôt. */
  async function tourOuvert() {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const banc = bancDuPilote()
    let emettre!: (evenement: PilotEvent) => void
    let finir!: () => void
    const motifs: unknown[] = []
    const parti = new Promise<void>((pret) => {
      banc.chat.mockImplementationOnce((...args: unknown[]) => {
        emettre = args[1] as typeof emettre
        const signal = args.find((a): a is AbortSignal => a instanceof AbortSignal)!
        return new Promise<void>((resolve, reject) => {
          finir = resolve
          signal.addEventListener('abort', () => {
            motifs.push(signal.reason)
            reject(new Error('coupé'))
          })
          pret()
        })
      })
    })
    const tour = banc.lancer(undefined, [{ role: 'user', content: 'Relis' }], banc.id)
    await parti
    return { tour, motifs, emettre, finir }
  }

  it('coupe un tour muet, avec un motif NOMMÉ qui le range en échec', async () => {
    const { tour, motifs } = await tourOuvert()
    expect(REGLAGES_ATTENTES.filetDuTourMs).toBe(20 * MINUTE)
    vi.advanceTimersByTime(19 * MINUTE)
    expect(motifs).toEqual([])
    vi.advanceTimersByTime(2 * MINUTE)
    expect(motifs).toEqual([motifInactivite(REGLAGES_ATTENTES.filetDuTourMs)])
    expect(await tour).toMatchObject({
      ok: false,
      cancelled: false,
      error: expect.stringContaining('aucun signe de vie depuis 20 minutes')
    })
  })

  it('tout évènement du pilote compte comme un signe de vie', async () => {
    const { tour, motifs, emettre, finir } = await tourOuvert()
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(15 * MINUTE)
      emettre({ kind: 'reasoning', text: 'Je lis', iteration: 0 })
    }
    expect(motifs).toEqual([])
    emettre({ kind: 'done', text: 'Fin' })
    finir()
    expect(await tour).toMatchObject({ ok: true })
  })

  it('une attente où l’app n’a vu avancer personne ne compte pas', async () => {
    const { tour, motifs, emettre } = await tourOuvert()
    vi.advanceTimersByTime(15 * MINUTE)
    emettre({ kind: 'provider-status', text: 'Attente inconnu · Attend une commande' })
    vi.advanceTimersByTime(6 * MINUTE)
    expect(motifs).toHaveLength(1)
    await tour
  })

  it('le signe de vie est noté dès la réception, avant tout tri', () => {
    // Un évènement écarté ensuite (déjà connu, reçu après la fin) prouve quand même que le tour vit.
    const code = lireLeCode('src/main/chat/pilot-evenements.ts')
    const recevoir = chercher(code, ts.isPropertyDeclaration).find(
      (p) => appels(p, 'signeDeVie').length > 0
    )
    const [sortie] = chercher(recevoir!, ts.isReturnStatement)
    expect(appelUnique(recevoir!, 'signeDeVie').pos).toBeLessThan(sortie!.pos)
  })

  it('ne survit jamais à son tour', async () => {
    const { tour, emettre, finir } = await tourOuvert()
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    emettre({ kind: 'done', text: 'Fin' })
    finir()
    await tour
    expect(vi.getTimerCount()).toBe(0)
  })
})
