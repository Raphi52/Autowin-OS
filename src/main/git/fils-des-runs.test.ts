import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { filsDesRunsSurDisque } from './fils-des-runs'
import { classerCommitLocal } from './git-apres-fil'

const racine = mkdtempSync(join(tmpdir(), 'aos-fils-des-runs-'))
afterAll(async () => {
  await attendreFichier()
  rmSync(racine, { recursive: true, force: true })
})

const classer = (chemin: string, interdit?: string): string =>
  classerCommitLocal(
    { sha: 'a'.repeat(40), sujet: 'agent run-1-1: /build Corrige', parents: 1 },
    {
      filDuRun: filsDesRunsSurDisque(chemin).fil,
      publiable: (fil) => fil !== interdit,
      planEnCours: () => false
    }
  )

describe('filsDesRunsSurDisque', () => {
  it('retrouve le fil d’un agent fini après un redémarrage, et son interdiction', async () => {
    const chemin = join(racine, 'liens.json')
    expect(classer(chemin)).toBe('non')
    filsDesRunsSurDisque(chemin).noter([
      { agentId: 'run-1-1', conversationId: 'conv-7' },
      { agentId: 'run-sans-fil-1' }
    ])
    await attendreFichier(chemin)
    expect(JSON.parse(readFileSync(chemin, 'utf8'))).toEqual([['run-1-1', 'conv-7']])
    expect(classer(chemin)).toBe('oui')
    expect(classer(chemin, 'conv-7')).toBe('non')
  })

  it('un run sorti de l’activité garde son lien', () => {
    const registre = filsDesRunsSurDisque(join(racine, 'sorti.json'))
    registre.noter([{ agentId: 'run-1-1', conversationId: 'conv-7' }])
    registre.noter([{ agentId: 'run-2-1', conversationId: 'conv-8' }])
    expect([registre.fil('run-1-1'), registre.fil('run-2-1')]).toEqual(['conv-7', 'conv-8'])
  })

  it.each(['{ coupé', '{"run-1-1":"conv-7"}', '[["run-1-1"],["run-1-1",7]]'])(
    'illisible ou déformé, il ne rattache rien : %s',
    (contenu) => {
      const chemin = join(racine, `casse-${contenu.length}.json`)
      writeFileSync(chemin, contenu)
      expect(classer(chemin)).toBe('non')
    }
  )
})
