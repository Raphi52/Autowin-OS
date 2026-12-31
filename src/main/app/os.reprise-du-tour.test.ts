import '../fichiers/disque-en-memoire.test-helpers'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { AutowinOS } from './os'
import { saveOrchestrationState } from '../runs/orchestration-state'
import type { OrchestrationRunState } from '../runs/orchestration-state'

/**
 * LA REPRISE VUE DEPUIS `os.ts`, SUR DE VRAIS ÉTATS ENREGISTRÉS ET UN VRAI DÉPÔT.
 *
 * Les regles de decision sont testees seules (`acquired-analysis.test.ts`, `think-briefing.test.ts`) ;
 * ce fichier teste le BRANCHEMENT : les etats relus de leur dossier (en memoire), le `git diff` reel des fichiers que
 * le briefing cite, et le run vivant d'un tour (2026-09-30 : run-3180eec71b06-1 repris au
 * redemarrage, puis run-66d6d5bdfc5a-1 lance sur le MEME tour et `think` repaye 1,94 $).
 */
const dossiers: string[] = []
const temporaire = (prefixe: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefixe))
  dossiers.push(d)
  return d
}
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

function osSur(racineEtats: string, vivants: string[] = []): AutowinOS {
  const os = Object.create(AutowinOS.prototype) as AutowinOS
  Object.defineProperty(os, 'orchestrationStateRoot', { value: racineEtats })
  Object.defineProperty(os, 'liveOrchestrationRunIds', { value: new Set(vivants) })
  return os
}

const etat = (patch: Partial<OrchestrationRunState>): OrchestrationRunState =>
  ({
    runId: 'run-a',
    task: 'Traite ENSEMBLE ces 8 candidats',
    conversationId: 'conv-890',
    turnId: 'tour-386f',
    phaseOutputs: [{ phase: 'frame', text: 'cadre' }],
    startedAt: 1,
    updatedAt: Date.now() - 1_000,
    ...patch
  }) as OrchestrationRunState

describe('le run vivant d’un tour (os.liveOrchestrationForTurn)', () => {
  it('rend le run que ce process exécute pour CE tour de CETTE conversation', async () => {
    const racine = temporaire('etats-')
    saveOrchestrationState(racine, etat({ runId: 'run-3180' }))
    saveOrchestrationState(racine, etat({ runId: 'run-autre-tour', turnId: 'tour-suivant' }))
    const os = osSur(racine, ['run-3180', 'run-autre-tour'])

    expect(await os.liveOrchestrationForTurn('conv-890', 'tour-386f')).toBe('run-3180')
    expect(await os.liveOrchestrationForTurn('conv-890', 'tour-inconnu')).toBeUndefined()
    expect(await os.liveOrchestrationForTurn('conv-999', 'tour-386f')).toBeUndefined()
    expect(await os.liveOrchestrationForTurn('conv-890', undefined)).toBeUndefined()
  })

  it('ignore un état du même tour que ce process n’exécute pas', async () => {
    const racine = temporaire('etats-')
    saveOrchestrationState(racine, etat({ runId: 'run-3180' }))
    expect(
      await osSur(racine, []).liveOrchestrationForTurn('conv-890', 'tour-386f')
    ).toBeUndefined()
  })
})

describe('reprise du briefing think (os.acquiredAnalysisForConversation)', () => {
  /**
   * Un seul vrai dépôt, jamais modifié par les cas : trois commits préparés en trois commandes git, dont le
   * dernier est extrait. Chaque cas choisit le commit que son briefing a lu. Un dépôt par cas en demandait
   * cinq de plus, et chacune peut attendre 10 s quand le disque du poste se fige.
   */
  // Hors de `mkdtempSync` : git ne voit pas le disque en mémoire. `git init` crée le dossier lui-même.
  const depot = join(tmpdir(), `autowin-reprise-depot-${randomUUID()}`)
  let avantLeFichierCite = ''
  let avantLAutreFichier = ''
  beforeAll(() => {
    const git = (args: string[], input = ''): string =>
      execFileSync('git', args, { encoding: 'utf8', input, windowsHide: true })
    const commit = (marque: number, fichiers: Record<string, string>): string =>
      [
        'commit refs/heads/main',
        `mark :${marque}`,
        'committer t <t@t> 0 +0000',
        'data 0',
        ...Object.entries(fichiers).flatMap(([chemin, contenu]) => [
          `M 100644 inline ${chemin}`,
          `data ${contenu.length}`,
          contenu
        ]),
        ''
      ].join('\n')
    git(['init', '-q', '--template=', '-b', 'main', depot])
    const shas = git(
      ['-C', depot, 'fast-import', '--quiet'],
      commit(1, { 'src/cite.ts': 'export const a = 1', 'src/autre.ts': 'export const b = 1' }) +
        commit(2, { 'src/cite.ts': 'export const a = 2' }) +
        commit(3, { 'src/autre.ts': 'export const b = 2' }) +
        'get-mark :1\nget-mark :2\n'
    )
    ;[avantLeFichierCite, avantLAutreFichier] = shas.trim().split('\n')
    git(['-C', depot, 'reset', '-q', '--hard'])
  })
  afterAll(() => supprimerArbre(depot))

  function etatsAvecBriefing(codeSha: string): string {
    const racine = temporaire('etats-')
    saveOrchestrationState(
      racine,
      etat({
        runId: 'run-3180',
        phaseOutputs: [
          { phase: 'think', text: '## Localisation\n- `src/cite.ts:1` lecture', codeSha },
          { phase: 'frame', text: 'cadre' }
        ]
      })
    )
    return racine
  }

  it('reprend think pour le même tour quand aucun fichier cité n’a changé', async () => {
    const racine = etatsAvecBriefing(avantLAutreFichier)

    const acquis = await osSur(racine).acquiredAnalysisForConversation(
      'Dépôt : D:\\AutoWinOS. Traite ENSEMBLE ces 8 candidats',
      'conv-890',
      Date.now(),
      { turnId: 'tour-386f', workspace: depot }
    )

    expect(acquis.map((o) => o.phase)).toEqual(['think', 'frame'])
  })

  it('rejoue think quand un fichier cité a changé depuis le commit du briefing', async () => {
    const racine = etatsAvecBriefing(avantLeFichierCite)

    const acquis = await osSur(racine).acquiredAnalysisForConversation(
      'Traite ENSEMBLE ces 8 candidats',
      'conv-890',
      Date.now(),
      { turnId: 'tour-386f', workspace: depot }
    )

    expect(acquis.map((o) => o.phase)).toEqual(['frame'])
  })

  it('rejoue think quand git ne peut pas répondre (dossier hors dépôt)', async () => {
    const racine = etatsAvecBriefing(avantLAutreFichier)
    const acquis = await osSur(racine).acquiredAnalysisForConversation(
      'Traite ENSEMBLE ces 8 candidats',
      'conv-890',
      Date.now(),
      { turnId: 'tour-386f', workspace: tmpdir() }
    )

    expect(acquis.map((o) => o.phase)).toEqual(['frame'])
  })
})
