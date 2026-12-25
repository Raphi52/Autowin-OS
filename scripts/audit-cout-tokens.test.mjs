import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('./audit-cout-tokens.mjs', import.meta.url))
const jsonl = (lignes) => lignes.map((l) => JSON.stringify(l)).join('\n')

let base
let donnees
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'audit-cout-'))
  donnees = join(base, '.autowin-data', 'autowin-os')
  mkdirSync(join(donnees, 'activity'), { recursive: true })
  mkdirSync(join(donnees, 'prompt-observability', 'systems'), { recursive: true })
  writeFileSync(
    join(donnees, 'roles.json'),
    JSON.stringify({ orchestrator: { model: 'claude-x' } })
  )
  writeFileSync(
    join(donnees, 'activity', 'conv-1.jsonl'),
    jsonl([
      { kind: 'conversation-route', model: 'claude-x', costUsd: 0.5 },
      { kind: 'chat-usage', inputTokens: 1000, cacheReadTokens: 960, cacheCreationTokens: 10 }
    ])
  )
  writeFileSync(
    join(donnees, 'prompt-observability', 'conv-1.jsonl'),
    jsonl([
      { actor: 'orchestrator', systemRef: 'abc' },
      { actor: 'orchestrator', system: 'x'.repeat(200) },
      { actor: 'orchestrator', systemRef: 'efface' }
    ])
  )
  writeFileSync(join(donnees, 'prompt-observability', 'systems', 'abc.txt'), 'y'.repeat(400))
})
afterEach(() => rmSync(base, { recursive: true, force: true }))

/** Lancé pour de vrai : le défaut vivait dans le dossier visé par défaut, qu'aucun import n'aurait montré. */
const lancer = (args, env = {}) =>
  spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env }
  })

describe('audit du coût en tokens, lancé en ligne de commande', () => {
  it('sans --data, lit les données de l’app et relit les prompts rangés à part', () => {
    const r = lancer([], { AUTOWIN_DATA_DIR: donnees })
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('claude-x 1 (0.50 $)')
    expect(r.stdout).toContain('300 caractères sur 2 appels (+ 1 sans prompt système)')
  })

  it('--verifier rend le code 1 quand un constat ne tient plus, le relevé simple non', () => {
    const verifie = lancer(['--data', donnees, '--verifier'])
    expect(verifie.stdout).toContain('ROUGE')
    expect(verifie.status).toBe(1)
    expect(lancer(['--data', donnees]).status).toBe(0)
  })

  it('données introuvables : code 2 et le dossier visé', () => {
    const r = lancer(['--data', join(base, 'absent')])
    expect(r.status).toBe(2)
    expect(r.stderr).toContain('absent')
  })
})
