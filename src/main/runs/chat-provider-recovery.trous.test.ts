import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  listRecoverableChatProviderCallsAsync,
  recoverableChatProviderCallForTurn,
  recoverableChatProviderCallForTurnAsync,
  waitForRecoverableChatProviderExit,
  type RecoverableChatProviderCall
} from './chat-provider-recovery'
import { writeSurvivableExit } from './stdout-journal'
import { appendTurnEvent, flushTurnJournal, turnJournalPath } from './turn-journal'

describe('attendre la fin d’un appel repris', () => {
  const attendre = async (
    silenceMs: number,
    codes: Array<number | undefined>
  ): Promise<{ fin: unknown; pauses: number[] }> => {
    const pauses: number[] = []
    const fin = await waitForRecoverableChatProviderExit('journal', {
      signal: new AbortController().signal,
      maxInactivityMs: 1_000,
      now: () => 5_000,
      activityAt: () => 5_000 - silenceMs,
      readExitCode: () => codes.shift(),
      wait: async (ms) => void pauses.push(ms)
    })
    return { fin, pauses }
  }

  it('un silence égal à la limite attend encore, un de plus abandonne', async () => {
    expect(await attendre(1_000, [undefined, 0])).toEqual({
      fin: { kind: 'exit', exitCode: 0 },
      pauses: [250]
    })
    expect(await attendre(1_001, [undefined, 0])).toEqual({ fin: { kind: 'stale' }, pauses: [] })
    // Le reçu passe avant le silence : un appel fini n'est jamais « muet ».
    expect((await attendre(9_999, [3])).fin).toEqual({ kind: 'exit', exitCode: 3 })
  })
})

describe('l’appel qu’un tour laisse à reprendre', () => {
  let root = ''
  let journalPath = ''
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'chat-recovery-trous-'))
    journalPath = join(root, 'appel.stdout.jsonl')
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const tour = (...evenements: Array<{ kind: string } & Record<string, unknown>>): void => {
    appendTurnEvent(root, 'conv-1', 'tour-1', {
      kind: 'provider-journal',
      provider: 'claude',
      token: 'p1',
      journalPath,
      iteration: 0,
      attempt: 0,
      streamId: '0:0',
      requestId: 'r1'
    })
    for (const e of evenements) appendTurnEvent(root, 'conv-1', 'tour-1', e)
    flushTurnJournal(root, 'conv-1', 'tour-1')
  }
  /** Les trois lectures (chargement, tour seul, inventaire) doivent rendre le même verdict. */
  const lire = async (
    options: { now?: number; maxUncertifiedAgeMs?: number } = {}
  ): Promise<Array<RecoverableChatProviderCall | undefined>> => [
    recoverableChatProviderCallForTurn(root, 'conv-1', 'tour-1', options),
    await recoverableChatProviderCallForTurnAsync(root, 'conv-1', 'tour-1', options),
    (await listRecoverableChatProviderCallsAsync(root, options))[0]
  ]

  it('muet depuis la limite pile : repris ; au-delà : abandonné, sauf si sa fin est certifiée', async () => {
    tour()
    writeFileSync(journalPath, '')
    for (const chemin of [journalPath, turnJournalPath(root, 'conv-1', 'tour-1')])
      utimesSync(chemin, 1_000, 1_000)
    const limite = { maxUncertifiedAgeMs: 500, now: 1_000_500 }
    for (const appel of await lire(limite)) expect(appel?.token).toBe('p1')
    const trop = { ...limite, now: 1_000_501 }
    expect(await lire(trop)).toEqual([undefined, undefined, undefined])
    writeSurvivableExit(journalPath, 0)
    for (const appel of await lire(trop)) expect(appel?.token).toBe('p1')
  })

  const commande = { kind: 'command', actionId: '0:0', name: 'image' }
  const resultat = { kind: 'result', actionId: '0:0', name: 'image', ok: true }

  it('une action rendue sans pièce, ou avec une liste vide, est acquittée sans pièce', async () => {
    tour(
      commande,
      resultat,
      { ...commande, actionId: '0:1' },
      {
        ...resultat,
        actionId: '0:1',
        attachments: []
      }
    )
    for (const appel of await lire()) {
      expect(appel?.settledActions?.map((s) => s.actionId)).toEqual(['0:0', '0:1'])
      for (const action of appel!.settledActions!) expect(action).not.toHaveProperty('attachments')
    }
  })

  it('une pièce illisible : rien n’est repris, plutôt que de la perdre ou de rejouer l’action', async () => {
    tour(commande, { ...resultat, attachments: 'pas une liste' })
    expect(await lire()).toEqual([undefined, undefined, undefined])
  })

  it('tour inconnu, sans appel, ou clos : rien à reprendre', async () => {
    expect(await lire()).toEqual([undefined, undefined, undefined])
    tour({ kind: 'done' })
    expect(await lire()).toEqual([undefined, undefined, undefined])
  })
})
