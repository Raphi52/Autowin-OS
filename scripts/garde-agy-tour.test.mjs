import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { scriptHookGardes } from '../src/shared/garde-git-destructeur'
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
        tool_input: { CommandLine: 'git reset --hard', Cwd: 'D:\\Copie', command: 'git reset --hard' }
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
    writeFileSync(scriptGarde, scriptHookGardes(() => undefined), 'utf8')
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
    expect(parsed.injectSteps[0].systemMessage.systemMessage).toContain('Priorise les tests rapides.')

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
