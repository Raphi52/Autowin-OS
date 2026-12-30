import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { evidenceDeLErreur } from '../providers/evidence-portee-par-erreur'
import { estMurDeQuota } from '../../shared/reprise-quota'
import { appendTurnEvent, readTurnJournal, type TurnJournalEvent } from './turn-journal'
import { writeSurvivableExit } from './stdout-journal'
import {
  listRecoverableChatProviderCallsAsync,
  recoverCompletedChatProviderCall,
  streamedPrefixForProviderCall,
  tourCoupeParLeQuota,
  waitForRecoverableChatProviderExit,
  type RecoverableChatProviderCall
} from './chat-provider-recovery'

let root = ''

afterEach(() => {
  if (root) rmSync(root, { recursive: true, force: true })
  root = ''
})

function claudeSuccess(path: string, text: string): void {
  writeFileSync(
    path,
    `${JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: text,
      session_id: 'session-recovered',
      total_cost_usd: 0.42,
      usage: {
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 40
      }
    })}\n`,
    'utf8'
  )
  writeSurvivableExit(path, 0)
}

describe('reprise des appels provider du chat direct', () => {
  it('retrouve le dernier journal lie a un tour non terminal et son prefixe visible', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-recovery-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'provider-1',
      journalPath,
      iteration: 2,
      attempt: 1,
      streamId: '2:1',
      requestId: 'request-1',
      policy: { readOnly: true, maxIterations: 1 }
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'delta',
      streamId: '2:1',
      text: 'Debut '
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'delta',
      streamId: '2:1',
      text: 'visible'
    })

    const calls = await listRecoverableChatProviderCallsAsync(root)
    expect(calls).toEqual([
      expect.objectContaining({
        conversationId: 'conv-1',
        turnId: 'turn-1',
        provider: 'claude',
        token: 'provider-1',
        journalPath,
        iteration: 2,
        attempt: 1,
        streamId: '2:1',
        requestId: 'request-1',
        policy: { readOnly: true, maxIterations: 1 }
      })
    ])
    expect(streamedPrefixForProviderCall(readTurnJournal(root, 'conv-1', 'turn-1'), '2:1')).toBe(
      'Debut visible'
    )
  })

  it('rend l’heure du premier événement du tour, pas celle du dernier essai', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-debut-'))
    const essai = (attempt: number, at: number): TurnJournalEvent => ({
      kind: 'provider-journal',
      provider: 'claude',
      token: `provider-${attempt}`,
      journalPath: join(root, 'provider.stdout.jsonl'),
      iteration: 0,
      attempt,
      streamId: `0:${attempt}`,
      requestId: 'request-1',
      at
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', essai(0, 1_000))
    appendTurnEvent(root, 'conv-1', 'turn-1', essai(1, 9_000))

    const [call] = await listRecoverableChatProviderCallsAsync(root)
    expect(call).toMatchObject({ token: 'provider-1', debutDuTour: 1_000 })
  })

  it('refuse une reprise dont la politique persistée est invalide (fail-closed)', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-policy-'))
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'provider-1',
      journalPath: join(root, 'provider.stdout.jsonl'),
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'request-1',
      policy: { readOnly: true, maxIterations: 0 }
    })

    expect(await listRecoverableChatProviderCallsAsync(root)).toEqual([])
  })

  it('ne retombe jamais sur un ancien essai quand le journal provider le plus récent est invalide', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-chain-policy-'))
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'older-normal',
      journalPath: join(root, 'older.stdout.jsonl'),
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'request-old'
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'newer-invalid',
      journalPath: join(root, 'newer.stdout.jsonl'),
      iteration: 0,
      attempt: 1,
      streamId: '0:1',
      requestId: 'request-new',
      policy: { readOnly: true, maxIterations: 0 }
    })

    expect(await listRecoverableChatProviderCallsAsync(root)).toEqual([])
  })

  it('ne declare pas reprenable un provider ancien sans recu terminal', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-orphan-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    writeFileSync(journalPath, '{"type":"assistant"}\n', 'utf8')
    appendTurnEvent(root, 'conv-ghost', 'turn-ghost', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'provider-mort',
      journalPath,
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'request-ghost'
    })

    expect(
      await listRecoverableChatProviderCallsAsync(root, {
        now: Date.now() + 2 * 60 * 60_000,
        maxUncertifiedAgeMs: 60 * 60_000
      })
    ).toEqual([])

    // Contre-exemple : le mÃªme tour ancien reste reprenable si son producteur Ã©crit encore.
    const recentActivity = new Date(Date.now() + 90 * 60_000)
    utimesSync(journalPath, recentActivity, recentActivity)
    expect(
      await listRecoverableChatProviderCallsAsync(root, {
        now: Date.now() + 2 * 60 * 60_000,
        maxUncertifiedAgeMs: 60 * 60_000
      })
    ).toHaveLength(1)
  })

  it('borne aussi un rattachement initialement recent qui cesse ensuite toute activite', async () => {
    let now = 1_000
    const result = await waitForRecoverableChatProviderExit('provider.stdout.jsonl', {
      signal: new AbortController().signal,
      maxInactivityMs: 500,
      now: () => now,
      activityAt: () => 1_000,
      readExitCode: () => undefined,
      wait: async () => {
        now += 250
      }
    })

    expect(result).toEqual({ kind: 'stale' })
  })

  it('ignore un tour deja terminal pour ne jamais rejouer un resultat', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-terminal-'))
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'provider-1',
      journalPath: join(root, 'provider.stdout.jsonl'),
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'request-1'
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', { kind: 'done' })

    expect(await listRecoverableChatProviderCallsAsync(root)).toEqual([])
  })

  it('rattache au provider les actions deja resolues avant un second crash', async () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-settled-action-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'paid-call',
      journalPath,
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'request-1'
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', { kind: 'resumed' })
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'command',
      actionId: '0:0',
      name: 'ticket_create',
      args: { title: 'Ne jamais dupliquer' }
    })
    appendTurnEvent(root, 'conv-1', 'turn-1', {
      kind: 'result',
      actionId: '0:0',
      name: 'ticket_create',
      ok: true,
      data: { id: 42 },
      attachments: [
        {
          name: 'desktop.jpg',
          mimeType: 'image/jpeg',
          size: 3,
          kind: 'image',
          content: 'YWJj'
        }
      ]
    })

    expect(await listRecoverableChatProviderCallsAsync(root)).toEqual([
      expect.objectContaining({
        token: 'paid-call',
        settledActions: [
          {
            actionId: '0:0',
            name: 'ticket_create',
            ok: true,
            data: { id: 42 },
            attachments: [
              {
                name: 'desktop.jpg',
                mimeType: 'image/jpeg',
                size: 3,
                kind: 'image',
                content: 'YWJj'
              }
            ]
          }
        ]
      })
    ])
  })

  it('reconstruit seulement un resultat Claude certifie, usage et session compris', () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-result-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    claudeSuccess(journalPath, 'reponse deja payee')

    expect(recoverCompletedChatProviderCall('claude', journalPath)).toEqual(
      expect.objectContaining({
        text: 'reponse deja payee',
        provider: 'claude',
        sessionId: 'session-recovered',
        usage: {
          inputTokens: 80,
          outputTokens: 20,
          cacheReadTokens: 30,
          costUsd: 0.42
        }
      })
    )

    writeSurvivableExit(journalPath, 1)
    expect(recoverCompletedChatProviderCall('claude', journalPath)).toBeUndefined()
  })

  it('conserve les commandes assistant emises avant le resultat terminal Claude', () => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-command-recovery-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    const command = '<cmd>{"name":"edit_file","args":{"path":"src/x.ts"}}</cmd>'
    writeFileSync(
      journalPath,
      [
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: command }] }
        }),
        JSON.stringify({
          type: 'assistant',
          message: { content: [{ type: 'text', text: 'Conclusion apres commande.' }] }
        }),
        JSON.stringify({
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: 'Conclusion apres commande.',
          session_id: 'session-recovered',
          total_cost_usd: 0.12,
          usage: {
            input_tokens: 10,
            output_tokens: 20,
            cache_read_input_tokens: 5,
            cache_creation_input_tokens: 0
          }
        })
      ].join('\n') + '\n',
      'utf8'
    )
    writeSurvivableExit(journalPath, 0)

    expect(recoverCompletedChatProviderCall('claude', journalPath)?.text).toBe(
      `${command}Conclusion apres commande.`
    )
  })
})

describe('le compte appelé dans le lien durable', () => {
  const lien = (plus: Record<string, unknown>): TurnJournalEvent => ({
    kind: 'provider-journal',
    provider: 'claude',
    token: 'provider-1',
    journalPath: join(root, 'provider.stdout.jsonl'),
    iteration: 0,
    attempt: 0,
    streamId: '0:0',
    requestId: 'request-1',
    ...plus
  })

  it.each([
    ['compte et modèle enregistrés', { compte: 'pro', modele: 'claude-opus-5-5' }, 'pro'],
    ['ancien enregistrement', {}, undefined],
    ['champ illisible : la reprise reste possible', { compte: 42 }, undefined]
  ])('%s', async (_cas, plus, attendu) => {
    root = mkdtempSync(join(tmpdir(), 'autowin-chat-provider-compte-'))
    appendTurnEvent(root, 'conv-1', 'turn-1', lien(plus))
    const [appel] = await listRecoverableChatProviderCallsAsync(root)
    expect(appel?.token).toBe('provider-1')
    expect(appel?.compte).toBe(attendu)
  })
})

describe('tourCoupeParLeQuota — le refus relu dans la sortie du CLI', () => {
  const REFUS_CLAUDE = readFileSync(
    join(__dirname, '../providers/fixtures/claude-refus-quota.jsonl'),
    'utf8'
  )
  const LIMITE_CODEX = "You've hit your usage limit. Try again at Dec 28th, 2026 7:20 AM."
  const codex = (...lignes: object[]): string => lignes.map((l) => JSON.stringify(l)).join('\n')

  function appel(sortie: string, code: number, plus: object = {}): RecoverableChatProviderCall {
    root = mkdtempSync(join(tmpdir(), 'autowin-refus-relu-'))
    const journalPath = join(root, 'provider.stdout.jsonl')
    writeFileSync(journalPath, sortie, 'utf8')
    writeSurvivableExit(journalPath, code)
    return {
      conversationId: 'conv-1',
      turnId: 'turn-1',
      provider: 'claude',
      token: 'provider-1',
      journalPath,
      iteration: 1,
      attempt: 0,
      streamId: '1:0',
      requestId: 'request-1',
      updatedAt: 0,
      ...plus
    }
  }

  it.each([0, 1])(
    'Claude, code %i : refus, coût, gestes et texte sans la phrase du refus',
    (code) => {
      const coupe = tourCoupeParLeQuota(appel(REFUS_CLAUDE, code, { compte: 'pro' }), [])
      expect(coupe).toMatchObject({ fournisseur: 'claude', compte: 'pro' })
      expect(coupe!.erreur).toMatchObject({
        message:
          "Claude a interrompu l'appel : You've hit your 5-hour limit · resets 2:50pm (Europe/Paris)",
        retryable: false,
        resolvedModel: 'claude-opus-5-5',
        usage: { inputTokens: 15_358, outputTokens: 513, costUsd: 0.42 }
      })
      expect(evidenceDeLErreur(coupe!.erreur)).toMatchObject([{ type: 'Edit', kind: 'mutation' }])
      expect(coupe!.texte).toBe('Je commence le travail, je lis les fichiers…')
    }
  )

  it.each([
    ['turn.failed', { type: 'turn.failed', error: { message: LIMITE_CODEX } }],
    ['error', { type: 'error', message: LIMITE_CODEX }]
  ])('Codex, événement `%s` : même erreur qu’en direct', (_cas, fin) => {
    const coupe = tourCoupeParLeQuota(appel(codex(fin), 1, { provider: 'codex' }), [])
    expect(coupe!.erreur).toMatchObject({ signature: 'usage-limit-reached' })
    expect(estMurDeQuota(coupe!.erreur.message)).toBe(true)
  })

  it.each([
    [
      'Codex : une erreur suivie d’un tour fini',
      codex(
        { type: 'error', message: LIMITE_CODEX },
        { type: 'item.completed', item: { type: 'agent_message', text: 'Fini.' } },
        { type: 'turn.completed' }
      ),
      0,
      'codex'
    ],
    [
      'Codex : une réponse qui cite le refus',
      codex(
        { type: 'item.completed', item: { type: 'agent_message', text: LIMITE_CODEX } },
        { type: 'turn.completed' }
      ),
      0,
      'codex'
    ],
    ['Claude : un arrêt du processus', REFUS_CLAUDE, 143, 'claude'],
    ['un fournisseur dont la fin n’est pas lue', REFUS_CLAUDE, 1, 'kimi']
  ])('%s n’est pas un refus', (_cas, sortie, code, provider) => {
    expect(tourCoupeParLeQuota(appel(sortie, code, { provider }), [])).toBeUndefined()
  })

  it('rassemble ce que le tour avait dit et fait, toutes réponses confondues', () => {
    const coupe = tourCoupeParLeQuota(
      appel(REFUS_CLAUDE, 1),
      [
        { kind: 'delta', streamId: '0:0', text: 'Effacé.' },
        { kind: 'stream-reset', streamId: '0:0' },
        { kind: 'delta', streamId: '0:1', text: 'Premier constat.' },
        { kind: 'command', actionId: '0:0', name: 'remember', args: { texte: 'a' } },
        { kind: 'result', actionId: '0:0', name: 'remember', ok: true, data: 'rangé' },
        { kind: 'delta', streamId: '1:0', text: 'Réponse coupée.' },
        { kind: 'command', actionId: 'natif:1:0', name: 'remember', args: { texte: 'b' } }
      ],
      ['Plus court.']
    )
    expect(coupe).toMatchObject({
      dejaDit: 'Premier constat.',
      commandes: [
        { name: 'remember', args: { texte: 'a' }, issue: { ok: true, data: 'rangé' } },
        { actionId: 'natif:1:0', args: { texte: 'b' } }
      ],
      consignes: ['Plus court.']
    })
    expect(coupe!.commandes[1]).not.toHaveProperty('issue')
  })

  it('rend les captures du tour, une ligne illisible écartée sans perdre les autres', () => {
    const capture = (name: string): object => ({
      name,
      mimeType: 'image/png',
      kind: 'image',
      size: 3,
      content: 'YWJj'
    })
    const rendue = { kind: 'result', name: 'desktop_observe', ok: true }
    const coupe = tourCoupeParLeQuota(appel(REFUS_CLAUDE, 1), [
      { ...rendue, actionId: '0:0', attachments: [capture('avant.png')] },
      { ...rendue, actionId: '0:1', attachments: [{ name: 'sans-nature.png' }] },
      { ...rendue, actionId: '0:2', attachments: [capture('apres.png')] }
    ])
    expect(coupe!.pieces).toEqual([capture('avant.png'), capture('apres.png')])
  })
})
