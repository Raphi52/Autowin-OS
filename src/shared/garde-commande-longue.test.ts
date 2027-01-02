import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { commandeLongueEnFond, tourneEnFond } from './garde-commande-longue'
import { scriptHookGardes } from './garde-git-destructeur'

const LONG = 3_600_000
const ATTENTE =
  "powershell -NoProfile -ExecutionPolicy Bypass -File D:/AutoWinOS/scripts/attendre-fin.ps1 'D:\\x.output'"

describe('commandeLongueEnFond', () => {
  it.each(['Bash', 'PowerShell'])(
    '%s : plus de 10 min au premier plan → la même commande, en fond',
    (outil) => {
      const appel = { command: 'npm test', timeout: LONG, description: 'Tests' }
      expect(commandeLongueEnFond(outil, appel)).toEqual({ ...appel, run_in_background: true })
      expect(tourneEnFond(outil, appel)).toBe(true)
    }
  )

  it.each([
    ['en fond', 'Bash', { command: 'npm test', timeout: LONG, run_in_background: true }],
    ['10 min pile', 'Bash', { command: 'npm test', timeout: 600_000 }],
    ['sans délai', 'Bash', { command: 'npm test' }],
    ['attente finale', 'Bash', { command: ATTENTE, timeout: LONG }],
    ['autre outil', 'Monitor', { command: 'npm test', timeout: LONG }],
    ['entrée absente', 'Bash', undefined]
  ])('laisse telle quelle : %s', (_cas, outil, entree) => {
    expect(commandeLongueEnFond(outil, entree)).toBeUndefined()
  })
})

describe('script réel du hook', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'garde-longue-'))
  afterAll(() => rmSync(dossier, { recursive: true, force: true }))

  it('passe en fond sans autorisation de plus, et un refus voisin l’emporte', () => {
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
    const longue = { command: 'node suite.mjs', timeout: LONG }
    const rendu = JSON.parse(jouer(longue)).hookSpecificOutput
    expect(rendu.updatedInput).toEqual({ ...longue, run_in_background: true })
    expect(rendu.permissionDecision).toBeUndefined()
    expect(rendu.additionalContext).toContain('EN FOND')
    const refus = JSON.parse(jouer({ command: 'git reset --hard', timeout: LONG }))
    expect(refus.hookSpecificOutput.permissionDecision).toBe('deny')
    expect(refus.hookSpecificOutput.updatedInput).toBeUndefined()
    expect(jouer({ command: 'node suite.mjs', timeout: LONG, run_in_background: true })).toBe('')
  })
})
