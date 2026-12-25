import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { refusReglageProd } from '../main/prod/prod-run-guard'
import { scriptHookGardes } from './garde-git-destructeur'

/**
 * Le VRAI script de garde, lancé comme le CLI le lance : c'est lui qui lit l'étape dans
 * l'environnement, une fonction testée seule ne prouverait pas qu'elle est branchée.
 */
let dossier: string
let script: string
beforeAll(() => {
  dossier = mkdtempSync(join(tmpdir(), 'garde-scout-'))
  script = join(dossier, 'garde.mjs')
  writeFileSync(script, scriptHookGardes(refusReglageProd), 'utf8')
})
afterAll(() => rmSync(dossier, { recursive: true, force: true }))

function motif(command: string, phase = 'scout'): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env }
  // Ce test tourne parfois dans un run : ses variables ne doivent pas décider à sa place.
  delete env.AUTOWIN_PHASE
  delete env.AUTOWIN_CONVERSATION_ID
  if (phase) env.AUTOWIN_PHASE = phase
  const { stdout } = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ cwd: dossier, tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
    env
  })
  return stdout ? JSON.parse(stdout).hookSpecificOutput?.permissionDecisionReason : undefined
}

describe('un scout ne lance ni la suite entière ni le lint de tout le dépôt', () => {
  it.each([
    // Les deux commandes réelles d'un scout de 52 min : 25 min accordées à la suite, 8 min de lint.
    'cd /c/x; timeout 1500 npx vitest run 2>&1 | grep -vE "✓" | tail -150 | cut -c1-300',
    'ls; (npm run typecheck 2>&1 | tail -8; echo code ${PIPESTATUS[0]}); (npm run lint 2>&1 | tail -15)',
    'npm test',
    'npm run test:unit -- --reporter=dot',
    'CI=1 npx vitest run --reporter dot > sortie.txt 2>&1',
    'npx eslint --cache .',
    'timeout 30m npx jest'
  ])('refuse : %s', (commande) => {
    expect(motif(commande)).toMatch(/scout/)
  })

  it('le refus donne les deux issues : viser un fichier, ou borner à 2 min', () => {
    const texte = motif('npx vitest run')
    expect(texte).toMatch(/npx vitest run <fichier\.test\.ts>/)
    expect(texte).toMatch(/timeout 120/)
  })

  it.each([
    'npx vitest run src/shared/heredocs.test.ts 2>&1 | tail -5',
    'npx vitest run "src/main/chat"',
    // Borne tenue : une petite suite finit dedans, une grosse est arrêtée pour de bon.
    'timeout 120 npx vitest run 2>&1 | tail -20',
    'timeout -k 5 2m npm test',
    'npm run typecheck',
    'npx eslint src/main/chat',
    'npx vitest --version',
    // Simples mentions : rien n'est lancé.
    'grep -rn "npm test|npx vitest run" AGENTS.md',
    "cat > note.md <<'E'\nnpx vitest run\nE",
    'cat package.json | grep lint'
  ])('laisse passer : %s', (commande) => {
    expect(motif(commande)).toBeUndefined()
  })

  it('les autres étapes et le chat gardent leur suite entière', () => {
    expect(motif('npx vitest run', 'build')).toBeUndefined()
    expect(motif('npm test', 'judge')).toBeUndefined()
    expect(motif('npm run lint', '')).toBeUndefined()
  })
})
