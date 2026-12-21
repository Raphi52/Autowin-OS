import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  claudeCliIdentity,
  claudeCliModelIds,
  resetClaudeCliCatalogMemo,
  sameClaudeCli,
  scanClaudeCliModelIds
} from './claude-cli-catalog'

/**
 * Le CLI installe est la source de verite locale des modeles Claude. Ces tests fabriquent un faux
 * binaire pour rester deterministes : le vrai fait 265 Mo et change a chaque mise a jour du CLI.
 *
 * Ce que la MESURE reelle du 2026-07-30 a etabli sur le vrai binaire, et que ces tests figent en
 * miniature : 24 identifiants retenus en ~300 ms, dont `claude-opus-5` — et les variantes `-v1`,
 * `-fast`, `claude-fable-5-mythos-5` correctement ecartees.
 */
function fakeCli(content: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'claude-cli-'))
  const path = join(dir, 'claude.exe')
  writeFileSync(path, content, 'latin1')
  return { path, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('catalogue lu dans le binaire du CLI', () => {
  it('extrait les identifiants canoniques et ECARTE les variantes non selectionnables', () => {
    const cli = fakeCli(
      [
        'bruit\u0000binaire',
        'claude-opus-5',
        'claude-opus-4-6-v1', // suffixe interne
        'claude-opus-4-6-fast', // variante de vitesse
        'claude-fable-5-mythos-5', // nom compose
        'claude-sonnet-4-5-20250929', // date : forme canonique acceptee
        'claude-inexistant-famille',
        'autre\u0001texte'
      ].join('\u0000')
    )
    try {
      expect(scanClaudeCliModelIds(cli.path)).toEqual([
        'claude-opus-5',
        'claude-sonnet-4-5-20250929'
      ])
    } finally {
      cli.cleanup()
    }
  })

  it('lit un identifiant COLLE au texte suivant quand le binaire porte aussi son nom affiche', () => {
    // Extraits REELS de Claude Code 2.1.354 (2026-12-21) : la table de chaines n'y a pas de separateur.
    // Sonnet 5.5, Sonnet 5.6 et Haiku 5.5 n'y sont ecrits que colles : aucun n'etait propose.
    const cli = fakeCli(
      [
        'cache_read_0_25claude-haiku-5-5claude-sonnet-5-5anthropic.claude-opus-4-1-20250805-v1:0',
        'claude-sonnet-5[1m]claude-sonnet-5-6tier_8_40_cache_read_0_20',
        'Haiku 5.5',
        'Claude Sonnet 5.5',
        'Sonnet 5.6'
      ].join('\u0000')
    )
    try {
      expect(scanClaudeCliModelIds(cli.path)).toEqual([
        'claude-haiku-5-5',
        'claude-sonnet-5',
        'claude-sonnet-5-5',
        'claude-sonnet-5-6'
      ])
    } finally {
      cli.cleanup()
    }
  })

  it('n’INVENTE pas de modele a partir d’un identifiant colle sans nom affiche', () => {
    const cli = fakeCli(
      [
        'claude-opus-5-51m_context', // `claude-opus-5-5` suivi de `1m_context`, pas un Opus 5.51
        'claude-sonnet-5-7zip', // prefixe `claude-sonnet-5-` suivi de `7zip`
        'claude-opus-4-6-v1context', // variante interne, meme collee
        'claude-opus-4-20250514claude-3-7-sonnet', // copie datee d'un modele deja nomme sans date
        'Opus 4',
        'Opus 5.5',
        'Opus 4.6',
        'Sonnet 5.6'
      ].join('\u0000')
    )
    try {
      expect(scanClaudeCliModelIds(cli.path)).toEqual([])
    } finally {
      cli.cleanup()
    }
  })

  it('trouve un identifiant a CHEVAL sur deux blocs de lecture', () => {
    // Le defaut que la lecture par blocs introduirait sans chevauchement : un modele manquerait selon
    // sa POSITION dans le fichier, donc de facon apparemment aleatoire. On remplit plus de 4 Mo pour
    // forcer une seconde lecture, en placant l'identifiant juste avant la frontiere.
    //
    // Les guillemets DELIMITENT l'identifiant : colle a des lettres (`claude-opus-5yyy`), il ne serait
    // retenu que si le binaire portait aussi son nom affiche (test « COLLE » ci-dessus).
    const filler = 'x'.repeat(4 * 1024 * 1024 - 7)
    const cli = fakeCli(`${filler}"claude-opus-5"${'y'.repeat(1000)}`)
    try {
      expect(scanClaudeCliModelIds(cli.path)).toEqual(['claude-opus-5'])
    } finally {
      cli.cleanup()
    }
  })

  it('un binaire absent rend une liste vide, sans jeter', () => {
    expect(scanClaudeCliModelIds(join(tmpdir(), 'claude-inexistant-xyz.exe'))).toEqual([])
    expect(claudeCliIdentity(join(tmpdir(), 'claude-inexistant-xyz.exe'))).toBeUndefined()
  })

  it('l’identite distingue deux binaires, et reconnait le meme', () => {
    const a = fakeCli('claude-opus-5')
    const b = fakeCli('claude-opus-5 et plus long donc taille differente')
    try {
      const ia = claudeCliIdentity(a.path)
      const ib = claudeCliIdentity(b.path)
      expect(sameClaudeCli(ia, ia)).toBe(true)
      expect(sameClaudeCli(ia, ib)).toBe(false)
      expect(sameClaudeCli(ia, undefined)).toBe(false)
    } finally {
      a.cleanup()
      b.cleanup()
    }
  })

  it('memoise sur l’identite : ne rescanne pas le meme binaire (le vrai pese 265 Mo)', () => {
    resetClaudeCliCatalogMemo()
    const cli = fakeCli('claude-opus-5')
    try {
      const first = claudeCliModelIds(cli.path)
      expect(first).toEqual(['claude-opus-5'])
      // Meme tableau par identite : preuve que le scan n'a pas ete refait. Sans memoisation, le
      // rafraichisseur de catalogue (toutes les 60 s) relirait 265 Mo a chaque passe.
      expect(claudeCliModelIds(cli.path)).toBe(first)
    } finally {
      resetClaudeCliCatalogMemo()
      cli.cleanup()
    }
  })
})
