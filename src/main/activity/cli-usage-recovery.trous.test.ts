import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  claudeProjectsRoots,
  lireTarifsDuResultat,
  recoverUnpricedCallsUsage
} from './cli-usage-recovery'
import type { PromptCallRecord } from './prompt-observability'

const FIN = Date.parse('2026-09-02T12:00:00.000Z')
const a = (ecartMs: number): string => new Date(FIN + ecartMs).toISOString()

describe('usage relu dans la session du CLI — bornes et lectures impossibles', () => {
  let racine = ''
  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'usage-trous-'))
    mkdirSync(join(racine, 'projet'))
  })
  afterEach(() => rmSync(racine, { recursive: true, force: true }))

  const session = (): string => join(racine, 'projet', 'sess.jsonl')
  const ligne = (ecartMs: number, output: number, plus: object = {}): string =>
    JSON.stringify({
      type: 'assistant',
      timestamp: a(ecartMs),
      requestId: `req-${output}`,
      message: { model: 'claude-opus-5', usage: { input_tokens: 1, output_tokens: output } },
      ...plus
    })
  const ecrire = (...lignes: string[]): void => writeFileSync(session(), `${lignes.join('\n')}\n`)
  const appel = (plus: Partial<PromptCallRecord> = {}): PromptCallRecord =>
    ({ id: 'tue', ts: a(0), sessionId: 'sess', durationMs: 60_000, ...plus }) as PromptCallRecord
  const sorties = (...appels: PromptCallRecord[]): Record<string, number> =>
    Object.fromEntries(
      [...recoverUnpricedCallsUsage(appels, { projectsRoots: [racine], nowMs: FIN })].map(
        ([id, u]) => [id, u.outputTokens]
      )
    )

  it('la fenêtre comprend ses deux bouts, et rien au-delà', () => {
    ecrire(ligne(-60_001, 1), ligne(-60_000, 10), ligne(0, 100), ligne(1, 1_000))
    expect(sorties(appel())).toEqual({ tue: 110 })
  })

  it('sans durée mesurée, la fenêtre part de l’appel précédent de la même session', () => {
    ecrire(ligne(-50_000, 1), ligne(-20_000, 10))
    const avant = appel({ id: 'avant', ts: a(-30_000), usage: { costUsd: 1 } as never })
    expect(sorties(avant, appel({ durationMs: 0 }))).toEqual({ tue: 10 })
    expect(sorties(appel({ durationMs: 0 }))).toEqual({})
    const ailleurs = { ...avant, sessionId: 'autre' }
    expect(sorties(ailleurs, appel({ durationMs: 0 }))).toEqual({})
  })

  it('un voisin fini à la même milliseconde ne vide pas la fenêtre', () => {
    ecrire(ligne(-20_000, 10))
    const voisin = appel({ id: 'voisin', usage: { costUsd: 1 } as never })
    expect(sorties(voisin, appel())).toEqual({ tue: 10 })
  })

  it('une même requête ne se compte que pour un appel', () => {
    ecrire(ligne(-20_000, 10))
    expect(sorties(appel(), appel({ id: 'second' }))).toEqual({ tue: 10 })
  })

  it('lignes abîmées, sans date ou sans usage : sautées, les autres comptent', () => {
    ecrire(
      '{"type":"assistant","usage"',
      ligne(-10, 1, { timestamp: undefined }),
      ligne(-10, 2, { message: { usage: null } }),
      ligne(-10, 4, { type: 'user', note: 'assistant' }).replace(
        '"user"',
        '"user","x":"assistant"'
      ),
      ligne(-10, 8)
    )
    expect(sorties(appel())).toEqual({ tue: 8 })
  })

  it('une session illisible ne rend rien et ne casse pas l’affichage', () => {
    mkdirSync(session())
    expect(sorties(appel())).toEqual({})
  })

  it('jusqu’à 40 Mo la session se lit ; un octet de plus, elle se laisse', () => {
    ecrire(ligne(-10, 8))
    truncateSync(session(), 40 * 1024 * 1024)
    expect(sorties(appel())).toEqual({ tue: 8 })
    truncateSync(session(), 40 * 1024 * 1024 + 1)
    expect(sorties(appel())).toEqual({})
  })
})

describe('prix appris du CLI', () => {
  const lire = (entree: object): number => {
    const tarifs = lireTarifsDuResultat({ type: 'result', modelUsage: { Neuf: entree } })
    return tarifs.size
  }
  it('un coût nul, ou un coût sans aucun jeton, n’apprend aucun prix', () => {
    expect(lire({ costUSD: 1, outputTokens: 10 })).toBe(1)
    expect(lire({ costUSD: 0, outputTokens: 10 })).toBe(0)
    expect(lire({ costUSD: 1 })).toBe(0)
    expect(lireTarifsDuResultat({ type: 'assistant', modelUsage: {} }).size).toBe(0)
  })
})

describe('où chercher les sessions du CLI', () => {
  afterEach(() => vi.unstubAllEnvs())
  const parDefaut = join(homedir(), '.claude', 'projects')

  it.each([
    ['un compte réglé passe devant celui par défaut', 'compte-2', [join('compte-2', 'projects')]],
    ['un réglage vide ne compte pas', '  ', []],
    ['le compte par défaut ne se lit pas deux fois', join(homedir(), '.claude'), []]
  ])('%s', (_cas, regle, avant) => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', regle)
    expect(claudeProjectsRoots()).toEqual([...avant, parDefaut])
  })
})
