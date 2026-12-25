import { describe, expect, it } from 'vitest'
import { consigneDuTravailGarde, travailGardeDuFil } from './plan-de-lots-travail-garde'
import type { WorktreeAgentActivity } from './worktree-activity-model'

const run = (patch: Partial<WorktreeAgentActivity> = {}): WorktreeAgentActivity => ({
  agentId: 'run-a-1',
  agentName: 'Agent',
  state: 'conflict',
  files: [],
  startedAtMs: 100,
  conversationId: 'conv-lot',
  worktreePath: 'D:/copies/run-a-1',
  worktreeAvailable: true,
  publication: 'blocked',
  ...patch
})

describe('le travail d’avant d’un lot relancé', () => {
  it('conflit : donne la copie du run et le fichier en cause', () => {
    const garde = travailGardeDuFil([run({ conflictFile: 'src/a.cs' })], 'conv-lot')
    expect(garde).toEqual({ run: 'run-a-1', dossier: 'D:/copies/run-a-1', conflit: 'src/a.cs' })
    const texte = consigneDuTravailGarde(garde!)
    expect(texte).toMatch(/^NE REPARS PAS DE ZÉRO/)
    expect(texte).toContain('D:/copies/run-a-1')
    expect(texte).toContain('src/a.cs')
  })

  it('copie déjà rangée : donne sa branche de secours', () => {
    const garde = travailGardeDuFil(
      [run({ worktreeAvailable: false, travailNonPublie: true })],
      'conv-lot'
    )
    expect(garde).toEqual({ run: 'run-a-1' })
    expect(consigneDuTravailGarde(garde!)).toContain('git merge autowin/recovery/run-a-1')
  })

  it.each([
    ['aucun essai d’avant', []],
    ['l’essai d’un autre fil', [run({ conversationId: 'conv-autre' })]],
    ['un travail entré', [run({ publication: 'complete', state: 'merged' })]],
    ['une copie rangée sans travail connu', [run({ worktreeAvailable: false })]],
    [
      'un premier essai refusé, puis un second entré',
      [run(), run({ agentId: 'run-b-1', startedAtMs: 200, publication: 'published' })]
    ]
  ])('ne dit rien pour %s', (_cas, activites) => {
    expect(travailGardeDuFil(activites as WorktreeAgentActivity[], 'conv-lot')).toBeUndefined()
  })
})
