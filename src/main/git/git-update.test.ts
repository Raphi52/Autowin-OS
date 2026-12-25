import { describe, expect, it, vi } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  abortUpdateConflict,
  checkForUpdate,
  applyUpdate,
  INCOMING_FILES_MAX,
  parseIncomingCommits,
  type GitRunner
} from './git-update'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

/** Clé exacte de la commande qui lit les commits entrants (cf. `readIncoming`). */
const LOG_INCOMING =
  '-c core.quotePath=false log --max-count=20 --format=%x1e%H%x1f%an%x1f%aI%x1f%s --name-only HEAD..origin/main'
const RS = String.fromCharCode(0x1e)
const US = String.fromCharCode(0x1f)
const NL = String.fromCharCode(10)
const CR = String.fromCharCode(13)

function runnerFrom(map: Record<string, string>, throwOn?: string): GitRunner {
  return async (args) => {
    const key = args.join(' ')
    if (throwOn && key.includes(throwOn)) throw new Error(`fail: ${key}`)
    return { stdout: map[key] ?? '' }
  }
}

describe('checkForUpdate', () => {
  it('en retard de N commits → available avec behind=N', async () => {
    const run = runnerFrom({
      'fetch --quiet': '',
      'rev-parse --abbrev-ref HEAD': 'main',
      'rev-list --count HEAD..origin/main': '3',
      [LOG_INCOMING]: `${RS}abc123${US}Emmanuel${US}2026-09-25T10:00:00+02:00${US}fix: rail${NL}${NL}src/a.ts${NL}`
    })
    // La reference comparee est l'etat d'EQUIPE (origin/main), pas l'upstream de la branche sortie.
    // `toEqual` volontairement EXHAUSTIF : un champ ajoute au contrat doit forcer une relecture de ce
    // test, pas passer inapercu. `dirty` et `strategies` sont remontes pour que l'interface puisse
    // annoncer ce qui va se passer AVANT le clic.
    expect(await checkForUpdate('/r', run)).toEqual({
      available: true,
      behind: 3,
      branch: 'main',
      reference: 'origin/main',
      dirty: false,
      conflicted: false,
      strategies: ['fast-forward'],
      incoming: [
        {
          hash: 'abc123',
          author: 'Emmanuel',
          date: '2026-09-25T10:00:00+02:00',
          subject: 'fix: rail',
          files: ['src/a.ts'],
          fileCount: 1
        }
      ]
    })
  })

  it('à jour (behind=0) → non available', async () => {
    const run = runnerFrom({
      'fetch --quiet': '',
      'rev-parse --abbrev-ref HEAD': 'main',
      'rev-list --count HEAD..origin/main': '0'
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: false, behind: 0 })
  })

  // Main portait 3 commits « à récupérer » qui étaient NOTRE travail, publié par une copie
  // isolée sous d'autres hashes. Fusionner origin/main ne changeait aucun fichier (arbre fusionné =
  // arbre de HEAD), et le bouton restait affiché. On juge sur le CONTENU, plus sur le compte de commits.
  const DIVERGE_SANS_APPORT = {
    'fetch --quiet': '',
    'rev-parse --abbrev-ref HEAD': 'main',
    'rev-list --count HEAD..origin/main': '3',
    'rev-list --count origin/main..HEAD': '3',
    'rev-parse HEAD^{tree}': '11a76b1e'
  }

  it('commits entrants déjà présents en contenu (fusion sans aucun fichier changé) → pas de bouton', async () => {
    const run = runnerFrom({
      ...DIVERGE_SANS_APPORT,
      'merge-tree --write-tree HEAD origin/main': `11a76b1e${NL}`
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: false, behind: 3 })
  })

  it('la fusion apporterait un fichier → le bouton reste', async () => {
    const run = runnerFrom({
      ...DIVERGE_SANS_APPORT,
      'merge-tree --write-tree HEAD origin/main': `9f00aa21${NL}`
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: true, behind: 3 })
  })

  it('fusion en conflit ou sonde illisible → le bouton reste (jamais caché sur un doute)', async () => {
    const run = runnerFrom(DIVERGE_SANS_APPORT, 'merge-tree')
    expect(await checkForUpdate('/r', run)).toMatchObject({ available: true, behind: 3 })
  })

  // Vécu le 2026-11-12 : main portait un commit local qui modifiait un paragraphe de
  // skills/gc/SKILL.md réécrit en amont. Le bouton proposait « Mettre à jour » (un rebase), échouait
  // sur ce conflit, et l'utilisateur a recliqué 8 fois en redémarrant l'app entre-temps. Le conflit
  // se calcule AVANT le clic : merge-tree sort en code 1 avec la liste des fichiers en conflit.
  it('fusion en conflit → la sonde NOMME les fichiers avant le clic', async () => {
    const sortieMergeTree = [
      '6033c47df58dcc981352b8e77641d70be4704417',
      '100644 4fb2bff58604c5b4b5d3dafbf89f038608ef4427 1\tskills/gc/SKILL.md',
      '100644 05a167daa609b571d49d89e0d850e1d545274c7e 2\tskills/gc/SKILL.md',
      '100644 250e8ca2fabda6ab83ce901bd82a16c9cbb7d552 3\tskills/gc/SKILL.md',
      '',
      'Auto-merging skills/gc/SKILL.md',
      'CONFLICT (content): Merge conflict in skills/gc/SKILL.md',
      ''
    ].join(NL)
    const reponses: Record<string, string> = DIVERGE_SANS_APPORT
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      if (key === 'merge-tree --write-tree HEAD origin/main') {
        throw Object.assign(new Error('Command failed: git merge-tree'), {
          code: 1,
          stdout: sortieMergeTree
        })
      }
      return { stdout: reponses[key] ?? '' }
    }
    expect(await checkForUpdate('/r', run)).toMatchObject({
      available: true,
      behind: 3,
      conflitsPrevus: ['skills/gc/SKILL.md']
    })
  })

  it('merge-tree en échec SANS liste de conflits → aucun conflit inventé', async () => {
    const reponses: Record<string, string> = DIVERGE_SANS_APPORT
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      if (key === 'merge-tree --write-tree HEAD origin/main') {
        // git trop ancien : code 129 et l'aide sur la sortie d'erreur, rien d'exploitable.
        throw Object.assign(new Error('usage: git merge-tree'), { code: 129, stdout: '' })
      }
      return { stdout: reponses[key] ?? '' }
    }
    const statut = await checkForUpdate('/r', run)
    expect(statut.available).toBe(true)
    expect(statut.conflitsPrevus).toBeUndefined()
  })

  it('hors repo git / fetch échoue → indisponible silencieux (pas de throw)', async () => {
    const run = runnerFrom({}, 'fetch')
    const r = await checkForUpdate('/r', run)
    expect(r.available).toBe(false)
    expect(r.error).toBeTruthy()
  })

  it('fusion déjà en conflit → rend l’action d’annulation disponible même sans retard', async () => {
    const run = runnerFrom({
      'fetch --quiet': '',
      'rev-parse --abbrev-ref HEAD': 'feat/x',
      'rev-list --count HEAD..origin/main': '0',
      'status --porcelain': 'UU src/x.ts',
      'diff --name-only --diff-filter=U': 'src/x.ts',
      'rev-parse --verify --quiet MERGE_HEAD': 'abc123'
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({
      available: true,
      behind: 0,
      conflicted: true,
      conflictOperation: 'merge'
    })
  })

  it('fusion en conflit + remote indisponible → garde l’annulation locale sans fetch', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'diff --name-only --diff-filter=U') return { stdout: 'src/x.ts' }
      if (key === 'rev-parse --verify --quiet MERGE_HEAD') return { stdout: 'abc123' }
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (key === 'fetch --quiet') throw new Error('remote indisponible')
      return { stdout: '' }
    }

    expect(await checkForUpdate('/r', run)).toMatchObject({
      available: true,
      conflicted: true,
      conflictOperation: 'merge'
    })
    expect(calls).not.toContainEqual(['fetch', '--quiet'])
  })
})

describe('abortUpdateConflict', () => {
  it('annule une vraie fusion puis vérifie que les conflits ont disparu', async () => {
    const calls: string[][] = []
    let aborted = false
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'diff --name-only --diff-filter=U') return { stdout: aborted ? '' : 'src/x.ts' }
      if (key === 'rev-parse --verify --quiet MERGE_HEAD') return { stdout: 'abc123' }
      if (key === 'merge --abort') aborted = true
      return { stdout: '' }
    }

    expect(await abortUpdateConflict('/r', run)).toMatchObject({
      ok: true,
      effect: 'none',
      reload: false,
      relaunch: false
    })
    expect(calls).toContainEqual(['merge', '--abort'])
  })

  it('refuse si des fichiers sont en conflit mais aucune fusion MERGE_HEAD n’est ouverte', async () => {
    const run = runnerFrom({
      'diff --name-only --diff-filter=U': 'src/x.ts',
      'rev-parse --verify --quiet MERGE_HEAD': ''
    })
    const result = await abortUpdateConflict('/r', run)
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/aucune fusion/i)
  })
})

describe('applyUpdate', () => {
  it('arbre SALE → mise à jour tentée TELLE QUELLE, AUCUN stash', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (args.join(' ') === 'status --porcelain') return { stdout: ' M src/x.ts' }
      if (args.join(' ') === 'diff --name-only --diff-filter=U') return { stdout: '' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r.ok).toBe(true)
    // Plus JAMAIS de stash : la mécanique push/pop a déjà effacé du travail non committé.
    expect(calls.some((args) => args[0] === 'stash')).toBe(false)
    expect(calls).toContainEqual(['merge', '--ff-only', 'origin/main'])
  })

  it('main DIVERGÉE → pose le choix rebaser/fusionner au lieu de tenter une avance impossible', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'rev-list --count origin/main..HEAD') return { stdout: '2' }
      if (key === 'diff --name-only --diff-filter=U') return { stdout: '' }
      if (key === 'status --porcelain') return { stdout: '' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.needsChoice).toBe(true)
    expect(r.strategies).toEqual(['rebase', 'merge'])
    // Le geste qui ne pouvait QUE échouer n'est même plus tenté.
    expect(calls).not.toContainEqual(['merge', '--ff-only', 'origin/main'])
  })

  it('main divergée + arbre SALE → le rebase ne se propose plus (git le refuse à coup sûr)', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'rev-list --count origin/main..HEAD') return { stdout: '2' }
      if (key === 'diff --name-only --diff-filter=U') return { stdout: '' }
      if (key === 'status --porcelain') return { stdout: ' M src/a.ts' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r.needsChoice).toBe(true)
    expect(r.strategies).toEqual(['merge'])
    const forced = await applyUpdate('/r', { strategy: 'rebase' }, run, async () => {})
    expect(forced.ok).toBe(false)
    expect(calls).not.toContainEqual(['rebase', 'origin/main'])
  })

  it('main divergée + stratégie NOMMÉE → rebase accepté depuis main', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'rev-list --count origin/main..HEAD') return { stdout: '2' }
      if (key === 'diff --name-only --diff-filter=U') return { stdout: '' }
      if (key === 'status --porcelain') return { stdout: '' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', { strategy: 'rebase' }, run, async () => {})
    expect(r.ok).toBe(true)
    expect(calls).toContainEqual(['rebase', 'origin/main'])
  })

  // La sortie EXACTE rendue le 2026-11-12 par la vraie `applyUpdate` sur ce dépôt : le message
  // affiché recopiait les conseils de git (« git rebase --continue ») alors que le rebase venait
  // d'être annulé, et ne nommait pas le fichier en cause.
  const REBASE_EN_CONFLIT =
    `Command failed: git rebase origin/main${NL}Rebasing (1/2)${CR}Rebasing (2/2)${CR}` +
    `error: could not apply 760b3e4d... docs(gc): la sonde des runs bloqués lit isBlocked(e.summary), 0 bloqué contre 66 sinon (conv-51)${NL}` +
    `hint: Resolve all conflicts manually, mark them as resolved with${NL}` +
    `hint: "git add/rm <conflicted_files>", then run "git rebase --continue".${NL}` +
    `hint: You can instead skip this commit: run "git rebase --skip".${NL}`

  it('rebase en CONFLIT → nomme le fichier et le commit, lus AVANT l’annulation, sans les conseils d’un rebase déjà annulé', async () => {
    const calls: string[][] = []
    let rebaseOuvert = false
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'rev-list --count origin/main..HEAD') return { stdout: '2' }
      if (key === 'status --porcelain') return { stdout: '' }
      if (key === 'diff --name-only --diff-filter=U') {
        return { stdout: rebaseOuvert ? `skills/gc/SKILL.md${NL}` : '' }
      }
      if (key === 'rebase origin/main') {
        rebaseOuvert = true
        throw new Error(REBASE_EN_CONFLIT)
      }
      if (key === 'rebase --abort') rebaseOuvert = false
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', { strategy: 'rebase' }, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('skills/gc/SKILL.md')
    expect(r.error).toContain('760b3e4d')
    expect(r.error).toContain('docs(gc)')
    expect(r.error).toMatch(/intact/i)
    expect(r.error).not.toContain('rebase --continue')
    expect(calls).toContainEqual(['rebase', '--abort'])
  })

  it('annulation du rebase RATÉE → le dit, au lieu d’annoncer « annulée, INTACT »', async () => {
    let head = 'aaaaaaaa11111111'
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'rev-parse HEAD') return { stdout: head }
      if (key === 'rev-list --count origin/main..HEAD') return { stdout: '2' }
      if (key === 'status --porcelain') return { stdout: '' }
      if (key === 'diff --name-only --diff-filter=U') {
        return { stdout: head === 'aaaaaaaa11111111' ? '' : `skills/gc/SKILL.md${NL}` }
      }
      if (key === 'rebase origin/main') {
        head = 'cccccccc22222222'
        throw new Error(REBASE_EN_CONFLIT)
      }
      if (key === 'rebase --abort') {
        throw new Error(
          'Command failed: git rebase --abort\nerror: The following untracked working tree files would be overwritten by reset'
        )
      }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', { strategy: 'rebase' }, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toContain('annulation aussi')
    expect(r.error).toContain('would be overwritten by reset')
    expect(r.error).not.toMatch(/INTACT/)
  })

  it('dépôt déjà en conflit → refuse avant stash ou mise à jour', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (args.join(' ') === 'diff --name-only --diff-filter=U') return { stdout: 'src/conflit.ts' }
      return { stdout: '' }
    }

    const r = await applyUpdate('/r', { strategy: 'merge' }, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/déjà en conflit/i)
    expect(calls.some((args) => ['stash', 'merge', 'pull', 'rebase'].includes(args[0]))).toBe(false)
  })

  it('fusion échouée → annule la fusion, travail local INTACT (aucun stash)', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (key === 'status --porcelain') return { stdout: ' M src/x.ts' }
      if (key === 'merge origin/main') throw new Error('CONFLICT')
      return { stdout: '' }
    }

    const r = await applyUpdate('/r', { strategy: 'merge' }, run, async () => {})
    expect(r.ok).toBe(false)
    const merge = calls.findIndex((args) => args.join(' ') === 'merge origin/main')
    const abort = calls.findIndex((args) => args.join(' ') === 'merge --abort')
    expect(abort).toBeGreaterThan(merge)
    expect(calls.some((args) => args[0] === 'stash')).toBe(false)
    expect(r.error).toMatch(/intact/i)
  })

  it('arbre sale bloquant la MàJ → le DIT, travail intact, sans stash', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'status --porcelain') return { stdout: ' M src/x.ts' }
      if (key === 'merge --ff-only origin/main')
        throw new Error('local changes would be overwritten')
      return { stdout: '' }
    }

    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r).toMatchObject({ ok: false, strategy: 'fast-forward' })
    expect(calls.some((args) => args[0] === 'stash')).toBe(false)
    expect(r.error).toMatch(/intact/i)
    expect(r.error).toMatch(/committe|mets-le de côté/i)
  })

  // 2026-10-30 : cliquer « Mettre à jour » ne faisait RIEN de visible. Un `git merge` qui
  // échoue sur un arbre sale met les fichiers modifiés de côté puis les RÉÉCRIT : leur date change, le
  // serveur de dev recharge la page, et le refus arrive dans une page disparue. On refuse donc AVANT
  // git dès qu'un fichier modifié est aussi touché par les commits entrants. Depuis, la fusion fichier
  // par fichier est tentée d'abord (`fusion-locale-maj.ts`) : en conflit, le refus reste, sans écrire.
  it('fichier modifié AUSSI touché par origin/main, en conflit → refus AVANT git, aucun fichier réécrit', async () => {
    const sha = (c: string): string => c.repeat(40)
    for (const strategy of ['merge', 'fast-forward'] as const) {
      const calls: string[][] = []
      const run: GitRunner = async (args) => {
        calls.push(args)
        const key = args.join(' ')
        if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
        if (key === 'rev-list --count origin/main..HEAD')
          return { stdout: strategy === 'merge' ? '3' : '0' }
        if (key === 'status --porcelain') return { stdout: ' M src/preload/index.ts' }
        if (key === 'status --porcelain -z')
          return { stdout: ' M src/preload/index.ts\0?? src/neuf.ts\0 M src/autre.ts\0' }
        if (key === 'diff --name-only --no-renames -z HEAD...origin/main')
          return { stdout: 'src/preload/index.ts\0src/neuf.ts\0src/libre.ts\0' }
        if (key === 'rev-parse --verify HEAD^{commit}') return { stdout: sha('a') }
        if (key === 'rev-parse --verify origin/main^{commit}') return { stdout: sha('b') }
        if (args[0] === 'merge-base') return { stdout: strategy === 'merge' ? sha('c') : sha('a') }
        if (args[0] === 'merge-tree' || key === `rev-parse --verify ${sha('b')}^{tree}`)
          return { stdout: `${sha('d')}\n` }
        if (args[0] === 'diff-tree')
          return {
            stdout: `:100644 100644 ${sha('1')} ${sha('2')} M\0src/preload/index.ts\0:000000 100644 ${sha('0')} ${sha('3')} A\0src/neuf.ts\0:100644 100644 ${sha('4')} ${sha('5')} M\0src/libre.ts\0`
          }
        if (args.includes('ls-files'))
          return { stdout: `100644 ${sha('1')} 0\tsrc/preload/index.ts\0` }
        if (args[0] === 'hash-object') return { stdout: `${sha('6')}\n${sha('7')}\n` }
        if (args[0] === 'merge-file') throw Object.assign(new Error('conflit'), { code: 1 })
        return { stdout: '' }
      }
      const r = await applyUpdate('/r', { strategy }, run, async () => {})
      expect(r).toMatchObject({ ok: false, strategy })
      // Fusion à trois versions dans l'ORDRE local, base, amont : l'inverse perdrait le travail local.
      expect(calls).toContainEqual(['merge-file', '--object-id', sha('7'), sha('1'), sha('2')])
      const ecritures = [
        'merge',
        'stash',
        'update-index',
        'checkout-index',
        'update-ref',
        'read-tree'
      ]
      expect(calls.some((args) => ecritures.includes(args[0]))).toBe(false)
      expect(r.error).toMatch(/intact/i)
      expect(r.error).toContain('src/preload/index.ts (les deux côtés changent les mêmes lignes)')
      expect(r.error).toContain('src/neuf.ts (ajouté des deux côtés avec un contenu différent)')
      expect(r.error).not.toContain('src/autre.ts')
    }
  })

  it('fichier modifié que origin/main ne touche PAS → la mise à jour est tentée', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      if (key === 'status --porcelain') return { stdout: ' M src/autre.ts' }
      if (key === 'status --porcelain -z') return { stdout: ' M src/autre.ts\0' }
      if (key === 'diff --name-only --no-renames -z HEAD...origin/main')
        return { stdout: 'src/libre.ts\0' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r.ok).toBe(true)
    expect(calls).toContainEqual(['merge', '--ff-only', 'origin/main'])
  })

  it('sur main : fast-forward par defaut, relaunch, npm install seulement si package a change', async () => {
    const run: GitRunner = async (args) =>
      args.join(' ') === 'rev-parse --abbrev-ref HEAD' ? { stdout: 'main' } : { stdout: '' }
    const npm = vi.fn().mockResolvedValue(undefined)
    const r = await applyUpdate('/r', {}, run, npm)
    expect(r).toMatchObject({ ok: true, relaunch: true, strategy: 'fast-forward' })
    expect(npm).not.toHaveBeenCalled()
  })
})

describe('applyUpdate — souplesse HORS de main, sans mutation non demandee', () => {
  const onBranch =
    (calls: string[][]): GitRunner =>
    async (args) => {
      calls.push(args)
      return args.join(' ') === 'rev-parse --abbrev-ref HEAD'
        ? { stdout: 'feat/x' }
        : { stdout: '' }
    }

  it('sans strategie explicite : ne touche a RIEN et POSE la question', async () => {
    const calls: string[][] = []
    const r = await applyUpdate('/r', {}, onBranch(calls), async () => {})
    expect(r.needsChoice).toBe(true)
    expect(r.strategies).toEqual(['merge', 'rebase', 'switch-main'])
    // Aucune commande mutante : c'est une question, pas un echec, et surtout pas un merge fabrique.
    expect(calls.some((c) => ['pull', 'merge', 'rebase', 'switch'].includes(c[0]))).toBe(false)
  })

  it('strategie merge : fusionne origin/main sans autostash implicite', async () => {
    const calls: string[][] = []
    const r = await applyUpdate('/r', { strategy: 'merge' }, onBranch(calls), async () => {})
    expect(r).toMatchObject({ ok: true, strategy: 'merge' })
    expect(calls).toContainEqual(['merge', 'origin/main'])
  })

  it('strategie rebase : rejoue par-dessus origin/main', async () => {
    const calls: string[][] = []
    const r = await applyUpdate('/r', { strategy: 'rebase' }, onBranch(calls), async () => {})
    expect(r).toMatchObject({ ok: true, strategy: 'rebase' })
    expect(calls).toContainEqual(['rebase', 'origin/main'])
  })

  it('strategie switch-main : bascule PUIS avance, sans toucher au travail de la branche', async () => {
    const calls: string[][] = []
    const r = await applyUpdate('/r', { strategy: 'switch-main' }, onBranch(calls), async () => {})
    expect(r).toMatchObject({ ok: true, strategy: 'switch-main' })
    expect(calls).toContainEqual(['switch', 'main'])
    expect(calls).toContainEqual(['merge', '--ff-only', 'origin/main'])
    expect(calls).toContainEqual(['switch', 'feat/x'])
  })

  it('switch-main sur arbre sale : bascule et revient, SANS stash', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (key === 'status --porcelain') return { stdout: ' M src/x.ts' }
      return { stdout: '' }
    }

    expect(await applyUpdate('/r', { strategy: 'switch-main' }, run, async () => {})).toMatchObject(
      {
        ok: true,
        strategy: 'switch-main'
      }
    )
    expect(calls.some((args) => args[0] === 'stash')).toBe(false)
    const main = calls.findIndex((args) => args.join(' ') === 'switch main')
    const pull = calls.findIndex((args) => args.join(' ') === 'merge --ff-only origin/main')
    const origin = calls.findIndex((args) => args.join(' ') === 'switch feat/x')
    expect(main).toBeGreaterThan(-1)
    expect(pull).toBeGreaterThan(main)
    expect(origin).toBeGreaterThan(pull)
  })

  it('switch-main échoué : revient sur la branche, sans stash pop', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/x' }
      if (key === 'status --porcelain') return { stdout: ' M src/x.ts' }
      if (key === 'merge --ff-only origin/main') throw new Error('remote indisponible')
      return { stdout: '' }
    }

    expect(await applyUpdate('/r', { strategy: 'switch-main' }, run, async () => {})).toMatchObject(
      {
        ok: false,
        strategy: 'switch-main'
      }
    )
    const pull = calls.findIndex((args) => args.join(' ') === 'merge --ff-only origin/main')
    const origin = calls.findIndex((args) => args.join(' ') === 'switch feat/x')
    expect(origin).toBeGreaterThan(pull)
    expect(calls.some((args) => args[0] === 'stash')).toBe(false)
  })

  it('refuse une strategie INAPPLICABLE ici plutot que de faire autre chose', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      return args.join(' ') === 'rev-parse --abbrev-ref HEAD' ? { stdout: 'main' } : { stdout: '' }
    }
    const r = await applyUpdate('/r', { strategy: 'rebase' }, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.strategies).toEqual(['fast-forward'])
    expect(calls.some((c) => c[0] === 'rebase')).toBe(false)
  })
})

describe('checkForUpdate — reference equipe (trous constates)', () => {
  it('sur une branche de FEATURE, mesure le retard sur origin/main (pas sur sa propre branche)', async () => {
    // Trou constate : la banniere annoncait « a jour » alors que main avait avance.
    const run = runnerFrom({
      'fetch --quiet': '',
      'rev-parse --abbrev-ref HEAD': 'feat/quotas',
      'rev-list --count HEAD..origin/main': '7',
      'rev-list --count HEAD..@{u}': '0'
    })
    expect(await checkForUpdate('/r', run)).toMatchObject({
      available: true,
      behind: 7,
      branch: 'feat/quotas',
      reference: 'origin/main'
    })
  })

  it('sans origin/main (fork, autre branche par defaut) : repli sur upstream, jamais un silence', async () => {
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      if (key === 'rev-list --count HEAD..origin/main') throw new Error('unknown revision')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'develop' }
      if (key === 'rev-list --count HEAD..@{u}') return { stdout: '2' }
      return { stdout: '' }
    }
    expect(await checkForUpdate('/r', run)).toMatchObject({
      available: true,
      behind: 2,
      reference: '@{u}'
    })
  })
})

describe('applyUpdate — jamais de mutation silencieuse dune branche', () => {
  it('sur une branche de feature → REFUSE d avancer, explique quoi faire', async () => {
    const pulled = vi.fn()
    const run: GitRunner = async (args) => {
      const key = args.join(' ')
      if (args[0] === 'pull' || args.includes('--ff-only')) pulled()
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'feat/quotas' }
      return { stdout: '' } // status vide = propre
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/feat\/quotas/)
    expect(pulled).not.toHaveBeenCalled()
  })

  // `git pull` relit FETCH_HEAD, un fichier PARTAGE : un fetch concurrent (agents, copies de travail)
  // y ecrit plusieurs branches « a fusionner » et git refuse alors avec « Cannot fast-forward to
  // multiple branches », alors qu'AUCUN conflit reel n'existe. On avance donc sur une reference
  // NOMMEE. Mesure du 2026-09-02 : mise a jour bloquee sur un arbre propre en retard pur.
  it('sur main → avance sur origin/main NOMMEE, sans jamais appeler pull', async () => {
    const calls: string[][] = []
    const run: GitRunner = async (args) => {
      calls.push(args)
      const key = args.join(' ')
      if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
      return { stdout: '' }
    }
    const r = await applyUpdate('/r', {}, run, async () => {})
    expect(r).toMatchObject({ ok: true, relaunch: true })
    expect(calls).toContainEqual(['merge', '--ff-only', 'origin/main'])
    expect(calls.some((args) => args[0] === 'pull')).toBe(false)
  })
})

/**
 * Le check tournait sur `process.cwd()`. En DÉVELOPPEMENT le cwd EST le dépôt, donc la bannière
 * marchait — par accident. Dans l'app PACKAGÉE, le cwd est le dossier de lancement de l'exe :
 * `git fetch` y échoue (« not a git repository »), l'erreur est capturée en `{available:false}`
 * et la bannière reste MUETTE. Symptôme rapporté le 2026-08-04 : des merges sur `main` ne
 * déclenchaient aucun bouton chez les collègues.
 */
describe('le check de mise à jour vise le DÉPÔT, pas le dossier de lancement', () => {
  const source = sourceProcessPrincipal()
  const handlers = source.slice(
    source.indexOf("ipcMain.handle('update:check'"),
    source.indexOf("ipcMain.handle('update:apply'") + 900
  )

  it('passe le workspace canonique aux deux handlers', () => {
    // Les deux passent par le suivi du processus principal (`suivi-maj.ts`, conv-178), qui appelle
    // `checkForUpdate` / `applyUpdate` avec le dossier reçu ici.
    expect(handlers).toContain('suiviMaj.verifier(os.executionWorkspace)')
    expect(handlers).toContain('suiviMaj.appliquer(os.executionWorkspace')
  })

  it('n’utilise plus process.cwd() pour la mise à jour', () => {
    // On écarte les lignes de commentaire : elles CITENT `process.cwd()` pour expliquer le défaut.
    const code = handlers
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')
    expect(code).not.toContain('process.cwd()')
  })

  it('une erreur de fetch reste silencieuse — d’où l’importance du bon dossier', () => {
    // Confirme le mécanisme du symptôme : hors dépôt, aucun signal n'atteint l'utilisateur.
    const throwing: GitRunner = async () => {
      throw new Error('fatal: not a git repository')
    }
    return checkForUpdate('/pas-un-depot', throwing).then((status) => {
      expect(status.available).toBe(false)
      expect(status.behind).toBe(0)
    })
  })
})

describe('checkForUpdate — qui a poussé quoi (commits entrants)', () => {
  it('lecture des commits en échec → le compte reste, AUCUN blocage, aucun champ inventé', async () => {
    const run = runnerFrom(
      {
        'fetch --quiet': '',
        'rev-parse --abbrev-ref HEAD': 'main',
        'rev-list --count HEAD..origin/main': '2'
      },
      ' log '
    )
    const status = await checkForUpdate('/r', run)
    expect(status).toMatchObject({ available: true, behind: 2 })
    expect(status).not.toHaveProperty('incoming')
  })

  it('à jour → git log n’est même pas lancé', async () => {
    const calls: string[] = []
    const run: GitRunner = async (args) => {
      calls.push(args.join(' '))
      return { stdout: args.includes('--count') ? '0' : '' }
    }
    await checkForUpdate('/r', run)
    expect(calls.some((c) => c.includes(' log '))).toBe(false)
  })

  it('découpe auteur / date / sujet / fichiers, merges sans fichiers compris, chemins accentués intacts', () => {
    const stdout =
      `${RS}h1${US}Prenom Collegue${US}2026-09-25T09:00:00+02:00${US}Merge pull request #12${US}suite${NL}` +
      `${RS}h2${US}raphael${US}2026-09-24T18:00:00+02:00${US}feat: rail${CR}${NL}${CR}${NL}` +
      `src/éditeur.ts${CR}${NL}README.md${CR}${NL}`
    expect(parseIncomingCommits(stdout)).toEqual([
      {
        hash: 'h1',
        author: 'Prenom Collegue',
        date: '2026-09-25T09:00:00+02:00',
        subject: `Merge pull request #12${US}suite`,
        files: [],
        fileCount: 0
      },
      {
        hash: 'h2',
        author: 'raphael',
        date: '2026-09-24T18:00:00+02:00',
        subject: 'feat: rail',
        files: ['src/éditeur.ts', 'README.md'],
        fileCount: 2
      }
    ])
  })

  it('beaucoup de fichiers → liste tronquée, total conservé', () => {
    const files = Array.from({ length: INCOMING_FILES_MAX + 5 }, (_, i) => `f${i}.ts`)
    const [commit] = parseIncomingCommits(
      `${RS}h${US}a${US}d${US}s${NL}${NL}${files.join(NL)}${NL}`
    )
    expect(commit.files).toHaveLength(INCOMING_FILES_MAX)
    expect(commit.fileCount).toBe(INCOMING_FILES_MAX + 5)
  })

  it('sortie vide → aucune ligne fantôme', () => {
    expect(parseIncomingCommits('')).toEqual([])
    expect(parseIncomingCommits(`${NL}${NL}`)).toEqual([])
  })
})

describe('applyUpdate — verrou git orphelin', () => {
  // Vécu le 2026-12-24 : un `.git/index.lock` vide du 2026-12-21, laissé par une commande coupée,
  // faisait échouer chaque clic sur « Mettre à jour » jusqu'à sa suppression à la main.
  it('lève un index.lock vide et ancien, puis avance', async () => {
    const depot = mkdtempSync(join(tmpdir(), 'maj-verrou-orphelin-'))
    try {
      mkdirSync(join(depot, '.git'))
      const verrou = join(depot, '.git', 'index.lock')
      writeFileSync(verrou, '')
      const ilYaTroisJours = new Date(Date.now() - 3 * 24 * 3600_000)
      utimesSync(verrou, ilYaTroisJours, ilYaTroisJours)
      const run: GitRunner = async (args) => {
        const key = args.join(' ')
        if (key === 'merge --ff-only origin/main' && existsSync(verrou)) {
          throw new Error(`Unable to create '${verrou}': File exists.`)
        }
        if (key === 'rev-parse --abbrev-ref HEAD') return { stdout: 'main' }
        if (key === 'rev-list --count origin/main..HEAD') return { stdout: '0' }
        return { stdout: '' }
      }
      const r = await applyUpdate(depot, {}, run, async () => {})
      expect(r).toMatchObject({ ok: true, strategy: 'fast-forward' })
      expect(existsSync(verrou)).toBe(false)
    } finally {
      rmSync(depot, { recursive: true, force: true })
    }
  })
})
