import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { promesseOuverte } from '../../shared/promesse-ouverte'
import { ActiveChatTurns } from '../chat/active-chat-turns'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { DepsPlans } from '../orchestration/plans-de-lots-app'
import { cleDuProjet, entreesParProjet } from '../git/file-par-projet'
import { ConversationStore } from '../store/conversations'
import { suiteDeNuitSeed } from '../task-manager/suite-de-nuit'
import { TaskStore } from '../task-manager/task-store'
import { demarrerLesPlansEtLesTaches } from './chat-plans-et-taches'

/**
 * LES TOURS QUE L'APP LANCE SEULE, branchement joué : le coordinateur des plans et le relanceur sont
 * faux, et chaque capacité qu'on leur confie est appelée. Ce qu'ils en font a ses propres tests
 * (`plans-de-lots*.test.ts`, `relance-taches-de-fond.test.ts`).
 */
const d = vi.hoisted(() => ({
  coordinateurs: [] as unknown[],
  plans: [] as unknown[],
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
    plans = (): unknown[] => d.plans
    planDuFil = (fil: string): unknown =>
      fil === 'conv-lot' ? { plan: d.plans[0], role: 'enfant', rang: 1 } : undefined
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

/** Les passages de la suite de nuit, dans l'ordre : chacun est écrit comme le fait le planificateur. */
type Passage = 'verte' | 'signalée dans un fil' | 'manquée' | 'interrompue' | 'annulée' | 'en cours'

function tachesAvecNuit(...passages: Passage[]): { taches: TaskStore; nuit: string } {
  let instant = Date.parse('2026-12-26T15:00:00Z')
  const taches = new TaskStore({ now: () => (instant += 60_000) })
  const nuit = taches.create(suiteDeNuitSeed()).id
  // Une même échéance pour tous : un rattrapage porte l'heure de la nuit qu'il rattrape.
  const echeance = Date.parse('2026-12-27T02:00:00Z')
  passages.forEach((passage, i) => {
    const id = `${nuit}@${i}`
    if (passage === 'manquée') return void taches.markMissed(nuit, id, echeance, 'app fermée')
    taches.claim(nuit, id, echeance)
    taches.markRunning(id)
    if (passage === 'verte') taches.finish(id, 'completed')
    if (passage === 'signalée dans un fil')
      taches.finish(id, 'completed', { conversationId: 'conv-nuit', turnId: 'tour' })
    if (passage === 'interrompue') taches.recoverInterrupted('app fermée avant la fin')
    if (passage === 'annulée') taches.finish(id, 'cancelled')
  })
  return { taches, nuit }
}

function monter(scheduledTasks = new TaskStore()) {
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
      scheduledTasks,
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

  it('un lot, et un fil hors plan, se contrôlent avant la file du projet où des lots travaillent', () => {
    monter()
    const cle = cleDuProjet(racine)
    d.plans = [{ statut: 'en-cours', dossier: racine, lots: [{ rang: 1, etat: 'en-cours' }] }]
    try {
      expect(entreesParProjet.seJugeAvantLaFile(cle, 'conv-chat')).toBe(true)
      expect(entreesParProjet.seJugeAvantLaFile(cle, 'conv-lot')).toBe(true)
    } finally {
      d.plans = []
    }
    expect(entreesParProjet.seJugeAvantLaFile(cle, 'conv-chat')).toBe(false)
  })

  it('sait quels fils attendent leur entrée dans un projet', async () => {
    const { plans } = monter()
    const controle = promesseOuverte<void>()
    const entree = entreesParProjet.entrer('projet', {
      entrerSeul: () => controle.promise,
      groupe: {
        repo: 'projet',
        fil: 'conv-9',
        poser: async () => undefined,
        entrer: async () => undefined,
        avertir: (resultat: void) => resultat
      }
    })
    expect(plans.filsEnEntree!().has('conv-9')).toBe(true)
    controle.resolve()
    await entree
    expect(plans.filsEnEntree!().has('conv-9')).toBe(false)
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
    expect(contexte).toEqual({ chefs: ['conv-chef'], laNuitRattrape: false })
    expect((filDuRun as (run: string) => unknown)('run-1')).toBe('conv-lot')
  })

  it('sans vitest, les plans qui attendent leur contrôle final en partagent un seul, et il couvre tous leurs fils', async () => {
    const { plans } = monter()
    const finir: ((issue: unknown) => void)[] = []
    d.suite.mockImplementation(() => new Promise((ok) => finir.push(ok)) as never)
    const jouer = (chef: string, creeLe: number): Promise<unknown> =>
      plans.jouerSuiteComplete!({ chef, creeLe, lots: [{ fil: `lot-${chef}` }] } as never, racine)
    try {
      const issues = [jouer('a', 9), jouer('b', 8), jouer('c', 5)]
      await vi.waitFor(() => expect(finir).toHaveLength(1))
      finir[0]({ etat: 'verte', detail: 'premier.' })
      await vi.waitFor(() => expect(finir).toHaveLength(2))
      const [, , depuis, fils, , , contexte] = d.suite.mock.calls[1]!
      expect([depuis, fils]).toEqual([5, ['lot-b', 'lot-c']])
      expect(contexte).toMatchObject({ chefs: ['b', 'c'] })
      finir[1]({ etat: 'rouge', detail: 'test_x.' })
      const [seul, ...groupe] = (await Promise.all(issues)) as { detail: string }[]
      expect(seul.detail).toBe('premier.')
      for (const issue of groupe) expect(issue.detail).toMatch(/commun à 2 plans \(chefs : b, c\)/)
    } finally {
      d.suite.mockReset()
    }
  })

  const nuitRattrape = async (taches: TaskStore, dossier = racine): Promise<unknown> => {
    const { plans } = monter(taches)
    await plans.jouerSuiteComplete!({ chef: 'conv-chef', creeLe: 7, lots: [] } as never, dossier)
    return (d.suite.mock.calls[0]![6] as { laNuitRattrape: unknown }).laNuitRattrape
  }

  it.each<[string, Passage[], boolean]>([
    ['verte', ['verte'], true],
    ['manquée puis rattrapée verte', ['manquée', 'verte'], true],
    ['jamais passée', [], false],
    ['manquée', ['manquée'], false],
    ['manquée, son rattrapage interrompu', ['manquée', 'interrompue'], false],
    ['verte la veille, manquée ensuite', ['verte', 'manquée'], false],
    ['verte la veille, interrompue ensuite', ['verte', 'interrompue'], false],
    ['annulée', ['annulée'], false],
    ['encore en cours', ['verte', 'en cours'], false],
    // Le tour du fil a réussi, pas la suite : rouge ou jamais jouée jusqu'au bout.
    ['terminée par un fil de réparation', ['signalée dans un fil'], false]
  ])('la nuit ne rattrape que si son dernier passage est vert : %s', async (_cas, vus, attendu) => {
    expect(await nuitRattrape(tachesAvecNuit(...vus).taches)).toBe(attendu)
  })

  it('une nuit verte ne rattrape ni un autre projet, ni une fois éteinte ou supprimée', async () => {
    // Son propre dépôt, où que soit le dossier temporaire du poste.
    const ailleurs = join(racine, 'ailleurs')
    mkdirSync(join(ailleurs, '.git'), { recursive: true })
    expect(await nuitRattrape(tachesAvecNuit('verte').taches, ailleurs)).toBe(false)

    const eteinte = tachesAvecNuit('verte')
    eteinte.taches.setEnabled(eteinte.nuit, false)
    const supprimee = tachesAvecNuit('verte')
    supprimee.taches.remove(supprimee.nuit)
    for (const { taches } of [eteinte, supprimee]) {
      d.suite.mockClear()
      d.coordinateurs = []
      expect(await nuitRattrape(taches)).toBe(false)
    }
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
