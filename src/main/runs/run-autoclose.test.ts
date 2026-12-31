import { execFile } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  autoCloseBranch,
  autoCloseRun,
  captureCloseBaseline,
  closeGreenRunOnDisk,
  porteLaProvenanceDuRun,
  defaultGitRunner,
  detectSecret,
  parsePorcelainPaths,
  plageDesCommitsLocaux,
  projectPublicationNeedsRetry,
  publierLesCommitsLocaux,
  type GitRunner
} from './run-autoclose'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { observeOutcomeLearning } from '../commands/apprentissage'
import { avertissementDePublication } from '../../shared/echec-publication'

/** Les leçons déposées : le service du Brain n'est jamais joint depuis un test. */
const brain = vi.hoisted(() => ({ faits: [] as string[] }))
vi.mock('../brain/brain-remember', async (original) => ({
  ...(await original<typeof import('../brain/brain-remember')>()),
  rememberFact: async ({ fact }: { fact: string }) => {
    brain.faits.push(fact)
    return { stored: true }
  }
}))
/** Le vrai lanceur de commandes, que seul le test des fenêtres remplace. */
const execution = vi.hoisted(() => ({
  espion: undefined as typeof import('../gel/execution-hors-fil').execFileHorsFil | undefined
}))
vi.mock('../gel/execution-hors-fil', async (original) => {
  const reel = await original<typeof import('../gel/execution-hors-fil')>()
  return {
    ...reel,
    execFileHorsFil: (...args: Parameters<typeof reel.execFileHorsFil>) =>
      (execution.espion ?? reel.execFileHorsFil)(...args)
  }
})

/** Vrais dépôts git en tmp : sous charge parallèle, le budget vitest par défaut (5 s) est trop court. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const run = promisify(execFile)
/** Vrai git (pas un mock) : c'est le comportement de git qu'on veut prouver, pas notre idée de git. */
const realGit: GitRunner = async (args, cwd) => (await run('git', args, { cwd })).stdout

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) supprimerArbre(d)
})

describe('acquittement de publication projet', () => {
  const report = (project: Parameters<typeof projectPublicationNeedsRetry>[0]['project']) => ({
    runId: 'run-1',
    branch: 'autowin/run-1',
    project,
    brain: { status: 'skipped' as const, reason: 'no-changes' as const },
    at: new Date(0).toISOString()
  })

  it('laisse rejouables les echecs transport', () => {
    expect(projectPublicationNeedsRetry(report({ status: 'failed', error: 'reseau' }))).toBe(true)
  })

  it('acquitte un depot purement local : sans distant, il n y a rien a rejouer', () => {
    expect(projectPublicationNeedsRetry(report({ status: 'skipped', reason: 'no-remote' }))).toBe(
      false
    )
  })

  it('acquitte un push reussi et un blocage terminal de contenu', () => {
    expect(
      projectPublicationNeedsRetry(report({ status: 'pushed', branch: 'autowin/run-1', files: 2 }))
    ).toBe(false)
    expect(
      projectPublicationNeedsRetry(report({ status: 'skipped', reason: 'secret-detected' }))
    ).toBe(false)
  })
})

describe('defaultGitRunner — processus invisible', () => {
  it('chaque commande Git part sans ouvrir de fenêtre, envoi vers un distant compris', async () => {
    const lancees: Array<{ args: readonly string[]; cachee: unknown }> = []
    execution.espion = (async (
      _exe: string,
      args: readonly string[],
      options?: { windowsHide?: boolean }
    ) => {
      lancees.push({ args, cachee: options?.windowsHide })
      return { stdout: '', stderr: '' }
    }) as never
    try {
      const git = await defaultGitRunner()
      await git(['status', '--porcelain'], 'C:/depot')
      await git(['push', 'origin', 'main'], 'C:/depot')
    } finally {
      execution.espion = undefined
    }
    expect(lancees.map((l) => l.args[0])).toEqual(['status', 'remote', 'push'])
    expect(lancees.map((l) => l.cachee)).toEqual([true, true, true])
  })
})

type Depot = { repo: string; remote: string }

/**
 * Dépôt de travail + un « distant » local (bare) pour observer un vrai push. `autowin` (vrai par
 * défaut) : le dépôt porte le `package.json` d'Autowin (nom `autowin-os`), comme le vrai dépôt ;
 * `false` = un dépôt tiers, que la garde d'envoi ne laisse jamais partir.
 * fix-ok: cause mesurée — avant la garde, les 3 tests « dépôt tiers » rendaient `pushed` (rouge
 * mesuré : 3 échecs, puis 54/54 verts après la garde) ; le témoin Autowin par défaut garde les autres.
 */
async function repoWithRemote({ autowin = true }: { autowin?: boolean } = {}): Promise<Depot> {
  const root = mkdtempSync(join(tmpdir(), 'autowin-autoclose-'))
  dirs.push(root)
  const repo = join(root, 'work')
  const remote = join(root, 'remote.git')
  mkdirSync(repo)
  await run('git', ['init', '--bare', remote])
  await run('git', ['init', '-b', 'travail'], { cwd: repo })
  await run('git', ['config', 'user.email', 't@t.t'], { cwd: repo })
  await run('git', ['config', 'user.name', 'T'], { cwd: repo })
  writeFileSync(join(repo, 'base.txt'), 'base\n')
  if (autowin) writeFileSync(join(repo, 'package.json'), '{"name":"autowin-os"}\n')
  await run('git', ['add', '-A'], { cwd: repo })
  await run('git', ['commit', '-m', 'base'], { cwd: repo })
  await run('git', ['remote', 'add', 'origin', remote], { cwd: repo })
  return { repo, remote }
}

describe('autoCloseRun — publication d’un run vert', () => {
  it.each(['la lecture de la branche', 'le refus du premier envoi'])(
    'relit l’interdiction d’un autre fil après %s',
    async (pendant) => {
      let interdit = false
      let commite = false
      const base = 'a'.repeat(40)
      const git = vi.fn<GitRunner>(async ([geste, option]) => {
        if (geste === 'status') return ' M texte.md\0'
        if (geste === 'write-tree') return 'index-avant'
        if (geste === 'commit') commite = true
        if (geste === 'rev-list') return '1'
        if (geste === 'remote') return 'origin'
        if (geste === 'log' && option === '-z') return base + '\tparent\tconv-7\ttravail\0'
        if (geste === 'rev-parse') {
          if (option === '--abbrev-ref') {
            interdit = pendant === 'la lecture de la branche'
            return 'main'
          }
          return option === 'HEAD' && commite ? 'b'.repeat(40) : base
        }
        if (geste === 'push') {
          interdit = true
          throw new Error('envoi refusé')
        }
        return ''
      })
      const resultat = await autoCloseRun({
        repo: 'projet',
        branch: 'auto/cas',
        message: 'texte',
        runGit: git,
        direct: true,
        retenir: (commits) =>
          interdit && commits.some((c) => c.porte === 'conv-7') ? 'sans push' : undefined
      })
      expect(git.mock.calls.filter(([args]) => args[0] === 'push')).toHaveLength(
        pendant === 'la lecture de la branche' ? 0 : 1
      )
      expect(resultat).toMatchObject({
        status: 'skipped',
        reason: 'publication-interdite',
        detail: expect.stringContaining('sans push')
      })
    }
  )

  it.each(['add', 'commit', 'remote'])(
    'un retrait pendant git %s empêche le geste suivant et tout envoi de secours',
    async (pendant) => {
      let retrait: string | undefined
      let commite = false
      const git = vi.fn<GitRunner>(async ([geste, option]) => {
        if (geste === pendant) retrait = 'accord retiré'
        if (geste === 'status') return ' M texte.md\0'
        if (geste === 'write-tree') return 'index-avant'
        if (geste === 'commit') commite = true
        if (geste === 'rev-parse') {
          if (option === '--abbrev-ref') return 'main'
          return (commite ? 'b' : 'a').repeat(40)
        }
        if (geste === 'rev-list') return '1'
        if (geste === 'remote') return 'origin'
        return ''
      })
      const res = await autoCloseRun({
        repo: 'projet',
        branch: 'auto/cas',
        message: 'texte',
        runGit: git,
        direct: true,
        refusDePublication: () => retrait
      })
      expect(res).toMatchObject({
        status: 'skipped',
        reason: 'publication-interdite',
        detail: 'accord retiré'
      })
      expect(commite).toBe(pendant !== 'add')
      if (!commite) expect(git).toHaveBeenLastCalledWith(['read-tree', 'index-avant'], 'projet')
      expect(git.mock.calls.map(([args]) => args[0])).not.toContain('push')
    }
  )

  it('commite et publie sur la branche dédiée SANS déplacer le HEAD local', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(join(repo, 'nouveau.ts'), 'export const x = 1\n')

    const res = await autoCloseRun({
      repo,
      branch: autoCloseBranch('run-42'),
      message: 'clôture auto',
      runGit: realGit
    })

    expect(res).toMatchObject({ status: 'pushed', branch: 'auto/run-42' })
    // La branche locale n'a PAS changé : l'utilisateur reste où il travaillait.
    expect((await run('git', ['branch', '--show-current'], { cwd: repo })).stdout.trim()).toBe(
      'travail'
    )
    // Le distant a bien reçu la branche dédiée…
    const remoteBranches = (await run('git', ['branch'], { cwd: remote })).stdout
    expect(remoteBranches).toContain('auto/run-42')
    // …et RIEN sur main/master.
    expect(remoteBranches).not.toContain('main')
    expect(remoteBranches).not.toContain('master')
  })

  it('REFUSE de publier sur main (garde d’équipe, non contournable par l’appelant)', async () => {
    const { repo } = await repoWithRemote()
    writeFileSync(join(repo, 'x.ts'), 'x\n')
    const git = vi.fn(realGit)

    const res = await autoCloseRun({ repo, branch: 'main', message: 'm', runGit: git })

    expect(res).toMatchObject({ status: 'skipped', reason: 'protected-branch' })
    expect(git).not.toHaveBeenCalled() // refus AVANT toute commande git
  })

  it('ne commite QUE les chemins demandés (dépôt partagé : le reste n’est pas emporté)', async () => {
    const { repo } = await repoWithRemote()
    writeFileSync(join(repo, 'du-run.md'), '# produit par le run\n')
    writeFileSync(join(repo, 'autrui.md'), '# travail de quelqu_un d_autre\n')
    await realGit(['add', 'autrui.md'], repo)

    const res = await autoCloseRun({
      repo,
      branch: 'auto/run-7',
      message: 'notes du run',
      paths: ['du-run.md'],
      push: false,
      runGit: realGit
    })

    expect(res).toMatchObject({ status: 'committed', files: 1 })
    const committed = (
      await run('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: repo })
    ).stdout
    expect(committed).toContain('du-run.md')
    expect(committed).not.toContain('autrui.md')
    // Le fichier d'autrui reste indexé, intact.
    expect((await run('git', ['status', '--porcelain'], { cwd: repo })).stdout).toContain(
      'A  autrui.md'
    )
  })

  it('ne crée pas de commit vide quand le run n’a rien changé', async () => {
    const { repo } = await repoWithRemote()
    const res = await autoCloseRun({ repo, branch: 'auto/run-1', message: 'm', runGit: realGit })
    expect(res).toMatchObject({ status: 'skipped', reason: 'no-changes' })
  })

  it('BLOQUE la publication si un secret apparaît dans ce qui serait publié', async () => {
    const { repo } = await repoWithRemote()
    writeFileSync(join(repo, 'base.txt'), 'base\nAKIAIOSFODNN7EXAMPLE\n')

    const res = await autoCloseRun({ repo, branch: 'auto/run-9', message: 'm', runGit: realGit })

    expect(res).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    // Rien n'a été commité.
    expect(
      (await run('git', ['log', '--oneline'], { cwd: repo })).stdout.trim().split('\n')
    ).toHaveLength(1)
  })

  it('bloque un secret dans un nouveau fichier avant commit et restaure l index', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(join(repo, 'nouveau.env'), 'AKIAIOSFODNN7EXAMPLE\n')
    writeFileSync(join(repo, 'deja-indexe.txt'), 'travail utilisateur\n')
    await realGit(['add', 'deja-indexe.txt'], repo)
    const indexBefore = (await realGit(['write-tree'], repo)).trim()

    const res = await autoCloseRun({
      repo,
      branch: 'auto/run-new-secret',
      message: 'ajoute un fichier',
      paths: ['nouveau.env'],
      runGit: realGit
    })

    expect(res).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect((await realGit(['write-tree'], repo)).trim()).toBe(indexBefore)
    expect((await realGit(['rev-list', '--count', 'HEAD'], repo)).trim()).toBe('1')
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-new-secret')
  })

  it('bloque un secret dans le chemin avant commit', async () => {
    const { repo, remote } = await repoWithRemote()
    const secretName = 'AKIAIOSFODNN7EXAMPLE.txt'
    writeFileSync(join(repo, secretName), 'contenu bénin\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/run-path-secret',
      message: 'ajoute un fichier',
      paths: [secretName],
      runGit: realGit
    })

    expect(res).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect((await realGit(['rev-list', '--count', 'HEAD'], repo)).trim()).toBe('1')
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-path-secret')
  })

  it('bloque un secret dans le message avant commit', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(join(repo, 'benign.txt'), 'contenu bénin\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/run-message-secret',
      message: 'task AKIAIOSFODNN7EXAMPLE',
      paths: ['benign.txt'],
      runGit: realGit
    })

    expect(res).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect((await realGit(['rev-list', '--count', 'HEAD'], repo)).trim()).toBe('1')
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-message-secret')
  })

  it('une défaillance git devient un échec rapporté, jamais une exception', async () => {
    const res = await autoCloseRun({
      repo: join(tmpdir(), 'depot-inexistant-autowin'),
      branch: 'auto/run-3',
      message: 'm',
      runGit: realGit
    })
    expect(res.status).toBe('failed')
  })
})

describe('périmètre du run (ce qui traînait AVANT n’est pas publié)', () => {
  it('ne commite que le delta produit par le run, pas les modifications préexistantes', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    // Travail d'une AUTRE session, déjà en cours avant le run, dans les deux dépôts.
    writeFileSync(join(repo, 'travail-concurrent.ts'), 'const autre = 1\n')
    writeFileSync(join(brain, 'note-en-attente.md'), '# pas de ce run\n')

    const baseline = await captureCloseBaseline(repo, brain, realGit)
    expect(baseline.project).toContain('travail-concurrent.ts')
    expect(baseline.brain).toContain('note-en-attente.md')

    // Puis le run produit SES fichiers, sous leur forme réelle (2026-10-13) : côté projet, le commit de
    // fusion de sa copie isolée ; côté Brain, une note portant SA provenance (`commands.ts`). Un simple
    // fichier apparu dans l'arbre partagé ne prouve plus rien : une autre conversation a pu l'écrire.
    writeFileSync(join(repo, 'du-run.ts'), 'export const y = 2\n')
    await realGit(['add', '--', 'du-run.ts'], repo)
    await realGit(['commit', '-m', 'agent run-77-1'], repo)
    writeFileSync(
      join(brain, 'du-run.md'),
      '# produit par le run\n\nProvenance Autowin (v1):\n- run: run-77\n'
    )

    const report = await closeGreenRunOnDisk({
      runId: 'run-77',
      task: 'ajoute deux fichiers',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'pushed', files: 1 })
    expect(report.brain).toMatchObject({ status: 'pushed', files: 1 })
    for (const [dir, mine, autrui] of [
      [repo, 'du-run.ts', 'travail-concurrent.ts'],
      [brain, 'du-run.md', 'note-en-attente.md']
    ] as const) {
      const committed = (
        await run('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: dir })
      ).stdout
      expect(committed).toContain(mine)
      expect(committed).not.toContain(autrui) // le travail d'autrui reste non commité
    }
    // Le commit fabriqué par la clôture (ici celui du Brain) suit `type(zone): phrase
    // (run-…)` (`titre-de-commit.ts`). Entrée qui ferait échouer ce test si la correction était
    // fausse : l'ancien titre `auto(run-77): ajoute deux fichiers`, rendu par le code d'avant.
    expect((await realGit(['log', '-1', '--format=%s'], brain)).trim()).toBe(
      'feat(agent): ajoute deux fichiers (run-77)'
    )
  })

  /**
   * LE CAS MESURÉ le 2026-10-13. Le run `run-a8a70cd0ee56-1` a fusionné SON travail
   * (`e58cc386 agent run-a8a70cd0ee56-1`, 13:40:16). Une seconde plus tard, sa clôture a commité
   * `be8c2f87 auto(run-a8a70cd0ee56-1)` : 36 fichiers que D'AUTRES conversations modifiaient dans
   * l'arbre partagé pendant qu'il tournait (dont un banc de test jetable). Côté Brain, `5089af8`
   * a emporté 10 notes d'autres conversations, sans aucune venant du run, et les a poussées. La
   * clôture prenait pour « fichiers du run » tout ce qui était modifié MAINTENANT et pas au départ.
   */
  it('LE CAS MESURÉ : le travail des AUTRES conversations, fait pendant le run, n’est pas embarqué', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    mkdirSync(join(brain, 'inbox'))
    const baseline = await captureCloseBaseline(repo, brain, realGit)

    // PENDANT le run, une autre conversation travaille dans les mêmes dépôts partagés.
    writeFileSync(join(repo, 'travail-d-une-autre-conv.ts'), 'export const autre = 1\n')
    writeFileSync(join(brain, 'inbox', 'note-d-une-autre-conv.md'), '# fait d’un autre fil\n')
    // Le run, lui : son travail arrive par la fusion de sa copie isolée…
    writeFileSync(join(repo, 'du-run.ts'), 'export const y = 2\n')
    await realGit(['add', '--', 'du-run.ts'], repo)
    await realGit(['commit', '-m', 'agent run-77-1'], repo)
    // …et sa leçon est déposée par l'app, avec la provenance du run (commands.ts).
    writeFileSync(
      join(brain, 'inbox', 'lecon-du-run.md'),
      '# leçon\n\nProvenance Autowin (v1):\n- run: run-77\n- workspace: D:/x\n'
    )

    const report = await closeGreenRunOnDisk({
      runId: 'run-77',
      task: 'ajoute un fichier',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    // Projet : seul le commit du run part ; le fichier de l'autre conversation n'est commité nulle part.
    expect(report.project).toMatchObject({ status: 'pushed', files: 1 })
    // Aucun commit fabriqué par la clôture : ni l'ancien `auto(run-…)`, ni le titre tiré de la
    // tâche (`titre-de-commit.ts`) — sans ce second motif, l'assertion passait à vide.
    const sujets = await realGit(['log', '--format=%s'], repo)
    expect(sujets).not.toMatch(/^auto\(/m)
    expect(sujets).not.toMatch(/\(run-77\)$/m)
    expect(
      await realGit(['status', '--porcelain', '--', 'travail-d-une-autre-conv.ts'], repo)
    ).toMatch(/^\?\?/)
    // Brain : la leçon du run part, la note de l'autre fil reste où elle est, non commitée.
    expect(report.brain).toMatchObject({ status: 'pushed', files: 1 })
    const commiteBrain = await realGit(['show', '--name-only', '--format=', 'HEAD'], brain)
    expect(commiteBrain).toContain('inbox/lecon-du-run.md')
    expect(commiteBrain).not.toContain('note-d-une-autre-conv.md')
    expect(await realGit(['status', '--porcelain', '-uall', '--', 'inbox'], brain)).toContain(
      'inbox/note-d-une-autre-conv.md'
    )
  })

  it('une note Brain d’un AUTRE run n’est pas embarquée, même avec une provenance', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    writeFileSync(join(brain, 'lecon-run-770.md'), 'Provenance Autowin (v1):\n- run: run-770\n')

    const report = await closeGreenRunOnDisk({
      runId: 'run-77',
      task: 'rien',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.brain).toMatchObject({ status: 'skipped', reason: 'no-changes' })
  })

  it('sans delta (le run n’a rien produit), rien n’est publié', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    writeFileSync(join(repo, 'preexistant.ts'), 'x\n')
    const baseline = await captureCloseBaseline(repo, brain, realGit)

    const report = await closeGreenRunOnDisk({
      runId: 'run-78',
      task: 'ne touche rien',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'no-changes' })
    expect(report.brain).toMatchObject({ status: 'skipped', reason: 'no-changes' })
  })
})

describe('travail DÉJÀ COMMITÉ par la fusion du worktree (arbre propre)', () => {
  /** Rejoue la vraie séquence : la fusion committe le travail de l'agent, l'arbre reste propre. */
  async function mergedByWorktree(repo: string, runId: string, file = 'du-run.ts'): Promise<void> {
    writeFileSync(join(repo, file), 'export const y = 2\n')
    await run('git', ['add', '-A'], { cwd: repo })
    await run('git', ['commit', '-m', `agent ${runId}-1`], { cwd: repo })
  }

  it('publie le run alors que `git status` ne montre RIEN (le trou observé en réel)', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    await mergedByWorktree(repo, 'run-77')

    // L'arbre est propre : c'est précisément l'état qui faisait sortir la clôture en « no-changes ».
    expect((await run('git', ['status', '--porcelain'], { cwd: repo })).stdout.trim()).toBe('')

    const report = await closeGreenRunOnDisk({
      runId: 'run-77',
      task: 'ajoute un fichier',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'pushed', branch: 'auto/run-77', files: 1 })
    expect((await run('git', ['branch'], { cwd: remote })).stdout).toContain('auto/run-77')
  })

  it('publie la plage Git exacte même si le commit agent porte un sujet conventionnel', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    writeFileSync(join(repo, 'du-run.ts'), 'export const y = 2\n')
    await run('git', ['add', '-A'], { cwd: repo })
    await run('git', ['commit', '-m', 'feat: add the requested behavior'], { cwd: repo })
    const publishedSha = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    writeFileSync(join(repo, 'autrui.ts'), 'export const foreign = true\n')
    await run('git', ['add', '-A'], { cwd: repo })
    await run('git', ['commit', '-m', 'chore: concurrent local work'], { cwd: repo })

    const report = await closeGreenRunOnDisk({
      runId: 'run-conventional',
      task: 'ajoute un fichier',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({
      status: 'pushed',
      branch: 'auto/run-conventional',
      files: 1
    })
    expect(
      (
        await run('git', ['rev-parse', 'refs/heads/auto/run-conventional'], { cwd: remote })
      ).stdout.trim()
    ).toBe(publishedSha)
  })

  it('refuse un secret ajouté puis supprimé dans un commit intermédiaire', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    const secretPath = join(repo, 'ephemeral.env')
    writeFileSync(secretPath, 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE\n')
    await run('git', ['add', 'ephemeral.env'], { cwd: repo })
    await run('git', ['commit', '-m', 'feat: temporary credentials'], { cwd: repo })
    rmSync(secretPath)
    await run('git', ['add', '-A'], { cwd: repo })
    await run('git', ['commit', '-m', 'fix: remove temporary credentials'], { cwd: repo })
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()

    const report = await closeGreenRunOnDisk({
      runId: 'run-secret-history',
      task: 'publie deux commits',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-secret-history')
  })

  it('refuse un secret transitoire sur une ligne commençant par deux plus', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    const secretPath = join(repo, 'ambiguous.patch')
    writeFileSync(secretPath, '++token = "0123456789abcdef"\n')
    await realGit(['add', 'ambiguous.patch'], repo)
    await realGit(['commit', '-m', 'feat: add generated patch'], repo)
    rmSync(secretPath)
    await realGit(['add', '-A'], repo)
    await realGit(['commit', '-m', 'fix: remove generated patch'], repo)
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()

    const report = await closeGreenRunOnDisk({
      runId: 'run-secret-plus-prefix',
      task: 'publie deux commits',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-secret-plus-prefix')
  })

  it('refuse un secret présent uniquement dans le message du commit', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    writeFileSync(join(repo, 'benign.txt'), 'contenu sans secret\n')
    await realGit(['add', 'benign.txt'], repo)
    await realGit(['commit', '-m', 'feat: benign content', '-m', 'AKIAIOSFODNN7EXAMPLE'], repo)
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()

    const report = await closeGreenRunOnDisk({
      runId: 'run-secret-message',
      task: 'publie un commit',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-secret-message')
  })

  it('refuse un secret présent uniquement dans un chemin transitoire', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    const secretName = 'AKIAIOSFODNN7EXAMPLE.txt'
    writeFileSync(join(repo, secretName), 'contenu sans secret\n')
    await realGit(['add', secretName], repo)
    await realGit(['commit', '-m', 'feat: add temporary file'], repo)
    rmSync(join(repo, secretName))
    await realGit(['add', '-A'], repo)
    await realGit(['commit', '-m', 'fix: remove temporary file'], repo)
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()

    const report = await closeGreenRunOnDisk({
      runId: 'run-secret-path',
      task: 'publie deux commits',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-secret-path')
  })

  it('refuse un secret transitoire introduit par une résolution de merge', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    await realGit(['switch', '-c', 'agent-merge'], repo)
    writeFileSync(join(repo, 'base.txt'), 'agent\n')
    await realGit(['add', 'base.txt'], repo)
    await realGit(['commit', '-m', 'feat: agent side'], repo)
    await realGit(['switch', 'travail'], repo)
    writeFileSync(join(repo, 'base.txt'), 'base side\n')
    await realGit(['add', 'base.txt'], repo)
    await realGit(['commit', '-m', 'feat: base side'], repo)
    await expect(realGit(['merge', '--no-ff', 'agent-merge'], repo)).rejects.toThrow()
    writeFileSync(join(repo, 'base.txt'), 'AKIAIOSFODNN7EXAMPLE\n')
    await realGit(['add', 'base.txt'], repo)
    await realGit(['commit', '-m', 'merge: resolve both sides'], repo)
    writeFileSync(join(repo, 'base.txt'), 'base\n')
    await realGit(['add', 'base.txt'], repo)
    await realGit(['commit', '-m', 'fix: remove merge residue'], repo)
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()

    const report = await closeGreenRunOnDisk({
      runId: 'run-secret-merge',
      task: 'publie une fusion',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: { baseSha: baseline.projectHead!, publishedSha },
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'secret-detected' })
    expect(await realGit(['branch'], remote)).not.toContain('auto/run-secret-merge')
  })

  it('s’abstient si l’historique contient le commit d’une AUTRE session', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)
    await mergedByWorktree(repo, 'run-88')
    // Une autre session committe sur la même base pendant le run.
    writeFileSync(join(repo, 'autrui.ts'), 'const autre = 1\n')
    await run('git', ['add', '-A'], { cwd: repo })
    await run('git', ['commit', '-m', 'travail d_une autre session'], { cwd: repo })

    const report = await closeGreenRunOnDisk({
      runId: 'run-88',
      task: 'ajoute un fichier',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'concurrent-commits' })
    expect((await run('git', ['branch'], { cwd: remote })).stdout).not.toContain('auto/run-88')
  })

  it('refuse une plage attestée dont le commit publié est introuvable', async () => {
    const { repo, remote } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)

    const report = await closeGreenRunOnDisk({
      runId: 'run-invalid-range',
      task: 'publie une plage impossible',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      projectPublication: {
        baseSha: baseline.projectHead!,
        publishedSha: 'f'.repeat(40)
      },
      runGit: realGit
    })

    expect(report.project).toMatchObject({
      status: 'skipped',
      reason: 'invalid-publication-range'
    })
    expect((await run('git', ['branch'], { cwd: remote })).stdout).not.toContain(
      'auto/run-invalid-range'
    )
  })

  it('un run vert qui n’a produit AUCUN commit ne publie rien', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseline = await captureCloseBaseline(repo, brain, realGit)

    const report = await closeGreenRunOnDisk({
      runId: 'run-99',
      task: 'ne touche rien',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'skipped', reason: 'no-changes' })
  })
})

describe('dossier NON SUIVI (le cas Brain : notes déposées dans inbox/)', () => {
  it('une reprise sans baseline publie le projet atteste mais ne touche jamais au Brain partage', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    const baseSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    const brainHead = (await realGit(['rev-parse', 'HEAD'], brain)).trim()
    writeFileSync(join(repo, 'recovered.txt'), 'publication recuperee\n')
    await realGit(['add', 'recovered.txt'], repo)
    await realGit(['commit', '-m', 'feat: recovered project'], repo)
    const publishedSha = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    writeFileSync(join(brain, 'brouillon-autrui.md'), '# ne jamais aspirer\n')

    const report = await closeGreenRunOnDisk({
      runId: 'run-recovered-safe',
      task: 'reprend le projet',
      projectRepo: repo,
      brainRepo: brain,
      projectPublication: { baseSha, publishedSha },
      recoveredWithoutBrainBaseline: true,
      runGit: realGit
    })

    expect(report.project).toMatchObject({ status: 'pushed', branch: 'auto/run-recovered-safe' })
    expect(report.brain).toMatchObject({
      status: 'skipped',
      reason: 'recovery-baseline-missing'
    })
    expect((await realGit(['rev-parse', 'HEAD'], brain)).trim()).toBe(brainHead)
    expect(await realGit(['status', '--porcelain', '-uall'], brain)).toContain(
      'brouillon-autrui.md'
    )
  })

  it('publie la note du run sans emporter le brouillon d’une autre session', async () => {
    const { repo } = await repoWithRemote()
    const brain = (await repoWithRemote()).repo
    // `inbox/` n'est pas suivi : git le replie en `?? inbox/` sans -uall, ce qui rendait le delta
    // vide (rien publié) — et un add du dossier aurait emporté le brouillon voisin.
    mkdirSync(join(brain, 'inbox'))
    writeFileSync(join(brain, 'inbox', 'autrui-en-cours.md'), '# brouillon d_une autre session\n')

    const baseline = await captureCloseBaseline(repo, brain, realGit)
    // Forme réelle d'une note de run : le bloc de provenance que l'app y écrit (`commands.ts`).
    writeFileSync(
      join(brain, 'inbox', 'note-du-run.md'),
      '# produit par le run\n\nProvenance Autowin (v1):\n- run: run-brain-1\n'
    )

    const report = await closeGreenRunOnDisk({
      runId: 'run-brain-1',
      task: 'dépose une note',
      projectRepo: repo,
      brainRepo: brain,
      baseline,
      runGit: realGit
    })

    expect(report.brain).toMatchObject({ status: 'pushed', files: 1 })
    const committed = (
      await run('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: brain })
    ).stdout
    expect(committed).toContain('note-du-run.md')
    expect(committed).not.toContain('autrui-en-cours.md')
    // Le brouillon d'autrui reste non suivi, intact.
    expect((await run('git', ['status', '--porcelain', '-uall'], { cwd: brain })).stdout).toContain(
      'autrui-en-cours.md'
    )
  })
})

describe('provenance d’une note Brain de run', () => {
  it('ligne exacte : `run-7` ne vaut pas pour `run-77`, fins de ligne Windows acceptées', () => {
    expect(porteLaProvenanceDuRun('x\nProvenance Autowin (v1):\n- run: run-77\n', 'run-77')).toBe(
      true
    )
    expect(porteLaProvenanceDuRun('Provenance Autowin (v1):\r\n- run: run-77\r\n', 'run-77')).toBe(
      true
    )
    expect(porteLaProvenanceDuRun('- run: run-77\n', 'run-7')).toBe(false)
    expect(porteLaProvenanceDuRun('- run: run-7\n', 'run-77')).toBe(false)
    expect(porteLaProvenanceDuRun('voir - run: run-77 ailleurs', 'run-77')).toBe(false)
  })

  it('le dépôt des leçons d’un run écrit bien cette ligne (sinon plus aucune note de run ne partirait)', async () => {
    const observer = observeOutcomeLearning as (bus: unknown, input: unknown) => Promise<unknown>
    await observer(
      {
        workspaceDuTour: 'C:/projet',
        outcomeLearning: {
          reserveProposal: () => () => undefined,
          recordProposal: () => undefined,
          observeOutcome: async () => undefined
        }
      },
      {
        conversationId: 'conv-lecon',
        turnId: 'tour-lecon',
        runId: 'run-77',
        resultText:
          'AUTOWIN_LESSON_V1: {"outcome":"success","title":"Audit des textes","body":"Le seuil est de 8 caractères.","type":"lesson","scope":"project","tags":["langue"],"confidence":"medium"}',
        valid: true,
        gateBlocked: false,
        gateReasons: [],
        reused: false,
        evidence: []
      }
    )
    expect(brain.faits).toHaveLength(1)
    expect(porteLaProvenanceDuRun(brain.faits[0]!, 'run-77')).toBe(true)
    expect(porteLaProvenanceDuRun(brain.faits[0]!, 'run-7')).toBe(false)
  })
})

describe('helpers', () => {
  it('detectSecret repère les motifs sensibles usuels', () => {
    expect(detectSecret('rien de spécial')).toBeUndefined()
    expect(detectSecret('AKIAIOSFODNN7EXAMPLE')).toBe('clé AWS')
    expect(detectSecret('-----BEGIN RSA PRIVATE KEY-----')).toBe('clé privée')
  })

  it('parsePorcelainPaths conserve les chemins exacts du format porcelain -z', () => {
    expect(
      parsePorcelainPaths(
        [
          ' M café -> littéral.ts',
          'R  nouveau\nnom.ts',
          'ancien "nom".ts',
          '?? ligne\nsuivante.txt',
          '?? guillemet"brut.ts',
          ''
        ].join('\0')
      )
    ).toEqual([
      'café -> littéral.ts',
      'nouveau\nnom.ts',
      'ligne\nsuivante.txt',
      'guillemet"brut.ts'
    ])
  })

  it('autoCloseBranch produit un nom sûr, jamais protégé', () => {
    expect(autoCloseBranch('run-ns-12')).toBe('auto/run-ns-12')
    expect(autoCloseBranch('run/étrange espace')).toMatch(/^auto\/run-/)
  })
})

// « la règle dépend du repo … je veux que ça reste générique ». Le DÉPÔT tranche.
describe('enchaînement générique : push direct si le dépôt l’accepte, sinon branche dédiée + PR', () => {
  it('dépôt qui accepte : poussé sur la branche courante, aucune PR', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(join(repo, 'a.ts'), 'a\n')
    const openPr = vi.fn(async () => 'PR 1')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r1',
      message: 'm',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    expect(openPr).not.toHaveBeenCalled()
    expect((await run('git', ['branch'], { cwd: remote })).stdout).not.toContain('auto/r1')
  })

  it('dépôt qui refuse (hook du distant) : branche dédiée poussée puis PR vers la branche courante', async () => {
    const { repo, remote } = await repoWithRemote()
    // Politique du distant : aucun push direct sur `travail`, comme une branche protégée Azure/GitHub.
    writeFileSync(
      join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nwhile read o n r; do [ "$r" = refs/heads/travail ] && { echo "PR requise"; exit 1; }; done\nexit 0\n',
      { mode: 0o755 }
    )
    writeFileSync(join(repo, 'b.ts'), 'b\n')
    const openPr = vi.fn(async () => 'PR 7')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r2',
      message: 'titre',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'auto/r2', mode: 'pr', pr: 'PR 7' })
    expect(openPr).toHaveBeenCalledWith(
      expect.objectContaining({ head: 'auto/r2', base: 'travail', title: 'titre' })
    )
    expect((await run('git', ['branch'], { cwd: remote })).stdout).toContain('auto/r2')
  })

  it('PR impossible : la branche reste poussée et le motif est rapporté', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(
      join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nread o n r\n[ "$r" = refs/heads/travail ] && exit 1\nexit 0\n',
      { mode: 0o755 }
    )
    writeFileSync(join(repo, 'c.ts'), 'c\n')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r3',
      message: 'm',
      runGit: realGit,
      direct: true,
      openPr: async () => {
        throw new Error('gh absent')
      }
    })
    expect(res).toMatchObject({
      status: 'pushed',
      branch: 'auto/r3',
      mode: 'pr',
      prError: 'gh absent'
    })
  })

  // Choix utilisateur (24/09/2026) : la règle dépend du dépôt (certains dépôts exigent une PR), mais
  // l'enchaînement reste générique. Un rejeu refusé pour une autre raison garde donc le repli sur la
  // branche dédiée + PR. ENTRÉE QUI DOIT FAIRE ÉCHOUER : une coupure du repli après un rejeu refusé.
  it('rejeu refusé pour une autre raison (distant encore à la base) : branche dédiée + PR, refus du rejeu tracé', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(
      join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nwhile read o n r; do [ "$r" = refs/heads/travail ] && { echo "PR requise"; exit 1; }; done\nexit 0\n',
      { mode: 0o755 }
    )
    writeFileSync(join(repo, 'rejeu.ts'), 'rejeu\n')
    const openPr = vi.fn(async () => 'PR 11')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r5',
      message: 'titre rejeu',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({
      status: 'pushed',
      branch: 'auto/r5',
      mode: 'pr',
      pr: 'PR 11',
      directRefused: expect.stringContaining('rejeu sur le distant impossible')
    })
    expect(openPr).toHaveBeenCalledWith(
      expect.objectContaining({ head: 'auto/r5', base: 'travail' })
    )
    expect((await run('git', ['branch'], { cwd: remote })).stdout).toContain('auto/r5')
  })

  // (2026-10-11), choix utilisateur : « Interrupteur ON = mon accord : publie directement
  // sur main, sans PR ». Le garde-fou agent de .githooks/pre-push refusait CHAQUE push direct de
  // l'app (26 branches auto/… poussées, 0 PR ouverte faute de `gh`, main distant figé à 02:22).
  it('interrupteur ON = accord : le garde-fou agent du dépôt (pre-push) laisse passer le push direct', async () => {
    const { repo, remote } = await repoWithRemote()
    // Même contrat que .githooks/pre-push : seule la branche par défaut est refusée, sauf avec
    // l'exception nommée ALLOW_MAIN_PUSH=1 ; une branche auto/… passe.
    writeFileSync(
      join(repo, '.git', 'hooks', 'pre-push'),
      '#!/bin/sh\nbloque=0\nwhile read l ls r rs; do [ "$r" = refs/heads/travail ] && bloque=1; done\n' +
        '[ "$bloque" = 1 ] && [ "$ALLOW_MAIN_PUSH" != "1" ] && { echo "Push direct refuse" >&2; exit 1; }\nexit 0\n',
      { mode: 0o755 }
    )
    writeFileSync(join(repo, 'd.ts'), 'd\n')
    const openPr = vi.fn(async () => 'PR 9')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r4',
      message: 'm',
      runGit: await defaultGitRunner(),
      direct: true,
      openPr
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    expect(openPr).not.toHaveBeenCalled()
    const local = (await run('git', ['rev-parse', 'HEAD'], { cwd: repo })).stdout.trim()
    const distant = (await run('git', ['rev-parse', 'travail'], { cwd: remote })).stdout.trim()
    expect(distant).toBe(local)
  })
})

/*
 * TOUT DÉPÔT PART (2026-11-21, conv-2108). La garde du 2026-11-08 gardait en local le travail de tout
 * dépôt autre qu'Autowin : conv-2106 (un dépôt de l'utilisateur, origin sur GitHub) a fini son lot avec
 * « Envoi refusé : ce dépôt n'est pas celui d'Autowin », 85 commits restés sur le poste. Choix de
 * l'utilisateur : l'envoi marche sur tous les dépôts. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER : un dépôt sans le
 * package.json d'Autowin qui ne pousse pas, ou qui ne se replie pas sur la branche dédiée + PR.
 */
describe("tout dépôt part vers son serveur, pas seulement celui d'Autowin", () => {
  it('mode direct : le commit arrive sur la branche courante du distant, sans PR', async () => {
    const { repo, remote } = await repoWithRemote({ autowin: false })
    writeFileSync(join(repo, 'tiers.ts'), 'tiers\n')
    const openPr = vi.fn(async () => 'PR inutile')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/tiers-direct',
      message: 'travail tiers',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    expect(openPr).not.toHaveBeenCalled()
    const local = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(local)
  })

  it('mode direct refusé par le distant : repli sur la branche dédiée et sa PR, comme pour Autowin', async () => {
    const { repo, remote } = await repoWithRemote({ autowin: false })
    writeFileSync(
      join(remote, 'hooks', 'pre-receive'),
      '#!/bin/sh\nwhile read o n r; do [ "$r" = refs/heads/travail ] && { echo "PR requise"; exit 1; }; done\nexit 0\n',
      { mode: 0o755 }
    )
    writeFileSync(join(repo, 'repli.ts'), 'repli\n')
    const openPr = vi.fn(async () => 'PR tierce')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/tiers-repli',
      message: 'repli tiers',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({
      status: 'pushed',
      branch: 'auto/tiers-repli',
      mode: 'pr',
      pr: 'PR tierce'
    })
    expect(openPr).toHaveBeenCalledWith(
      expect.objectContaining({ head: 'auto/tiers-repli', base: 'travail' })
    )
    expect(await realGit(['branch', '--list'], remote)).toContain('auto/tiers-repli')
  })

  it('mode branche : la branche dédiée est poussée', async () => {
    const { repo, remote } = await repoWithRemote({ autowin: false })
    writeFileSync(join(repo, 'branche.ts'), 'branche\n')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/tiers-branche',
      message: 'branche tiers',
      runGit: realGit
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'auto/tiers-branche' })
    expect((await realGit(['ls-remote', remote], repo)).trim()).toContain(
      'refs/heads/auto/tiers-branche'
    )
  })

  it('jumeau : le dépôt d’Autowin part comme avant', async () => {
    const { repo, remote } = await repoWithRemote()
    writeFileSync(join(repo, 'jumeau.ts'), 'jumeau\n')
    const openPr = vi.fn(async () => 'PR jumelle')
    const res = await autoCloseRun({
      repo,
      branch: 'auto/jumeau',
      message: 'jumeau',
      runGit: realGit,
      direct: true,
      openPr
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    expect((await realGit(['ls-remote', remote], repo)).trim()).toContain('refs/heads/travail')
  })
})

/*
 * UN COMMIT LOCAL REFUSÉ NE BLOQUE PLUS TOUS LES FILS (2026-11-06). Le push direct envoyait toute
 * la branche locale : un run fusionné en local, que le contrôle d'envoi refusait (terme d'entreprise),
 * faisait échouer la publication de CHAQUE tour de chat suivant, tous fils confondus. Le repli sur la
 * branche dédiée portait le même historique, donc le même refus. Seul un `/git` manuel en sortait.
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER : le commit refusé poussé avec le tour, le tour pas publié, la
 * branche locale non rattachée au distant, le fichier du commit refusé retiré du disque.
 */
describe('push direct refusé par un commit local non publié : le tour part seul, rejoué sur le distant', () => {
  const HOOK_TERME =
    '#!/bin/sh\nz=0000000000000000000000000000000000000000\n' +
    'while read l ls r rs; do\n' +
    '  if [ "$rs" = "$z" ]; then plage="$ls --not --remotes=origin"; else plage="$rs..$ls"; fi\n' +
    '  git log -p $plage | grep -q TERME_REFUSE && { echo "terme refuse" >&2; exit 1; }\n' +
    'done\nexit 0\n'

  async function depotAvecCommitBloque(): Promise<{ repo: string; remote: string }> {
    const { repo, remote } = await repoWithRemote()
    await realGit(['push', 'origin', 'travail'], repo)
    writeFileSync(join(repo, '.git', 'hooks', 'pre-push'), HOOK_TERME, { mode: 0o755 })
    writeFileSync(join(repo, 'bloque.ts'), 'export const b = "TERME_REFUSE"\n')
    await realGit(['add', 'bloque.ts'], repo)
    await realGit(['commit', '-m', 'run local refusé'], repo)
    return { repo, remote }
  }

  it('publie le seul tour au-dessus du distant, puis rattache la branche locale', async () => {
    const { repo, remote } = await depotAvecCommitBloque()
    const distantAvant = (await realGit(['rev-parse', 'travail'], remote)).trim()
    writeFileSync(join(repo, 'tour.ts'), 'export const t = 1\n')
    writeFileSync(join(repo, 'autre-fil.ts'), 'en cours\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-rejeu',
      message: 'travail du tour',
      paths: ['tour.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    const publie = (await realGit(['rev-parse', 'travail'], remote)).trim()
    expect((await realGit(['rev-parse', `${publie}^`], remote)).trim()).toBe(distantAvant)
    const fichiersPublies = await realGit(['ls-tree', '--name-only', publie], remote)
    expect(fichiersPublies).toContain('tour.ts')
    expect(fichiersPublies).not.toContain('bloque.ts')
    expect((await realGit(['log', '-1', '--format=%s', publie], remote)).trim()).toBe(
      'travail du tour'
    )
    // La branche locale garde le commit refusé ET contient ce qui est publié : le prochain push
    // direct ne repartira pas en arrière.
    await realGit(['merge-base', '--is-ancestor', publie, 'travail'], repo)
    expect(await realGit(['log', '--format=%s', 'travail'], repo)).toContain('run local refusé')
    // Arbre et travail d'un autre fil intacts.
    expect(readFileSync(join(repo, 'bloque.ts'), 'utf8')).toContain('TERME_REFUSE')
    expect(await realGit(['status', '--porcelain', '--', 'autre-fil.ts'], repo)).toMatch(/^\?\?/)
    expect(await realGit(['status', '--porcelain', '--', 'tour.ts', 'bloque.ts'], repo)).toBe('')
  })

  it('ne rejoue pas un tour qui touche un fichier du commit refusé : le refus reste rapporté', async () => {
    const { repo, remote } = await depotAvecCommitBloque()
    const distantAvant = (await realGit(['rev-parse', 'travail'], remote)).trim()
    writeFileSync(join(repo, 'bloque.ts'), 'export const b = "TERME_REFUSE"\nexport const c = 2\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-melange',
      message: 'tour mêlé',
      paths: ['bloque.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR')
    })

    expect(res.status).toBe('failed')
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(distantAvant)
  })
})

/**
 * UN « SANS PUSH » TIENT AUSSI QUAND UN AUTRE PUBLIE. Le travail du fil entre dans la branche locale, et
 * le push direct d'un autre fil enverrait toute cette branche : son commit partirait sans son accord.
 */
describe('un commit local que son fil interdit d’envoyer ne part pas sous le travail d’un autre', () => {
  const sansPush = (commits: readonly { porte?: string }[]): string | undefined =>
    commits.some((commit) => commit.porte === 'conv-7') ? 'conv-7 interdit l’envoi' : undefined

  async function depotAvecCommitRetenu(): Promise<{ repo: string; remote: string; avant: string }> {
    const { repo, remote } = await repoWithRemote()
    await realGit(['push', 'origin', 'travail'], repo)
    writeFileSync(join(repo, 'retenu.ts'), 'export const r = 1\n')
    await realGit(['add', 'retenu.ts'], repo)
    await realGit(['commit', '-m', 'fix: retenu\n\nPorte: conv-7'], repo)
    return { repo, remote, avant: (await realGit(['rev-parse', 'travail'], remote)).trim() }
  }
  const publier = async (
    repo: string,
    chemin: string,
    retenir: typeof sansPush | undefined = sansPush
  ): Promise<Awaited<ReturnType<typeof autoCloseRun>>> =>
    autoCloseRun({
      repo,
      branch: 'auto/r-autre-fil',
      message: 'travail d’un autre fil',
      paths: [chemin],
      runGit: await defaultGitRunner(),
      direct: true,
      retenir,
      openPr: vi.fn(async () => 'PR')
    })

  it('le travail de l’autre fil part seul ; le commit retenu reste sur la branche locale', async () => {
    const { repo, remote } = await depotAvecCommitRetenu()
    writeFileSync(join(repo, 'autre.ts'), 'export const a = 1\n')
    expect(await publier(repo, 'autre.ts')).toMatchObject({ status: 'pushed', branch: 'travail' })
    const publies = await realGit(['ls-tree', '--name-only', 'travail'], remote)
    expect(publies).toContain('autre.ts')
    expect(publies).not.toContain('retenu.ts')
    expect(await realGit(['log', '--format=%s', 'travail'], repo)).toContain('fix: retenu')
    // Le passage suivant retient encore : le rattachement n'a pas rendu le commit publiable.
    writeFileSync(join(repo, 'suite.ts'), 'export const s = 1\n')
    expect(await publier(repo, 'suite.ts')).toMatchObject({ status: 'pushed' })
    expect(await realGit(['ls-tree', '--name-only', 'travail'], remote)).not.toContain('retenu.ts')
  })

  it('un travail qui en dépend reste local, et le refus nomme la cause', async () => {
    const { repo, remote, avant } = await depotAvecCommitRetenu()
    writeFileSync(join(repo, 'retenu.ts'), 'export const r = 2\n')
    expect(await publier(repo, 'retenu.ts')).toMatchObject({
      status: 'skipped',
      reason: 'publication-interdite',
      detail: expect.stringContaining('conv-7 interdit l’envoi')
    })
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(avant)
    expect(await realGit(['branch', '--list', 'auto/*'], remote)).toBe('')
  })

  it('sans commit retenu, le push direct emporte la branche comme avant', async () => {
    const { repo, remote } = await depotAvecCommitRetenu()
    writeFileSync(join(repo, 'autre.ts'), 'export const a = 1\n')
    expect(await publier(repo, 'autre.ts', () => undefined)).toMatchObject({ status: 'pushed' })
    expect(await realGit(['ls-tree', '--name-only', 'travail'], remote)).toContain('retenu.ts')
  })
})

// 2026-10-11 16:06, run-2be0320894d3-1 : « stdout maxBuffer length exceeded » — le diff lu pour
// chercher un secret dépassait le plafond par défaut d'execFile (1 Mo) et toute la publication tombait.
describe('defaultGitRunner — gros changement', () => {
  it('publie un changement de plus de 1 Mo', async () => {
    const { repo } = await repoWithRemote()
    writeFileSync(join(repo, 'gros.txt'), 'ligne de texte ordinaire\n'.repeat(100_000))
    const res = await autoCloseRun({
      repo,
      branch: 'auto/r5',
      message: 'm',
      runGit: await defaultGitRunner(),
      direct: true
    })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
  })
})

/*
 * UN COMMIT DE FIN DE RUN PASSE PAR LE CONTRÔLE DES NOMS AVANT D'ENTRER DANS L'HISTORIQUE. Le rejeu crée
 * ses commits avec `commit-tree`, qui ne lance aucun crochet : sans ce contrôle, un élément réservé entre
 * dans l'historique local, et le pré-envoi refuse ensuite chaque envoi. Le terme est FICTIF, injecté par
 * le profil du dépôt de test.
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER : un commit portant le terme créé et poussé ; un commit de rattachement
 * qui entre dans la branche locale ; un profil mal formé qui passe sans rien dire ; le terme qui sort dans
 * le compte rendu.
 */
describe('commit de fin de run : contrôle des noms avant commit-tree', () => {
  const TERME = 'zorglubfictif'
  const PROFIL = JSON.stringify({ termesInterdits: [{ motif: TERME }] })
  const HOOK_TERME_FICTIF =
    '#!/bin/sh\nz=0000000000000000000000000000000000000000\n' +
    'while read l ls r rs; do\n' +
    '  if [ "$rs" = "$z" ]; then plage="$ls --not --remotes=origin"; else plage="$rs..$ls"; fi\n' +
    `  git log -p $plage | grep -q ${TERME} && { echo "terme refuse" >&2; exit 1; }\n` +
    'done\nexit 0\n'

  /** Dépôt de test avec un profil d'entreprise sur le poste, exclu du suivi comme sur un vrai poste. */
  async function depotAvecProfil(profil: string) {
    const depot = await repoWithRemote()
    // fix-ok: cause mesurée — la mise en place ne poussait pas `travail` sur le distant : `git clone -b travail` échouait (fatal: Remote branch travail not found) et le test rendait « failed » au lieu de son verdict.
    await realGit(['push', 'origin', 'travail'], depot.repo)
    mkdirSync(join(depot.repo, 'entreprise', 'acme'), { recursive: true })
    writeFileSync(join(depot.repo, 'entreprise', 'acme', 'identite.json'), profil)
    writeFileSync(join(depot.repo, '.git', 'info', 'exclude'), 'entreprise/\n', { flag: 'a' })
    return depot
  }

  /** Le distant reçoit un commit que le poste n'a pas : le push direct est refusé (non fast-forward). */
  async function distantEnAvance(remote: string): Promise<void> {
    const autre = mkdtempSync(join(tmpdir(), 'autre-fil-'))
    dirs.push(autre)
    await realGit(['clone', '-q', '-b', 'travail', remote, autre], tmpdir())
    await realGit(['config', 'user.email', 't@t.t'], autre)
    await realGit(['config', 'user.name', 'T'], autre)
    writeFileSync(join(autre, 'distant.txt'), 'avance\n')
    await realGit(['add', '-A'], autre)
    await realGit(['commit', '-m', 'avance du distant'], autre)
    await realGit(['push', 'origin', 'travail'], autre)
  }

  /** Un commit local non publié qui porte le terme ; le pré-envoi le refuse, donc le push direct aussi. */
  async function commitLocalBloque(repo: string): Promise<void> {
    writeFileSync(join(repo, '.git', 'hooks', 'pre-push'), HOOK_TERME_FICTIF, { mode: 0o755 })
    writeFileSync(join(repo, 'bloque.ts'), `export const b = "${TERME}"\n`)
    await realGit(['add', 'bloque.ts'], repo)
    await realGit(['commit', '-m', 'run local bloqué'], repo)
  }

  it('un commit de fin de run qui porte le terme est refusé AVANT commit-tree : ni commit, ni envoi', async () => {
    const { repo, remote } = await depotAvecProfil(PROFIL)
    await distantEnAvance(remote)
    const distantAvant = (await realGit(['rev-parse', 'travail'], remote)).trim()
    writeFileSync(join(repo, 'tour.ts'), `export const t = "${TERME}"\n`)

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-separation',
      message: 'travail du tour',
      paths: ['tour.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({ status: 'skipped', reason: 'separation-entreprise' })
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(distantAvant)
    expect(await realGit(['branch'], remote)).not.toContain('auto/r-separation')
    expect(await realGit(['log', '-p', '--all'], remote)).not.toContain(TERME)
    expect(JSON.stringify(res)).not.toContain(TERME)
  })

  /*
   * Cas réel du 2026-11-19 : un tour de chat dans le dossier partagé laisse le terme dans un commentaire de
   * test. Le crochet de commit le refusait, la clôture rendait « failed » avec la seule première ligne du
   * crochet (sans le fichier), et aucun tour de réparation ne partait : l'utilisateur restait bloqué.
   * Le contrôle passe donc AVANT `git commit`, sur les seuls chemins du tour, et nomme le fichier.
   */
  it('le commit du tour lui-même porte le terme : refus nommé avant le commit, rien commité ni indexé', async () => {
    const { repo, remote } = await depotAvecProfil(PROFIL)
    const teteAvant = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    writeFileSync(join(repo, 'tour.test.ts'), `// cas réel : ${TERME}\n`)
    // Un fichier indexé par un autre fil, hors du commit `--only` : il n'est ni lu, ni nommé, ni désindexé.
    writeFileSync(join(repo, 'autre.ts'), `export const a = "${TERME}"\n`)
    await realGit(['add', 'autre.ts'], repo)
    writeFileSync(join(repo, 'propre.ts'), 'export const p = 1\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-commit-du-tour',
      message: 'travail du tour',
      paths: ['tour.test.ts', 'propre.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({ status: 'skipped', reason: 'separation-entreprise' })
    const detail = (res as { detail?: string }).detail ?? ''
    expect(detail).toContain('tour.test.ts (contenu)')
    expect(detail).not.toContain('autre.ts')
    expect(detail).not.toContain('propre.ts')
    expect(JSON.stringify(res)).not.toContain(TERME)
    expect((await realGit(['rev-parse', 'HEAD'], repo)).trim()).toBe(teteAvant)
    expect(await realGit(['log', '-p', '--all'], remote)).not.toContain(TERME)
    // L'index est rendu tel qu'il était : seul le fichier de l'autre fil y reste.
    expect((await realGit(['diff', '--cached', '--name-only'], repo)).trim()).toBe('autre.ts')
  })

  it('un commit de rattachement qui porte le terme n’entre pas dans la branche locale ; l’envoi part, réserve dite', async () => {
    const { repo, remote } = await depotAvecProfil(PROFIL)
    await commitLocalBloque(repo)
    writeFileSync(join(repo, 'tour.ts'), 'export const t = 1\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-rattachement',
      message: 'travail du tour',
      paths: ['tour.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({
      status: 'pushed',
      mode: 'direct',
      rejoue: { rattachementRefuse: true, brancheLocaleRattachee: false }
    })
    const publie = (await realGit(['rev-parse', 'travail'], remote)).trim()
    expect(await realGit(['ls-tree', '--name-only', publie], remote)).toContain('tour.ts')
    expect(await realGit(['log', '-p', '--all'], remote)).not.toContain(TERME)
    // La branche locale garde son historique : aucun commit de rattachement n'y est entré.
    expect(await realGit(['log', '--format=%s', 'travail'], repo)).not.toContain('Merge origin/')
  })

  it('un profil d’entreprise mal formé : le commit passe, et le compte rendu porte la réserve', async () => {
    const { repo, remote } = await depotAvecProfil('{ profil cassé')
    await commitLocalBloque(repo)
    writeFileSync(join(repo, 'tour.ts'), 'export const t = 1\n')

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-profil',
      message: 'travail du tour',
      paths: ['tour.ts'],
      runGit: await defaultGitRunner(),
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({ status: 'pushed', rejoue: { controleNonFait: true } })
    expect(await realGit(['ls-tree', '--name-only', 'travail'], remote)).toContain('tour.ts')
  })

  // fix-ok: src/main/runs/run-autoclose.ts — cause mesurée : `.catch(() => ({ ok: false }))` rendait un
  // contrôle planté identique à un refus, et la réserve disait « n'a pas validé » un commit jamais contrôlé.
  it('un contrôle qui plante au rattachement : pas de rattachement, et la réserve dit qu’il n’a pas tourné', async () => {
    const { repo, remote } = await depotAvecProfil(PROFIL)
    await commitLocalBloque(repo)
    writeFileSync(join(repo, 'tour.ts'), 'export const t = 1\n')
    const git = await defaultGitRunner()
    // Le contrôle du rattachement lit l'arbre local entier (HEAD) : c'est cette lecture qui casse.
    const gitQuiCasse: GitRunner = async (args, cwd, options) => {
      if (args.includes('--diff-filter=AM')) {
        const arbreLocal = (await realGit(['rev-parse', 'HEAD^{tree}'], repo)).trim()
        if (args[args.length - 1] === arbreLocal) throw new Error('lecture impossible')
      }
      return git(args, cwd, options)
    }

    const res = await autoCloseRun({
      repo,
      branch: 'auto/r-controle-casse',
      message: 'travail du tour',
      paths: ['tour.ts'],
      runGit: gitQuiCasse,
      direct: true,
      openPr: vi.fn(async () => 'PR inutile')
    })

    expect(res).toMatchObject({
      status: 'pushed',
      rejoue: { rattachementSansControle: true, brancheLocaleRattachee: false }
    })
    expect(res).not.toMatchObject({ rejoue: { rattachementRefuse: true } })
    expect(avertissementDePublication(res)).toMatch(/n’a pas pu tourner/u)
    expect(avertissementDePublication(res)).not.toMatch(/n'a pas validé/u)
    expect(await realGit(['log', '--format=%s', 'travail'], repo)).not.toContain('Merge origin/')
    expect(await realGit(['log', '-p', '--all'], remote)).not.toContain(TERME)
  })
})

describe('les commits restés sur la branche locale (passage de porte jamais poussé)', () => {
  async function depotPublie(): Promise<Depot> {
    const depot = await repoWithRemote()
    await realGit(['push', '-u', 'origin', 'travail'], depot.repo)
    return depot
  }
  async function commiter(repo: string, fichier: string, contenu = 'x\n'): Promise<string> {
    writeFileSync(join(repo, fichier), contenu)
    await realGit(['add', fichier], repo)
    await realGit(['commit', '-m', `ajoute ${fichier} (conv-9)`], repo)
    return (await realGit(['rev-parse', 'HEAD'], repo)).trim()
  }

  it('lit la plage absente du distant et les fichiers qu’elle change', async () => {
    const { repo } = await depotPublie()
    const base = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    const premier = await commiter(repo, 'a.ts')
    writeFileSync(join(repo, 'b.ts'), 'x\n')
    await realGit(['add', 'b.ts'], repo)
    await realGit(['commit', '-m', 'feat(b): passage (conv-9)', '-m', 'Porte: conv-9'], repo)
    const tete = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    expect(await plageDesCommitsLocaux(repo, realGit)).toEqual({
      branche: 'travail',
      amont: base,
      base,
      tete,
      fichiers: ['a.ts', 'b.ts'],
      commits: [
        { sha: tete, parents: 1, sujet: 'feat(b): passage (conv-9)', porte: 'conv-9' },
        { sha: premier, parents: 1, sujet: 'ajoute a.ts (conv-9)' }
      ]
    })
  })

  it('rien d’avance, aucun suivi du distant ou tête détachée : rien à pousser', async () => {
    const { repo } = await depotPublie()
    expect(await plageDesCommitsLocaux(repo, realGit)).toBeUndefined()
    await realGit(['checkout', '-b', 'sans-suivi'], repo)
    await commiter(repo, 'c.ts')
    expect(await plageDesCommitsLocaux(repo, realGit)).toBeUndefined()
    await realGit(['checkout', '--detach'], repo)
    expect(await plageDesCommitsLocaux(repo, realGit)).toBeUndefined()
  })

  it('pousse la pointe lue, directement sur la branche, et pas un commit arrivé après', async () => {
    const { repo, remote } = await depotPublie()
    const tete = await commiter(repo, 'a.ts')
    const plage = (await plageDesCommitsLocaux(repo, realGit))!
    await commiter(repo, 'arrive-apres.ts')
    const res = await publierLesCommitsLocaux({ repo, plage, runGit: realGit })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail', mode: 'direct' })
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(tete)
  })

  it('le distant a avancé : refusé, sans rejeu ni branche dédiée, rien ne part', async () => {
    const { repo, remote } = await depotPublie()
    await commiter(repo, 'a.ts')
    const plage = (await plageDesCommitsLocaux(repo, realGit))!
    // Un autre poste pousse entre la lecture de la plage et l'envoi.
    const ailleurs = join(repo, '..', 'ailleurs')
    await run('git', ['clone', '-q', '-b', 'travail', remote, ailleurs])
    await run(
      'git',
      [
        '-c',
        'user.email=t@t.t',
        '-c',
        'user.name=T',
        'commit',
        '-q',
        '--allow-empty',
        '-m',
        'ailleurs'
      ],
      { cwd: ailleurs }
    )
    await run('git', ['push', '-q', 'origin', 'travail'], { cwd: ailleurs })
    const distant = (await realGit(['rev-parse', 'travail'], remote)).trim()
    const res = await publierLesCommitsLocaux({ repo, plage, runGit: realGit })
    expect(res).toMatchObject({ status: 'failed' })
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(distant)
    expect(await realGit(['branch', '--list'], remote)).not.toContain('auto/')
  })

  it('la branche a changé pendant les contrôles : la pointe jugée ne part pas ailleurs', async () => {
    const { repo, remote } = await depotPublie()
    const distant = (await realGit(['rev-parse', 'travail'], remote)).trim()
    await commiter(repo, 'a.ts')
    const plage = (await plageDesCommitsLocaux(repo, realGit))!
    await realGit(['checkout', '-q', '-b', 'autre'], repo)
    const res = await publierLesCommitsLocaux({ repo, plage, runGit: realGit })
    expect(res).toMatchObject({ status: 'skipped', reason: 'invalid-publication-range' })
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(distant)
  })

  it('un dépôt autre qu’Autowin pousse aussi ses commits locaux', async () => {
    const { repo, remote } = await repoWithRemote({ autowin: false })
    await realGit(['push', '-u', 'origin', 'travail'], repo)
    await commiter(repo, 'a.ts')
    const plage = (await plageDesCommitsLocaux(repo, realGit))!
    const res = await publierLesCommitsLocaux({ repo, plage, runGit: realGit })
    expect(res).toMatchObject({ status: 'pushed', branch: 'travail' })
    const local = (await realGit(['rev-parse', 'HEAD'], repo)).trim()
    expect((await realGit(['rev-parse', 'travail'], remote)).trim()).toBe(local)
  })
})
