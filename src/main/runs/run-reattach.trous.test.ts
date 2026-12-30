import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { SilenceDuModele } from '../attentes/relancer-modele'
import { recoverDetachedQuotaRefusal, recoverDetachedSilence } from './run-reattach'
import { writeSurvivableExit } from './stdout-journal'

/** L'événement cherché peut être la PREMIÈRE ligne de la sortie : elle compte comme les autres. */
describe('sortie d’un appel fini sans l’app — première ligne', () => {
  let dossier = ''
  afterEach(() => rmSync(dossier, { recursive: true, force: true }))

  function journal(evenements: object[], code = 1): string {
    dossier = mkdtempSync(join(tmpdir(), 'reattach-trous-'))
    const chemin = join(dossier, 'agent.stdout.jsonl')
    writeFileSync(chemin, evenements.map((e) => `${JSON.stringify(e)}\n`).join(''))
    writeSurvivableExit(chemin, code)
    return chemin
  }
  const silence: SilenceDuModele = { cause: 'modele-muet', silenceMs: 245_000, gestes: [] }
  const init = { type: 'system', subtype: 'init', session_id: 'sess-1' }
  const refus = {
    claude: {
      type: 'result',
      is_error: true,
      result: "You've hit your weekly limit · resets Dec 28, 4am (Europe/Paris)"
    },
    codex: { type: 'turn.failed', error: { message: "You've hit your usage limit." } }
  }

  it.each([
    ['claude', [refus.claude]],
    ['claude', [init, refus.claude]],
    ['codex', [refus.codex]],
    ['codex', [{ type: 'thread.started', thread_id: 'fil-1' }, refus.codex]]
  ])('%s : le refus de quota se lit (%j)', (fournisseur, evenements) => {
    expect(recoverDetachedQuotaRefusal(fournisseur, journal(evenements))).toBeDefined()
  })

  it.each([
    ['claude', init, 'sess-1'],
    ['codex', { type: 'thread.started', thread_id: 'fil-1' }, 'fil-1']
  ])('%s : la session annoncée en ouvrant se retrouve', (fournisseur, ouverture, attendue) => {
    const muet = recoverDetachedSilence(fournisseur, journal([ouverture]), silence)
    expect(muet).toMatchObject({ session: attendue })
  })
})
