import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gestesNonConfirmes } from '../attentes/gestes-externes'
import { VARIABLE_RELANCE_MODELE, type SilenceDuModele } from '../attentes/relancer-modele'
import { suivreLAppelRepris } from '../attentes/reprise-des-attentes'
import { evidenceDeLErreur } from '../providers/evidence-portee-par-erreur'
import { relayerRunRepris } from './relais-run-repris'
import { recoverDetachedSilence } from './run-reattach'
import { finirLAppelRepris } from './silence-d-un-repris'
import { survivableExitCodeAsync } from './stdout-journal'

const muet: SilenceDuModele = { cause: 'modele-muet', silenceMs: 245_000, gestes: [] }
const bash = (id: string, command: string): object => ({
  type: 'assistant',
  message: { id, content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] }
})
const rendu = (id: string, ok: boolean): object => ({
  type: 'user',
  message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'vu', is_error: !ok }] }
})

let dossier = ''
let journal = ''
const ecrire = (...lignes: object[]): void =>
  writeFileSync(journal, lignes.map((l) => `${JSON.stringify(l)}\n`).join(''), 'utf8')

beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'silence-repris-'))
  journal = join(dossier, 'appel.stdout.jsonl')
})
afterEach(() => {
  delete process.env[VARIABLE_RELANCE_MODELE]
  rmSync(dossier, { recursive: true, force: true })
})

it('seule une réponse déjà écrite reçoit un reçu de sortie', async () => {
  ecrire({})
  const arreter = vi.fn(async () => undefined)
  await finirLAppelRepris(journal, muet, arreter)
  await finirLAppelRepris(journal, { ...muet, cause: 'processus-mort' }, arreter)
  expect(arreter).toHaveBeenCalledTimes(2)
  expect(await survivableExitCodeAsync(journal)).toBeUndefined()
  await finirLAppelRepris(journal, { ...muet, cause: 'resultat-ecrit' }, arreter)
  expect(await survivableExitCodeAsync(journal)).toBe(0)
})

it.each([
  [
    'claude',
    [
      { type: 'system', subtype: 'init', session_id: 'sess-1' },
      bash('t1', 'node a.mjs'),
      rendu('t1', true),
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'Début.' }] } }
    ]
  ],
  [
    'codex',
    [
      { type: 'thread.started', thread_id: 'sess-1' },
      {
        type: 'item.completed',
        item: { id: 'c', type: 'command_execution', command: 'node a.mjs', exit_code: 0 }
      },
      { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'Début.' } }
    ]
  ],
  [
    'agy',
    [
      { event: 'init', conversation_id: 'sess-1' },
      {
        event: 'step_update',
        step_update: {
          step_index: 1,
          state: 'DONE',
          step_type: 'tool',
          tool_name: 'run_command',
          tool_info: { name: 'run_command', parameters: { CommandLine: 'node a.mjs' } }
        }
      },
      {
        event: 'step_update',
        step_update: { step_index: 2, step_type: 'agent_response', text_delta: 'Début.' }
      }
    ]
  ]
])('%s : session, texte et gestes relus dans la sortie d’un appel muet', (provider, lignes) => {
  ecrire(...lignes)
  const erreur = recoverDetachedSilence(provider, journal, muet)
  expect(erreur).toMatchObject({ session: 'sess-1', texte: 'Début.', retryable: false })
  expect(evidenceDeLErreur(erreur)?.map(({ command }) => command)).toEqual(['node a.mjs'])
})

it('l’appel repris se tait 4 min : prévenu une fois, avec les envois restés sans réponse', async () => {
  process.env[VARIABLE_RELANCE_MODELE] = '1'
  ecrire(bash('t1', 'git push origin main'), rendu('t1', false))
  let heure = Date.now()
  const agir = vi.fn()
  const suivi = suivreLAppelRepris({
    provider: 'claude',
    journalPath: journal,
    dossier,
    emettre: () => undefined,
    agir,
    horloge: () => heure,
    pasMs: 10,
    pollMs: 10
  })
  try {
    await new Promise((fini) => setTimeout(fini, 200))
    expect(agir).not.toHaveBeenCalled()
    // Par pas de 5 s : un saut d'horloge plus grand passerait pour une mise en veille.
    for (let i = 0; i < 60; i += 1) {
      heure += 5_000
      await new Promise((fini) => setTimeout(fini, 20))
    }
    await vi.waitFor(() => expect(agir).toHaveBeenCalled())
    expect(agir).toHaveBeenCalledTimes(1)
    expect(agir.mock.calls[0][0]).toMatchObject({
      cause: 'modele-muet',
      gestes: ['git push origin main']
    })
  } finally {
    suivi.arreter()
  }
}, 20_000)

it('agent d’un travail repris : arrêté, sa cause est dite, rien n’est rejoué', async () => {
  process.env[VARIABLE_RELANCE_MODELE] = '1'
  ecrire({ type: 'system', subtype: 'init', session_id: 'sess-1' })
  let heure = Date.now()
  const horloge = vi.spyOn(Date, 'now').mockImplementation(() => heure)
  // Le pas du suivi est de 5 s : on avance l'heure d'autant, sans attendre 4 min.
  const minuteur = globalThis.setInterval
  const presse = vi
    .spyOn(globalThis, 'setInterval')
    .mockImplementation(((faire: () => void, ms: number) =>
      minuteur(faire, Math.min(ms, 20))) as never)
  const finir = vi.fn(async () => undefined)
  const relais = relayerRunRepris({
    agents: [{ provider: 'claude', journalPath: journal, phase: 'build', active: true }],
    debutRun: heure,
    diffuser: () => undefined,
    pollMs: 10,
    finir
  })
  try {
    expect(relais.cause()).toBeUndefined()
    for (let i = 0; i < 80 && !relais.cause(); i += 1) {
      heure += 5_000
      await new Promise((fini) => setTimeout(fini, 40))
    }
    expect(relais.cause()).toMatch(/n’écrit plus rien.*n’a pas été rejouée/su)
    expect(finir).toHaveBeenCalledWith(journal, expect.objectContaining({ cause: 'modele-muet' }))
  } finally {
    await relais.arreter()
    presse.mockRestore()
    horloge.mockRestore()
  }
}, 20_000)

it.each([
  ['git push origin main', true],
  ['git -C /d/projet push', true],
  ['gh pr create --fill', true],
  ['npm publish', true],
  ['curl -X POST https://exemple.fr -d a=1', true],
  ['git status && git log', false],
  ['gh pr view 3', false],
  ['curl -s https://exemple.fr', false],
  ['npx vitest run a.test.ts', false]
])('« %s » sans réponse : geste extérieur = %s', (commande, attendu) => {
  expect(gestesNonConfirmes('claude', [JSON.stringify(bash('t', commande))])).toEqual(
    attendu ? [commande] : []
  )
})
