import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { refusCommandeLongueAuPremierPlan } from './garde-commande-longue'
import { scriptHookGardes } from './garde-git-destructeur'

const LONG = 3_600_000
const ATTENTE =
  "powershell -NoProfile -ExecutionPolicy Bypass -File D:/AutoWinOS/scripts/attendre-fin.ps1 'D:\\x.output'"

describe('refusCommandeLongueAuPremierPlan', () => {
  it.each(['Bash', 'PowerShell'])(
    '%s : plus de 10 min au premier plan → refus, avec la voie',
    (outil) => {
      const motif = refusCommandeLongueAuPremierPlan(outil, { command: 'npm test', timeout: LONG })
      expect(motif).toContain('run_in_background: true')
      expect(motif).toContain('attendre-fin.ps1')
    }
  )

  it.each([
    ['en fond', 'Bash', { command: 'npm test', timeout: LONG, run_in_background: true }],
    ['10 min pile', 'Bash', { command: 'npm test', timeout: 600_000 }],
    ['sans délai', 'Bash', { command: 'npm test' }],
    ['attente finale', 'Bash', { command: ATTENTE, timeout: LONG }],
    ['autre outil', 'Monitor', { command: 'npm test', timeout: LONG }],
    ['entrée absente', 'Bash', undefined]
  ])('laisse passer : %s', (_cas, outil, entree) => {
    expect(refusCommandeLongueAuPremierPlan(outil, entree)).toBeUndefined()
  })
})

describe('script réel du hook', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'garde-longue-'))
  afterAll(() => rmSync(dossier, { recursive: true, force: true }))

  it('refuse au premier plan, laisse partir en fond', () => {
    const script = join(dossier, 'garde.mjs')
    writeFileSync(
      script,
      scriptHookGardes(() => undefined),
      'utf8'
    )
    const jouer = (tool_input: Record<string, unknown>): string => {
      const r = spawnSync(process.execPath, [script], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input, cwd: dossier }),
        encoding: 'utf8'
      })
      expect(r.stderr).toBe('')
      return r.stdout
    }
    const refus = JSON.parse(jouer({ command: 'node suite.mjs', timeout: LONG })).hookSpecificOutput
    expect(refus.permissionDecision).toBe('deny')
    expect(jouer({ command: 'node suite.mjs', timeout: LONG, run_in_background: true })).toBe('')
  })
})
