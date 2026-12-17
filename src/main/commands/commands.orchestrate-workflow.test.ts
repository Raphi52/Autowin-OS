import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { seedDefaultWorkflows } from '../workflow/workflow-profiles'
import type { WorkflowRunOverride } from '../orchestration/orchestrator-contrats'
import { bilanSansManque } from '../__fixtures__/bilan-grow'
import { AppCommandBus } from './commands'

/**
 * LE WORKFLOW CRÉÉ SERT À LA DEMANDE QUI L'A FAIT NAÎTRE : `orchestrate` reçoit son identifiant et le
 * porte jusqu'au moteur. Sans l'argument, le choix automatique restait seul juge.
 */
type OsDouble = ConstructorParameters<typeof AppCommandBus>[0]
const CONV = { id: 'conv-1', title: 'T', messages: [], runPaths: [], createdAt: 1, updatedAt: 2 }
const GRAPHE = {
  entry: 'build-1',
  nodes: [
    { id: 'build-1', phase: 'build' },
    { id: 'judge-1', phase: 'judge' }
  ],
  edges: [{ from: 'build-1', to: 'judge-1', when: 'always' }]
}

function banc() {
  const runTask = vi.fn(async (...args: unknown[]) => ({
    task: String(args[0] ?? ''),
    gateBlocked: false,
    gateReasons: [],
    valid: true,
    costUsd: 0,
    result: '',
    phaseOutputs: []
  }))
  const os = {
    executionWorkspace: process.cwd(),
    conversations: {
      get: (id: string) => (id === CONV.id ? CONV : undefined),
      listAvecMessages: () => [CONV],
      listAvecTexte: () => [CONV],
      attachRun: () => CONV
    },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 }),
    runTask
  } as unknown as OsDouble
  const bus = new AppCommandBus(os, () => {})
  const pilote = (): WorkflowRunOverride | undefined =>
    (
      runTask.mock.calls[0]?.find(
        (a) => typeof a === 'object' && a !== null && 'workspace' in a
      ) as { workflowOverride?: WorkflowRunOverride } | undefined
    )?.workflowOverride
  return { bus, runTask, pilote }
}

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'orchestrate-workflow-'))
  configureAutowinAppDataBase(racine)
  seedDefaultWorkflows()
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true })
})

describe('orchestrate — argument workflow', () => {
  it('joue le workflow que l’agent vient de créer', async () => {
    const { bus, pilote } = banc()
    const cree = await bus.exec(
      'workflows',
      {
        nom: 'Export comptable',
        description: 'Un export de données comptables à produire puis à faire relire.',
        graphe: GRAPHE,
        consignes: { build: 'Total de contrôle obligatoire.' }
      },
      CONV.id
    )
    const id = (cree as { data: { cree: string } }).data.cree
    await bus.exec('orchestrate', { task: 'corrige la typo', workflow: id }, CONV.id)

    expect(pilote()).toMatchObject({ explicit: true, identity: { name: 'Export comptable' } })
    expect(pilote()?.graph?.nodes.map((n) => n.phase)).toEqual(['build', 'judge'])
    expect(pilote()?.instructionFor?.('build')?.text).toBe('Total de contrôle obligatoire.')
  })

  it('un identifiant inconnu : rien ne part, l’erreur donne les vrais identifiants', async () => {
    const { bus, runTask } = banc()
    const r = await bus.exec(
      'orchestrate',
      { task: 'corrige la typo', workflow: 'nexiste-pas' },
      CONV.id
    )
    expect(r).toMatchObject({ ok: false, error: expect.stringContaining('correctif') })
    expect(runTask).not.toHaveBeenCalled()
  })

  it('sans l’argument, le choix automatique garde la main', async () => {
    const { bus, runTask, pilote } = banc()
    await bus.exec('orchestrate', { task: 'corrige la typo' }, CONV.id)
    expect(runTask).toHaveBeenCalledOnce()
    expect(pilote()).toBeUndefined()
  })
})

describe('orchestrate — ajout de grow', () => {
  it('le travail reçoit ce que grow vient de créer, même pour une demande courte', async () => {
    const { bus, runTask } = banc()
    const bilan = { ...bilanSansManque(), retenu: 'un script : scripts/tri-rapide.mjs' }
    expect(await bus.exec('grow_bilan', bilan, CONV.id)).toMatchObject({ ok: true })
    await bus.exec('orchestrate', { task: 'corrige la typo' }, CONV.id)

    const recu = runTask.mock.calls[0]?.filter((a) => typeof a === 'string').join('\n')
    expect(recu).toContain('scripts/tri-rapide.mjs')
    // Transmis en contexte : la tâche reste celle de l'utilisateur, sans obligation ajoutée.
    expect(runTask.mock.calls[0]?.[0]).not.toContain('tri-rapide')
  })

  it('rien de créé : le travail reçoit quand même ce que grow a repéré', async () => {
    const { bus, runTask } = banc()
    const { constats } = bilanSansManque()
    const bilan = {
      constats: { ...constats, controle: 'existe : ChatView.conv-id.test.tsx teste déjà la copie' },
      retenu: 'Grow : aucun manque observé'
    }
    // Rien n'est à créer : l'agent ne doit pas être envoyé créer « aucun manque observé ».
    expect(await bus.exec('grow_bilan', bilan, CONV.id)).toMatchObject({
      ok: true,
      data: { suite: 'Traite la demande.' }
    })
    await bus.exec('orchestrate', { task: 'corrige la typo' }, CONV.id)

    const recu = runTask.mock.calls[0]?.filter((a) => typeof a === 'string').join('\n')
    expect(recu).toContain('ChatView.conv-id.test.tsx')
    expect(runTask.mock.calls[0]?.[0]).not.toContain('ChatView.conv-id.test.tsx')
  })
})
