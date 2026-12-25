import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  appendClaudeSelectionArgs,
  FENETRE_COMPACTION_CLI,
  findClaudeExecutable,
  reglagesCliAutowin
} from './claude'

/**
 * FENÊTRE DE COMPACTION DES AGENTS (2026-10-19 : « réduit le coût d'un long fil »).
 *
 * MESURÉ sur le CLI 2.1.302 installé : sans réglage, `/autocompact` répond « Auto-compact window
 * for Opus 5.5: 1m tokens (default for this model) ». Le CLI ne résume donc un fil qu'à l'approche
 * du million, et chaque appel relit TOUT le contexte depuis le cache. Sur la semaine (172 sessions
 * Opus 5.5, ~/.claude/projects/D--Autowin), 1,44 milliard de jetons relus, et 78 % de ce relu
 * venait d'appels dont le contexte dépassait déjà 200 000 jetons.
 *
 * La fenêtre retenue (300k) sort d'une simulation sur ces sessions réelles, prix déduits de
 * cost.jsonl, coût des résumés compris : 150k = perte (1 134 résumés), 200k = +59 $/semaine,
 * 300k = +85 $ (39 résumés), 400k = +59 $.
 */
describe('fenêtre de compaction passée au CLI', () => {
  it('les réglages des agents bornent la compaction à 300k jetons', () => {
    expect(FENETRE_COMPACTION_CLI).toBe(300_000)
    expect(reglagesCliAutowin('garde.mjs').autoCompactWindow).toBe(FENETRE_COMPACTION_CLI)
  })

  // Le drapeau PRIME sur le réglage : à 850 000, il annulait les 300k sans qu'aucun test ne rougisse.
  const argumentsDuModele = (model: string): string[] => {
    const args: string[] = []
    appendClaudeSelectionArgs(args, { model })
    return args
  }

  it.each(['claude-opus-5-5', 'claude-fable-5', 'haiku'])(
    '%s (1 M) : le drapeau ne dépasse pas la fenêtre des réglages',
    (model) => {
      const args = argumentsDuModele(model)
      expect(args[args.indexOf('--autocompact') + 1]).toBe(String(FENETRE_COMPACTION_CLI))
    }
  )

  it('jumeau : un modèle à 200k garde 85 % de sa fenêtre, déjà sous le plafond', () => {
    const args = argumentsDuModele('claude-haiku-4-5-20251001')
    expect(args[args.indexOf('--autocompact') + 1]).toBe('170000')
  })

  // Le VRAI CLI, avec les réglages ET les arguments d'un tour. `/autocompact` est une commande
  // LOCALE : aucun appel modèle.
  const CLI = process.env.CLAUDE_BIN ?? findClaudeExecutable()
  it.skipIf(!CLI)(
    'le CLI installé retient 300k avec les réglages et le drapeau ensemble',
    () => {
      const dossier = mkdtempSync(join(tmpdir(), 'autowin-compaction-'))
      try {
        const fichier = join(dossier, 'settings.json')
        writeFileSync(
          fichier,
          JSON.stringify(reglagesCliAutowin(join(dossier, 'garde.mjs'))),
          'utf8'
        )
        const r = spawnSync(
          CLI!,
          ['-p', '/autocompact', ...argumentsDuModele('claude-opus-5-5'), '--settings', fichier],
          { encoding: 'utf8', timeout: 90_000, windowsHide: true }
        )
        expect(r.stdout).toMatch(/Auto-compact window for [^:]+: 300k tokens\b/)
      } finally {
        rmSync(dossier, { recursive: true, force: true })
      }
    },
    120_000
  )
})
