import { beforeEach, describe, expect, it, vi } from 'vitest'
import { promesseOuverte } from '../../shared/promesse-ouverte'
import { demarrerLeDispatchEtLaVeille } from './chat-veille'

/**
 * LES FILS COUPÉS PAR LE QUOTA, branchement joué. Quand et quoi reprendre :
 * `reprise-fil-apres-quota.test.ts`.
 */
interface Reprise {
  lancerTour: (id: string, messages: unknown[]) => Promise<unknown>
  mettreEnFile: (tache: () => Promise<void>) => Promise<void>
  filOccupe: (id: string) => boolean
  filDansUnPlan: (id: string) => boolean
  filsAvecRunAReprendre: () => Set<string>
  reveilAutorise: (provider: string) => boolean
}
const d = vi.hoisted(() => ({ deps: undefined as unknown, replanifier: vi.fn() }))
vi.mock('@electron-toolkit/utils', () => ({ is: { dev: false } }))
vi.mock('electron', () => ({
  BrowserWindow: class {},
  app: { getPath: () => 'profil', commandLine: { getSwitchValue: () => '' }, on: vi.fn() },
  ipcMain: { handle: vi.fn(), on: vi.fn() }
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  ensureAutowinAppData: () => 'donnees'
}))
vi.mock('../veille/veille-ipc', () => ({ registerVeilleIpc: vi.fn() }))
vi.mock('../chat/reprise-fil-apres-quota', async (importer) => ({
  ...(await importer<typeof import('../chat/reprise-fil-apres-quota')>()),
  creerRepriseDesFils: (deps: unknown) => {
    d.deps = deps
    return { replanifier: d.replanifier }
  }
}))

function monter(repriseDesFilsActive = true) {
  const journal: string[] = []
  const quandReveilChange = vi.fn<(ecouteur: () => void) => void>()
  const runPilotChat = vi.fn(async () => {
    journal.push('tour')
    return { ok: true }
  })
  demarrerLeDispatchEtLaVeille(
    {
      activeChatTurns: {
        isInFlight: (id: string) => id === 'occupe',
        departs: { passer: async () => void journal.push('départ permis') }
      },
      appDataRoot: 'racine',
      broadcast: vi.fn(),
      bus: {},
      drainPendingDirectives: vi.fn(),
      isolatedTestInstance: true,
      notifiedTaskAlerts: new Set(),
      providerStateStore: {
        reveilApresQuotaActif: (provider: string) => provider !== 'coupe',
        quandReveilChange
      },
      repriseDesFilsActive,
      scheduledTasks: { subscribe: vi.fn(), listTasks: () => [] },
      os: {
        executionWorkspace: 'depot',
        conversations: {},
        resumableOrchestrations: () => [{ conversationId: 'avec-run' }, {}],
        onRecoveredCausalMutationClaims: vi.fn(),
        executionSupervisor: {
          runOutsideCurrent: (faire: () => unknown) => {
            journal.push('hors du devis')
            return faire()
          }
        }
      }
    } as never,
    {
      suiviDesFilsCoupes: {},
      suiviDesPlans: { coordinateur: { planDuFil: (id: string) => id === 'lot' || undefined } },
      runPilotChat,
      scheduledChatRuntime: {},
      relayScriptPath: 'relais.ps1'
    } as never
  )
  return { journal, runPilotChat, quandReveilChange, deps: d.deps as Reprise }
}
beforeEach(() => d.replanifier.mockClear())

describe('la reprise des fils coupés', () => {
  it('ouvre un tour sans fenêtre ni modèle imposé, hors du devis du tour qui finit', async () => {
    const { deps, journal, runPilotChat } = monter()
    const messages = [{ role: 'user', content: 'reprend' }]
    await deps.lancerTour('fil', messages)
    expect(runPilotChat).toHaveBeenCalledExactlyOnceWith(undefined, messages, 'fil')
    expect(journal).toEqual(['départ permis', 'hors du devis', 'tour'])
  })

  it('suit le réglage de chaque modèle IA, et replanifie dès qu’il change', () => {
    const { deps, quandReveilChange } = monter()
    expect([deps.reveilAutorise('claude'), deps.reveilAutorise('coupe')]).toEqual([true, false])
    d.replanifier.mockClear()
    quandReveilChange.mock.calls[0][0]()
    expect(d.replanifier).toHaveBeenCalledOnce()
  })

  it('un fil à la fois', async () => {
    const { deps } = monter()
    const premier = promesseOuverte<void>()
    const second = vi.fn(async () => {})
    const un = deps.mettreEnFile(() => premier.promise)
    const deux = deps.mettreEnFile(second)
    await new Promise((suite) => setImmediate(suite))
    expect(second).not.toHaveBeenCalled()
    premier.resolve()
    await Promise.all([un, deux])
    expect(second).toHaveBeenCalledOnce()
  })

  it('voit les fils occupés, ceux d’un plan et ceux dont un run repart déjà', () => {
    const { deps } = monter()
    expect([deps.filOccupe('occupe'), deps.filOccupe('libre')]).toEqual([true, false])
    expect([deps.filDansUnPlan('lot'), deps.filDansUnPlan('libre')]).toEqual([true, false])
    expect([...deps.filsAvecRunAReprendre()]).toEqual(['avec-run'])
  })

  it('se planifie au démarrage, sauf dans une instance de test : elle dépenserait du quota', () => {
    monter(false)
    expect(d.replanifier).not.toHaveBeenCalled()
    monter(true)
    expect(d.replanifier).toHaveBeenCalledOnce()
  })
})
