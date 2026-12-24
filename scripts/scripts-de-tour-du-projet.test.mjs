import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resoudreBash } from '../src/main/chat/relance-taches-de-fond'
import { FICHIER_SCRIPTS_DE_TOUR as NOM_COTE_APP } from '../src/main/providers/gardes-tour'
import {
  commandeDuScript,
  FICHIER_SCRIPTS_DE_TOUR,
  jouerScriptsDeTour,
  reunirReponses
} from './scripts-de-tour-du-projet.mjs'

const RELAIS = fileURLToPath(new URL('./scripts-de-tour-du-projet.mjs', import.meta.url))
let projet

beforeEach(() => {
  projet = mkdtempSync(join(tmpdir(), 'scripts de tour '))
})
afterEach(() => rmSync(projet, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }))

const conf = (evenements) => ({ projet, bash: resoudreBash(), evenements })
const groupe = (...hooks) => [{ matcher: '', hooks: hooks.map((h) => ({ type: 'command', ...h })) }]
const reponse = (sortie, code = 0, erreur = '') => ({ code, sortie, erreur })

describe('le relais des scripts de tour', () => {
  it('lit le fichier que l’app écrit au lancement', () => {
    expect(FICHIER_SCRIPTS_DE_TOUR).toBe(NOM_COTE_APP)
  })

  it('lance la commande du projet comme Claude Code : $CLAUDE_PROJECT_DIR, événement sur stdin, dossier du tour', () => {
    mkdirSync(join(projet, 'outils'))
    writeFileSync(
      join(projet, 'outils', 'temps.mjs'),
      `import { readFileSync, writeFileSync } from 'node:fs'
       const e = JSON.parse(readFileSync(0, 'utf8'))
       writeFileSync('vu.json', JSON.stringify({ e, mode: process.argv[2] }))
       console.log('Branche : essai')`
    )
    const fichier = join(projet, 'conf.json')
    writeFileSync(
      fichier,
      JSON.stringify(
        conf({
          UserPromptSubmit: groupe({
            command: 'node "$CLAUDE_PROJECT_DIR/outils/temps.mjs" Debut',
            timeout: 20
          })
        })
      )
    )
    const entree = {
      hook_event_name: 'UserPromptSubmit',
      session_id: 's1',
      cwd: projet,
      prompt: 'go'
    }
    const r = spawnSync(process.execPath, [RELAIS, fichier], {
      input: JSON.stringify(entree),
      encoding: 'utf8'
    })
    expect(r.status).toBe(0)
    expect(JSON.parse(readFileSync(join(projet, 'vu.json'), 'utf8'))).toEqual({
      e: entree,
      mode: 'Debut'
    })
    expect(JSON.parse(r.stdout)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'UserPromptSubmit',
        additionalContext: 'Branche : essai'
      }
    })
  })

  it('un script trop long est arrêté, et le tour continue', async () => {
    const debut = Date.now()
    const rendu = await jouerScriptsDeTour(
      { hook_event_name: 'Stop', cwd: projet },
      conf({ Stop: groupe({ command: `node -e "setTimeout(()=>{},60000)"`, timeout: 1 }) })
    )
    expect(rendu).toBeUndefined()
    expect(Date.now() - debut).toBeLessThan(20_000)
  }, 30_000)

  it('un programme introuvable, un script en échec et une condition d’outil ne disent rien', async () => {
    const rendu = await jouerScriptsDeTour(
      { hook_event_name: 'UserPromptSubmit', cwd: projet },
      conf({
        UserPromptSubmit: groupe(
          { command: 'programme-qui-n-existe-pas', args: [] },
          { command: 'echo perdu; exit 1' },
          { command: 'echo jamais', if: 'Bash(git *)' }
        )
      })
    )
    expect(rendu).toBeUndefined()
  })

  it('choisit le même lanceur que Claude Code', () => {
    const c = { projet: 'D:\\P', bash: 'bash.exe' }
    expect(commandeDuScript({ command: 'x "$CLAUDE_PROJECT_DIR"' }, c)).toEqual([
      'bash.exe',
      ['-c', 'x "$CLAUDE_PROJECT_DIR"']
    ])
    expect(commandeDuScript({ command: 'n', args: ['${CLAUDE_PROJECT_DIR}\\a'] }, c)).toEqual([
      'n',
      ['D:\\P\\a']
    ])
    expect(commandeDuScript({ command: 'x', shell: 'powershell' }, c)[0]).toBe('powershell.exe')
    expect(commandeDuScript({ command: 'x' }, { projet: 'D:\\P' })[0]).toBe('powershell.exe')
  })
})

describe('reunirReponses', () => {
  it('le code 2 refuse, avec le motif écrit sur stderr', () => {
    expect(reunirReponses('UserPromptSubmit', [reponse('', 2, 'Pas ici\n'), reponse('x')])).toEqual(
      {
        decision: 'block',
        reason: 'Pas ici'
      }
    )
  })

  it('fin de tour : un texte simple ne compte pas, un contexte fait reprendre le travail', () => {
    expect(reunirReponses('Stop', [reponse('3 min')])).toBeUndefined()
    expect(reunirReponses('Stop', [reponse('{"systemMessage":"3 min"}')])).toBeUndefined()
    const contexte = { hookSpecificOutput: { additionalContext: 'Il reste un test.' } }
    expect(reunirReponses('Stop', [reponse(JSON.stringify(contexte))])).toEqual({
      decision: 'block',
      reason: 'Il reste un test.'
    })
  })

  it('`continue: false` passe devant un refus de s’arrêter', () => {
    expect(
      reunirReponses('Stop', [
        reponse('{"decision":"block","reason":"encore"}'),
        reponse('{"continue":false,"stopReason":"fini"}')
      ])
    ).toEqual({ continue: false, stopReason: 'fini' })
  })
})
