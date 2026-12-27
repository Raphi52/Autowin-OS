import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { refusReglageProd } from '../main/prod/prod-run-guard'
import { scriptHookGardes } from './garde-git-destructeur'
import { suiteDemandeeParLUtilisateur } from './garde-suite-entiere-scout'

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

  it('le lint de tout le dépôt reste permis hors scout', () => {
    expect(motif('npm run lint', '')).toBeUndefined()
    expect(motif('npx eslint .', 'build')).toBeUndefined()
  })
})

const BANC = 'powershell -NoProfile -ExecutionPolicy Bypass -File'

describe('aucun agent ne lance la suite entière pendant son travail', () => {
  it.each([
    ['npm test', ''],
    ['npx vitest run', 'build'],
    ['npx vitest run 2>&1 | tail -20', 'judge'],
    ['timeout 1500 npm test', ''],
    [`cd /d/x && ${BANC} lancer-tests.ps1 > sortie.txt 2>&1; echo "code $?"`, ''],
    [`${BANC} "$B/lancer-tests.ps1"`, ''],
    [`${BANC} lancer-tests.ps1 -Processus 4 -- --sans-steam`, ''],
    ['& .\\lancer-tests.ps1 -Godot "C:\\outils\\godot.exe"', '']
  ])('refuse et donne la commande ciblée : %s (étape « %s »)', (commande, phase) => {
    const texte = motif(commande, phase)
    expect(texte).toMatch(/npx vitest run <fichier\.test\.ts>/)
    expect(texte).toMatch(/lancer-tests\.ps1 -Cible <fichier de test>/)
  })

  it.each([
    // Un test ciblé.
    'npx vitest run src/shared/heredocs.test.ts',
    'npm test -- src/shared/heredocs.test.ts',
    'npx vitest run --changed',
    `${BANC} lancer-tests.ps1 -Cible tests/jeu/test_carte.gd`,
    `${BANC} lancer-tests.ps1 \\\n  -Cible tests/jeu/test_carte.gd`,
    // La cible est écrite par une variable ou une boucle : vraies formes relevées dans les fils.
    `A=(); for t in a b; do A+=(-Cible "$t"); done; ${BANC} lancer-tests.ps1 "\${A[@]}"`,
    `${BANC} lancer-tests.ps1 $(for t in a b; do echo -Cible tests/$t.gd; done) 2>&1 | tail`,
    'npx vitest run $F',
    // Une suite bornée à 2 min.
    'timeout 120 npm test',
    `timeout 90 ${BANC} lancer-tests.ps1`,
    // Un texte qui cite le banc ne le lance pas.
    'git log -1 -- lancer-tests.ps1',
    'grep -n "Cible" lancer-tests.ps1',
    'echo "voir lancer-tests.ps1"',
    'diff <(git show HEAD:lancer-tests.ps1) lancer-tests.ps1',
    // Du code qui cite un lanceur, vraies formes relevées dans les fils.
    "node - <<'E'\nawait import(pathToFileURL(vitest).href)\nif (/a|vitest|npm t\\b/.test(t)) x(npm test)\nE",
    '$t=[IO.File]::ReadAllText("$PWD\\lancer-tests.ps1")',
    'git commit -m "fix: lancer-tests.ps1 coupe un test bloqué"'
  ])('laisse passer : %s', (commande) => {
    expect(motif(commande, '')).toBeUndefined()
  })

  it('les contrôles lancés par l’app passent : outil verify, et sa suite ne traverse pas ce garde', () => {
    const { stdout } = spawnSync(process.execPath, [script], {
      input: JSON.stringify({ cwd: dossier, tool_name: 'mcp__autowin__verify', tool_input: {} }),
      encoding: 'utf8'
    })
    expect(stdout).toBe('')
  })

  it('la suite demandée par l’utilisateur passe, dans ce fil seulement', () => {
    const lancement = join(dossier, 'lancement')
    const donnees = join(dossier, 'donnees')
    mkdirSync(lancement)
    mkdirSync(donnees)
    const garde = join(lancement, 'garde.mjs')
    writeFileSync(garde, scriptHookGardes(refusReglageProd), 'utf8')
    writeFileSync(
      join(donnees, 'saisies-utilisateur.jsonl'),
      saisie('conv-1', 'Corrige le bug puis lance la suite entière.')
    )
    const passe = (fil: string): boolean => {
      writeFileSync(
        join(lancement, 'reservation.json'),
        JSON.stringify({ fil, registre: join(donnees, 'reservations-fichiers.json') })
      )
      const env: NodeJS.ProcessEnv = { ...process.env }
      delete env.AUTOWIN_PHASE
      delete env.AUTOWIN_CONVERSATION_ID
      const { stdout } = spawnSync(process.execPath, [garde], {
        input: JSON.stringify({
          cwd: dossier,
          tool_name: 'Bash',
          tool_input: { command: 'npm test' }
        }),
        encoding: 'utf8',
        env
      })
      return !stdout.includes('Suite de tests entière refusée')
    }
    expect(passe('conv-1')).toBe(true)
    expect(passe('conv-2')).toBe(false)
  })
})

function saisie(fil: string, texte: string, plus: Record<string, unknown> = {}): string {
  return `${JSON.stringify({ schema: 'autowin.saisie/v1', ts: 1, conversationId: fil, texte, voie: 'message', ...plus })}\n`
}

describe('reconnaître la demande de l’utilisateur', () => {
  it.each([
    'lance la suite entière',
    'Relance tous les tests stp',
    'corrige ça, puis fais tourner toute la suite',
    'npm test',
    'Exécute lancer-tests.ps1 et dis-moi'
  ])('oui : %s', (texte) => {
    expect(suiteDemandeeParLUtilisateur(saisie('c', texte), 'c')).toBe(true)
  })

  it.each([
    'ne lance pas la suite entière',
    'corrige sans relancer tous les tests',
    'Construis le refus des suites de tests entières pendant le travail d’un agent',
    'Preuve à lancer : `lancer-tests.ps1 -Cible tests/a.gd`',
    'pourquoi la suite complète est lente ?'
  ])('non : %s', (texte) => {
    expect(suiteDemandeeParLUtilisateur(saisie('c', texte), 'c')).toBe(false)
  })

  it('seul compte le dernier message, orientations comprises, jamais un envoi automatique', () => {
    const demande = saisie('c', 'lance la suite entière')
    const suite = saisie('c', 'change la couleur du bouton')
    expect(suiteDemandeeParLUtilisateur(demande + suite, 'c')).toBe(false)
    const orientation = saisie('c', 'lance tous les tests', { voie: 'orientation' })
    expect(suiteDemandeeParLUtilisateur(suite + orientation, 'c')).toBe(true)
    const auto = saisie('c', 'lance la suite entière', { origine: 'mode-auto' })
    expect(suiteDemandeeParLUtilisateur(suite + auto, 'c')).toBe(false)
  })

  it('le premier message d’un fil neuf, écrit avant que le fil existe', () => {
    const premiere = saisie('nouvelle-conversation', 'lance la suite entière', { ts: 7 })
    const lien = JSON.stringify({
      schema: 'autowin.saisie-tour/v1',
      conversationId: 'c',
      saisieTs: 7,
      saisieConversationId: 'nouvelle-conversation'
    })
    expect(suiteDemandeeParLUtilisateur(premiere + lien, 'c')).toBe(true)
    expect(suiteDemandeeParLUtilisateur(premiere, 'c')).toBe(false)
  })
})
