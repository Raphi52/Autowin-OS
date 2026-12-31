import '../fichiers/disque-en-memoire.test-helpers'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * La copie qui sert à juger un tour, sans vrai git : chaque panne la referme et se dit, chaque mesure
 * coupée rend « indéterminée » au lieu d'un vert. Les vrais dépôts sont dans `comparaison-a-la-base.test.ts`.
 */

const joue = vi.hoisted(() => ({
  git: (_args: string[], _dossier: string): string => '',
  gestes: [] as string[],
  delier: { fait: 'delie' } as { fait: string; raison?: string },
  lier: { fait: 'lie' } as { fait: string; raison?: string },
  imbriques: [] as string[]
}))
vi.mock('node:child_process', async (importer) => ({
  ...(await importer<typeof import('node:child_process')>()),
  execFile: (
    _commande: string,
    args: string[],
    options: { cwd: string },
    fini: (erreur: Error | null, sortie?: { stdout: string; stderr: string }) => void
  ) => {
    joue.gestes.push(args.join(' '))
    try {
      fini(null, { stdout: joue.git(args, options.cwd), stderr: '' })
    } catch (erreur) {
      fini(erreur as Error)
    }
  }
}))
// La forme `native` interroge Windows, qui ne connaît pas un dossier en mémoire.
vi.mock('node:fs', async (importer) => {
  const vrai = await importer<typeof import('node:fs')>()
  return { ...vrai, realpathSync: Object.assign((chemin: string) => chemin, { native: String }) }
})
// Les jonctions vers `node_modules` ne se simulent pas en mémoire : seul leur résultat compte ici.
vi.mock('../store/dependances-copie-agent', () => ({
  delierLesDependances: (chemin: string) => {
    joue.gestes.push(`délier ${chemin}`)
    if (joue.delier.fait === 'jette') throw new Error(joue.delier.raison)
    return joue.delier
  },
  lierLesDependances: () => joue.lier,
  lierLesProjetsImbriques: () => joue.imbriques
}))

import {
  appliquerLeTour,
  balayerCopiesDeBaseOrphelines,
  comparerALaBase,
  ouvrirCopieDeBase,
  ouvrirCopieDesCommitsLocaux,
  type ComparaisonALaBase,
  type MesureDeBase
} from './comparaison-a-la-base'

let racine: string
let repo: string
const alertes: string[] = []
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'autowin-trous-base-'))
  repo = join(racine, 'depot')
  mkdirSync(repo)
  joue.gestes.length = 0
  alertes.length = 0
  joue.git = creer
  joue.delier = { fait: 'delie' }
  joue.lier = { fait: 'lie' }
  joue.imbriques = []
  vi.spyOn(console, 'warn').mockImplementation((...mots) => void alertes.push(mots.join(' ')))
})
afterEach(() => {
  vi.restoreAllMocks()
  supprimerArbre(racine)
})

/** `git worktree add` crée le dossier ; le reste répond vide. */
const creer = (args: string[]): string => {
  if (args.includes('add')) mkdirSync(args.at(-2)!, { recursive: true })
  return ''
}
const copies = (): string[] => readdirSync(racine).filter((nom) => nom.startsWith('aw-base-'))
const ecrire = (dossier: string, fichier: string, texte = fichier): void => {
  mkdirSync(dirname(join(dossier, fichier)), { recursive: true })
  writeFileSync(join(dossier, fichier), texte)
}

describe('ouvrir et fermer la copie du dernier commit', () => {
  it('elle part du commit demandé, HEAD à défaut ; fermée, il n’en reste rien', async () => {
    const copie = await ouvrirCopieDeBase(repo, racine, 'abc')
    expect(joue.gestes).toEqual([
      `-c core.longpaths=true worktree add --detach ${copie.chemin} abc`
    ])
    expect(existsSync(copie.chemin)).toBe(true)
    await copie.fermer()
    expect(copies()).toEqual([])
    expect(joue.gestes.slice(1)).toEqual([`délier ${copie.chemin}`, 'worktree prune'])
    expect(alertes).toEqual([])
    const parDefaut = await ouvrirCopieDeBase(repo, racine)
    expect(joue.gestes.at(-1)).toMatch(/ HEAD$/)
    await parDefaut.fermer()
  })

  it.each<[string, () => void, string]>([
    [
      'git refuse',
      () => {
        joue.git = (args) => {
          if (args.includes('add')) throw new Error('disque plein')
          return ''
        }
      },
      'disque plein'
    ],
    [
      'les modules ne se relient pas',
      () => (joue.lier = { fait: 'echec', raison: 'refusé' }),
      'modules non reliés : refusé'
    ],
    [
      'les modules d’un projet imbriqué ne se relient pas',
      () => (joue.imbriques = ['web', 'outil']),
      'modules non reliés : web ; outil'
    ]
  ])('%s : l’erreur remonte, et la copie commencée est retirée', async (_cas, casser, message) => {
    casser()
    await expect(ouvrirCopieDeBase(repo, racine)).rejects.toThrow(message)
    expect(copies()).toEqual([])
    expect(joue.gestes.at(-1)).toBe('worktree prune')
  })

  it('une fermeture imparfaite est dite sans faire échouer le contrôle', async () => {
    const copie = await ouvrirCopieDeBase(repo, racine)
    joue.delier = { fait: 'echec', raison: 'jonction tenue' }
    joue.git = () => {
      throw new Error('registre verrouillé')
    }
    await copie.fermer()
    expect(alertes).toHaveLength(2)
    expect(alertes[0]).toContain('jonction tenue')
    expect(alertes[1]).toContain('registre verrouillé')
  })
})

describe('poser les fichiers du tour sur la copie', () => {
  it('un fichier neuf crée ses dossiers, un fichier supprimé disparaît, le reste ne bouge pas', () => {
    const copie = join(racine, 'copie')
    ecrire(repo, 'neuf/profond/a.ts', 'du tour')
    ecrire(copie, 'parti.ts')
    ecrire(copie, 'intact.ts')
    appliquerLeTour(repo, copie, ['neuf/profond/a.ts', 'parti.ts', 'jamais-vu.ts'])
    expect(readFileSync(join(copie, 'neuf/profond/a.ts'), 'utf8')).toBe('du tour')
    expect(existsSync(join(copie, 'parti.ts'))).toBe(false)
    expect(existsSync(join(copie, 'intact.ts'))).toBe(true)
  })
})

describe('la copie qui juge des commits déjà faits', () => {
  /** Ce que contient `tete` ; `git checkout` y pose les fichiers demandés. */
  const jouerTete = (presents: string[], deja: string[] = []): void => {
    joue.git = (args, dossier) => {
      if (args.includes('add')) {
        creer(args)
        for (const fichier of deja) ecrire(args.at(-2)!, fichier, 'base')
      }
      const fichiers = args.slice(args.indexOf('--') + 1)
      if (args[0] === 'ls-tree') return fichiers.filter((f) => presents.includes(f)).join('\0')
      if (args[0] === 'checkout') for (const f of fichiers) ecrire(dossier, f, 'tete')
      return ''
    }
  }

  it('pose les fichiers de la tête, retire les disparus d’abord', async () => {
    jouerTete(['é.ts', 'a/b.ts'], ['a', 'é.ts', 'intact.ts'])
    const copie = await ouvrirCopieDesCommitsLocaux(
      repo,
      { base: 'base', tete: 'tete', fichiers: ['a', 'é.ts', 'a/b.ts', 'jamais-vu.ts'] },
      racine
    )
    expect(readFileSync(join(copie.chemin, 'é.ts'), 'utf8')).toBe('tete')
    expect(readFileSync(join(copie.chemin, 'a/b.ts'), 'utf8')).toBe('tete')
    expect(readFileSync(join(copie.chemin, 'intact.ts'), 'utf8')).toBe('base')
    expect(joue.gestes.slice(1)).toEqual([
      'ls-tree -r -z --name-only tete -- a é.ts a/b.ts jamais-vu.ts',
      'checkout tete -- é.ts a/b.ts'
    ])
    await copie.fermer()
  })

  // Un lot vide listerait TOUT le commit : `git ls-tree` sans chemin ne filtre rien.
  it.each([
    [201, [100, 100, 1]],
    [200, [100, 100]]
  ])('une plage de %i fichiers part par lots de 100', async (length, lots) => {
    const fichiers = Array.from({ length }, (_, i) => `f${i}.ts`)
    jouerTete(fichiers.slice(0, 200))
    const copie = await ouvrirCopieDesCommitsLocaux(
      repo,
      { base: 'base', tete: 'tete', fichiers },
      racine
    )
    const taille = (verbe: string): number[] =>
      joue.gestes
        .filter((geste) => geste.startsWith(verbe))
        .map((geste) => geste.split(' -- ')[1].split(' ').length)
    expect(taille('ls-tree')).toEqual(lots)
    // Rien à poser dans le dernier lot : un checkout sans chemin remettrait toute la copie.
    expect(taille('checkout')).toEqual([100, 100])
    expect(readdirSync(copie.chemin)).toHaveLength(200)
    await copie.fermer()
  })

  it.each(['ls-tree', 'checkout'])(
    'git échoue (%s) : l’erreur remonte et la copie est refermée',
    async (verbe) => {
      jouerTete(['a.ts'])
      const normal = joue.git
      joue.git = (args, dossier) => {
        if (args[0] === verbe) throw new Error('objet illisible')
        return normal(args, dossier)
      }
      await expect(
        ouvrirCopieDesCommitsLocaux(
          repo,
          { base: 'base', tete: 'tete', fichiers: ['a.ts'] },
          racine
        )
      ).rejects.toThrow('objet illisible')
      expect(copies()).toEqual([])
    }
  )
})

describe('balayer les copies laissées par un processus mort', () => {
  const HEURE = 3_600_000
  const maintenant = 1_800_000_000_000
  /** Une copie abandonnée depuis `ageMs`, inscrite dans le dépôt `commun`. */
  const abandonner = (nom: string, ageMs: number, gitdir?: string): string => {
    const parent = join(racine, nom)
    ecrire(join(parent, 'copie'), 'a.ts')
    if (gitdir) writeFileSync(join(parent, 'copie', '.git'), `gitdir: ${gitdir}\n`)
    const date = new Date(maintenant - ageMs)
    utimesSync(parent, date, date)
    return parent
  }

  it('à 6 h elle part, et son dépôt oublie l’inscription ; plus jeune elle reste', async () => {
    const commun = join(repo, '.git')
    mkdirSync(join(commun, 'worktrees'), { recursive: true })
    const vieille = abandonner('aw-base-vieille', 6 * HEURE, join(commun, 'worktrees', 'copie'))
    const jeune = abandonner('aw-base-jeune', 6 * HEURE - 1)
    const autre = abandonner('autre-dossier', 60 * HEURE)
    writeFileSync(join(racine, 'aw-base-fichier'), '')
    expect(await balayerCopiesDeBaseOrphelines({ racine, maintenant })).toEqual({
      supprimees: [vieille],
      echecs: []
    })
    expect([vieille, jeune, autre].map((chemin) => existsSync(chemin))).toEqual([false, true, true])
    expect(joue.gestes).toEqual([
      `délier ${join(vieille, 'copie')}`,
      `--git-dir ${commun} worktree prune`
    ])
  })

  it('sans dépôt lisible, ou dépôt disparu : la copie part, git n’est pas appelé', async () => {
    abandonner('aw-base-1', 7 * HEURE)
    abandonner('aw-base-2', 7 * HEURE, join(racine, 'parti', '.git', 'worktrees', 'copie'))
    abandonner('aw-base-3', 7 * HEURE, join(repo, 'modules', 'copie'))
    const { supprimees } = await balayerCopiesDeBaseOrphelines({ racine, maintenant })
    expect(supprimees).toHaveLength(3)
    expect(joue.gestes.filter((geste) => geste.includes('prune'))).toEqual([])
  })

  it('une jonction encore posée : la copie reste, avec la raison', async () => {
    const chemin = abandonner('aw-base-1', 7 * HEURE)
    joue.delier = { fait: 'echec', raison: 'tenue' }
    expect(await balayerCopiesDeBaseOrphelines({ racine, maintenant })).toEqual({
      supprimees: [],
      echecs: [{ chemin, raison: 'jonction des modules : tenue' }]
    })
    expect(existsSync(join(chemin, 'copie', 'a.ts'))).toBe(true)
  })

  it('une copie qui résiste n’empêche pas les suivantes, et sa cause est rendue', async () => {
    const chemin = abandonner('aw-base-1', 7 * HEURE)
    joue.delier = { fait: 'jette', raison: 'accès refusé' }
    expect(await balayerCopiesDeBaseOrphelines({ racine, maintenant })).toEqual({
      supprimees: [],
      echecs: [{ chemin, raison: 'accès refusé' }]
    })
  })

  it('git ne nettoie pas son registre : c’est dit, le bilan reste juste', async () => {
    const commun = join(repo, '.git')
    mkdirSync(commun)
    abandonner('aw-base-1', 7 * HEURE, join(commun, 'worktrees', 'copie'))
    joue.git = () => {
      throw new Error('verrou')
    }
    const bilan = await balayerCopiesDeBaseOrphelines({ racine, maintenant })
    expect(bilan.supprimees).toHaveLength(1)
    expect(alertes.join()).toContain('verrou')
  })

  it('un dossier temporaire illisible : rien à faire', async () => {
    expect(await balayerCopiesDeBaseOrphelines({ racine: join(racine, 'absent') })).toEqual({
      supprimees: [],
      echecs: []
    })
  })
})

describe('comparer un tour au dernier commit', () => {
  const VERT: MesureDeBase = { lancee: true, ok: true, exitCode: 0, rapport: rapport({}) }
  const COUPE: MesureDeBase = { lancee: true, ok: false, exitCode: null }
  const PAS_LANCEE: MesureDeBase = {
    lancee: false,
    ok: false,
    exitCode: null,
    raison: 'pas de npx'
  }
  const fermer = vi.fn(async () => undefined)
  let copie: string

  /** Un rapport vitest : `{ suite: { test: raison } }`, chaque test nommé est rouge ; `{}` = suite verte. */
  function rapport(echecs: Record<string, Record<string, string>>): string {
    const suites = Object.entries(echecs)
    const rouges = suites.filter(([, tests]) => Object.keys(tests).length)
    return JSON.stringify({
      success: rouges.length === 0,
      numFailedTestSuites: rouges.length,
      numTotalTests: 10,
      numFailedTests: suites.reduce((n, [, tests]) => n + Object.keys(tests).length, 0),
      testResults: suites.map(([name, tests]) => ({
        name,
        status: Object.keys(tests).length ? 'failed' : 'passed',
        assertionResults: Object.entries(tests).map(([fullName, raison]) => ({
          fullName,
          title: fullName,
          ancestorTitles: [],
          status: 'failed',
          failureMessages: [raison]
        }))
      }))
    })
  }
  const rouge = (echecs: Record<string, Record<string, string>>): MesureDeBase => ({
    lancee: true,
    ok: false,
    exitCode: 1,
    rapport: rapport(echecs)
  })

  beforeEach(() => {
    fermer.mockClear()
    copie = join(racine, 'copie-de-base')
    for (const suite of ['a.test.ts', 'b.test.ts', 'c.test.ts']) {
      ecrire(copie, suite)
      ecrire(repo, suite)
    }
  })
  const comparer = async (
    mesures: MesureDeBase[],
    sur: { fichiers?: string[]; suites?: string[] } = {}
  ): Promise<{ issue: ComparaisonALaBase; mesurees: string[][] }> => {
    const mesurees: string[][] = []
    const issue = await comparerALaBase({
      repo,
      fichiers: sur.fichiers ?? [],
      suites: sur.suites ?? ['a.test.ts'],
      ouvrirCopie: async () => ({ chemin: copie, fermer }),
      mesurer: async (_racine, suites) => {
        mesurees.push([...suites])
        const mesure = mesures[mesurees.length - 1]
        if (!mesure) throw new Error('mesure en trop')
        return mesure
      }
    })
    expect(fermer).toHaveBeenCalledOnce()
    return { issue, mesurees }
  }

  it('sans copie possible : indéterminée, avec la cause', async () => {
    const issue = await comparerALaBase({
      repo,
      fichiers: [],
      suites: ['a.test.ts'],
      mesurer: async () => VERT,
      ouvrirCopie: () => Promise.reject(new Error('disque plein'))
    })
    expect(issue).toEqual({
      issue: 'indeterminee',
      raison: 'copie propre du dernier commit impossible : disque plein'
    })
  })

  it('une mesure qui jette referme quand même la copie', async () => {
    await expect(comparer([])).rejects.toThrow('mesure en trop')
    expect(fermer).toHaveBeenCalledOnce()
  })

  const ROUGE = rouge({ 'a.test.ts': { t: 'Error: ancien' } })
  const NOUVEAU = rouge({ 'a.test.ts': { t: 'Error: ancien', u: 'Error: neuf' } })
  const plafond = 'tests coupés au plafond de temps dans la copie du dernier commit'

  it.each<[string, MesureDeBase[]]>([
    ['avant', []],
    ['après', [ROUGE]],
    ['à la confirmation', [ROUGE, NOUVEAU]]
  ])('une mesure manquante %s ne vaut jamais un vert', async (_cas, avant) => {
    // La mesure « avant » n'est jugée qu'une fois les fichiers posés : la suivante n'est pas demandée.
    expect((await comparer([...avant, COUPE])).issue).toEqual({
      issue: 'indeterminee',
      raison: plafond
    })
    fermer.mockClear()
    expect((await comparer([...avant, PAS_LANCEE])).issue).toEqual({
      issue: 'indeterminee',
      raison: 'pas de npx'
    })
    fermer.mockClear()
    expect((await comparer([...avant, { ...PAS_LANCEE, raison: undefined }])).issue).toEqual({
      issue: 'indeterminee',
      raison: 'mesure impossible dans la copie du dernier commit'
    })
  })

  it('un nouvel échec, revu au second passage, est celui du tour', async () => {
    const { issue, mesurees } = await comparer([ROUGE, NOUVEAU, NOUVEAU])
    expect(issue).toEqual({
      issue: 'rouges-du-tour',
      suites: ['a.test.ts'],
      detail:
        '1 suite(s) rendue(s) rouge(s) par le tour : a.test.ts ' +
        '(rejouées sur le dernier commit, puis avec les fichiers du tour)'
    })
    expect(mesurees).toEqual([['a.test.ts'], ['a.test.ts'], ['a.test.ts']])
  })

  it('un nouvel échec qui ne revient pas n’accuse personne', async () => {
    expect((await comparer([ROUGE, NOUVEAU, ROUGE])).issue).toEqual({
      issue: 'aucun-rouge-du-tour',
      dejaRouges: ['a.test.ts'],
      rougesDAilleurs: []
    })
  })

  it('les mêmes échecs avant et après : déjà rouge ; plus d’échec : le rouge vient d’ailleurs', async () => {
    expect((await comparer([ROUGE, ROUGE], { suites: ['a.test.ts', 'b.test.ts'] })).issue).toEqual({
      issue: 'aucun-rouge-du-tour',
      dejaRouges: ['a.test.ts'],
      rougesDAilleurs: ['b.test.ts']
    })
  })

  describe('les suites que le tour ajoute ou retire', () => {
    it('ajoutée et rouge : c’est la sienne, sans mesure d’avant', async () => {
      ecrire(repo, 'neuf.test.ts')
      const sur = { fichiers: ['neuf.test.ts'], suites: ['neuf.test.ts'] }
      const { issue, mesurees } = await comparer([ROUGE], sur)
      expect(issue).toMatchObject({ issue: 'rouges-du-tour', suites: ['neuf.test.ts'] })
      expect(mesurees).toEqual([['neuf.test.ts']])
      expect(existsSync(join(copie, 'neuf.test.ts'))).toBe(true)
    })
    it.each([
      [5, 's5.test.ts (rejouées'],
      [6, 's5.test.ts… (rejouées']
    ])('%i suites rouges : cinq sont nommées, la coupe se voit', async (nombre, fin) => {
      const suites = Array.from({ length: nombre }, (_, i) => `s${i + 1}.test.ts`)
      for (const suite of suites) ecrire(repo, suite)
      const { issue } = await comparer([ROUGE], { fichiers: suites, suites })
      expect((issue as { detail: string }).detail).toContain(fin)
    })
    it('ajoutée et verte : rien ; ajoutée et coupée : indéterminée', async () => {
      ecrire(repo, 'neuf.test.ts')
      const sur = { fichiers: ['neuf.test.ts'], suites: ['neuf.test.ts'] }
      expect((await comparer([VERT], sur)).issue).toEqual({
        issue: 'aucun-rouge-du-tour',
        dejaRouges: [],
        rougesDAilleurs: []
      })
      supprimerArbre(copie)
      mkdirSync(copie)
      fermer.mockClear()
      expect((await comparer([COUPE], sur)).issue).toEqual({
        issue: 'indeterminee',
        raison: plafond
      })
    })
    it('retirée par le tour, ou écrite par un autre fil : jamais mesurée', async () => {
      supprimerArbre(join(repo, 'a.test.ts'))
      ecrire(repo, 'autre-fil.test.ts')
      const { issue, mesurees } = await comparer([], {
        fichiers: ['a.test.ts'],
        suites: ['a.test.ts', 'autre-fil.test.ts']
      })
      expect(issue).toEqual({
        issue: 'aucun-rouge-du-tour',
        dejaRouges: [],
        rougesDAilleurs: ['a.test.ts', 'autre-fil.test.ts']
      })
      expect(mesurees).toEqual([])
      expect(existsSync(join(copie, 'a.test.ts'))).toBe(false)
    })
  })

  describe('un test déjà rouge dont la raison change', () => {
    const tests = (n: number, raison: string): MesureDeBase =>
      rouge({
        'a.test.ts': Object.fromEntries(
          Array.from({ length: n }, (_, i) => [`t${i}`, `Error: ${raison}`])
        )
      })
    it.each([
      [3, ''],
      [4, ' et 1 autre(s)']
    ])('%i : retenu, sans accuser le tour', async (n, reste) => {
      const { issue } = await comparer([tests(n, 'avant'), tests(n, 'après'), tests(n, 'après')])
      expect(issue).toMatchObject({ issue: 'raisons-changees', suites: ['a.test.ts'] })
      const { detail } = issue as { detail: string }
      expect(detail).toMatch(new RegExp(`^${n} test\\(s\\) déjà rouge`))
      expect(detail).toContain('a.test.ts > t0 (avant : « ')
      expect(detail.includes('t2 (')).toBe(true)
      expect(detail.includes('t3 (')).toBe(false)
      expect(detail).toContain(`»)${reste}. Envoi retenu`)
    })
    it('avec un vrai nouveau rouge ailleurs : les deux sont dits', async () => {
      const avant = rouge({ 'a.test.ts': { t: 'Error: avant' }, 'b.test.ts': {} })
      const apres = rouge({
        'a.test.ts': { t: 'Error: après' },
        'b.test.ts': { u: 'Error: neuf' }
      })
      const { issue } = await comparer([avant, apres, apres], {
        suites: ['a.test.ts', 'b.test.ts']
      })
      expect(issue).toMatchObject({ issue: 'rouges-du-tour', suites: ['b.test.ts'] })
      expect((issue as { detail: string }).detail).toContain('raison différente')
    })
  })

  it('un rouge sans rapport lisible : indéterminée', async () => {
    const muet: MesureDeBase = { lancee: true, ok: false, exitCode: 1, rapport: 'illisible' }
    expect((await comparer([muet, muet])).issue).toMatchObject({ issue: 'indeterminee' })
  })
})
