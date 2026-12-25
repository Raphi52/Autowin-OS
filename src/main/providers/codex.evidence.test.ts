import { describe, it, expect } from 'vitest'
import { evidencePayloads } from '../activity/evidence-payloads'
import { codexExecutionEvidenceKind, structuredEvidenceFields } from './codex'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'

describe('structuredEvidenceFields', () => {
  it('command_execution → command + exitCode + stdout (sortie brute conservée)', () => {
    const f = structuredEvidenceFields({
      type: 'command_execution',
      command: 'npx vitest run',
      exit_code: 0,
      aggregated_output: 'Tests 12 passed\n'
    })
    expect(f.command).toBe('npx vitest run')
    expect(f.exitCode).toBe(0)
    expect(f.stdout).toBe('Tests 12 passed\n')
    expect(f.diff).toBeUndefined()
  })

  it('exit_code non nul est préservé (échec visible)', () => {
    const f = structuredEvidenceFields({
      type: 'command_execution',
      command: 'npm run build',
      exit_code: 2
    })
    expect(f.exitCode).toBe(2)
  })

  // Codex écrit `exit_code: null` pour une commande coupée avant d'avoir rendu son code.
  it('un code de sortie absent reste absent, jamais null', () => {
    const item = JSON.parse(
      '{"type":"command_execution","status":"failed","command":"npm test","exit_code":null}'
    )
    expect(structuredEvidenceFields(item).exitCode).toBeUndefined()
  })

  it('réunit les chemins de la forme objet uniquement pour afficher la trace', () => {
    const f = structuredEvidenceFields({
      type: 'file_change',
      changes: { 'src/a.ts': { added: 3 }, 'src/b.ts': { removed: 1 } }
    })
    expect(f.paths).toEqual(['src/a.ts', 'src/b.ts'])
    expect(f.path).toBeUndefined()
    const { payloads } = evidencePayloads({ type: 'file_change', ...f })
    expect(payloads[0]).toMatchObject({ kind: 'tool-call', content: 'src/a.ts, src/b.ts' })
    expect(f.diff).toContain('src/a.ts')
    expect(f.command).toBeUndefined()
  })

  it('file_change avec diff déjà en string → conservé tel quel', () => {
    const f = structuredEvidenceFields({
      type: 'file_change',
      changes: '+ ligne ajoutée\n- ligne retirée'
    })
    expect(f.diff).toBe('+ ligne ajoutée\n- ligne retirée')
  })

  it('stdout borné à 20k (pas de payload géant)', () => {
    const big = 'x'.repeat(50_000)
    const f = structuredEvidenceFields({ type: 'command_execution', aggregated_output: big })
    expect(f.stdout?.length).toBe(20_000)
  })

  it('type inconnu → aucun champ structuré (rétrocompat)', () => {
    expect(structuredEvidenceFields({ type: 'reasoning' })).toEqual({})
  })
})

describe('codexExecutionEvidenceKind', () => {
  it('reconnaît une assertion PowerShell avec branches exit comme vérification', () => {
    expect(
      codexExecutionEvidenceKind({
        type: 'command_execution',
        command:
          'powershell -Command "if ((Get-Content -Raw .\\proof.txt).Trim() -eq \'DONE\') { exit 0 } else { exit 1 }"'
      })
    ).toBe('verification')
  })
})

describe('structuredEvidenceFields - causalite des lignes', () => {
  it('extrait seulement les lignes ajoutees pour attribuer une auto-ecriture', () => {
    const fields = structuredEvidenceFields({
      type: 'file_change',
      changes: '--- a/app.log\n+++ b/app.log\n@@ -1 +1 @@\n-ERROR ancien\n+ERROR nouveau'
    })

    expect(fields.writtenLineFingerprints).toEqual([exactLineFingerprint('ERROR nouveau')])
  })

  it('ne confond pas une vraie ligne qui commence par ++ avec l en-tete du diff', () => {
    const fields = structuredEvidenceFields({
      type: 'file_change',
      changes: '--- a/app.log\n+++ b/app.log\n@@ -0,0 +1 @@\n+++ERROR auto'
    })

    expect(fields.writtenLineFingerprints).toEqual([exactLineFingerprint('++ERROR auto')])
  })

  it('garde un remplacement de contenu -- old vers ++ new dans un hunk', () => {
    const fields = structuredEvidenceFields({
      type: 'file_change',
      changes: '--- a/app.log\n+++ b/app.log\n@@ -1 +1 @@\n--- old\n+++ new'
    })

    expect(fields.writtenLineFingerprints).toEqual([exactLineFingerprint('++ new')])
  })
})
