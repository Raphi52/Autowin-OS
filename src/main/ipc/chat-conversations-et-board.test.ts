import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { registerConversationsIpc } from './conversations'
import { registerConversationsEtBoardIpc } from './chat-conversations-et-board'

/** LES CANAUX DES FILS, branchement joué : chaque famille voisine est fausse, ce qu'on lui confie est appelé. */
type Deps = Parameters<typeof registerConversationsIpc>[0]
const d = vi.hoisted(() => ({ deps: undefined as unknown }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  app: { once: vi.fn(), getPath: () => 'profil', on: vi.fn() },
  BrowserWindow: class {},
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => 'donnees'
}))
vi.mock('./conversations', () => ({
  registerConversationsIpc: (deps: unknown) => void (d.deps = deps)
}))
vi.mock('./carte-des-besoins', () => ({ registerCarteDesBesoinsIpc: () => ({}) }))
vi.mock('./quartier-presence', () => ({ registerQuartierPresenceIpc: vi.fn() }))
vi.mock('./fils-partages', () => ({ registerFilsPartagesIpc: vi.fn() }))
vi.mock('./demandes-entre-postes', () => ({ registerDemandesEntrePostesIpc: vi.fn() }))
vi.mock('./langue', () => ({ registerLangueIpc: vi.fn() }))
vi.mock('./capture-element', () => ({ registerCaptureElementIpc: vi.fn() }))
vi.mock('./chat-artifacts', () => ({ registerChatArtifactsIpc: vi.fn() }))
vi.mock('../mascotte/quartier-presence', async (importer) => ({
  ...(await importer<typeof import('../mascotte/quartier-presence')>()),
  creerPublicationDeLaPresence: () => ({})
}))
vi.mock('../board/ecarts-des-fiches', async (importer) => ({
  ...(await importer<typeof import('../board/ecarts-des-fiches')>()),
  creerMesureDesEcarts: () => ({ planifier: vi.fn() })
}))

function monter(repriseDesFilsActive = true) {
  const replanifier = vi.fn()
  const ctx = {
    agentModels: ['du cache'],
    agentModelsReady: Promise.resolve(),
    appDataRoot: 'racine',
    corbeilleDesConversations: { lire: vi.fn() },
    fichesDeDemande: {},
    repriseDesFilsActive,
    os: { conversations: { archivesChargees: new Promise(() => undefined) } }
  }
  const suiviDesFilsCoupes: { reprise?: unknown } = {}
  registerConversationsEtBoardIpc(ctx as never, { suiviDesFilsCoupes, suiviDesPlans: {} } as never)
  // Le suivi naît APRÈS l'enregistrement des canaux : il doit être relu, pas copié.
  suiviDesFilsCoupes.reprise = { replanifier }
  return { ctx, replanifier, deps: d.deps as Deps }
}
beforeEach(() => {
  d.deps = undefined
})

describe('ce que reçoivent les canaux des fils', () => {
  it('la découverte des modèles à attendre, et le catalogue vivant', () => {
    const { ctx, deps } = monter()
    expect(deps.agentModelsReady).toBe(ctx.agentModelsReady)
    ctx.agentModels = ['découvert']
    expect(deps.lireModeles!()).toEqual(['découvert'])
  })

  it('les copies de « revenir à ce tour » dans les données de l’app, jamais dans le dépôt', () => {
    expect(monter().deps.dossierDesRetours()).toBe(join('donnees', 'retours-de-tour'))
  })

  it.each([
    ['réactiver un fil relit les fils coupés par le quota', true, 1],
    ['sauf dans une instance de test', false, 0]
  ])('%s', (_cas, active, fois) => {
    const { deps, replanifier } = monter(active)
    deps.relireLesFilsCoupes!()
    expect(replanifier).toHaveBeenCalledTimes(fois)
  })
})
