import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scriptHookGardes } from './garde-git-destructeur'
import { refusRechercheRecursive } from './garde-recherche-recursive'

const DEPOT = 'C:/depot'
const juger = (commande: string, cwd = DEPOT): string | undefined =>
  refusRechercheRecursive(commande, cwd, (d) => /^c:\/depot\/?$/i.test(d))

describe('refusRechercheRecursive', () => {
  it.each([
    // La commande réelle qui a tenu un tour 6 min 16 s.
    'cd /c/depot; ls -la skills/x; git grep -n -i "a\\|b" -- . | cut -c1-260; grep -rIl "skill-doctor" --exclude-dir=node_modules --exclude-dir=.git . 2>/dev/null | head -40',
    'grep -rn motif',
    'grep -Rn "a|b; c" ./',
    'grep --recursive motif .',
    'grep -r -e motif .',
    'grep -rn -A 3 motif *',
    'grep -rIl "skill-doctor" .autowin-data/autowin-os --include=*.json 2>/dev/null | head',
    'grep -rl motif .autowin-tmp'
  ])('refuse : %s', (commande) => {
    expect(juger(commande)).toContain('git grep')
  })

  it.each([
    'grep -rn motif src scripts',
    'grep -rn "x ." src/main',
    'grep -n motif fichier.ts',
    'git grep -r motif .',
    'git ls-files | xargs grep -r motif',
    'grep -rn motif .autowin-data/autowin-os/turn-journals/conv-1',
    'cat x | grep -E "a|b"',
    'echo "grep -r motif ."',
    'cd src && grep -rn motif .',
    'cd /c/autre; grep -rn motif .'
  ])('laisse passer : %s', (commande) => {
    expect(juger(commande)).toBeUndefined()
  })
})

describe('script réel du hook', () => {
  const racine = mkdtempSync(join(tmpdir(), 'garde-recherche-'))
  afterEach(() => rmSync(racine, { recursive: true, force: true }))

  it('refuse à la racine qui porte des copies, laisse passer ailleurs', () => {
    const script = join(racine, 'garde.mjs')
    writeFileSync(
      script,
      scriptHookGardes(() => undefined),
      'utf8'
    )
    mkdirSync(join(racine, 'depot', '.autowin-tmp'), { recursive: true })
    mkdirSync(join(racine, 'autre'))
    const jouer = (command: string, cwd: string): string => {
      const r = spawnSync(process.execPath, [script], {
        input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }),
        encoding: 'utf8'
      })
      expect(r.stderr).toBe('')
      return r.stdout
    }
    const lente = 'git grep -n x -- .; grep -rIl "skill-doctor" --exclude-dir=.git . | head -40'
    const refus = JSON.parse(jouer(lente, join(racine, 'depot'))).hookSpecificOutput
    expect(refus.permissionDecision).toBe('deny')
    expect(refus.permissionDecisionReason).toContain('git grep')
    expect(jouer('git grep -n x; grep -rn x src', join(racine, 'depot'))).toBe('')
    expect(jouer(lente, join(racine, 'autre'))).toBe('')
  })
})
