import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  artifactKindFor,
  artifactsFromExecutionEvidence,
  normalizeProviderArtifacts
} from './artifacts'

const scratch: string[] = []

afterEach(() => {
  for (const path of scratch.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('provider artifacts', () => {
  it.each([
    ['capture.png', 'image/png', 'image'],
    ['logo.svg', 'image/svg+xml', 'vector'],
    ['RUN.md', 'text/markdown', 'markdown'],
    ['change.patch', 'text/x-diff', 'diff'],
    ['trace.jsonl', 'application/x-ndjson', 'structured-data'],
    ['export.csv', 'text/csv', 'table'],
    ['jeu.gd', '', 'code'],
    ['project.godot', '', 'code'],
    ['export_presets.cfg', '', 'code'],
    ['flow.mmd', 'text/x-mermaid', 'diagram'],
    ['rapport.pdf', 'application/pdf', 'pdf'],
    ['note.docx', '', 'document'],
    ['slides.pptx', '', 'presentation'],
    ['budget.xlsx', '', 'spreadsheet'],
    ['analyse.ipynb', '', 'notebook'],
    ['voix.mp3', 'audio/mpeg', 'audio'],
    ['demo.mp4', 'video/mp4', 'video'],
    ['index.html', 'text/html', 'web'],
    ['bundle.zip', 'application/zip', 'archive'],
    ['scene.glb', 'model/gltf-binary', 'model3d'],
    ['inter.woff2', 'font/woff2', 'font'],
    ['outil.exe', 'application/x-msdownload', 'executable'],
    ['opaque.bin', 'application/octet-stream', 'binary']
  ])('classifies %s as %s', (name, mimeType, expected) => {
    expect(artifactKindFor(name, mimeType)).toBe(expected)
  })

  it('normalizes inline supplier output with stable provenance', () => {
    const [artifact] = normalizeProviderArtifacts(
      [
        {
          name: 'capture.png',
          mimeType: 'image/png',
          content: 'YWJj',
          encoding: 'base64'
        }
      ],
      { provider: 'codex', model: 'gpt-test', now: () => 123 }
    )

    expect(artifact).toMatchObject({
      name: 'capture.png',
      mimeType: 'image/png',
      kind: 'image',
      size: 3,
      createdAt: 123,
      encoding: 'base64',
      content: 'YWJj',
      source: { provider: 'codex', model: 'gpt-test' }
    })
    expect(artifact.id).toMatch(/^artifact-/)
  })

  it('keeps generated files inside the execution workspace and rejects traversal', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-artifacts-'))
    scratch.push(root)
    writeFileSync(join(root, 'report.md'), '# Preuve', 'utf8')

    const artifacts = normalizeProviderArtifacts(
      [{ path: 'report.md' }, { path: join(root, '..', 'outside.txt') }],
      { provider: 'claude', workspaceRoot: root, now: () => 456 }
    )

    expect(artifacts).toHaveLength(1)
    expect(artifacts[0]).toMatchObject({
      name: 'report.md',
      kind: 'markdown',
      path: join(root, 'report.md'),
      size: 8,
      source: { provider: 'claude', originalPath: join(root, 'report.md') }
    })
  })

  it('collects newly-created execution files without turning every source edit into an artifact', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-evidence-artifacts-'))
    scratch.push(root)
    writeFileSync(join(root, 'capture.png'), Buffer.from('png'))
    writeFileSync(join(root, 'existing.ts'), 'export {}', 'utf8')

    const artifacts = artifactsFromExecutionEvidence(
      [
        {
          type: 'file_change',
          kind: 'mutation',
          status: 'completed',
          ok: true,
          summary: 'files',
          workspaceRoot: root,
          paths: ['capture.png', 'existing.ts'],
          pathBaseFingerprints: { 'capture.png': null, 'existing.ts': 'tracked-before' }
        }
      ],
      { provider: 'codex', workspaceRoot: root, now: () => 789 }
    )

    expect(artifacts.map((artifact) => artifact.name)).toEqual(['capture.png'])
  })

  it('écarte les fichiers du projet avant de borner les cartes, sans perdre les exports', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-evidence-projet-'))
    scratch.push(root)
    mkdirSync(join(root, 'traductions'))
    const sources = [
      ...Array.from({ length: 32 }, (_, i) => `test_${i}.gd`),
      'project.godot',
      'export_presets.cfg',
      'traductions/interface.csv'
    ]
    const livraisons = ['export.csv', 'bilan.pdf']
    const paths = [...sources, ...livraisons]
    for (const path of paths) writeFileSync(join(root, path), 'test')
    const context = { provider: 'codex', workspaceRoot: root }
    const cartes = artifactsFromExecutionEvidence(
      [
        {
          type: 'file_change',
          kind: 'mutation',
          status: 'completed',
          ok: true,
          summary: 'files',
          paths,
          pathBaseFingerprints: { 'test_0.gd': null, 'traductions/interface.csv': 'avant' }
        }
      ],
      context
    )
    expect(cartes.map((carte) => carte.name)).toEqual(livraisons)
    expect(
      normalizeProviderArtifacts([{ path: 'traductions/interface.csv' }], context)
    ).toMatchObject([{ kind: 'table', name: 'interface.csv' }])
  })

  it('un fichier de CODE, même vu comme neuf, ne devient jamais une carte dans le fil', () => {
    // Constaté en usage : un `index.ts` de 119 Ko déversé au milieu de la conversation, parce qu'il
    // n'avait pas d'empreinte de base et passait donc pour un fichier neuf. Une carte sert à
    // REGARDER un livrable ; le code se lit en diff, dans Source control.
    const root = mkdtempSync(join(tmpdir(), 'autowin-evidence-code-'))
    scratch.push(root)
    writeFileSync(join(root, 'index.ts'), 'export const a = 1', 'utf8')
    writeFileSync(join(root, 'rapport.md'), '# rapport', 'utf8')
    writeFileSync(join(root, 'schema.png'), Buffer.from('png'))

    const artifacts = artifactsFromExecutionEvidence(
      [
        {
          type: 'file_change',
          kind: 'mutation',
          status: 'completed',
          ok: true,
          summary: 'files',
          workspaceRoot: root,
          paths: ['index.ts', 'rapport.md', 'schema.png'],
          pathBaseFingerprints: { 'index.ts': null, 'rapport.md': null, 'schema.png': null }
        }
      ],
      { provider: 'codex', workspaceRoot: root, now: () => 789 }
    )

    const noms = artifacts.map((artifact) => artifact.name)
    expect(noms).not.toContain('index.ts') // le code sort du fil
    expect(noms).toContain('schema.png') // un vrai livrable reste
    expect(noms).toContain('rapport.md') // une note produite reste
  })
})
