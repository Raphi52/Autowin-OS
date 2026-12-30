import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scriptHookGardes } from '../src/shared/garde-git-destructeur'
import { resoudreBash } from '../src/main/chat/relance-taches-de-fond'
import { scriptHookCauseEnCours } from '../src/main/providers/cause-en-cours'
import { SCRIPT_TESTS_NON_COMPTES } from '../src/main/providers/claude'
import { scriptHookTestsNonComptes } from '../src/main/providers/tests-du-terminal'
import { NOM_JOURNAL_ORIENTATIONS } from '../src/shared/orientations-en-cours'
import {
  executerGardeAgyTour,
  traduireEntreeAgyVersClaude,
  traduireSortieClaudeVersAgy
} from './garde-agy-tour.mjs'

const SCRIPT = fileURLToPath(new URL('./garde-agy-tour.mjs', import.meta.url))

describe('traduireEntreeAgyVersClaude', () => {
  it('convertit run_command, edit_file, write_file et mcp_autowin_* au format attendu par scriptHookGardes', () => {
    expect(
      traduireEntreeAgyVersClaude({
        hookEventName: 'PreToolUse',
        conversationId: 'sess-1',
        cwd: 'D:\\Depot',
        toolCall: {
          name: 'run_command',
          args: { CommandLine: 'git reset --hard', Cwd: 'D:\\Copie' }
        }
      })
    ).toEqual({
      estPreInvocation: false,
      payload: {
        session_id: 'sess-1',
        cwd: 'D:\\Copie',
        tool_name: 'Bash',
        tool_input: {
          CommandLine: 'git reset --hard',
          Cwd: 'D:\\Copie',
          command: 'git reset --hard'
        }
      }
    })

    expect(
      traduireEntreeAgyVersClaude({
        hookEventName: 'PreToolUse',
        conversationId: 'sess-1',
        cwd: 'D:\\Depot',
        toolCall: { name: 'edit_file', args: { Path: 'D:\\Depot\\a.ts' } }
      }).payload
    ).toMatchObject({
      tool_name: 'Edit',
      tool_input: { file_path: 'D:\\Depot\\a.ts' }
    })

    expect(
      traduireEntreeAgyVersClaude({
        hookEventName: 'PreToolUse',
        conversationId: 'sess-1',
        cwd: 'D:\\Depot',
        toolCall: { name: 'mcp_autowin_get_state', args: {} }
      }).payload.tool_name
    ).toBe('mcp__autowin__get_state')
  })

  it('passe PreInvocation en lecture neutre sans session_id pour éviter le détecteur de boucle', () => {
    expect(
      traduireEntreeAgyVersClaude({
        hookEventName: 'PreInvocation',
        conversationId: 'sess-1',
        cwd: 'D:\\Depot'
      })
    ).toEqual({
      estPreInvocation: true,
      payload: { session_id: '', cwd: 'D:\\Depot', tool_name: 'Read', tool_input: {} }
    })
  })
})

describe('traduireSortieClaudeVersAgy', () => {
  it('traduit un refus PreToolUse en { decision: "deny", reason }', () => {
    const r = traduireSortieClaudeVersAgy(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'deny',
          permissionDecisionReason: 'Interdit'
        }
      }),
      false
    )
    expect(r).toEqual({ sortie: { decision: 'deny', reason: 'Interdit' } })
  })

  it('met en file un additionalContext reçu en PreToolUse puis le livre en injectSteps sur PreInvocation', () => {
    const preTool = traduireSortieClaudeVersAgy(
      JSON.stringify({
        hookSpecificOutput: { additionalContext: 'Rappel AGENTS.md' }
      }),
      false
    )
    expect(preTool.aDifferer).toEqual([{ kind: 'contexte', texte: 'Rappel AGENTS.md' }])

    const preInv = traduireSortieClaudeVersAgy(
      JSON.stringify({
        hookSpecificOutput: { additionalContext: 'Orientation utilisateur' }
      }),
      true,
      preTool.aDifferer
    )
    expect(preInv.sortie).toEqual({
      injectSteps: [
        { systemMessage: { systemMessage: 'Rappel AGENTS.md\n\nOrientation utilisateur' } }
      ]
    })
  })
})

describe('executerGardeAgyTour — bout en bout avec le vrai scriptHookGardes()', () => {
  let dossier
  let scriptGarde

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'garde-agy-tour-'))
    scriptGarde = join(dossier, 'garde-git-destructeur.mjs')
    writeFileSync(
      scriptGarde,
      scriptHookGardes(() => undefined),
      'utf8'
    )
  })

  afterEach(() => {
    rmSync(dossier, { recursive: true, force: true })
  })

  it('ne fait rien hors Autowin (AUTOWIN_AGY_GARDES_SCRIPT absent)', () => {
    const r = spawnSync(process.execPath, [SCRIPT], {
      input: JSON.stringify({
        hookEventName: 'PreToolUse',
        cwd: dossier,
        toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard' } }
      }),
      encoding: 'utf8',
      env: { ...process.env, AUTOWIN_AGY_GARDES_SCRIPT: '' }
    })
    expect(r.status).toBe(0)
    expect(r.stdout).toBe('')
  })

  it('refuse git reset --hard via le vrai scriptHookGardes au format agy', () => {
    const sortie = executerGardeAgyTour(
      {
        hookEventName: 'PreToolUse',
        conversationId: 'sess-agy',
        cwd: dossier,
        toolCall: { name: 'run_command', args: { CommandLine: 'git reset --hard HEAD' } }
      },
      { ...process.env, AUTOWIN_AGY_GARDES_SCRIPT: scriptGarde }
    )
    const parsed = JSON.parse(sortie)
    expect(parsed.decision).toBe('deny')
    expect(parsed.reason).toMatch(/reset --hard/i)
  })

  it('livre une orientation utilisateur en direct via PreInvocation (injectSteps)', () => {
    const registre = join(dossier, 'reservations.json')
    const depuis = Date.now() - 5_000
    writeFileSync(
      join(dossier, 'reservation.json'),
      JSON.stringify({ fil: 'conv-test', registre, depuis }),
      'utf8'
    )
    writeFileSync(
      join(dossier, NOM_JOURNAL_ORIENTATIONS),
      `${JSON.stringify({
        type: 'orientation',
        id: 'ori-1',
        at: Date.now(),
        fil: 'conv-test',
        texte: 'Priorise les tests rapides.'
      })}\n`,
      'utf8'
    )
    const env = { ...process.env, AUTOWIN_AGY_GARDES_SCRIPT: scriptGarde }
    delete env.AUTOWIN_CONVERSATION_ID

    const sortie = executerGardeAgyTour(
      { hookEventName: 'PreInvocation', conversationId: 'sess-agy', cwd: dossier },
      env
    )
    const parsed = JSON.parse(sortie)
    expect(parsed.injectSteps).toHaveLength(1)
    expect(parsed.injectSteps[0].systemMessage.systemMessage).toContain(
      'Priorise les tests rapides.'
    )

    // Un second appel ne redonne plus la même orientation (déjà soldée).
    const seconde = executerGardeAgyTour(
      { hookEventName: 'PreInvocation', conversationId: 'sess-agy', cwd: dossier },
      env
    )
    expect(seconde).toBe('')
  })

  it('préserve une orientation capturée sur PreToolUse et la remet au PreInvocation suivant', () => {
    const registre = join(dossier, 'reservations.json')
    const depuis = Date.now() - 5_000
    writeFileSync(
      join(dossier, 'reservation.json'),
      JSON.stringify({ fil: 'conv-test', registre, depuis }),
      'utf8'
    )
    writeFileSync(
      join(dossier, NOM_JOURNAL_ORIENTATIONS),
      `${JSON.stringify({
        type: 'orientation',
        id: 'ori-2',
        at: Date.now(),
        fil: 'conv-test',
        texte: 'Ne touche pas au CSS.'
      })}\n`,
      'utf8'
    )
    const env = { ...process.env, AUTOWIN_AGY_GARDES_SCRIPT: scriptGarde }
    delete env.AUTOWIN_CONVERSATION_ID

    // PreToolUse autorise la commande et garde l'orientation en file locale.
    const preTool = executerGardeAgyTour(
      {
        hookEventName: 'PreToolUse',
        conversationId: 'sess-agy',
        cwd: dossier,
        toolCall: { name: 'run_command', args: { CommandLine: 'git status' } }
      },
      env
    )
    expect(preTool).toBe('')

    // Le PreInvocation suivant injecte l'orientation mise en file sans la perdre.
    const preInv = executerGardeAgyTour(
      { hookEventName: 'PreInvocation', conversationId: 'sess-agy', cwd: dossier },
      env
    )
    const parsed = JSON.parse(preInv)
    expect(parsed.injectSteps[0].systemMessage.systemMessage).toContain('Ne touche pas au CSS.')
  })
})

describe('après un outil, et aux deux bouts du tour', () => {
  let dossier
  let env
  let journal

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'agy-apres-'))
    const gardes = join(dossier, 'garde-git-destructeur.mjs')
    // Une garde qui laisse tout passer : seul ce que le pont ajoute est jugé ici.
    writeFileSync(gardes, '')
    env = { ...process.env, AUTOWIN_AGY_GARDES_SCRIPT: gardes }
    journal = join(dossier, 'transcript_full.jsonl')
    writeFileSync(journal, '')
  })
  afterEach(() => rmSync(dossier, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

  const commun = () => ({
    conversationId: 'sess-agy',
    rootConversationId: 'sess-agy',
    cwd: dossier,
    transcriptPath: journal
  })
  const avant = (stepIdx, name, args) =>
    executerGardeAgyTour(
      { ...commun(), hookEventName: 'PreToolUse', stepIdx, toolCall: { name, args } },
      env
    )
  /** La ligne qu'agy 1.6.3 écrit dans son journal quand l'outil rend la main. */
  const resultat = (step_index, champs) =>
    writeFileSync(journal, `${JSON.stringify({ step_index, type: 'GENERIC', ...champs })}\n`, {
      flag: 'a'
    })
  const rappel = (champs = {}) => {
    const sortie = executerGardeAgyTour(
      { ...commun(), hookEventName: 'PreInvocation', invocationNum: 1, ...champs },
      env
    )
    return sortie ? JSON.parse(sortie) : undefined
  }
  const texteDe = (rendu) => rendu?.injectSteps?.[0]?.systemMessage?.systemMessage

  it('un test dont le code est masqué est signalé une seule fois, au rappel suivant', () => {
    writeFileSync(join(dossier, SCRIPT_TESTS_NON_COMPTES), scriptHookTestsNonComptes())
    avant(4, 'run_command', { CommandLine: 'npx vitest run a.test.ts | tail -3' })
    resultat(4, { status: 'DONE', exit_code: 0, content: 'Command output:\nfini\n' })
    const texte = texteDe(rappel())
    expect(texte).toContain('ne comptera PAS')
    expect(texte).toContain('npx vitest run a.test.ts')
    expect(rappel()).toBeUndefined()
  })

  it('un résultat pas encore écrit dans le journal est jugé au rappel d’après, pas perdu', () => {
    writeFileSync(join(dossier, SCRIPT_TESTS_NON_COMPTES), scriptHookTestsNonComptes())
    avant(4, 'run_command', { CommandLine: 'npm test | tail -3' })
    expect(rappel()).toBeUndefined()
    resultat(4, { status: 'DONE', exit_code: 0, content: '' })
    expect(texteDe(rappel())).toContain('ne comptera PAS')
    expect(rappel()).toBeUndefined()
  })

  it('une garde en panne laisse passer la commande, mais pas son alerte', () => {
    writeFileSync(join(dossier, 'garde-git-destructeur.mjs'), 'process.exit(1)')
    writeFileSync(join(dossier, SCRIPT_TESTS_NON_COMPTES), scriptHookTestsNonComptes())
    expect(avant(4, 'run_command', { CommandLine: 'npm test | tail -3' })).toBe('')
    resultat(4, { status: 'DONE', exit_code: 0, content: '' })
    expect(texteDe(rappel())).toContain('ne comptera PAS')
  })

  it('un test parti en tâche de fond est signalé, un test lisible ne l’est pas', () => {
    writeFileSync(join(dossier, SCRIPT_TESTS_NON_COMPTES), scriptHookTestsNonComptes())
    avant(4, 'run_command', { CommandLine: 'npx vitest run a.test.ts' })
    resultat(4, { status: 'RUNNING', content: 'Tool is running as a background task' })
    expect(texteDe(rappel())).toContain('ce test tourne en fond')
    avant(6, 'run_command', { CommandLine: 'npx vitest run a.test.ts' })
    resultat(6, { status: 'DONE', exit_code: 1, content: 'Command exited with code 1.' })
    expect(rappel()).toBeUndefined()
  })

  it('après un test rouge, la 3e retouche sans cause est signalée ; la cause écrite la fait taire', () => {
    writeFileSync(
      join(dossier, 'cause-en-cours.mjs'),
      scriptHookCauseEnCours(dossier, join(dossier, 'etat.json'))
    )
    let etape = 0
    /** Plusieurs outils partis ensemble, comme agy le fait, puis UN rappel du modèle. */
    const modifier = (fichier, ...textes) => {
      for (const Replacement of textes) {
        etape += 1
        avant(etape, 'edit_file', { Path: fichier, Edits: [{ Target: 'a', Replacement }] })
        writeFileSync(join(dossier, fichier), Replacement)
        // Une modification refusée par agy compte aussi, comme au contrôle final.
        resultat(etape, { status: etape % 2 ? 'DONE' : 'ERROR', content: 'x' })
      }
      return texteDe(rappel())
    }
    // Avant tout échec, une construction en plusieurs étapes ne compte pas.
    expect(modifier('a.ts', 'b', 'c', 'd')).toBeUndefined()
    etape += 1
    avant(etape, 'run_command', { CommandLine: 'npm test' })
    resultat(etape, { status: 'DONE', exit_code: 1, content: 'Command exited with code 1.' })
    expect(rappel()).toBeUndefined()

    const alerte = modifier('a.ts', 'e', 'f', 'g')
    expect(alerte).toContain('Refus à venir au contrôle final')
    expect(alerte).toContain('a.ts')
    const cause = 'x // fix-ok: cause mesurée'
    expect(modifier('b.ts', cause, `${cause}\n1`, `${cause}\n2`)).toBeUndefined()
  }, 60_000)

  const projetAvec = (evenements) => {
    writeFileSync(
      join(dossier, 'temps.mjs'),
      `import { appendFileSync, readFileSync } from 'node:fs'
       appendFileSync('vus.jsonl', readFileSync(0, 'utf8') + '\\n')
       process.stdout.write(process.argv[2] ?? '')`
    )
    const hooks = (dire) => [
      {
        hooks: [
          {
            type: 'command',
            command: `node "$CLAUDE_PROJECT_DIR/temps.mjs" '${dire}'`,
            timeout: 20
          }
        ]
      }
    ]
    writeFileSync(
      join(dossier, 'scripts-de-tour.json'),
      JSON.stringify({
        projet: dossier,
        bash: resoudreBash(),
        evenements: Object.fromEntries(Object.entries(evenements).map(([e, d]) => [e, hooks(d)]))
      })
    )
  }
  const vus = () =>
    readFileSync(join(dossier, 'vus.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
  const fin = (champs) =>
    executerGardeAgyTour(
      { ...commun(), hookEventName: 'Stop', terminationReason: 'NO_TOOL_CALL', ...champs },
      env
    )

  it('joue le début une fois et la fin du tour, au format de Claude Code', () => {
    projetAvec({ UserPromptSubmit: 'Branche : essai', Stop: '' })
    expect(texteDe(rappel({ invocationNum: 0, lastUserInput: 'corrige' }))).toBe('Branche : essai')
    expect(rappel()).toBeUndefined()
    expect(fin({ continuationActive: false })).toBe('')
    expect(vus()).toEqual([
      {
        session_id: 'sess-agy',
        transcript_path: journal,
        cwd: dossier,
        hook_event_name: 'UserPromptSubmit',
        prompt: 'corrige'
      },
      {
        session_id: 'sess-agy',
        transcript_path: journal,
        cwd: dossier,
        hook_event_name: 'Stop',
        stop_hook_active: false
      }
    ])
  })

  it('un sous-agent et un tour arrêté de force ne jouent aucun script', () => {
    projetAvec({ UserPromptSubmit: 'x', Stop: '' })
    const sousAgent = { conversationId: 'sess-fille' }
    expect(rappel({ invocationNum: 0, ...sousAgent })).toBeUndefined()
    expect(fin(sousAgent)).toBe('')
    for (const terminationReason of ['ERROR', 'USER_CANCELED']) fin({ terminationReason })
    expect(() => vus()).toThrow()
  })

  it('un refus du projet arrête le tour au début, et le prolonge à la fin', () => {
    const refus = JSON.stringify({ decision: 'block', reason: 'Il manque le ticket.' })
    projetAvec({ UserPromptSubmit: refus, Stop: refus })
    expect(rappel({ invocationNum: 0 })).toEqual({
      injectSteps: [{ errorMessage: { userMessage: 'Il manque le ticket.' } }],
      terminationBehavior: 'terminate'
    })
    expect(JSON.parse(fin())).toEqual({ decision: 'continue', reason: 'Il manque le ticket.' })
  })
})
