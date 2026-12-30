import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  AGE_COPIE_DE_BASE_ORPHELINE_MS,
  balayerCopiesDeBaseOrphelines,
  comparerALaBase,
  type ComparaisonALaBase,
  type MesureDeBase,
  ouvrirCopieDeBase,
  ouvrirCopieDesCommitsLocaux
} from './comparaison-a-la-base'

/**
 * COPIES DE BASE ABANDONNÉES DANS `%TEMP%` (2026-11-05).
 *
 * Relevé du 05/11 : quatre `%TEMP%\aw-base-*` du 04/11 toujours sur le disque et toujours inscrites
 * dans `git worktree list` ; `aw-base-92mlRA\copie\node_modules` était encore une jonction vers
 * `D:\AutoWinOS\node_modules`. `fermer()` ne tourne pas quand le processus meurt avant (app relancée
 * pendant une publication, test coupé), et rien d'autre ne les retirait.
 *
 * Ces tests ABANDONNENT une vraie copie (`ouvrirCopieDeBase` sans `fermer()`) dans une racine jetable,
 * jamais dans le `%TEMP%` réel : le balayage d'un test ne doit pas toucher aux copies d'une
 * publication en cours sur ce poste.
 *
 * L'ENTRÉE QUI FERAIT ÉCHOUER UN BALAYAGE FAUX : la copie abandonnée porte une jonction vers le
 * `node_modules` du dépôt, qui contient `paquet/index.js`. Un balayage qui suivrait la jonction
 * (`git worktree remove --force`, ou une suppression récursive qui traverse les liens) viderait ce
 * fichier ; un balayage sans `git worktree prune` laisserait l'inscription dans `git worktree list`.
 */

const aNettoyer: string[] = []
afterEach(() => {
  for (const dossier of aNettoyer.splice(0)) supprimerArbre(dossier)
})

function git(depot: string, ...args: string[]): string {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'core.autocrlf=false',
      ...args
    ],
    { cwd: depot, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }
  )
}

/** Un dépôt commité avec un `node_modules` non suivi, et une racine jetable pour ses copies. */
function banc(): { depot: string; racine: string; module: string } {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), 'aw-balayage-base-')))
  aNettoyer.push(parent)
  const depot = join(parent, 'depot')
  const racine = join(parent, 'temp')
  mkdirSync(join(depot, 'src'), { recursive: true })
  mkdirSync(racine)
  writeFileSync(join(depot, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(depot, '.gitignore'), 'node_modules\n')
  const module = join(depot, 'node_modules', 'paquet', 'index.js')
  mkdirSync(dirname(module), { recursive: true })
  writeFileSync(module, 'module.exports = 1\n')
  git(depot, 'init', '-q')
  git(depot, 'add', '-A')
  git(depot, 'commit', '-q', '-m', 'base')
  return { depot, racine, module }
}

/** Ouvre une copie de base comme une publication, puis l'abandonne (processus mort avant `fermer`). */
async function copieAbandonnee(
  depot: string,
  racine: string,
  ageMs: number
): Promise<{ parent: string; chemin: string }> {
  const copie = await ouvrirCopieDeBase(depot, racine)
  const parent = dirname(copie.chemin)
  const date = new Date(Date.now() - ageMs)
  utimesSync(parent, date, date)
  return { parent, chemin: copie.chemin }
}

const inscrite = (depot: string, chemin: string): boolean =>
  git(depot, 'worktree', 'list', '--porcelain')
    .toLowerCase()
    .includes(chemin.replace(/\\/g, '/').toLowerCase())

describe('balayerCopiesDeBaseOrphelines — copies de base laissées par un processus mort', () => {
  it('retire la copie abandonnée, sa jonction et son inscription, sans toucher aux modules du dépôt', async () => {
    const { depot, racine, module } = banc()
    const vieille = await copieAbandonnee(depot, racine, AGE_COPIE_DE_BASE_ORPHELINE_MS + 60_000)
    // Le décor du relevé : jonction posée, copie inscrite.
    expect(lstatSync(join(vieille.chemin, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(inscrite(depot, vieille.chemin)).toBe(true)

    const bilan = await balayerCopiesDeBaseOrphelines({ racine })

    expect(bilan.echecs).toEqual([])
    expect(bilan.supprimees).toEqual([vieille.parent])
    expect(existsSync(vieille.parent)).toBe(false)
    expect(inscrite(depot, vieille.chemin)).toBe(false)
    // Le geste à ne jamais faire : vider la cible de la jonction.
    expect(existsSync(module)).toBe(true)
  })

  it('laisse intacte une copie plus jeune que la borne : une publication peut encore s’en servir', async () => {
    const { depot, racine, module } = banc()
    const recente = await copieAbandonnee(depot, racine, AGE_COPIE_DE_BASE_ORPHELINE_MS - 60_000)

    const bilan = await balayerCopiesDeBaseOrphelines({ racine })

    expect(bilan).toEqual({ supprimees: [], echecs: [] })
    expect(lstatSync(join(recente.chemin, 'node_modules')).isSymbolicLink()).toBe(true)
    expect(inscrite(depot, recente.chemin)).toBe(true)
    expect(existsSync(module)).toBe(true)
  })

  it('ne touche qu’aux dossiers `aw-base-*`, même vieux', async () => {
    const { racine } = banc()
    const etranger = join(racine, 'autre-outil-abc')
    mkdirSync(etranger)
    writeFileSync(join(etranger, 'garde.txt'), 'à un autre programme\n')
    const date = new Date(Date.now() - 10 * AGE_COPIE_DE_BASE_ORPHELINE_MS)
    utimesSync(etranger, date, date)

    const bilan = await balayerCopiesDeBaseOrphelines({ racine })

    expect(bilan).toEqual({ supprimees: [], echecs: [] })
    expect(existsSync(join(etranger, 'garde.txt'))).toBe(true)
  })

  it('une racine illisible ne lève rien : le démarrage ne dépend pas de ce ménage', async () => {
    const bilan = await balayerCopiesDeBaseOrphelines({
      racine: join(tmpdir(), 'racine-absente-aw-base-xyz')
    })
    expect(bilan).toEqual({ supprimees: [], echecs: [] })
  })
})

describe('ouvrirCopieDesCommitsLocaux — juger des commits déjà sur la branche locale', () => {
  it('copie au niveau du distant, fichiers des commits posés, arbre partagé ignoré', async () => {
    const { depot, racine } = banc()
    const base = git(depot, 'rev-parse', 'HEAD').trim()
    writeFileSync(join(depot, 'src', 'a.ts'), 'export const a = 2\n')
    writeFileSync(join(depot, 'src', 'é-neuf.ts'), 'export const n = 1\n')
    git(depot, 'add', '-A')
    git(depot, 'commit', '-q', '-m', 'commit local')
    git(depot, 'rm', '-q', 'src/a.ts')
    git(depot, 'commit', '-q', '-m', 'retire a')
    git(depot, 'checkout', '-q', 'HEAD~1', '--', 'src/a.ts')
    const tete = git(depot, 'rev-parse', 'HEAD~1').trim()
    // L'arbre partagé porte encore un travail en cours d'un autre fil : il ne doit pas entrer.
    writeFileSync(join(depot, 'src', 'é-neuf.ts'), 'en cours ailleurs\n')

    const copie = await ouvrirCopieDesCommitsLocaux(
      depot,
      { base, tete, fichiers: ['src/a.ts', 'src/é-neuf.ts'] },
      racine
    )
    // La copie suit le `core.autocrlf` du poste, comme toute copie de base : seul le contenu compte.
    const lire = (...chemin: string[]): string =>
      readFileSync(join(copie.chemin, ...chemin), 'utf8').replace(/\r\n/gu, '\n')
    try {
      expect(git(copie.chemin, 'rev-parse', 'HEAD').trim()).toBe(base)
      expect(lire('src', 'a.ts')).toBe('export const a = 2\n')
      expect(lire('src', 'é-neuf.ts')).toBe('export const n = 1\n')
      // Une plage qui supprime un fichier le retire de la copie.
      const derniere = git(depot, 'rev-parse', 'HEAD').trim()
      const sansA = await ouvrirCopieDesCommitsLocaux(
        depot,
        { base, tete: derniere, fichiers: ['src/a.ts'] },
        racine
      )
      try {
        expect(existsSync(join(sansA.chemin, 'src', 'a.ts'))).toBe(false)
      } finally {
        await sansA.fermer()
      }
    } finally {
      await copie.fermer()
    }
  })

  it('un fichier devenu un dossier : l’ancien fichier part avant que le nouveau soit posé', async () => {
    const { depot, racine } = banc()
    writeFileSync(join(depot, 'src', 'x'), 'un fichier\n')
    git(depot, 'add', '-A')
    git(depot, 'commit', '-q', '-m', 'x est un fichier')
    const base = git(depot, 'rev-parse', 'HEAD').trim()
    git(depot, 'rm', '-q', 'src/x')
    mkdirSync(join(depot, 'src', 'x'))
    writeFileSync(join(depot, 'src', 'x', 'y.ts'), 'export const y = 1\n')
    git(depot, 'add', '-A')
    git(depot, 'commit', '-q', '-m', 'x devient un dossier')
    const tete = git(depot, 'rev-parse', 'HEAD').trim()

    const copie = await ouvrirCopieDesCommitsLocaux(
      depot,
      { base, tete, fichiers: ['src/x', 'src/x/y.ts'] },
      racine
    )
    try {
      expect(existsSync(join(copie.chemin, 'src', 'x', 'y.ts'))).toBe(true)
    } finally {
      await copie.fermer()
    }
  })
})

/**
 * Vécu le 2026-12-26 : `branding.test.ts`, déjà rouge sur main, relit tout le dépôt et frôle son délai
 * de 20 s. Un second test y a dépassé ce délai dans la seule mesure « après », et le fil a été accusé
 * d'un rouge qu'il n'avait pas causé.
 */
describe('comparerALaBase — un rouge n’est imputé au tour que s’il se reproduit', () => {
  const SUITE = 'src/a.test.ts'

  /** Un test rouge : son nom seul (raison dérivée du nom), ou son nom et la raison de l'échec. */
  type Rouge = string | readonly [nom: string, raison: string]

  /** Joue les mesures dans l'ordre : avant, après, puis la confirmation. Chaque liste = tests rouges. */
  async function comparer(
    ...passages: ReadonlyArray<readonly Rouge[] | 'coupee'>
  ): Promise<{ resultat: ComparaisonALaBase; mesures: number }> {
    const racine = mkdtempSync(join(tmpdir(), 'aw-comparaison-'))
    aNettoyer.push(racine)
    mkdirSync(join(racine, 'src'))
    writeFileSync(join(racine, SUITE), '')
    let mesures = 0
    const resultat = await comparerALaBase({
      repo: racine,
      fichiers: [],
      suites: [SUITE],
      ouvrirCopie: async () => ({ chemin: racine, fermer: async () => undefined }),
      mesurer: async (): Promise<MesureDeBase> => {
        const rouges = passages[mesures++]
        if (!rouges) throw new Error('mesure de trop')
        if (rouges === 'coupee') return { lancee: true, ok: false, exitCode: null }
        const ok = rouges.length === 0
        const rapport = JSON.stringify({
          success: ok,
          numTotalTests: 3,
          numFailedTests: rouges.length,
          numFailedTestSuites: ok ? 0 : 1,
          testResults: [
            {
              name: join(racine, SUITE),
              status: ok ? 'passed' : 'failed',
              assertionResults: rouges.map((rouge) => {
                const [nom, raison] = typeof rouge === 'string' ? [rouge, `Error: ${rouge}`] : rouge
                return {
                  status: 'failed',
                  fullName: nom,
                  title: nom,
                  ancestorTitles: [],
                  failureMessages: [raison]
                }
              })
            }
          ]
        })
        return { lancee: true, ok, exitCode: ok ? 0 : 1, rapport }
      }
    })
    return { resultat, mesures }
  }

  it('un échec passager à côté d’un rouge déjà présent n’accuse pas le tour', async () => {
    const { resultat, mesures } = await comparer(['logo'], ['logo', 'balayage'], ['logo'])
    expect(resultat).toEqual({
      issue: 'aucun-rouge-du-tour',
      dejaRouges: [SUITE],
      rougesDAilleurs: []
    })
    expect(mesures).toBe(3)
  })

  it('un échec qui se reproduit reste imputé au tour', async () => {
    const { resultat } = await comparer(['logo'], ['logo', 'casse'], ['logo', 'casse'])
    expect(resultat).toMatchObject({ issue: 'rouges-du-tour', suites: [SUITE] })
  })

  it('une confirmation coupée ne blanchit pas le tour', async () => {
    const { resultat } = await comparer([], ['casse'], 'coupee')
    expect(resultat.issue).toBe('indeterminee')
  })

  it('sans échec nouveau, aucune mesure de plus', async () => {
    expect((await comparer(['logo'], ['logo'])).mesures).toBe(2)
  })

  /**
   * Vécu le 2026-12-30 : un test déjà rouge au dernier commit échouait encore avec le tour, qui n'avait
   * changé que sa façon d'attendre. La raison passait d'une valeur fausse à un délai dépassé, et le tour
   * était dit coupable. Le cas bloque toujours : la raison nouvelle peut être un défaut du tour.
   */
  describe('un test déjà rouge dont seule la raison change', () => {
    const NOM = 'ne gèle pas la fenêtre'
    const AVANT = [NOM, 'AssertionError: expected true to be false // Object.is equality'] as const
    const APRES = [NOM, 'Error: Test timed out in 20000ms.'] as const

    it('retient l’envoi avec les deux raisons, sans accuser le tour', async () => {
      const { resultat } = await comparer([AVANT], [APRES], [APRES])
      expect(resultat).toEqual({
        issue: 'raisons-changees',
        suites: [SUITE],
        detail:
          '1 test(s) déjà rouge(s) avant le tour, raison différente : ' +
          'src/a.test.ts > ne gèle pas la fenêtre ' +
          '(avant : « AssertionError: expected true to be false // Object.is equality » ; ' +
          'maintenant : « Error: Test timed out in 20000ms. »). ' +
          'Envoi retenu : la nouvelle raison peut cacher un autre défaut ' +
          '(rejouées sur le dernier commit, puis avec les fichiers du tour)'
      })
    })

    it('un test vert avant et rouge après reste imputé au tour', async () => {
      const { resultat } = await comparer([], [APRES], [APRES])
      expect(resultat).toMatchObject({ issue: 'rouges-du-tour', suites: [SUITE] })
      expect(resultat).not.toMatchObject({ detail: expect.stringContaining('déjà rouge') })
    })

    it('un autre test rouge du même fichier reste imputé au tour, les deux cas sont dits', async () => {
      const { resultat } = await comparer([AVANT], [APRES, 'casse'], [APRES, 'casse'])
      expect(resultat).toMatchObject({
        issue: 'rouges-du-tour',
        suites: [SUITE],
        detail: expect.stringMatching(/rendue\(s\) rouge\(s\) par le tour.*1 test\(s\) déjà rouge/u)
      })
    })

    it('un homonyme devenu rouge à côté d’un échec inchangé reste imputé au tour', async () => {
      const { resultat } = await comparer([AVANT], [AVANT, APRES], [AVANT, APRES])
      expect(resultat).toMatchObject({ issue: 'rouges-du-tour', suites: [SUITE] })
    })

    it('une raison qui contient « :: » n’efface pas le nom du test', async () => {
      const { resultat } = await comparer(
        [[NOM, 'Error: a :: b']],
        [[NOM, 'Error: c :: d']],
        [[NOM, 'Error: e :: f']]
      )
      expect(resultat).toMatchObject({ issue: 'raisons-changees', suites: [SUITE] })
    })

    it('la raison d’avant revenue au second passage : déjà rouge, rien ne retient l’envoi', async () => {
      const { resultat } = await comparer([AVANT], [APRES], [AVANT])
      expect(resultat).toMatchObject({ issue: 'aucun-rouge-du-tour', dejaRouges: [SUITE] })
    })
  })
})
