import { describe, expect, it } from 'vitest'
import { SEUIL_ROUGE_ANCIEN_JOURS } from '../dashboards/runs-scan'
import { collectOrchestrationContext } from '../orchestration/orchestration-context'
import { AppCommandBus } from './commands'

/**
 * Le 2026-12-25, le contexte d'un lot disait « scout-comment-ameliorer-jeu… (open, bloqué) » d'un run
 * parti quelques secondes plus tôt, et citait encore des rouges du 11 et du 19 octobre : `open` comptait
 * toujours pour « bloqué », et les 24 RUN.md les plus récents étaient cités sans limite d'âge. Le
 * contexte est lu ici tel que l'orchestration le reçoit : l'instantané du bus, puis la collecte.
 */
describe('les runs servis à l’agent : en cours ou bloqués, et récents', () => {
  type OsDouble = ConstructorParameters<typeof AppCommandBus>[0]
  const JOUR_MS = 24 * 3600_000
  const maintenant = Date.now()

  const entree = (subject: string, session: string, status: string, ilYaMs = 0): object => ({
    subject,
    session,
    path: `D:/runs/${session}/${subject}-workspace/RUN.md`,
    mtime: maintenant - ilYaMs,
    summary: { status, dodTotal: 1, dodChecked: 0 },
    blocked: true
  })

  const bus = (runs: object[]): AppCommandBus =>
    new AppCommandBus(
      {
        executionWorkspace: process.cwd(),
        conversations: { listResumes: () => [] },
        registry: { ids: () => ['claude'] },
        roles: { all: () => ({}), getBinding: () => undefined },
        runsWithGate: async () => runs,
        budget: () => ({ pricedSpendUsd: 0 }),
        getWorktreeActivity: () => [],
        travauxNonPublies: () => [],
        travauxNonPubliesBornes: () => []
      } as unknown as OsDouble,
      () => {}
    )

  const contexte = async (b: AppCommandBus): Promise<string> =>
    collectOrchestrationContext({ task: 't', runs: (await b.snapshot()).runs })

  it('le run ouvert d’un fil dont l’orchestration tourne se lit « en cours », pas « bloqué »', async () => {
    const b = bus([
      entree('scout-comment-ameliorer-jeu-lancer-scout-my2re44u', 'conv-426', 'open'),
      entree('build-autre-sujet-my2s5p32', 'conv-9', 'open')
    ])
    b.registerOrchestration('conv-426')

    const texte = await contexte(b)

    expect(texte).toContain('scout-comment-ameliorer-jeu-lancer-scout-my2re44u (open, en cours)')
    expect(texte).toContain('build-autre-sujet-my2s5p32 (open, bloqué)')
    expect((await b.snapshotForPrompt()).runsBlocked).toEqual([
      { subject: 'build-autre-sujet-my2s5p32', status: 'open' }
    ])
  })

  it('seul le run le plus récent du fil est en cours : un run ouvert plus ancien du même fil reste bloqué', async () => {
    const b = bus([
      entree('build-reprise-my2s5p32', 'conv-426', 'open'),
      entree('build-abandonne-mxky932y', 'conv-426', 'open', 3 * JOUR_MS)
    ])
    b.registerOrchestration('conv-426')

    const texte = await contexte(b)

    expect(texte).toContain('build-reprise-my2s5p32 (open, en cours)')
    expect(texte).toContain('build-abandonne-mxky932y (open, bloqué)')
  })

  it(`un rouge de plus de ${SEUIL_ROUGE_ANCIEN_JOURS} jours n’est plus cité ; un rouge plus récent l’est encore`, async () => {
    const b = bus([
      entree(
        'build-uniwork-immo-tableau-mxky932y',
        'conv-399',
        'red',
        (SEUIL_ROUGE_ANCIEN_JOURS - 1) * JOUR_MS
      ),
      entree(
        'passe-vrai-fond-accueil-look-mveuoe1x',
        'conv-301',
        'red',
        (SEUIL_ROUGE_ANCIEN_JOURS + 1) * JOUR_MS
      )
    ])

    const texte = await contexte(b)

    expect(texte).toContain('build-uniwork-immo-tableau-mxky932y (red, bloqué)')
    expect(texte).not.toContain('passe-vrai-fond-accueil-look')
    expect((await b.snapshotForPrompt()).runsBlocked.map((r) => r.subject)).toEqual([
      'build-uniwork-immo-tableau-mxky932y'
    ])
  })
})
