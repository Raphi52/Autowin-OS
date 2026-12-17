import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { AppCommandBus } from '../commands/commands'
import { CostAggregator } from '../dashboards/cost'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { Orchestrator, murDeQuotaDuRun, type RunWorktrees } from './orchestrator'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import {
  compte,
  monterBanc,
  parcours,
  refusClaude,
  type AppelRecu,
  type Banc,
  type Reponse
} from '../providers/fixtures/banc-de-relais'
import { attacherEvidenceALErreur } from '../providers/evidence-portee-par-erreur'
import type { CompteMesure } from '../providers/bascule-auto'
import { RoleModelConfig, type RoleBinding } from '../profil/roles'
import { TrustLedger } from '../trust/ledger'
import type { RunClosureObservation, RunLifecycleEvent } from '../../shared/run-execution'
import type { OrchestrationResult, OrchestrationStep } from './orchestrator'
import { makeTestWorktrees } from './orchestrator.test-helpers'

/**
 * UN RUN ARRÊTÉ PAR LE MUR DE QUOTA EST SUSPENDU, PAS CLOS.
 *
 * Mesuré le 2026-10-13 : run-219bfae8dec4-1 s'est arrêté en phase clean sur le refus
 * ci-dessous, après un build déjà payé, et son état reprenable avait disparu de `run-state/`.
 */
const REFUS_DU_13_10 =
  "Claude a interrompu l'appel : You've hit your session limit · resets 1pm (Europe/Paris)"

class ProviderQuiRefuse implements ProviderAdapter {
  readonly id = 'refus'
  readonly supportsExecution = true
  constructor(private readonly message: string) {}
  async auth(): Promise<boolean> {
    return true
  }
  // eslint-disable-next-line require-yield
  async *send(_m: Message[], _o: SendOptions = {}): AsyncGenerator<StreamChunk, SendResult, void> {
    throw new Error(this.message)
  }
}

function monter(
  message: string,
  appelsActifs = 0
): {
  orch: Orchestrator
  onRunSettled: ReturnType<typeof vi.fn>
  onRunQuotaWalled: ReturnType<typeof vi.fn>
  fins: Array<Record<string, unknown> | undefined>
  runIds: string[]
} {
  const provider = new ProviderQuiRefuse(message)
  const onRunSettled = vi.fn()
  const onRunQuotaWalled = vi.fn()
  const fins: Array<Record<string, unknown> | undefined> = []
  const runIds: string[] = []
  const worktrees: RunWorktrees = {
    begin: () => 'C:\\wt\\run-1',
    end: (runId, options) => {
      runIds.push(runId)
      fins.push(options as Record<string, unknown> | undefined)
      return undefined
    }
  }
  const orch = new Orchestrator({
    registry: new ProviderRegistry().register(provider),
    roles: new RoleModelConfig({
      subagent: { provider: provider.id, model: 'worker' },
      judge: { provider: provider.id, model: 'judge' }
    }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: 'C:\\base',
    worktrees,
    onRunSettled,
    onRunQuotaWalled,
    // Un membre de fan-out encore en vol au moment du mur (revue du 2026-10-14).
    ...(appelsActifs > 0
      ? {
          currentExecutionUsage: () =>
            ({ activeCalls: appelsActifs }) as unknown as ReturnType<
              NonNullable<ConstructorParameters<typeof Orchestrator>[0]['currentExecutionUsage']>
            >
        }
      : {})
  })
  return { orch, onRunSettled, onRunQuotaWalled, fins, runIds }
}

describe('mur de quota pendant un run', () => {
  it('garde l’état reprenable, note le refus et son heure de retour, et garde la copie', async () => {
    const { orch, onRunSettled, onRunQuotaWalled, fins } = monter(REFUS_DU_13_10)

    await expect(orch.run('modifie le projet')).rejects.toThrow(/session limit/)

    // Avant le correctif : `!green` rendait le run terminal et `onRunSettled` effaçait l'acquis.
    expect(onRunSettled).not.toHaveBeenCalled()
    expect(onRunQuotaWalled).toHaveBeenCalledTimes(1)
    const [runId, mur, regle] = onRunQuotaWalled.mock.calls[0]
    expect(runId).toMatch(/^run-/)
    expect(mur.reason).toMatch(/session limit/)
    expect(typeof mur.resumeAfter).toBe('number')
    expect(regle.agents).toEqual(expect.any(Array))
    // La copie n'est ni fusionnée, ni libérée, ni classée triée : la reprise la rouvre.
    expect(fins).toHaveLength(1)
    expect(fins[0]).toMatchObject({ merge: false, suspendu: true })
  })

  it('un échec ordinaire reste terminal : état effacé, copie rouge ordinaire', async () => {
    const { orch, onRunSettled, onRunQuotaWalled, fins } = monter('TypeError: boom')

    await expect(orch.run('modifie le projet')).rejects.toThrow(/boom/)

    expect(onRunQuotaWalled).not.toHaveBeenCalled()
    expect(onRunSettled).toHaveBeenCalledTimes(1)
    expect(fins[0]).toMatchObject({ merge: false })
    expect(fins[0]).not.toHaveProperty('suspendu')
  })

  it('un rate-limit passager n’est pas un mur de quota', () => {
    expect(murDeQuotaDuRun(new Error('429 rate limit exceeded, retry after 20s'))).toBeUndefined()
    expect(murDeQuotaDuRun(undefined)).toBeUndefined()
    expect(murDeQuotaDuRun(new Error(REFUS_DU_13_10))).toContain('session limit')
  })

  it('un appel encore EN VOL retarde la marque jusqu’à son règlement, sans jamais effacer l’état', async () => {
    const { orch, onRunSettled, onRunQuotaWalled, fins, runIds } = monter(REFUS_DU_13_10, 1)

    await expect(orch.run('modifie le projet')).rejects.toThrow(/session limit/)

    // La copie est gardée sur le seul critère du mur : l'état reprenable doit l'être aussi.
    expect(fins[0]).toMatchObject({ merge: false, suspendu: true })
    expect(onRunSettled).not.toHaveBeenCalled()
    expect(onRunQuotaWalled).not.toHaveBeenCalled()

    // Le dernier appel se règle : la marque part, l'état n'est toujours pas effacé.
    const interne = orch as unknown as {
      rememberAgent(runId: string, token: string, patch: Record<string, unknown>): void
      settleAgentReservationInMemory(runId: string, reservationId: string): void
    }
    interne.rememberAgent(runIds[0], 'membre-fan-out', { active: true, reservationId: 'resa-1' })
    interne.settleAgentReservationInMemory(runIds[0], 'resa-1')
    expect(onRunQuotaWalled).toHaveBeenCalledTimes(1)
    expect(onRunQuotaWalled.mock.calls[0][1].reason).toMatch(/session limit/)
    expect(onRunSettled).not.toHaveBeenCalled()
  })
})

/**
 * LA CLÔTURE DU MOTEUR DIT POURQUOI LE RUN S'EST ARRÊTÉ (piste 4). Elle reste `red` —
 * le run n'a rien livré —, mais elle porte `interruption` quand la cause est hors du travail :
 * c'est ce qui écrit `status: interrupted` dans le RUN.md, et ce que la vue Workflows retire de ses
 * taux. L'entrée qui ferait échouer ce test si le correctif était faux : `TypeError: boom`, une
 * vraie erreur du travail, qui ne doit porter AUCUNE interruption.
 */
describe('cause d’interruption portée par la clôture', () => {
  async function cloture(message: string): Promise<RunClosureObservation> {
    const { orch } = monter(message)
    const evenements: RunLifecycleEvent[] = []
    await expect(
      orch.run(
        'modifie le projet',
        undefined,
        undefined,
        undefined,
        undefined,
        '',
        [],
        undefined,
        undefined,
        undefined,
        undefined,
        (e) => evenements.push(e)
      )
    ).rejects.toThrow()
    // La première clôture émise est celle d'OUVERTURE (`status: open`) : on lit la terminale.
    // fix-ok: mesuré : la première version lisait `find` (1re clôture) et le jumeau « TypeError: boom » rougissait AVANT tout correctif en recevant `status: 'open'` ; on lit donc la dernière clôture non `open`, comme `commands.ts`.
    const fin = evenements
      .flatMap((e) => (e.stage === 'closure' && e.closure.status !== 'open' ? [e.closure] : []))
      .pop()
    if (!fin) throw new Error('aucune clôture terminale émise')
    return fin
  }

  it('mur de quota → red, interruption quota', async () => {
    expect(await cloture(REFUS_DU_13_10)).toMatchObject({ status: 'red', interruption: 'quota' })
  })

  it('erreur du travail → red, sans interruption', async () => {
    const fin = await cloture('TypeError: boom')
    expect(fin.status).toBe('red')
    expect(fin).not.toHaveProperty('interruption')
  })
})

/**
 * UN COMPTE VIDE NE SUSPEND PLUS LE RUN TANT QU'UN AUTRE RÉPOND.
 *
 * Le vrai registre, devant de faux moteurs : le compte « A » (Claude) refuse, et seul un compte
 * ChatGPT (« X ») ou Claude (« B ») peut prendre la suite. Le registre ne sait pas changer de
 * fournisseur lui-même, il le confie à l'étape (`ProviderCallError.basculeVers`).
 */
describe('un compte vide en plein run', () => {
  const HEBDO = "You've hit your weekly limit · resets 6pm (Europe/Paris)"
  const SESSION = "You've hit your session limit · resets 1pm (Europe/Paris)"
  const BASCULE = 'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « X@exemple.fr »'

  interface Essai {
    banc: Banc
    etapes: OrchestrationStep[]
    suspendus: ReturnType<typeof vi.fn>
    cout: CostAggregator
    orch: Orchestrator
    lancer: (tache?: string) => Promise<OrchestrationResult>
    /** Les appels d'une étape, dans l'ordre. */
    de: (phase: string) => AppelRecu[]
  }

  function essai(entree: {
    comptes: CompteMesure[]
    repondre: (appel: AppelRecu) => Reponse | undefined
    phases?: string[]
    panel?: RoleBinding[]
    /** Sous-tâches du build : le run passe alors par le parcours découpé. */
    sousTaches?: string[]
  }): Essai {
    const juge = (appel: AppelRecu): boolean =>
      appel.options.execution?.phaseAppelante === 'judge' && appel.session === undefined
    const banc = monterBanc({
      comptes: entree.comptes,
      repondre: (appel) =>
        entree.repondre(appel) ?? {
          resultat: {
            text: juge(appel) ? 'VALIDE' : `livrable de ${appel.compte}`,
            provider: appel.fournisseur,
            sessionId: `session-${appel.fournisseur}-${appel.compte}`
          }
        }
    })
    Object.assign(banc.registry.get('claude'), { honoursSessionResume: true })
    const etapes: OrchestrationStep[] = []
    const suspendus = vi.fn()
    const cout = new CostAggregator()
    const orch = new Orchestrator({
      registry: banc.registry,
      roles: new RoleModelConfig({
        subagent: { provider: 'claude', model: 'claude-opus-5-5' },
        judge: { provider: 'claude', model: 'claude-opus-5-5' }
      }),
      cost: cout,
      trust: new TrustLedger(),
      executionWorkspace: 'C:\\workspace',
      worktrees: makeTestWorktrees('C:\\workspace'),
      execPhases: (entree.phases ?? ['build']) as never,
      ...(entree.panel ? { judgeFanOut: () => entree.panel! } : {}),
      ...(entree.sousTaches
        ? {
            decompose: async () =>
              entree.sousTaches!.map((id) => ({ id, prompt: `fais ${id}`, deps: [] }))
          }
        : {}),
      onRunQuotaWalled: suspendus
    })
    return {
      banc,
      etapes,
      suspendus,
      cout,
      orch,
      lancer: (tache = 'explique le calcul de src/x.ts') =>
        orch.run(tache, (etape) => etapes.push(etape)),
      de: (phase) =>
        banc.appels.filter(({ options }) => options.execution?.phaseAppelante === phase)
    }
  }

  /** Le texte de chaque envoi, dans l'ordre : les faux moteurs ne le gardent pas. */
  function ecouterLesMessages({ banc: { registry } }: Essai): string[] {
    const textes: string[] = []
    const envoyer = registry.send.bind(registry)
    registry.send = (id, messages, ...reste) => {
      textes.push(messages.map(({ content }) => content).join('\n'))
      return envoyer(id, messages, ...reste)
    }
    return textes
  }

  const bascules = ({ etapes }: Essai): (string | undefined)[] =>
    etapes.filter((etape) => etape.bascule).map(({ detail }) => detail)
  const refuse =
    (...comptes: string[]) =>
    ({ compte: id }: AppelRecu) =>
      comptes.includes(id) ? { erreur: refusClaude(HEBDO) } : undefined

  beforeEach(() => {
    vi.spyOn(console, 'info').mockImplementation(() => undefined)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('rejoue l’étape sur la cible suivante, et le run finit vert sans être suspendu', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: refuse('A')
    })

    await expect(e.lancer()).resolves.toMatchObject({ valid: true, gateBlocked: false })

    expect(parcours(e.banc)).toEqual(['claude/A/claude-opus-5-5', 'codex/X', 'codex/X'])
    const [, relais] = e.de('build')
    expect(relais.options).toMatchObject({ compteImpose: 'X', model: undefined })
    expect(e.suspendus).not.toHaveBeenCalled()
  })

  it('dit la bascule une seule fois, même quand chaque étape suivante la refait', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: refuse('A'),
      phases: ['frame', 'build']
    })

    await e.lancer()

    expect(e.banc.appels.filter(({ fournisseur }) => fournisseur === 'codex')).toHaveLength(3)
    expect(bascules(e)).toEqual([BASCULE])
    // Ni le compte actif de l'app ni le choix du fil ne bougent : le relais ne vaut que pour l'appel.
    expect(e.banc.etat).toEqual({ actifs: { claude: 'A', codex: 'X' }, choisis: {} })
  })

  it('dit aussi la bascule que le registre joue seul, entre deux comptes du même fournisseur', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('claude', 'B', 10)],
      repondre: refuse('A')
    })

    await expect(e.lancer()).resolves.toMatchObject({ valid: true })

    expect(parcours(e.banc)[1]).toBe('claude/B/claude-opus-5-5')
    expect(bascules(e)).toEqual([
      'Compte « A@exemple.fr » vide (quota épuisé) → suite sur « B@exemple.fr »'
    ])
  })

  it('rejoue sans session, avec le contexte entier, quand l’étape reprenait celle d’avant', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      phases: ['frame', 'build', 'clean'],
      repondre: ({ compte: id, options }) => {
        if (options.execution?.phaseAppelante !== 'build') return undefined
        if (id === 'A') return { erreur: refusClaude(HEBDO) }
        // Le quota de A revient pendant l'étape relayée : la suivante repart chez lui.
        e.banc.comptes[0] = compte('claude', 'A', 2, { mesureLe: Date.now() + 1000 })
        return undefined
      }
    })
    const messages = ecouterLesMessages(e)

    await expect(e.lancer()).resolves.toMatchObject({ valid: true })

    const [coupe, relais] = e.de('build')
    expect(coupe.session).toBe('session-claude-A')
    expect(messages[1]).toContain('ne les redemande pas')
    expect(relais).toMatchObject({ fournisseur: 'codex', session: undefined })
    expect(messages[2]).toContain('[phase frame]')
    expect(messages[2]).toContain('explique le calcul de src/x.ts')
    expect(messages[2]).not.toContain('ne les redemande pas')
    // Claude ne connaît pas la session ouverte chez ChatGPT : il reçoit lui aussi le contexte entier.
    expect(e.de('clean')).toMatchObject([{ compte: 'A', session: undefined }])
    expect(messages[3]).toContain('livrable de X')
  })

  it('garde les preuves et le coût de l’essai coupé, et prévient la suite du travail déjà fait', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: ({ compte: id }) => {
        if (id !== 'A') return { resultat: { text: 'VALIDE', usage: usage(0.25) } }
        const erreur = refusClaude(HEBDO, usage(1.5))
        attacherEvidenceALErreur(erreur, [
          {
            type: 'file_change',
            kind: 'mutation',
            status: 'completed',
            ok: true,
            summary: 'src/x.ts'
          }
        ])
        return { erreur }
      }
    })
    const messages = ecouterLesMessages(e)

    const resultat = await e.lancer()

    const build = e.etapes.find(({ step, status }) => step === 'exec' && status === 'completed')
    expect(build).toMatchObject({ provider: 'codex', costUsd: 1.75 })
    expect(build?.evidence?.map(({ summary }) => summary)).toContain('src/x.ts')
    expect(resultat.costUsd).toBeCloseTo(2)
    expect(messages[0]).not.toContain('coupé par le quota')
    expect(messages[1]).toContain('coupé par le quota')
  })

  it('relaie chaque sous-tâche d’un build découpé, et le juge qui les réunit', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: refuse('A'),
      sousTaches: ['un', 'deux']
    })

    await expect(e.lancer()).resolves.toMatchObject({ valid: true })

    const relais = e.banc.appels.filter(({ fournisseur }) => fournisseur === 'codex')
    expect(relais.map(({ options }) => options.execution?.phaseAppelante)).toEqual([
      'build',
      'build',
      'judge'
    ])
    expect(bascules(e)).toEqual([BASCULE])
  })

  it('écrit la bascule dans le RUN.md et dans l’activité du run, joué par la vraie commande', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: refuse('A')
    })
    const fil = { id: 'conv-1', title: 'Fil', messages: [], runPaths: [] as string[] }
    const os = {
      executionWorkspace: 'C:\\workspace',
      conversations: {
        get: () => fil,
        attachRun: () => fil,
        listAvecTexte: () => [],
        listResumes: () => []
      },
      runsWithGate: () => [],
      registry: e.banc.registry,
      roles: e.orch.deps.roles,
      // Au-delà du 12e, `runTask` et `run` n'ont plus les mêmes paramètres.
      runTask: (...args: unknown[]) =>
        e.orch.run(...(args.slice(0, 12) as Parameters<Orchestrator['run']>))
    }
    const activite: string[] = []
    let runPath: string | undefined
    const bus = new AppCommandBus(os as never, (event) => {
      const {
        type,
        runPath: chemin,
        step
      } = event as {
        type: string
        runPath?: string
        step?: OrchestrationStep
      }
      if (type === 'orchestrate-start') runPath = chemin
      if (type === 'orchestrate-step' && step?.bascule) activite.push(step.detail ?? '')
    })
    try {
      const rendu = await bus.exec(
        'orchestrate',
        { task: `/frame le calcul de src/x.ts ${Date.now()}` },
        'conv-1'
      )
      expect(rendu.error).toBeUndefined()
      const md = readFileSync(runPath!, 'utf8')
      expect(md).toMatch(/^status: green/m)
      expect(md.split(/^## Journal$/m)[1].split(BASCULE)).toHaveLength(2)
      expect(activite).toEqual([BASCULE])
    } finally {
      if (runPath) supprimerArbre(dirname(runPath))
    }
  })

  it('relaie aussi le juge, seul ou en panel', async () => {
    const comptes = [compte('claude', 'A', 20), compte('codex', 'X', 10)]
    const repondre = ({ compte: id, options }: AppelRecu): Reponse | undefined =>
      id === 'A' && options.execution?.phaseAppelante === 'judge'
        ? { erreur: refusClaude(HEBDO) }
        : undefined
    const juge = { provider: 'claude', model: 'claude-opus-5-5' }
    for (const panel of [undefined, [juge, { ...juge, model: 'claude-sonnet-5' }]]) {
      const e = essai({ comptes, repondre, panel })
      await expect(e.lancer()).resolves.toMatchObject({ valid: true })
      expect(e.de('judge').at(-1)?.compte).toBe('X')
      expect(e.suspendus).not.toHaveBeenCalled()
    }
  })

  it('ne suspend qu’une fois TOUTES les cibles vides, chacune essayée une fois, à la première heure de retour', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-17T08:00:00Z'), toFake: ['Date'] })
    try {
      const e = essai({
        comptes: [compte('claude', 'A', 20), compte('claude', 'B', 30), compte('codex', 'X', 10)],
        repondre: ({ compte: id }) => ({ erreur: refusClaude(id === 'X' ? SESSION : HEBDO) })
      })

      await expect(e.lancer()).rejects.toThrow(/Tous les comptes possibles sont vides/)

      expect(e.banc.appels.map(({ compte: id }) => id)).toEqual(['A', 'B', 'X'])
      expect(e.suspendus).toHaveBeenCalledTimes(1)
      const [, mur] = e.suspendus.mock.calls[0]
      expect(new Date(mur.resumeAfter).toISOString()).toBe('2026-12-17T12:00:00.000Z')
    } finally {
      vi.useRealTimers()
    }
  })

  it('un relais qui revient sur une cible déjà essayée s’arrête au lieu de tourner', async () => {
    const e = essai({
      comptes: [compte('claude', 'A', 20), compte('codex', 'X', 10)],
      repondre: () => undefined
    })
    const vers = { fournisseur: 'codex', compte: 'X', raison: 'quota épuisé' }
    const envois = vi.fn(async () => {
      throw Object.assign(refusClaude(HEBDO), { basculeVers: vers })
    })
    e.banc.registry.send = envois

    await expect(e.lancer()).rejects.toThrow(/weekly limit/)

    expect(envois).toHaveBeenCalledTimes(2)
    expect(e.suspendus).toHaveBeenCalledTimes(1)
  })
})

const usage = (costUsd: number): NonNullable<SendResult['usage']> => ({
  inputTokens: 10,
  outputTokens: 5,
  costUsd
})
