import { mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { OrchestrationRunState } from '../runs/orchestration-state'
import { AutowinOS } from './os'

/**
 * LANCER UNE TÂCHE NE TIENT PAS LA FENÊTRE. Chercher si elle reprend un travail interrompu relisait tous
 * les points de reprise en bloquant, un fichier par run : 5,1 s d'un coup (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

function banc(): { racine: string; os: AutowinOS } {
  const racine = mkdtempSync(join(tmpdir(), 'reprises-du-lancement-'))
  dossiers.push(racine)
  const etat: OrchestrationRunState = {
    runId: 'run-1',
    task: 'corrige le bouton',
    conversationId: 'conv-1',
    turnId: 'tour-1',
    phaseOutputs: [{ phase: 'build' as never, text: 'livrable' }],
    startedAt: Date.now(),
    updatedAt: Date.now()
  }
  writeFileSync(join(racine, 'run-1.json'), JSON.stringify(etat))
  // Les seules parties de l'app que ces lectures touchent : son dossier et ses runs vivants.
  const os = Object.assign(Object.create(AutowinOS.prototype) as AutowinOS, {
    orchestrationStateRoot: racine,
    liveOrchestrationRunIds: new Set(['run-1'])
  })
  vi.mocked(fs.readFileSync).mockClear()
  return { racine, os }
}

describe('les points de reprise au lancement d’une tâche — sans gel', () => {
  it('se retrouvent sans une lecture bloquante', async () => {
    const { racine, os } = banc()
    expect((await os.resumableOrchestrationForTask('corrige le bouton', 'conv-1'))?.runId).toBe(
      'run-1'
    )
    expect(await os.liveOrchestrationForTurn('conv-1', 'tour-1')).toBe('run-1')
    expect((await os.resumableOrchestrationsHorsFil()).map((s) => s.runId)).toEqual(['run-1'])
    await os.acquiredAnalysisForConversation('autre demande', 'conv-1', Date.now(), {
      workspace: racine
    })
    const lus = vi.mocked(fs.readFileSync).mock.calls.map(([chemin]) => String(chemin))
    expect(lus.filter((chemin) => chemin.startsWith(racine))).toEqual([])
  })
})
