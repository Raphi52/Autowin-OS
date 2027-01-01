import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const npm = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (vrai) => ({ ...(await vrai<object>()), execFile: npm }))
const { abortUpdateConflict, applyUpdate, checkForUpdate, lireSignatureMaj, parseIncomingCommits } =
  await import('./git-update')
type GitRunner = NonNullable<Parameters<typeof checkForUpdate>[1]>

/**
 * La mise à jour quand git refuse de répondre, et aux bornes exactes de ce qu'elle annonce. Git est doublé :
 * chaque cas ne change qu'une réponse. Les parcours complets : `git-update.test.ts`.
 */
type Reponse = string | Error | (() => string)
function depot(reponses: Record<string, Reponse>): { run: GitRunner; appels: string[] } {
  const appels: string[] = []
  const lues: Record<string, Reponse> = {
    'rev-parse --abbrev-ref HEAD': 'main',
    'rev-parse HEAD': 'a1',
    ...reponses
  }
  return {
    appels,
    run: async (args) => {
      const cle = args.join(' ')
      appels.push(cle)
      const reponse = lues[cle] ?? ''
      if (reponse instanceof Error) throw reponse
      return { stdout: typeof reponse === 'function' ? reponse() : reponse }
    }
  }
}
const dossiers: string[] = []
afterEach(() => {
  npm.mockReset()
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
})
const FETCH = 'fetch --quiet'
const FUSION = 'merge-tree --write-tree HEAD origin/main'

describe('les commits annoncés', () => {
  it('un en-tête incomplet garde ce qui est connu ; sans identifiant, il est ignoré', () => {
    expect(parseIncomingCommits('\x1eabc')).toEqual([
      { hash: 'abc', author: '', date: '', subject: '', files: [], fileCount: 0 }
    ])
    expect(parseIncomingCommits('\x1e\x1fauteur\x1fdate\x1fsujet')).toEqual([])
  })
})

describe('checkForUpdate', () => {
  it('fusion simulée sans arbre local lisible : la mise à jour reste proposée', async () => {
    const { run } = depot({
      'rev-list --count HEAD..origin/main': '2',
      [FUSION]: 'arbre',
      'rev-parse HEAD^{tree}': new Error('illisible')
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: true, behind: 2 })
  })

  it('à jour : aucune fusion n’est simulée', async () => {
    const { run, appels } = depot({ 'rev-list --count HEAD..origin/main': '0' })
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: false, dirty: false })
    expect(appels).not.toContain(FUSION)
  })

  it('des commits locaux non envoyés : avancer simplement n’est plus proposé', async () => {
    const strategies = async (avance: string): Promise<unknown> =>
      (
        await checkForUpdate(
          '/r',
          depot({
            'rev-list --count HEAD..origin/main': '2',
            'rev-list --count origin/main..HEAD': avance
          }).run
        )
      ).strategies
    expect(await strategies('0')).toContain('fast-forward')
    expect(await strategies('1')).not.toContain('fast-forward')
  })
})

describe('quand git ne répond pas', () => {
  it('la signature est vide, au lieu de faire tomber la sonde', async () => {
    const cle = 'rev-parse HEAD origin/main'
    expect(await lireSignatureMaj('/r', depot({ [cle]: 'a1\nb2\n' }).run)).toBe('a1 b2')
    expect(await lireSignatureMaj('/r', depot({ [cle]: new Error('coupé') }).run)).toBe('')
  })

  it('une annulation refusée rend la raison de git', async () => {
    const { run } = depot({
      'diff --name-only --diff-filter=U': 'a.ts',
      'rev-parse --verify --quiet MERGE_HEAD': 'm1',
      'merge --abort': new Error('fichier tenu')
    })
    expect(await abortUpdateConflict('/r', run)).toEqual({
      ok: false,
      error: "Impossible d'annuler la fusion en cours. fichier tenu"
    })
  })

  it('une première lecture impossible rend un échec, jamais une exception', async () => {
    const { run } = depot({ 'rev-parse --abbrev-ref HEAD': new Error('pas un dépôt') })
    expect(await applyUpdate('/r', {}, run, async () => {})).toEqual({
      ok: false,
      error: 'pas un dépôt'
    })
  })

  it('fichiers entrants illisibles : git tranche lui-même, la mise à jour est tentée', async () => {
    const { run, appels } = depot({
      'status --porcelain': ' M a.ts',
      'status --porcelain -z': ' M a.ts\0',
      'diff --name-only --no-renames -z HEAD...origin/main': new Error('illisible')
    })
    expect(await applyUpdate('/r', {}, run, async () => {})).toMatchObject({ ok: true })
    expect(appels).toContain('merge --ff-only origin/main')
  })
})

describe('applyUpdate', () => {
  it('la référence est rafraîchie avant d’avancer, et avant de comparer un travail en cours', async () => {
    const propre = depot({})
    await applyUpdate('/r', {}, propre.run, async () => {})
    expect(propre.appels.filter((appel) => /^(?:fetch|merge)/u.test(appel))).toEqual([
      FETCH,
      'merge --ff-only origin/main'
    ])
    const sale = depot({ 'status --porcelain': ' M a.ts' })
    await applyUpdate('/r', {}, sale.run, async () => {})
    const comparaison = sale.appels.findIndex((appel) => appel.includes('HEAD...origin/main'))
    expect(comparaison).toBeGreaterThan(sale.appels.indexOf(FETCH))
    expect(sale.appels.indexOf(FETCH)).toBeGreaterThanOrEqual(0)
  })

  it.each([
    [6, 'f6. Rien'],
    [7, 'f6 et 1 autre(s). Rien']
  ])('%i conflits prévus : la phrase en nomme six, puis compte le reste', async (n, fin) => {
    const noms = Array.from({ length: n }, (_, i) => `f${i + 1}`)
    const { run, appels } = depot({
      'rev-list --count origin/main..HEAD': '1',
      'merge-tree --write-tree --name-only --no-messages -z HEAD origin/main': Object.assign(
        new Error('conflit'),
        { code: 1, stdout: ['arbre', ...noms, ''].join('\0') }
      )
    })
    const issue = await applyUpdate('/r', { strategy: 'merge' }, run, async () => {})
    expect(issue).toMatchObject({ ok: false, conflits: noms })
    expect(issue.error).toContain(fin)
    expect(appels).not.toContain('merge origin/main')
  })

  it('retour impossible sur la branche d’origine : dit, avec les deux raisons', async () => {
    const { run } = depot({
      'rev-parse --abbrev-ref HEAD': 'feat/x',
      'merge --ff-only origin/main': new Error('distant coupé'),
      'switch feat/x': new Error('fichier tenu')
    })
    const issue = await applyUpdate('/r', { strategy: 'switch-main' }, run, async () => {})
    expect(issue.ok).toBe(false)
    expect(issue.error).toMatch(
      /« feat\/x » n'a pas pu être restaurée.*distant coupé.*fichier tenu/u
    )
  })

  describe('les dépendances', () => {
    const avec = (apres: string): { cwd: string; run: GitRunner } => {
      const cwd = mkdtempSync(join(tmpdir(), 'maj-npm-'))
      dossiers.push(cwd)
      writeFileSync(join(cwd, 'package.json'), 'avant')
      const { run } = depot({
        'merge --ff-only origin/main': () => {
          writeFileSync(join(cwd, 'package.json'), apres)
          return ''
        }
      })
      return { cwd, run }
    }

    it('sont réinstallées si `package.json` a changé, et l’app redémarre', async () => {
      const { cwd, run } = avec('après')
      npm.mockImplementation((_exe, _args, _options, fin) => fin(null))
      expect(await applyUpdate(cwd, {}, run)).toMatchObject({
        ok: true,
        npmInstalled: true,
        relaunch: true
      })
      expect(npm.mock.calls[0].slice(0, 2)).toEqual(['npm', ['install']])
      expect(npm.mock.calls[0][2]).toMatchObject({ cwd })
    })

    it('ne le sont pas sinon ; une installation ratée est un échec', async () => {
      const inchange = avec('avant')
      expect(await applyUpdate(inchange.cwd, {}, inchange.run)).toMatchObject({
        npmInstalled: false,
        effect: 'none'
      })
      expect(npm).not.toHaveBeenCalled()
      const change = avec('après')
      npm.mockImplementation((_exe, _args, _options, fin) => fin(new Error('registre coupé')))
      expect(await applyUpdate(change.cwd, {}, change.run)).toEqual({
        ok: false,
        error: 'registre coupé'
      })
    })
  })
})
