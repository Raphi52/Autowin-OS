import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { AutowinOS } from '../app/os'
import { RoleModelConfig } from '../profil/roles'
import { ProviderRegistry } from '../providers/registry'
import type {
  ExecutionEvidence,
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import {
  git,
  manager as vraiGestionnaire,
  nettoyerRacines,
  tempRepo
} from '../store/worktree-manager.test-helpers'
import { TrustLedger } from '../trust/ledger'
import { formatOrchestrationOutcome } from '../../shared/orchestration-outcome'
import { creerPlan, lirePlanDeLots } from '../../shared/plan-de-lots'
import { compteRenduDuLot } from '../../shared/plan-de-lots-messages'
import { marquerLance, noterFinDeTour } from '../../shared/plan-de-lots-transitions'
import { ExecutionSupervisor } from './execution-supervisor'
import { Orchestrator } from './orchestrator'
import type { OrchestrationResult, OrchestrationStep } from './orchestrator-contrats'

afterEach(nettoyerRacines)
// Parcours complet sur un vrai dépôt : mesuré jusqu'à 230 s sur un poste qui joue d'autres suites.
vi.setConfig({ testTimeout: 480_000, hookTimeout: 180_000 })

/*
 * LE PARCOURS ENTIER D'UN TRAVAIL dont la branche principale a changé les mêmes lignes : un vrai
 * dépôt, une vraie copie, le vrai coordinateur et le vrai superviseur. Seul le modèle est faux.
 */

const FICHIER = 'catalogue.txt'
const PREUVE = 'npx vitest run catalogue.test.ts'
const corps = (zones: string[]): string =>
  zones.map((zone, i) => `titre ${i}\n${zone}\nfin ${i}\n\n${'-\n'.repeat(12)}`).join('')

const depart = corps(['un', 'deux', 'trois'])
const duTravail = corps(['un travail', 'deux travail', 'trois travail'])
const deLaBranche = corps(['un branche', 'deux branche', 'trois branche'])
const RETIREES = ['un', 'deux', 'trois']
const avance = (mot: string): string => corps(RETIREES.map((zone) => `${zone} ${mot}`))

const verification = (ok = true): ExecutionEvidence => ({
  type: 'command_execution',
  kind: 'verification',
  status: ok ? 'completed' : 'failed',
  ok,
  command: PREUVE,
  exitCode: ok ? 0 : 1,
  summary: 'test'
})
const ecriture: ExecutionEvidence = {
  type: 'file_change',
  kind: 'mutation',
  status: 'completed',
  ok: true,
  summary: 'édition'
}

/** Garde les deux côtés de chaque zone, comme on l'attend de l'agent. */
function garderLesDeux(copie: string): void {
  const chemin = join(copie, FICHIER)
  const contenu = readFileSync(chemin, 'utf8')
  writeFileSync(
    chemin,
    contenu
      .split(/\r?\n/)
      .filter((ligne) => !/^(<{7}|={7}$|>{7})/.test(ligne))
      .join('\n')
  )
}

function monter(
  options: {
    regler?: (copie: string, signal?: AbortSignal) => Promise<void> | void
    avecSession?: boolean
    /** La branche principale ne bouge pas pendant le travail : le premier conflit naît dans la file. */
    sansConflitAuDepart?: boolean
    /** Ce que la branche principale reçoit à chaque attente du travail avant d'entrer, dans l'ordre. */
    pendantLAttente?: string[]
    bloquant?: boolean
  } = {}
) {
  const repo = tempRepo()
  const ecrire = (racine: string, contenu: string): void => {
    mkdirSync(dirname(join(racine, FICHIER)), { recursive: true })
    writeFileSync(join(racine, FICHIER), contenu)
  }
  const publier = (contenu: string): void => {
    ecrire(repo, contenu)
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'autre travail')
  }
  publier(depart)
  const aRecevoir = [...(options.pendantLAttente ?? [])]
  const co = new RunWorktreeCoordinator({
    manager: vraiGestionnaire(repo),
    nowFn: () => 1,
    controlerLaFusion: async () => {
      const recu = aRecevoir.shift()
      if (recu) publier(recu)
      return { etat: 'sans-controle' }
    }
  })
  const appels: { reprise?: string; consigne: string }[] = []
  let copie = ''
  const fournisseur: ProviderAdapter = {
    id: 'local',
    supportsExecution: true,
    honoursSessionResume: true,
    auth: async () => true,
    // eslint-disable-next-line require-yield
    async *send(
      messages: Message[],
      envoi: SendOptions = {}
    ): AsyncGenerator<StreamChunk, SendResult, void> {
      const consigne = String(messages.at(-1)?.content)
      appels.push({ reprise: envoi.resumeSessionId, consigne })
      const reglement = consigne.startsWith('CONFLIT À RÉGLER')
      if (reglement) {
        await (options.regler ?? garderLesDeux)(copie, envoi.signal)
      } else {
        copie = envoi.execution?.cwd ?? ''
        ecrire(copie, duTravail)
        if (!options.sansConflitAuDepart) publier(deLaBranche)
      }
      return {
        provider: 'local',
        systemInjected: true,
        text: reglement ? 'Zones réglées.' : 'Travail fait.',
        ...(options.avecSession === false ? {} : { sessionId: 'session-du-build' }),
        usage: { inputTokens: 10, outputTokens: 10, costUsd: 0.5 },
        executionEvidence: [ecriture, verification()]
      }
    }
  }
  const executionSupervisor = new ExecutionSupervisor()
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(fournisseur),
    roles: new RoleModelConfig({
      subagent: { provider: 'local', model: 'ouvrier' },
      judge: { provider: 'local', model: 'juge' }
    }),
    currentExecutionQuote: () => {
      const devis = executionSupervisor.currentQuote()
      if (devis && options.bloquant) devis.limits.spendEnforcement = 'blocking'
      return devis
    },
    classifyPhases: () => ['build'],
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: repo,
    worktrees: co
  })
  const os = Object.create(AutowinOS.prototype) as AutowinOS
  Object.assign(os, {
    executionSupervisor,
    // Le gestionnaire de copies du dépôt, que la vraie app possède dès qu'un dossier est sous git.
    worktrees: co,
    liveOrchestrationRunIds: new Set<string>(),
    poseConversationWorkflow: async () => undefined,
    orchestrateurPour: () => orch
  })
  const etapes: OrchestrationStep[] = []
  const lancer = (signal?: AbortSignal): Promise<OrchestrationResult> => {
    const args: Parameters<AutowinOS['runTask']> = [
      'Modifie le catalogue et teste la correction',
      (etape) => etapes.push(etape)
    ]
    args[4] = signal
    args[17] = { jugementPlan: 'lot' }
    return os.runTask(...args)
  }
  return { repo, co, lancer, appels, etapes, copie: () => copie, publier }
}

/** Le tableau du plan, tel que l'app le met à jour à la fin du tour du lot. */
function finDuLot(r: OrchestrationResult, texte: string): ReturnType<typeof noterFinDeTour> {
  const lecture = lirePlanDeLots({
    titre: 'Catalogue',
    contexte:
      'Mettre à jour le catalogue. Un autre travail change les mêmes lignes pendant ce temps, dans la branche principale.',
    lots: [
      {
        titre: 'Catalogue',
        demande: 'Modifie le catalogue',
        critere: 'Le catalogue porte les nouvelles lignes, test vert à l’appui.'
      },
      {
        titre: 'Relecture',
        demande: 'Relis le catalogue',
        critere: 'Le catalogue relu ne contient aucune erreur, test vert à l’appui.',
        apres: [1]
      }
    ]
  })
  if (!lecture.ok) throw new Error(lecture.erreur)
  const plan = creerPlan(lecture.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 1 })
  return noterFinDeTour(
    marquerLance(plan, 1, 'conv-2', 2),
    'conv-2',
    { ok: true, texte, orchestrationReussie: r.valid && !r.gateBlocked },
    3
  )
}

const lu = (repo: string): string => git(repo, 'show', `HEAD:${FICHIER}`)

/** Le travail d'avant, à son adresse : la copie elle-même est rangée après un refus. */
function sauve(banc: ReturnType<typeof monter>): { sha: string; contenu: string } {
  const adresse = `refs/autowin/rescue/${basename(banc.copie())}`
  return {
    sha: git(banc.repo, 'rev-parse', adresse),
    contenu: git(banc.repo, 'show', `${adresse}:${FICHIER}`)
  }
}

describe('un lot validé dont la branche principale a changé les mêmes lignes', () => {
  it.each([{ bloquant: false }, { bloquant: true }])(
    'entre avec les lignes des deux côtés, sans refus (dépense bloquée : $bloquant)',
    async ({ bloquant }) => {
      const banc = monter({ bloquant })

      const r = await banc.lancer()

      expect(r.gateReasons).toEqual([])
      expect(r).toMatchObject({ valid: true, gateBlocked: false })
      for (const zone of RETIREES) {
        expect(lu(banc.repo)).toContain(`${zone} travail`)
        expect(lu(banc.repo)).toContain(`${zone} branche`)
      }
      expect(lu(banc.repo)).not.toMatch(/^[<>]{7}/m)
      // La MÊME session, une seule fois, et sur les seules zones.
      expect(banc.appels).toHaveLength(2)
      expect(banc.appels[1].reprise).toBe('session-du-build')
      expect(banc.appels[1].consigne).toContain(PREUVE)
      // L'appel de plus n'a ouvert aucune réparation, et son prix est compté.
      expect(r.quote?.limits.maxRecoveries).toBe(0)
      expect(r.costUsd).toBe(1)
      expect(r.result).toContain('Commit local créé')

      // Le chef du plan ne reçoit que la fin du compte rendu : le fait doit y être.
      // Un lot qui repart de sa fiche (`reused`) n'a pas le même pied : il doit le dire aussi.
      for (const reused of [false, true]) {
        const texte = formatOrchestrationOutcome(true, {
          ...r,
          result: 'x'.repeat(9000),
          controleDuLot: true,
          status: 'succeeded',
          reused
        })
        const { plan, lot } = finDuLot(r, texte)
        expect(lot?.etat).toBe('fait')
        const compteRendu = lot ? compteRenduDuLot(plan, lot, texte) : ''
        expect(compteRendu).toContain('Conflit réglé par l’agent : 1 fichier(s), 3 zone(s)')
        expect(compteRendu).toContain(FICHIER)
      }
      // La fiche du travail recopie les étapes marquées.
      expect(banc.etapes.filter((e) => e.auJournal).map((e) => e.detail)).toEqual([r.conflitRegle])
    }
  )

  it('sans session à reprendre : refus actuel, aucun appel de plus, travail intact', async () => {
    const banc = monter({ avecSession: false })
    const r = await banc.lancer()
    expect(r.gateBlocked).toBe(true)
    expect(banc.appels).toHaveLength(1)
    expect(r.gateReasons.join('\n')).toContain('aucune session de l’agent ne peut être reprise')
    expect(r.conflitRegle).toBeUndefined()
    expect(lu(banc.repo)).toBe(deLaBranche.trim())
  })

  it('l’utilisateur arrête pendant le règlement : rien n’entre, le travail d’avant est rendu', async () => {
    const arret = new AbortController()
    let sauvegarde = ''
    const banc = monter({
      regler: async (copie, signal) => {
        writeFileSync(join(copie, FICHIER), 'à moitié réglé')
        sauvegarde = git(copie, 'rev-parse', 'HEAD')
        arret.abort(new Error('arrêt demandé'))
        await new Promise((_, reject) => {
          if (signal?.aborted) reject(new Error('coupé'))
          signal?.addEventListener('abort', () => reject(new Error('coupé')))
        })
      }
    })
    await expect(banc.lancer(arret.signal)).rejects.toThrow()
    expect(lu(banc.repo)).toBe(deLaBranche.trim())
    expect(sauvegarde).not.toBe('')
    expect(sauve(banc)).toEqual({ sha: sauvegarde, contenu: duTravail.trim() })
  })

  // conv-660 : un lot fini à 18 h 51, refusé à 20 h 32 pour un conflit né dans la file, puis relancé en entier.
  it('la branche principale avance encore pendant l’attente : réglé de nouveau, et il entre', async () => {
    const banc = monter({ pendantLAttente: [avance('encore')] })
    const r = await banc.lancer()
    expect(r.gateReasons).toEqual([])
    expect(r).toMatchObject({ valid: true, gateBlocked: false })
    // Le travail, puis un règlement avant la file et un après : jamais un second travail.
    expect(banc.appels.map((a) => a.consigne.startsWith('CONFLIT À RÉGLER'))).toEqual([
      false,
      true,
      true
    ])
    expect(banc.appels[2].reprise).toBe('session-du-build')
    expect(r.costUsd).toBe(1.5)
    for (const zone of RETIREES) {
      expect(lu(banc.repo)).toContain(`${zone} travail`)
      expect(lu(banc.repo)).toContain(`${zone} encore`)
    }
    expect(lu(banc.repo)).not.toMatch(/^[<>]{7}/m)
    expect(r.result.match(/Conflit réglé par l’agent/g)).toHaveLength(2)
  })

  it('conflit né pendant l’attente seulement : réglé aussi', async () => {
    const banc = monter({ sansConflitAuDepart: true, pendantLAttente: [avance('encore')] })
    const r = await banc.lancer()
    expect(r.gateReasons).toEqual([])
    expect(banc.appels).toHaveLength(2)
    expect(lu(banc.repo)).toContain('un travail')
    expect(lu(banc.repo)).toContain('un encore')
  })

  it('elle avance à chaque attente : refus après trois nouveaux règlements, dit clairement', async () => {
    const banc = monter({ pendantLAttente: ['a', 'b', 'c', 'd', 'e'].map(avance) })
    const r = await banc.lancer()
    expect(banc.appels).toHaveLength(5)
    expect(r.gateBlocked).toBe(true)
    expect(r.gateReasons.join('\n')).toContain('a encore changé les mêmes lignes pendant l’attente')
    expect(r.conflitRegle).toBeUndefined()
    expect(lu(banc.repo)).not.toContain('travail')
  })

  it('l’utilisateur arrête pendant un règlement né dans la file : rien n’entre, travail gardé', async () => {
    const arret = new AbortController()
    const banc = monter({
      sansConflitAuDepart: true,
      pendantLAttente: [avance('encore')],
      regler: async (_copie, signal) => {
        arret.abort(new Error('arrêt demandé'))
        await new Promise((_, reject) => {
          if (signal?.aborted) reject(new Error('coupé'))
          signal?.addEventListener('abort', () => reject(new Error('coupé')))
        })
      }
    })
    const r = await banc.lancer(arret.signal).catch(() => undefined)
    expect(r?.valid ?? false).toBe(false)
    expect(banc.appels).toHaveLength(2)
    expect(lu(banc.repo)).not.toContain('travail')
    expect(sauve(banc).contenu).toBe(duTravail.trim())
  })

  it('quota épuisé pendant le règlement : refus actuel, avec sa raison, travail d’avant rendu', async () => {
    let sauvegarde = ''
    const banc = monter({
      regler: (copie) => {
        sauvegarde = git(copie, 'rev-parse', 'HEAD')
        writeFileSync(join(copie, FICHIER), 'à moitié réglé')
        throw new Error('session limit · resets 1pm')
      }
    })
    const r = await banc.lancer()
    expect(r.gateBlocked).toBe(true)
    expect(r.gateReasons.join('\n')).toContain('session limit')
    expect(lu(banc.repo)).toBe(deLaBranche.trim())
    expect(sauve(banc)).toEqual({ sha: sauvegarde, contenu: duTravail.trim() })
  })
})
