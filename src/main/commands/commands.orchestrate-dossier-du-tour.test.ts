import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { AppCommandBus } from './commands'
import { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import { tacheDeJugementDuPlan } from '../orchestration/jugement-du-plan'
import { jugerPlan } from './jugement-plan'

/**
 * UN RUN PART DANS LE DOSSIER DE SA CONVERSATION (2026-09-17).
 *
 * La correction du 2026-09-16 (`commands.dossier-du-tour.test.ts`) n'avait rebranche que les
 * COMMANDES du tour (`create_file`, `read_file`, `delete_file`, `verify`...). Le chemin
 * `orchestrate` etait reste sur l'ancien monde : `runTask` n'avait AUCUN parametre de dossier, donc
 * l'orchestrateur lisait `deps.executionWorkspace` -- la valeur figee au demarrage de l'app
 * (`os.ts`, `resolveExecutionWorkspace()`), impossible a changer sans redemarrer.
 *
 * MESURE QUI A FAIT ECRIRE CE TEST : une demande visant explicitement `D:/ContosoV3Desktop`
 * a produit un run qui a analyse `D:/AutoWinOS` et rendu un livrable hors sujet. 11,65 $ perdus,
 * et aucun signal a l'utilisateur.
 *
 * ENTREE QUI DOIT FAIRE ECHOUER CE TEST SI LA CORRECTION EST FAUSSE : une conversation rangee sur
 * le dossier B pendant que le dossier global vaut A. Rien dans l'appel `orchestrate` ne nomme de
 * dossier -- c'est donc le seul cas ou le rangement decide. Si le bus retombe sur le global, le
 * `workspace` recu par `runTask` vaut A et l'assertion tombe.
 */
function espace(prefixe: string): string {
  return resolve(mkdtempSync(join(tmpdir(), `autowin-${prefixe}-`)))
}

type OsDouble = ConstructorParameters<typeof AppCommandBus>[0]

/** Index du dernier parametre de `runTask` (`runOptions`), signature positionnelle. */
const INDEX_RUN_OPTIONS = 17

function osQuiCaptureLeDossier(
  global: string,
  projectPath: string | undefined,
  vus: { workspace?: string; jugementPlan?: string; instantane?: string },
  depot?: string
): OsDouble {
  const conversation = {
    id: 'conv-1',
    title: 'fil',
    category: 'claude',
    provider: 'claude',
    messages: [],
    runPaths: [],
    ...(depot ? { copieDuFil: { chemin: projectPath, depot } } : {}),
    createdAt: 1,
    updatedAt: 2,
    projectPath
  }
  return {
    executionWorkspace: global,
    conversations: {
      get: (id: string) => (id === 'conv-1' ? conversation : undefined),
      listAvecMessages: () => [conversation],
      listAvecTexte: () => [conversation],
      attachRun: () => ({ id: 'conv-1', runPaths: [] })
    },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 }),
    captureOrchestrationRuntime: () => ({ roles: {}, phaseFanOut: {}, judgeFanOut: [] }),
    listBrains: () => [],
    loadBrainGraph: () => ({ nodes: [], links: [] }),
    chat: async () => ({ text: '', provider: 'claude', systemInjected: false }),
    runTask: async (...args: unknown[]) => {
      Object.assign(vus, args[INDEX_RUN_OPTIONS])
      vus.instantane = (args[14] as { jugementPlan?: string })?.jugementPlan
      return {
        ...(vus.jugementPlan === 'final' ? { verdictDuJuge: { valide: true } } : {}),
        task: String(args[0] ?? ''),
        gateBlocked: false,
        gateReasons: [],
        valid: true,
        costUsd: 0,
        result: '',
        phaseOutputs: []
      }
    }
  } as unknown as OsDouble
}

describe('orchestrate — modèle transmis à runTask depuis un fil Gemini', () => {
  const gemini = { provider: 'agy', model: 'gemini', reasoningEffort: 'high' } as const
  const codex = { provider: 'codex', model: 'gpt' }
  const impose = { provider: 'grok', model: 'imposé' }
  const retire = { provider: 'codex', model: 'retiré' }

  it.each([
    { sousAgents: undefined, externe: undefined, attendu: gemini },
    { sousAgents: codex, externe: undefined, attendu: codex },
    { sousAgents: codex, externe: impose, attendu: impose },
    { sousAgents: retire, externe: undefined, attendu: undefined }
  ])('sous-agents $sousAgents, choix externe $externe', async ({ sousAgents, externe, attendu }) => {
    const os = osQuiCaptureLeDossier(espace('modeles'), undefined, {})
    const fil = os.conversations.get('conv-1')!
    fil.modeleChoisi = gemini
    fil.modeleSousAgents = sousAgents
    os.roles.getCatalog = () => [gemini, codex].map(({ provider, model }) => ({
      id: `${provider}/${model}`,
      provider,
      model,
      label: model,
      reasoningEfforts: ['high'],
      defaultReasoningEffort: 'high'
    }))
    const lancer = vi.spyOn(os, 'runTask')
    const annoncer = vi.fn()
    os.conversations.append = annoncer
    const bus = new AppCommandBus(os, () => {})
    const resultat = await bus.exec('orchestrate', { task: '/build une typo' }, fil.id, externe, 'tour')
    expect(resultat.ok, resultat.error).toBe(true)
    expect(lancer).toHaveBeenCalledTimes(1)
    expect(lancer.mock.calls[0][8]).toEqual(attendu)
    if (sousAgents === retire) {
      expect(annoncer).toHaveBeenCalledWith(fil.id, expect.objectContaining({
        role: 'assistant',
        content: expect.stringMatching(/retiré.*disponible.*défaut/)
      }))
      expect(annoncer.mock.invocationCallOrder[0]).toBeLessThan(lancer.mock.invocationCallOrder[0])
    } else expect(annoncer).not.toHaveBeenCalled()
  })
})

describe('orchestrate — le run part dans le dossier range sur la conversation', () => {
  it('réserve le contrôle local au tour en cours du lot, sans option accessible au modèle', async () => {
    const vus: { jugementPlan?: string; instantane?: string } = {}
    const bus = new AppCommandBus(osQuiCaptureLeDossier(espace('lot'), undefined, vus), () => {})
    const coord = new CoordinateurDesPlans({
      creerFil: () => 'conv-1',
      lancer: async () => ({ ok: true, turnId: 'tour-du-lot' }),
      tourActif: () => false,
      existe: () => true,
      ecrire: () => {},
      stockage: { lire: () => '', ecrire: () => {} }
    })
    bus.plansDeLots = coord
    const demande = { task: '/build corrige la typo', jugementPlan: 'lot' }
    await bus.exec('orchestrate', demande, 'conv-1')
    expect(vus.jugementPlan).toBeUndefined()
    const critere = 'les tests de la correction passent'
    await coord.outil('chef', { plan: { lots: [
      { demande: demande.task, critere }, { demande: '/build suite', critere, apres: [1] }
    ] } })
    await bus.exec('orchestrate', demande, 'conv-1', undefined, 'autre-tour')
    expect(vus.jugementPlan).toBeUndefined()
    const lot = await bus.exec('orchestrate', demande, 'conv-1', undefined, 'tour-du-lot')
    expect(vus.jugementPlan).toBe('lot')
    expect(vus.instantane).toBe('lot')
    expect(lot.data).toMatchObject({ controleDuLot: true })
    expect(lot.data).not.toHaveProperty('verdictDuJuge')
    await coord.surFinDeTour('conv-1', { ok: false, tour: 'tour-du-lot' })
    delete vus.jugementPlan
    await bus.exec('orchestrate', demande, 'conv-1')
    expect(vus.jugementPlan).toBeUndefined()
  })

  it('juge les deux lots dans le dépôt commun, même si le chef a une copie plus ancienne', async () => {
    const depot = espace('reuni')
    const vus: { workspace?: string; jugementPlan?: string; instantane?: string } = {}
    const os = osQuiCaptureLeDossier(espace('global'), espace('chef'), vus, depot)
    const bus = new AppCommandBus(os, () => {})
    const lancements: string[] = []
    let fils = 0
    const coord = new CoordinateurDesPlans({
      creerFil: () => `lot-${++fils}`,
      lancer: async (fil) => {
        lancements.push(fil)
        return { ok: true }
      },
      tourActif: () => false,
      existe: () => true,
      ecrire: () => {},
      stockage: { lire: () => '', ecrire: () => {} },
      jugerPlan: (plan) => jugerPlan(bus, plan.chef, tacheDeJugementDuPlan(plan))
    })
    bus.plansDeLots = coord
    const critere = 'les deux écrans sont accessibles'
    await coord.outil('conv-1', { plan: { lots: [
      { demande: 'Ajoute une liste', critere },
      { demande: 'Ouvre le détail depuis la liste', critere, apres: [1] }
    ] } })
    await coord.surFinDeTour('lot-1', { ok: true, orchestrationReussie: true })
    expect(vus.jugementPlan).toBeUndefined()
    await coord.surFinDeTour('lot-2', { ok: true, orchestrationReussie: true })
    expect(lancements).toEqual(['lot-1', 'lot-2'])
    expect(vus).toMatchObject({ workspace: depot, jugementPlan: 'final', instantane: 'final' })
    expect(coord.plans()[0]).toMatchObject({ statut: 'termine', jugementFinal: { etat: 'accepte' } })
  })

  it('transmet le dossier de la conversation, pas le dossier global fige au demarrage', async () => {
    const global = espace('global')
    const projet = espace('projet')
    const vus: { workspace?: string } = {}
    const bus = new AppCommandBus(osQuiCaptureLeDossier(global, projet, vus), () => {})

    await bus.exec('orchestrate', { task: '/build corrige la typo' }, 'conv-1')

    expect(vus.workspace).toBe(projet)
    expect(vus.workspace).not.toBe(global)
  })

  it('conversation rangee sur un LIBELLE (categorie) → repli sur le dossier global', async () => {
    const global = espace('global')
    const vus: { workspace?: string } = {}
    const bus = new AppCommandBus(osQuiCaptureLeDossier(global, 'Fiches Team', vus), () => {})

    await bus.exec('orchestrate', { task: '/build corrige la typo' }, 'conv-1')

    expect(vus.workspace).toBe(global)
  })

  it('conversation NON rangee → repli sur le dossier global, comportement inchange', async () => {
    const global = espace('global')
    const vus: { workspace?: string } = {}
    const bus = new AppCommandBus(osQuiCaptureLeDossier(global, undefined, vus), () => {})

    await bus.exec('orchestrate', { task: '/build corrige la typo' }, 'conv-1')

    expect(vus.workspace).toBe(global)
  })
})
