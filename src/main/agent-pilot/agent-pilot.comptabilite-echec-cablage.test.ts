import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { Message, SendResult } from '../providers/types'
import { AgentPilot, type PilotEvent } from './agent-pilot'

/**
 * UN TRAVAIL VERT MIS DE CÔTÉ N'EST PAS COMPTÉ COMME UN ÉCHEC DU TOUR.
 *
 * La comptabilité d'échec lisait le prédicat d'AFFICHAGE (« est-ce livré ? ») : un run vert dont la
 * publication est retenue devenait un échec, et l'agent repartait réparer ce qui n'avait pas cassé.
 * Le tour est joué : son bilan `echecs-abandonnes`, émis à la fin, dit ce qu'il a compté.
 */
let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'comptabilite-echec-'))
  configureAutowinAppDataBase(racine)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  supprimerArbre(racine)
})

const VERT = {
  status: 'succeeded',
  valid: true,
  gateBlocked: false,
  reused: false,
  result: 'Travail fait.'
}

/** Le tour lance un run qui rend `issue`, puis conclut ; rend les échecs qu'il a comptés. */
async function echecsComptes(issue: Record<string, unknown>): Promise<string[]> {
  const reponses = [
    'Je lance.<cmd>{"name":"orchestrate","args":{"task":"corrige a.ts"}}</cmd>',
    '✅ Fait.\n📍 Maintenant : vert.\n⏳ Reste à faire : rien.\n👉 Recommandé : rien.'
  ]
  const exec = vi.fn(async (nom: string) => ({
    ok: true,
    data: nom === 'orchestrate' ? issue : undefined
  }))
  const pilote = new AgentPilot(
    {
      send: async () => ({ text: reponses.shift() ?? '', sessionId: 'sess' }) as SendResult,
      describePrompt: () => ({ provider: 'claude', messages: [], transport: 't' })
    } as never,
    { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as never,
    {
      catalog: () => [{ name: 'orchestrate', args: { task: '' }, description: 'lance un run' }],
      snapshotForPrompt: async () => ({ tab: 'chat' }),
      exec
    } as never
  )
  const evenements: PilotEvent[] = []
  const historique: Message[] = [{ role: 'user', content: 'corrige a.ts' }]
  await pilote.chat(historique, (e) => evenements.push(e), undefined, 8, 'conv-run')
  // Sans run réellement lancé, « aucun échec » ne prouverait rien.
  expect(exec.mock.calls.map(([nom]) => nom)).toContain('orchestrate')
  return evenements
    .filter((e) => e.kind === 'echecs-abandonnes')
    .flatMap((e) => (e.data as { cible: string }[]).map(({ cible }) => cible.split('::')[0]!))
}

describe('la comptabilité d’échec d’un run, jouée dans un tour', () => {
  it('un run vert mis de côté exprès n’est pas un échec', async () => {
    const retenu = { runId: 'run-x', path: '/w/run-x', files: ['src/a.ts'] }
    expect(await echecsComptes({ ...VERT, retainedWorkspace: retenu })).toEqual([])
  })

  it('un run livré non plus', async () => {
    expect(await echecsComptes(VERT)).toEqual([])
  })

  it('jumeau — un run refusé par le juge en est un', async () => {
    expect(await echecsComptes({ ...VERT, valid: false })).toEqual(['orchestrate'])
  })
})
