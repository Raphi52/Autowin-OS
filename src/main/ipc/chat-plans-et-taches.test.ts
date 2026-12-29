import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { promesseOuverte } from '../../shared/promesse-ouverte'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { DepsPlans } from '../orchestration/plans-de-lots-app'
import { entreesParProjet } from '../git/file-par-projet'
import { ConversationStore } from '../store/conversations'
import { demarrerLesPlansEtLesTaches } from './chat-plans-et-taches'

/**
 * LES TOURS QUE L'APP LANCE SEULE, branchement joué : le coordinateur des plans et le relanceur sont
 * faux, et chaque capacité qu'on leur confie est appelée. Ce qu'ils en font a ses propres tests
 * (`plans-de-lots*.test.ts`, `relance-taches-de-fond.test.ts`).
 */
const d = vi.hoisted(() => ({
  coordinateurs: [] as unknown[],
  relanceur: undefined as unknown,
  suite: vi.fn(async (...entree: unknown[]) => void entree)
}))
vi.mock('electron', () => ({
  app: { getPath: () => 'profil', getAppPath: () => 'app', isPackaged: false, on: vi.fn() }
}))
vi.mock('../app/point-entree-local', () => ({
  demarrerPointEntreeLocal: () => new Promise(() => undefined)
}))
vi.mock('../orchestration/plans-de-lots-app', async (importer) => ({
  ...(await importer<typeof import('../orchestration/plans-de-lots-app')>()),
  CoordinateurDesPlans: class {
    constructor(deps: unknown) {
      d.coordinateurs.push(deps)
    }
  }
}))
vi.mock('../chat/relance-taches-de-fond', async (importer) => ({
  ...(await importer<typeof import('../chat/relance-taches-de-fond')>()),
  creerRelanceurSurDisque: (deps: unknown) => {
    d.relanceur = deps
    return {}
  }
}))
vi.mock('../orchestration/suite-complete-du-plan', async (importer) => ({
  ...(await importer<typeof import('../orchestration/suite-complete-du-plan')>()),
  jouerLaSuiteComplete: d.suite
}))

let racine = ''
beforeEach(() => {
  racine = realpathSync(mkdtempSync(join(tmpdir(), 'plans-et-taches-')))
  configureAutowinAppDataBase(racine)
  d.coordinateurs = []
  d.suite.mockClear()
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  supprimerArbre(racine)
})

/** La tâche qui joue la suite entière chaque nuit, telle que le Task Manager la rend. */
const NUIT = { action: 'suite-complete', enabled: true }

function monter(taches: unknown[] = []) {
  let horsDuDevis = false
  /** Pour chaque tour parti : ses arguments, et s'il était sorti du devis de l'appelant. */
  const tours: { args: unknown[]; horsDuDevis: boolean }[] = []
  const activeChatTurns = new ActiveChatTurns()
  activeChatTurns.departs.brancher(join(racine, 'departs'))
  const conversations = new ConversationStore(() => 1)
  const bus = { catalog: () => [], exec: vi.fn(), ecrireDepuisLeFil: vi.fn() } as {
    fermetureEngagee?: () => boolean
    tourDeChatActif?: (fil: string) => boolean
    lancerDansConversation?: (fil: string, texte: string) => Promise<unknown>
  }
  const reparationDuRefus: { envoyerTour?: (fil: string, texte: string) => Promise<unknown> } = {}
  const reglage = join(racine, 'copie-par-fil.json')
  const comptesLibres = vi.fn(async () => 2)
  const annoncerDansLeFil = vi.fn()
  demarrerLesPlansEtLesTaches(
    {
      activeChatTurns,
      appDataRoot: racine,
      broadcast: vi.fn(),
      bus,
      dossierDuTour: () => racine,
      scheduledTasks: { listTasks: () => taches },
      os: {
        executionWorkspace: racine,
        conversations,
        registry: { comptesLibres },
        roles: { getBinding: vi.fn() },
        cost: {},
        setOutilsDuLot: vi.fn(),
        getWorktreeActivity: () => [{ agentId: 'run-1', conversationId: 'conv-lot' }],
        executionSupervisor: {
          runOutsideCurrent: async (faire: () => Promise<unknown>) => {
            horsDuDevis = true
            try {
              return await faire()
            } finally {
              horsDuDevis = false
            }
          }
        }
      }
    } as never,
    {
      reglageCopieParFil: () => reglage,
      runPilotChat: (async (...args: unknown[]) => {
        tours.push({ args, horsDuDevis })
        return { ok: true, turnId: 'tour-1' }
      }) as never,
      suiviDesPlans: {},
      relanceTachesDeFond: {},
      reparationDuRefus: reparationDuRefus as never,
      annoncerDansLeFil
    }
  )
  return {
    activeChatTurns,
    annoncerDansLeFil,
    bus,
    comptesLibres,
    conversations,
    reglage,
    reparationDuRefus,
    tours,
    plans: d.coordinateurs[0] as DepsPlans,
    fond: d.relanceur as { envoyerTour: (fil: string, texte: string) => Promise<void> }
  }
}

describe('un tour lancé par l’app dans un autre fil', () => {
  type App = ReturnType<typeof monter>
  it.each<[string, (app: App) => unknown]>([
    ['message d’un agent', (a) => a.bus.lancerDansConversation!('fil', 'Corrige')],
    ['reprise d’une tâche de fond', (a) => a.fond.envoyerTour('fil', 'Corrige')],
    ['réparation d’un envoi refusé', (a) => a.reparationDuRefus.envoyerTour!('fil', 'Corrige')]
  ])('%s : hors du devis de l’appelant, et sans fenêtre', async (_cas, envoyer) => {
    const app = monter()
    await envoyer(app)
    expect(app.tours).toHaveLength(1)
    const [tour] = app.tours
    expect(tour!.horsDuDevis).toBe(true)
    // Une fenêtre ici ferait passer le tour pour celui d'une personne.
    expect(tour!.args.slice(0, 3)).toEqual([
      undefined,
      [{ role: 'user', content: 'Corrige' }],
      'fil'
    ])
  })
})

describe('le coordinateur des plans', () => {
  it('reste en pause dès que la fermeture est engagée, ou qu’un redémarrage retient les départs', () => {
    const { plans, bus, activeChatTurns } = monter()
    expect(plans.fermetureEngagee!()).toBe(false)
    bus.fermetureEngagee = () => true
    expect(plans.fermetureEngagee!()).toBe(true)
    bus.fermetureEngagee = () => false
    activeChatTurns.departs.retenir()
    expect(plans.fermetureEngagee!()).toBe(true)
  })

  it('la sonde « ce fil travaille-t-il ? » voit aussi un tour qui se prépare encore', async () => {
    const { bus, activeChatTurns } = monter()
    const preparation = promesseOuverte<void>()
    const tour = activeChatTurns.trackPreparation('fil', () => preparation.promise)
    expect(bus.tourDeChatActif!('fil')).toBe(true)
    preparation.resolve()
    await tour
    expect(bus.tourDeChatActif!('fil')).toBe(false)
  })

  it('demande au registre si un compte répond', async () => {
    const { plans, comptesLibres } = monter()
    await expect(plans.comptesLibres!()).resolves.toBe(2)
    expect(comptesLibres).toHaveBeenCalledOnce()
  })

  it('un lot s’ouvre dans le dépôt de son chef, jamais dans la copie du chef', () => {
    const { plans, conversations } = monter()
    const depot = join(racine, 'depot')
    const copie = join(racine, 'copie')
    mkdirSync(depot)
    mkdirSync(copie)
    const chef = conversations.create({ title: 'Chef', provider: 'codex', projectPath: depot })
    conversations.passerDansLaCopie(chef.id, { chemin: copie, depot })
    const lot = plans.creerFil(chef.id, 'Lot 1')
    expect(conversations.get(chef.id)?.projectPath).toBe(copie)
    expect(conversations.get(lot)?.projectPath).toBe(depot)
  })

  it('des copies séparées : un dépôt git et le réglage allumé, relu à chaque fois', () => {
    const { plans, reglage } = monter()
    expect(plans.copiesSeparees!(racine)).toBe(false)
    mkdirSync(join(racine, '.git'))
    expect(plans.copiesSeparees!(racine)).toBe(true)
    writeFileSync(reglage, JSON.stringify({ actif: false }))
    expect(plans.copiesSeparees!(racine)).toBe(false)
  })

  it('la suite complète juge les fils des lots et celui du chef, et sait quel fil a lancé quel run', async () => {
    const { plans } = monter()
    const plan = { chef: 'conv-chef', creeLe: 7, lots: [{ fil: 'conv-lot' }, {}] }
    await plans.jouerSuiteComplete!(plan as never, 'dossier')
    expect(d.suite).toHaveBeenCalledOnce()
    const [, dossier, depuis, fils, , filDuRun, contexte] = d.suite.mock.calls[0]!
    expect([dossier, depuis, fils]).toEqual(['dossier', 7, ['conv-lot']])
    expect(contexte).toEqual({ chef: 'conv-chef', laNuitRattrape: false })
    expect((filDuRun as (run: string) => unknown)('run-1')).toBe('conv-lot')
  })

  it.each<[string, unknown[], (depot: string) => string, boolean]>([
    ['le dépôt de l’app, suite de nuit allumée', [NUIT], (depot) => depot, true],
    ['un autre projet', [NUIT], (depot) => join(depot, 'ailleurs'), false],
    ['suite de nuit éteinte', [{ ...NUIT, enabled: false }], (depot) => depot, false],
    ['suite de nuit supprimée', [{ action: 'chat', enabled: true }], (depot) => depot, false]
  ])('la nuit rattrape-t-elle ce projet ? %s', async (_cas, taches, dossier, attendu) => {
    // Son propre dépôt, où que soit le dossier temporaire du poste.
    mkdirSync(join(racine, 'ailleurs', '.git'), { recursive: true })
    const { plans } = monter(taches)
    await plans.jouerSuiteComplete!(
      { chef: 'conv-chef', creeLe: 7, lots: [] } as never,
      dossier(racine)
    )
    expect(d.suite.mock.calls[0]![6]).toMatchObject({ laNuitRattrape: attendu })
  })
})

it('au démarrage, les entrées groupées coupées par une fermeture sont reprises et dites dans leurs fils', () => {
  const reprendre = vi
    .spyOn(entreesParProjet, 'reprendreLesGroupesCoupes')
    .mockResolvedValue(undefined)
  const { annoncerDansLeFil } = monter()
  expect(reprendre).toHaveBeenCalledExactlyOnceWith(annoncerDansLeFil)
  reprendre.mockRestore()
})
