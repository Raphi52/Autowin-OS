import { mkdtempSync } from 'node:fs'
import * as fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  closeConvRun,
  createConvRun,
  noterAuJournal,
  populateConvRunSections,
  terminerLesRunMdEnAttente
} from './conv-runs'
import { mettreAJourPlanDuRun } from './plan-en-vagues'

/**
 * LA FIN D'UNE TÂCHE NE TIENT PAS LA FENÊTRE. Le RUN.md se relisait et se réécrivait en bloquant à chaque
 * étape et deux fois à la clôture : 50 s figées en deux jours, 29 s d'un coup (`gels.jsonl`, 2026-12-20).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    readFileSync: vi.fn(original.readFileSync),
    writeFileSync: vi.fn(original.writeFileSync)
  }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

function run(): string {
  const racine = mkdtempSync(join(tmpdir(), 'run-md-sans-gel-'))
  dossiers.push(racine)
  const chemin = createConvRun('conv-1', 'corrige le bouton', racine)
  vi.mocked(fs.readFileSync).mockClear()
  vi.mocked(fs.writeFileSync).mockClear()
  return chemin
}
const bloquants = (chemin: string): number =>
  [fs.readFileSync, fs.writeFileSync]
    .flatMap((f) => vi.mocked(f as typeof fs.readFileSync).mock.calls)
    .filter(([c]) => String(c) === chemin).length

const PHASES = [{ phase: 'build', text: '## Contraintes\nne rien casser\n\nle bouton marche' }]
const PLAN = [
  {
    role: 'decompose',
    plan: [
      { id: 'a', consigne: 'premier', deps: [] },
      { id: 'b', consigne: 'second', deps: ['a'] }
    ]
  }
] as never

describe('le RUN.md d’une tâche — sans gel', () => {
  it('se remplit et se clôt sans une lecture ni une écriture bloquante', async () => {
    const chemin = run()
    await populateConvRunSections(chemin, PHASES)
    await closeConvRun(chemin, 'green', 'Juge: validé')
    const md = await readFile(chemin, 'utf8')
    expect(md).toMatch(/^status: green/)
    expect(md).toContain('le bouton marche')
    expect(md).toContain('ne rien casser')
    expect(md).toContain('Juge: validé')
    expect(bloquants(chemin)).toBe(0)
  })

  it('des écritures lancées ensemble s’enchaînent : aucune n’efface l’autre', async () => {
    const chemin = run()
    await Promise.all([
      noterAuJournal(chemin, 'compte changé'),
      populateConvRunSections(chemin, PHASES),
      mettreAJourPlanDuRun(chemin, PLAN),
      closeConvRun(chemin, 'red', 'refusé')
    ])
    const md = await readFile(chemin, 'utf8')
    expect(md).toMatch(/^status: red/)
    for (const texte of ['compte changé', 'le bouton marche', '## Plan', 'refusé'])
      expect(md).toContain(texte)
    expect(bloquants(chemin)).toBe(0)
  })

  it('l’app se ferme juste après : la clôture atteint le disque', async () => {
    const chemin = run()
    void populateConvRunSections(chemin, PHASES)
    void closeConvRun(chemin, 'green', 'fini')
    terminerLesRunMdEnAttente()
    const md = fs.readFileSync(chemin, 'utf8')
    expect(md).toMatch(/^status: green/)
    expect(md).toContain('le bouton marche')
    // Ce qui était en route ne repasse pas par-dessus.
    await new Promise((r) => setTimeout(r, 80))
    expect(await readFile(chemin, 'utf8')).toBe(md)
  })
})
