import { describe, expect, it } from 'vitest'
import { writeFileSync, mkdtempSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reglagesCliAutowin, scriptDesGardesCourant } from '../providers/claude'

// fix-ok: rouge mesuré 3/4 avant correctif — le hook PreToolUse (scriptHookGardes) ne contenait que refusGitDestructeur, sans refusReglageProd ; les 3 édits de ce fichier = création + faute de saisie, pas des essais à l'aveugle.
// Faille 2 : les réglages de la protection de prod ne se touchent pas par le terminal
// ni par les outils d'édition de l'agent, qui ne passent pas par la commande `run`.
// Le script joué est celui que chaque agent reçoit : débrancher la garde de prod au lancement rougit ici.
function hook(entree: unknown): string {
  const script = join(mkdtempSync(join(tmpdir(), 'garde-prod-')), 'garde.mjs')
  writeFileSync(script, scriptDesGardesCourant(), 'utf8')
  // Le drapeau : sous l'Electron de l'app, `execPath` ouvrirait sinon une vraie fenêtre.
  return spawnSync(process.execPath, [script], {
    input: JSON.stringify(entree),
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  }).stdout
}
const refuse = (s: string) => JSON.parse(s).hookSpecificOutput.permissionDecision === 'deny'

describe('hook du CLI — réglages de la protection de prod', () => {
  it('refuse une commande Bash/PowerShell qui cite prod-niveau.json', () => {
    expect(refuse(hook({ tool_name: 'PowerShell', tool_input: { command: 'Set-Content $env:APPDATA/autowin-os/prod-niveau.json x' } }))).toBe(true)
  })
  it('refuse Edit/Write sur un fichier de réglage', () => {
    expect(refuse(hook({ tool_name: 'Write', tool_input: { file_path: 'C:\\u\\prod-passphrase.json', content: '{}' } }))).toBe(true)
    expect(refuse(hook({ tool_name: 'Edit', tool_input: { file_path: 'C:/u/Prod-Autorite.json' } }))).toBe(true)
  })
  it('laisse passer le reste', () => {
    expect(hook({ tool_name: 'Write', tool_input: { file_path: 'src/a.ts' } })).toBe('')
    expect(hook({ tool_name: 'Bash', tool_input: { command: 'git status' } })).toBe('')
  })
  it('le hook est branché sur les outils d’édition', () => {
    const m = (reglagesCliAutowin('x') as { hooks: { PreToolUse: { matcher: string }[] } }).hooks.PreToolUse[0].matcher
    for (const t of ['Bash', 'PowerShell', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']) expect(m.split('|')).toContain(t)
  })
})
