import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { AppCommandBus, type AppEvent } from '../commands/commands'
import {
  loadWorkflowProfiles,
  seedDefaultWorkflows,
  upsertWorkflowProfile
} from './workflow-profiles'
import { catalogueDesWorkflows, creerWorkflow } from './workflow-creation'
import { overrideParId } from './workflow-run-override'

/**
 * UN AGENT CRÉE UN WORKFLOW (skill `grow`). Avant, seule la vue Workflows en écrivait : le moteur
 * savait composer un graphe pour UN run, puis le jetait. Le vrai fichier de workflows est écrit et
 * relu ici, dans un dossier de données temporaire.
 */
const GRAPHE = {
  entry: 'think-1',
  nodes: [
    { id: 'think-1', phase: 'think' },
    { id: 'build-1', phase: 'build' },
    { id: 'judge-1', phase: 'judge' }
  ],
  edges: [
    { from: 'think-1', to: 'build-1', when: 'always' },
    { from: 'build-1', to: 'judge-1', when: 'always' },
    { from: 'judge-1', to: 'build-1', when: 'red', maxTraversals: 1 }
  ]
}
const DEMANDE = {
  nom: 'Migration de base',
  description:
    'Une migration de schéma SQL : lire le schéma réel avant d’écrire, puis faire juger.',
  graphe: GRAPHE,
  consignes: { build: 'Écris la migration ET son retour arrière.' }
}

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'workflow-creation-'))
  configureAutowinAppDataBase(racine)
  seedDefaultWorkflows()
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true })
})

describe('creerWorkflow', () => {
  it('écrit le workflow dans le catalogue, relu tel quel, sans changer le workflow actif', () => {
    const avant = loadWorkflowProfiles()
    const cree = creerWorkflow(DEMANDE)

    expect(cree.id).toBe('migration-de-base')
    const apres = loadWorkflowProfiles()
    expect(apres.profiles).toHaveLength(avant.profiles.length + 1)
    expect(apres.activeId).toBe(avant.activeId)
    const relu = apres.profiles.find((p) => p.id === cree.id)
    expect(relu?.graph?.nodes.map((n) => n.phase)).toEqual(['think', 'build', 'judge'])
    expect(relu?.instructions).toEqual({ mode: 'append', perPhase: DEMANDE.consignes })
  })

  it('garde l’équipe posée sur une étape (famille « equipe » de grow)', () => {
    const agents = [
      { provider: 'claude', model: 'opus-5' },
      { provider: 'codex', model: 'gpt-6' }
    ]
    const nodes = GRAPHE.nodes.map((n) => (n.id === 'judge-1' ? { ...n, agents } : n))
    const { id } = creerWorkflow({ ...DEMANDE, graphe: { ...GRAPHE, nodes } })
    const relu = loadWorkflowProfiles().profiles.find((p) => p.id === id)
    expect(relu?.graph?.nodes.find((n) => n.id === 'judge-1')?.agents).toEqual(agents)
  })

  it('accepte le graphe en texte JSON (commande écrite en texte)', () => {
    const cree = creerWorkflow({ ...DEMANDE, graphe: JSON.stringify(GRAPHE) })
    expect(loadWorkflowProfiles().profiles.some((p) => p.id === cree.id)).toBe(true)
  })

  it.each([
    ['sans nom', { ...DEMANDE, nom: ' ' }, /nom/],
    ['description trop courte', { ...DEMANDE, description: 'court' }, /description/],
    ['sans graphe', { ...DEMANDE, graphe: undefined }, /graphe/],
    [
      'retour sans limite',
      {
        ...DEMANDE,
        graphe: {
          ...GRAPHE,
          edges: [...GRAPHE.edges.slice(0, 2), { from: 'judge-1', to: 'build-1', when: 'red' }]
        }
      },
      /limite/
    ],
    [
      'étape inconnue',
      {
        ...DEMANDE,
        graphe: { entry: 'x-1', nodes: [{ id: 'x-1', phase: 'etape-inexistante' }], edges: [] }
      },
      /etape-inexistante/
    ],
    ['consigne pour une étape absente', { ...DEMANDE, consignes: { clean: 'Range.' } }, /clean/]
  ])('refuse %s, et n’écrit rien', (_cas, demande, motif) => {
    const avant = loadWorkflowProfiles().profiles.length
    expect(() => creerWorkflow(demande)).toThrow(motif)
    expect(loadWorkflowProfiles().profiles).toHaveLength(avant)
  })

  it('refuse un doublon, par le nom ou par le contenu, en nommant celui qui existe', () => {
    creerWorkflow(DEMANDE)
    expect(() => creerWorkflow({ ...DEMANDE, nom: 'MIGRATION de basé' })).toThrow(
      /migration-de-base/
    )
    // Même enchaînement, mêmes consignes, autres identifiants de nœuds : rien de neuf.
    const renomme = JSON.parse(
      JSON.stringify(GRAPHE).replaceAll('build-1', 'b').replaceAll('think-1', 't')
    )
    expect(() => creerWorkflow({ ...DEMANDE, nom: 'Autre nom', graphe: renomme })).toThrow(
      /migration-de-base/
    )
  })

  it('le catalogue nomme les workflows livrés et celui qui vient d’être créé', () => {
    creerWorkflow(DEMANDE)
    const ids = catalogueDesWorkflows().map((w) => w.id)
    expect(ids).toEqual(expect.arrayContaining(['correctif', 'feature', 'migration-de-base']))
  })
})

describe('un workflow créé sert tout de suite', () => {
  it('overrideParId le rend prêt à piloter un run, consignes comprises', () => {
    const { id } = creerWorkflow(DEMANDE)
    const pilote = overrideParId(id)
    expect(pilote.explicit).toBe(true)
    expect(pilote.identity?.name).toBe('Migration de base')
    expect(pilote.graph?.entry).toBe('think-1')
    expect(pilote.instructionFor?.('build')?.text).toBe(DEMANDE.consignes.build)
  })

  it('un identifiant inconnu est refusé en donnant les identifiants réels', () => {
    expect(() => overrideParId('nexiste-pas')).toThrow(/nexiste-pas[\s\S]*correctif/)
  })

  it('un workflow désactivé dans la vue ne peut pas être lancé par l’agent', () => {
    const { id } = creerWorkflow(DEMANDE)
    const fichier = loadWorkflowProfiles()
    const profil = fichier.profiles.find((p) => p.id === id)!
    expect(() =>
      overrideParId(id, upsertWorkflowProfile(fichier, { ...profil, enabled: false }))
    ).toThrow(/désactivé/)
  })
})

describe('commande workflows', () => {
  it('crée, prévient la vue Workflows, et liste sans argument', async () => {
    const evenements: AppEvent[] = []
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const bus = new AppCommandBus({ onInterfaceChange: vi.fn() } as any, (e) => evenements.push(e))

    const cree = await bus.exec('workflows', { action: 'creer', ...DEMANDE }, 'conv-1')
    expect(cree).toMatchObject({ ok: true, data: { cree: 'migration-de-base' } })
    expect(evenements).toContainEqual({ type: 'refresh', scope: 'workflows' })

    const liste = await bus.exec('workflows', {}, 'conv-1')
    expect(JSON.stringify(liste)).toContain('migration-de-base')
  })
})
