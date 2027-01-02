import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { refusReglageProd, refusSqlAgent } from '../main/prod/prod-run-guard'
import { scriptHookGardes } from './garde-git-destructeur'

const TEST = 'src/main/prod/sql-read-catalog.rechargement.test.ts'
// L'apostrophe isolée compte : elle fait lire tout le texte à la protection, comme dans les vrais refus.
const MENTION =
  "  // Faux sqlcmd : `pendant` s'exécute avant la réponse.\n  const c = { sqlcmdPath: 'sqlcmd.exe' }"
const APPEL = 'sqlcmd -S SRV -d CATALOGUE -Q "DELETE FROM t"'
const ecrire = (corps: string, suite = `npx vitest run ${TEST}`, tete = `cat > ${TEST}`): string =>
  `${tete} <<'E'\n${corps}\nE\n${suite}`
const PY = `p='${TEST}'\nopen(p,'a',newline='').write('''${MENTION}''')`
const parPython = (corps: string): string => ecrire(corps, 'python /tmp/p.py', 'cat > /tmp/p.py')

describe('garde SQL — le nom d’un client dans un fichier de test', () => {
  const dossier = mkdtempSync(join(tmpdir(), 'garde-sql-test-'))
  afterAll(() => rmSync(dossier, { recursive: true, force: true }))
  const script = join(dossier, 'garde.mjs')
  writeFileSync(script, scriptHookGardes(refusReglageProd, refusSqlAgent, []), 'utf8')
  const motif = (command: string): string | undefined => {
    const r = spawnSync(process.execPath, [script], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: dossier }),
      encoding: 'utf8'
    })
    expect(r.stderr).toBe('')
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : undefined
  }

  it.each([
    ['écrit puis rejoué par vitest', ecrire(MENTION)],
    ['ajouté à un test existant', ecrire(MENTION, `npx vitest run ${TEST}`, `cat >> "${TEST}"`)],
    ['écrit par un script Python', parPython(PY)],
    ['écrit par Python sans fichier', ecrire(PY, `npx vitest run ${TEST}`, 'python -')]
  ])('laisse passer : %s', (_cas, commande) => {
    // Sans ce tri, la protection refuse bien cette commande.
    expect(refusSqlAgent(commande, [])).toBeTruthy()
    expect(motif(commande)).toBeUndefined()
  })

  it.each([
    ['un vrai appel seul', APPEL],
    ['un vrai appel après le test écrit', ecrire(MENTION, APPEL)],
    ['un vrai appel sur la ligne du texte', `cat > ${TEST} <<'E'; ${APPEL}\n${MENTION}\nE`],
    [
      'un test qui lance le client',
      ecrire(
        `${MENTION}\nimport { execFileSync } from 'node:child_process'\nexecFileSync('sqlcmd', [])`
      )
    ],
    [
      'un script Python qui le lance',
      parPython(`${PY}\nimport subprocess\nsubprocess.run(['sqlcmd'])`)
    ],
    ['le même par os.system', parPython(`${PY}\nimport os\nos.system('sqlcmd -S x')`)],
    ['un Python sans fichier de test', parPython(`# l'appel sqlcmd -S x`)],
    [
      'un Python qui prépare un script de terminal',
      parPython(`${PY}\nopen('a.sh','w',newline='').write('sqlcmd -S x')`)
    ],
    ['le test exécuté par un terminal', ecrire(APPEL, `bash ${TEST}`)],
    ['le test exécuté par son chemin', ecrire(APPEL, `chmod +x ${TEST}; ./${TEST}`)],
    ['un fichier qui n’est pas un test', ecrire(MENTION, 'node src/a.mjs', 'cat > src/a.mjs')],
    ['un texte envoyé à un terminal', `cat <<'E' | sh\n${APPEL}\nE`],
    ['un client qui lit le texte', `sqlcmd -S SRV <<'E'\n${MENTION}\nE`],
    [
      'un remplacement exécuté dans le texte',
      `cat > ${TEST} <<E\n$(${APPEL})\nE\nnpx vitest run ${TEST}`
    ]
  ])('refuse toujours : %s', (_cas, commande) => {
    expect(refusSqlAgent(commande, [])).toBeTruthy()
    expect(motif(commande)).toMatch(/^sqlcmd vers la base/)
  })

  it('les autres protections lisent toujours le texte du test', () => {
    expect(motif(ecrire('git reset --hard'))).toMatch(/^Effacement/)
  })
})
