import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { CostAggregator } from '../dashboards/cost'
import { compileExecutionQuote } from './execution-quote'
import { Orchestrator } from './orchestrator'
import { ProviderRegistry } from '../providers/registry'
import type {
  Message,
  ProviderAdapter,
  SendOptions,
  SendResult,
  StreamChunk
} from '../providers/types'
import { RoleModelConfig } from '../profil/roles'
import { TrustLedger } from '../trust/ledger'
import { makeTestWorktrees } from './orchestrator.test-helpers'

/**
 * Un `/scout` rendait sa liste avec « Réserves du juge (non corrigées) » : le juge savait la liste
 * fausse, et l'utilisateur la recevait fausse (5 scouts sur 5 le 2026-12-25). Le scout corrige
 * maintenant sa liste une fois, sans repayer de juge : relancer scout + juge à chaque remarque
 * mineure ne converge pas (`orchestrator.scout-reserves-mineures.test.ts`).
 */
const COMMIT_PERIME = '35268fd4'
const COMMIT_A_JOUR = 'cd4ea461'
const RESERVE = `la piste 3 demande de publier \`${COMMIT_PERIME}\`, refait depuis sous \`${COMMIT_A_JOUR}\`.`
const VERDICT_MINEUR = `VALIDE\n\nSCORE: 89\n\nOBJECTIONS:\n- OK: piste 1 tenue.\n- MINEUR: ${RESERVE}`
const VERDICT_MAJEUR =
  'DEFAUT: piste 1 réfutée\n\nSCORE: 60\n\nOBJECTIONS:\n- MAJEUR: la piste 1 est réfutée.'
const VERDICT_SANS_REMARQUE = 'VALIDE\n\nSCORE: 92\n\nOBJECTIONS:\n- OK: tout tient.'

const liste = (commit: string): string =>
  '## Cible\nLe démarrage\n\n| Score | Type | What | Why | How |\n|---|---|---|---|---|\n' +
  `| 62 | 🔧 fix | Blocage au démarrage | 7,5 s mesurées | Publier ${commit} |`

/** Un scout qui rend ses textes dans l'ordre (une erreur est levée), un juge qui rend ses verdicts. */
class ScoutEtJuge implements ProviderAdapter {
  readonly id = 'scout-et-juge'
  readonly supportsExecution = true
  juges = 0
  readonly consignesDuScout: string[] = []
  constructor(
    private readonly scouts: Array<string | Error>,
    private readonly verdicts: string[]
  ) {}

  async auth(): Promise<boolean> {
    return true
  }

  // eslint-disable-next-line require-yield
  async *send(
    messages: Message[],
    options: SendOptions = {}
  ): AsyncGenerator<StreamChunk, SendResult, void> {
    const usage = { inputTokens: 4, outputTokens: 2, costUsd: 0.001 }
    const systemInjected = Boolean(options.system)
    if ((options.model ?? '').startsWith('juge')) {
      if (this.juges >= 6) throw new Error('boucle scout + juge non arrêtée')
      const text = this.verdicts[Math.min(this.juges, this.verdicts.length - 1)]!
      this.juges += 1
      return { text, provider: this.id, usage, systemInjected }
    }
    const consigne = `${options.system ?? ''}\n${messages.map((m) => String(m.content ?? '')).join('\n')}`
    // L'étape qui retient les leçons, après le juge, n'est pas un scout.
    if (!/phase SCOUT/u.test(consigne)) {
      return { text: 'rien à retenir', provider: this.id, usage, systemInjected }
    }
    const sortie = this.scouts[Math.min(this.consignesDuScout.length, this.scouts.length - 1)]!
    this.consignesDuScout.push(consigne)
    if (sortie instanceof Error) throw sortie
    return { text: sortie, provider: this.id, usage, systemInjected }
  }
}

type DepsOrchestrateur = ConstructorParameters<typeof Orchestrator>[0]

const lancer = (
  provider: ScoutEtJuge,
  dejaPayees: { phase: 'scout'; text: string }[] = [],
  deps: Partial<DepsOrchestrateur> = {}
): ReturnType<Orchestrator['run']> =>
  new Orchestrator({
    registry: new ProviderRegistry().register(provider),
    roles: new RoleModelConfig({
      orchestrator: { provider: provider.id, model: 'orch' },
      subagent: { provider: provider.id, model: 'ouvrier' },
      judge: { provider: provider.id, model: 'juge-1' }
    }),
    cost: new CostAggregator(),
    trust: new TrustLedger(),
    executionWorkspace: 'C:\\ws',
    worktrees: makeTestWorktrees('C:\\ws'),
    classifyPhases: () => ['scout'],
    ...deps
  }).run(
    "/scout les problèmes d'autowin",
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    dejaPayees
  )

let cwdSpy: ReturnType<typeof vi.spyOn>
beforeAll(() => {
  // Racine vide : sinon la mesure de code périmé coupe la boucle avant toute réparation.
  cwdSpy = vi
    .spyOn(process, 'cwd')
    .mockReturnValue(mkdtempSync(`${tmpdir()}/autowin-scout-correction-`))
})
afterAll(() => cwdSpy.mockRestore())

describe('un /scout corrige sa liste avec les remarques mineures du juge avant de la rendre', () => {
  it('rend la liste CORRIGÉE, après un seul passage de scout et aucun nouveau juge', async () => {
    const provider = new ScoutEtJuge([liste(COMMIT_PERIME), liste(COMMIT_A_JOUR)], [VERDICT_MINEUR])
    const resultat = await lancer(provider)

    expect(resultat.valid).toBe(true)
    expect(resultat.gateBlocked).toBe(false)
    expect(resultat.result).toContain(`Publier ${COMMIT_A_JOUR}`)
    expect(resultat.result).not.toContain(`Publier ${COMMIT_PERIME}`)
    expect(resultat.result).not.toContain('non corrigées')
    // La dernière version n'a pas été relue : la liste le dit au lieu de passer pour vérifiée.
    expect(resultat.result).toMatch(/1 remarque mineure du juge.*n'a pas été relue/u)
    expect(provider.consignesDuScout).toHaveLength(2)
    expect(provider.juges).toBe(1)
    // Le scout a reçu la remarque, et l'ordre de rendre la liste entière.
    expect(provider.consignesDuScout[1]).toContain(RESERVE)
    expect(provider.consignesDuScout[1]).toContain('liste ENTIÈRE')
  })

  it('après un MAJEUR réparé, les mineures restantes sont corrigées elles aussi', async () => {
    const provider = new ScoutEtJuge(
      [liste('aaaa'), liste(COMMIT_PERIME), liste(COMMIT_A_JOUR)],
      [VERDICT_MAJEUR, VERDICT_MINEUR]
    )
    const resultat = await lancer(provider)

    expect(resultat.result).toContain(`Publier ${COMMIT_A_JOUR}`)
    expect(provider.consignesDuScout).toHaveLength(3)
    expect(provider.juges).toBe(2)
  })

  it('sans remarque, aucun passage de plus', async () => {
    const provider = new ScoutEtJuge([liste(COMMIT_A_JOUR)], [VERDICT_SANS_REMARQUE])
    const resultat = await lancer(provider)

    expect(resultat.result).toBe(liste(COMMIT_A_JOUR))
    expect(provider.consignesDuScout).toHaveLength(1)
  })

  it('repris après une coupure, ne prend pas un ancien passage pour la correction', async () => {
    const provider = new ScoutEtJuge([liste(COMMIT_A_JOUR)], [VERDICT_MINEUR])
    const resultat = await lancer(provider, [
      { phase: 'scout', text: liste('aaaa') },
      { phase: 'scout', text: liste(COMMIT_PERIME) }
    ])

    expect(resultat.result).toContain(`Publier ${COMMIT_A_JOUR}`)
    expect(provider.consignesDuScout).toHaveLength(1)
    expect(provider.consignesDuScout[0]).toContain(RESERVE)
  })

  it('sous un budget bloquant, aucun passage de plus : la remarque reste écrite', async () => {
    const provider = new ScoutEtJuge([liste(COMMIT_PERIME)], [VERDICT_MINEUR])
    const devis = compileExecutionQuote('/scout les problèmes', { spendEnforcement: 'blocking' })
    const resultat = await lancer(provider, [], { currentExecutionQuote: () => devis })

    expect(provider.consignesDuScout).toHaveLength(1)
    expect(resultat.result).toContain('Réserves du juge (non corrigées)')
  })

  it.each([
    ['le scout tombe en panne', new Error('quota épuisé')],
    ['le scout rend un compte rendu au lieu de la liste', 'J’ai corrigé la remarque.']
  ])('%s : la liste relue est gardée, et la remarque reste écrite', async (_cas, deuxieme) => {
    const provider = new ScoutEtJuge([liste(COMMIT_PERIME), deuxieme], [VERDICT_MINEUR])
    const resultat = await lancer(provider)

    expect(resultat.valid).toBe(true)
    expect(resultat.result.startsWith(liste(COMMIT_PERIME))).toBe(true)
    expect(resultat.result).not.toContain('J’ai corrigé la remarque.')
    expect(resultat.result).toContain('Réserves du juge (non corrigées)')
    expect(resultat.result).toContain(RESERVE)
    expect(provider.consignesDuScout.length).toBeGreaterThanOrEqual(2)
  })
})
