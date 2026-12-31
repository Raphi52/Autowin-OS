import { execFile, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { fusionnerLeTravailLocal, lireStatutZ, nomDeSauvegarde } from './fusion-locale-maj'
import { applyUpdate, type GitRunner } from './git-update'

/**
 * Sur de VRAIS dépôts (une origine, un clone) : la mise à jour par-dessus un fichier modifié que
 * l'équipe a aussi changé. Avant, `/maj` refusait toujours ; chaque refus coûtait un fil de réparation
 * qui jouait la procédure à la main. Ce qui est prouvé ici : la fusion passe quand les deux côtés ne
 * se croisent pas, et le refus d'avant reste, octet pour octet, quand ils se croisent.
 */

// Suites git RÉELLES : même plafond que les autres suites `worktree-manager.*`. Sous la charge de
// toute la suite, un cas d'environ 8 s seul dépassait les 20 s par défaut.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

const execFileAsync = promisify(execFile)
const dossiers: string[] = []
afterEach(() => {
  while (dossiers.length) supprimerArbre(dossiers.pop()!)
})

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
}

/** Le même lanceur que l'app (code de sortie non nul = rejet qui porte `code` et `stdout`). */
const vraiGit: GitRunner = async (args, cwd, options) => {
  const env = options?.env ? { ...process.env, ...options.env } : process.env
  const { stdout } = await execFileAsync('git', args, { cwd, env, windowsHide: true })
  return { stdout }
}

const LIGNES = ['un', 'deux', 'trois', 'quatre', 'cinq', 'six']

function texte(lignes: string[], fin: string): string {
  return lignes.map((ligne) => `${ligne}${fin}`).join('')
}

function avec(index: number, valeur: string, lignes: string[] = LIGNES): string[] {
  return lignes.map((ligne, i) => (i === index ? valeur : ligne))
}

interface Depot {
  origine: string
  clone: string
  /** Fin de ligne sur le disque du clone. */
  fin: string
}

/** Une origine et son clone, `fichier.txt` à six lignes ; `autocrlf` règle le clone. */
function depot(autocrlf: 'true' | 'false' = 'false', fichiers: Record<string, string> = {}): Depot {
  const racine = mkdtempSync(join(tmpdir(), 'maj-fusion-'))
  dossiers.push(racine)
  const origine = join(racine, 'origine')
  execFileSync('git', ['init', '-q', '-b', 'main', origine], { windowsHide: true })
  git(origine, 'config', 'core.autocrlf', 'false')
  git(origine, 'config', 'user.name', 'equipe')
  git(origine, 'config', 'user.email', 'equipe@exemple.test')
  writeFileSync(join(origine, 'fichier.txt'), texte(LIGNES, '\n'))
  for (const [nom, contenu] of Object.entries(fichiers)) writeFileSync(join(origine, nom), contenu)
  git(origine, 'add', '.')
  git(origine, 'commit', '-q', '-m', 'depart')
  const clone = join(racine, 'clone')
  execFileSync('git', ['clone', '-q', '-c', `core.autocrlf=${autocrlf}`, origine, clone], {
    windowsHide: true
  })
  git(clone, 'config', 'user.name', 'moi')
  git(clone, 'config', 'user.email', 'moi@exemple.test')
  return { origine, clone, fin: autocrlf === 'true' ? '\r\n' : '\n' }
}

/** L'équipe commite dans l'origine ; le clone le voit après `fetch` (que fait aussi applyUpdate). */
function equipe(d: Depot, fichiers: Record<string, string | null>): void {
  for (const [nom, contenu] of Object.entries(fichiers)) {
    if (contenu === null) git(d.origine, 'rm', '-q', nom)
    else writeFileSync(join(d.origine, nom), contenu)
  }
  git(d.origine, 'add', '-A')
  git(d.origine, 'commit', '-q', '-m', 'travail de l equipe')
}

function lire(d: Depot, nom: string): string {
  return readFileSync(join(d.clone, nom), 'utf8')
}

/** Lignes retirées et ajoutées par `git diff` (sans les en-têtes). */
function changements(d: Depot, ...args: string[]): string[] {
  return git(d.clone, 'diff', '-U0', ...args)
    .split(/\r?\n/)
    .filter((ligne) => /^[+-]/.test(ligne) && !/^(\+\+\+|---) /.test(ligne))
}

function sauvegardes(d: Depot): string[] {
  return git(d.clone, 'for-each-ref', '--format=%(refname)', 'refs/heads/sauvegarde/')
    .split(/\r?\n/)
    .filter(Boolean)
}

const AUTREFOIS = new Date('2020-01-01T00:00:00Z')

describe('mise à jour par-dessus un fichier modifié des deux côtés', () => {
  for (const autocrlf of ['true', 'false'] as const) {
    it(`lignes différentes : fusionné, HEAD avancé, rien de préparé, copie posée (autocrlf=${autocrlf})`, async () => {
      const d = depot(autocrlf)
      equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
      writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), d.fin))

      // Le lanceur PAR DÉFAUT de l'app : il doit transmettre l'index à part de la copie de secours.
      const r = await applyUpdate(d.clone, {}, undefined, async () => {})

      expect(r).toMatchObject({ ok: true, strategy: 'fast-forward' })
      expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(git(d.clone, 'rev-parse', 'origin/main'))
      // Les deux changements, dans les fins de ligne du poste.
      expect(lire(d, 'fichier.txt')).toBe(
        texte(avec(4, 'cinq de l equipe', avec(0, 'un local')), d.fin)
      )
      expect(changements(d, '--cached')).toEqual([])
      expect(changements(d, 'HEAD')).toEqual(['-un', '+un local'])
      // La copie de secours porte la version locale d'AVANT la mise à jour.
      const [copie] = sauvegardes(d)
      expect(copie).toMatch(/^refs\/heads\/sauvegarde\/maj-\d{4}-\d\d-\d\d-\d{6}$/)
      expect(git(d.clone, 'show', `${copie}:fichier.txt`)).toBe(texte(avec(0, 'un local'), '\n'))
      expect(r.fusionLocale).toEqual({
        fichiers: ['fichier.txt'],
        sauvegarde: copie.replace('refs/heads/', ''),
        nonReecrits: []
      })
    })
  }

  it('même ligne des deux côtés : refus d’avant, octets, date et HEAD intacts, aucune copie', async () => {
    const d = depot('true')
    equipe(d, { 'fichier.txt': texte(avec(0, 'un de l equipe'), '\n') })
    const local = texte(avec(0, 'un local'), '\r\n')
    writeFileSync(join(d.clone, 'fichier.txt'), local)
    utimesSync(join(d.clone, 'fichier.txt'), AUTREFOIS, AUTREFOIS)
    const tete = git(d.clone, 'rev-parse', 'HEAD')

    const r = await applyUpdate(d.clone, {}, undefined, async () => {})

    expect(r.ok).toBe(false)
    expect(r.error).toContain('INTACT')
    expect(r.error).toContain('fichier.txt')
    expect(r.error).toContain('les deux côtés changent les mêmes lignes')
    expect(lire(d, 'fichier.txt')).toBe(local)
    expect(statSync(join(d.clone, 'fichier.txt')).mtimeMs).toBe(AUTREFOIS.getTime())
    expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
    expect(sauvegardes(d)).toEqual([])
  })

  it('préparé ET modifié (MM) : chaque version fusionnée de son côté, la copie garde les deux', async () => {
    const d = depot('true')
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un prepare'), '\r\n'))
    git(d.clone, 'add', 'fichier.txt')
    writeFileSync(
      join(d.clone, 'fichier.txt'),
      texte(avec(1, 'deux sur le disque', avec(0, 'un prepare')), '\r\n')
    )

    const r = await applyUpdate(d.clone, {}, undefined, async () => {})

    expect(r.ok).toBe(true)
    expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(git(d.clone, 'rev-parse', 'origin/main'))
    expect(changements(d, '--cached')).toEqual(['-un', '+un prepare'])
    expect(changements(d)).toEqual(['-deux', '+deux sur le disque'])
    expect(lire(d, 'fichier.txt')).toContain('cinq de l equipe\r\n')
    const [copie] = sauvegardes(d)
    expect(git(d.clone, 'show', `${copie}^:fichier.txt`)).toBe(texte(avec(0, 'un prepare'), '\n'))
    expect(git(d.clone, 'show', `${copie}:fichier.txt`)).toBe(
      texte(avec(1, 'deux sur le disque', avec(0, 'un prepare')), '\n')
    )
  })

  it('binaire, ou supprimé par l’équipe : refus d’avant, rien d’écrit', async () => {
    const binaire = Buffer.from([0, 1, 2, 3, 0, 5, 6, 7, 0, 9])
    for (const cas of ['binaire', 'supprime'] as const) {
      const d = depot('false', { 'donnees.bin': binaire.toString('latin1') })
      if (cas === 'binaire') {
        equipe(d, {
          'donnees.bin': Buffer.from([0, 1, 2, 3, 0, 5, 6, 7, 0, 42]).toString('latin1')
        })
        writeFileSync(join(d.clone, 'donnees.bin'), Buffer.from([42, 1, 2, 3, 0, 5, 6, 7, 0, 9]))
      } else {
        equipe(d, { 'fichier.txt': null })
        writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), '\n'))
      }
      const tete = git(d.clone, 'rev-parse', 'HEAD')

      const r = await applyUpdate(d.clone, {}, undefined, async () => {})

      expect(r.ok).toBe(false)
      expect(r.error).toContain('INTACT')
      expect(r.error).toContain(
        cas === 'binaire' ? 'fichier binaire' : 'supprimé par la mise à jour'
      )
      expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
      expect(sauvegardes(d)).toEqual([])
    }
  })

  it('stratégie merge : commit de fusion créé et fichier fusionné ; un autre fichier préparé → refus', async () => {
    for (const autrePrepare of [false, true]) {
      const d = depot('false', { 'autre.txt': 'autre\n' })
      equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
      writeFileSync(join(d.clone, 'moi.txt'), 'mon commit\n')
      git(d.clone, 'add', 'moi.txt')
      git(d.clone, 'commit', '-q', '-m', 'mon commit')
      writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), '\n'))
      if (autrePrepare) {
        writeFileSync(join(d.clone, 'autre.txt'), 'autre prepare\n')
        git(d.clone, 'add', 'autre.txt')
      }
      const tete = git(d.clone, 'rev-parse', 'HEAD')

      const r = await applyUpdate(d.clone, { strategy: 'merge' }, undefined, async () => {})

      if (autrePrepare) {
        expect(r.ok).toBe(false)
        expect(r.error).toContain('autre.txt')
        expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
        expect(lire(d, 'fichier.txt')).toBe(texte(avec(0, 'un local'), '\n'))
        expect(sauvegardes(d)).toEqual([])
        continue
      }
      expect(r).toMatchObject({ ok: true, strategy: 'merge' })
      expect(git(d.clone, 'rev-parse', 'HEAD^1')).toBe(tete)
      expect(git(d.clone, 'rev-parse', 'HEAD^2')).toBe(git(d.clone, 'rev-parse', 'origin/main'))
      expect(lire(d, 'fichier.txt')).toBe(
        texte(avec(4, 'cinq de l equipe', avec(0, 'un local')), '\n')
      )
      expect(changements(d, 'HEAD')).toEqual(['-un', '+un local'])
    }
  })

  it('nom accentué : reconnu (listes en -z) et fusionné', async () => {
    const d = depot('false', { 'é t.txt': texte(LIGNES, '\n') })
    equipe(d, { 'é t.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    writeFileSync(join(d.clone, 'é t.txt'), texte(avec(0, 'un local'), '\n'))

    const r = await applyUpdate(d.clone, {}, undefined, async () => {})

    expect(r).toMatchObject({ ok: true, fusionLocale: { fichiers: ['é t.txt'] } })
    expect(lire(d, 'é t.txt')).toBe(texte(avec(4, 'cinq de l equipe', avec(0, 'un local')), '\n'))
  })

  it('échec forcé APRÈS la première écriture : index et disque remis octet pour octet', async () => {
    const d = depot('true')
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un prepare'), '\r\n'))
    git(d.clone, 'add', 'fichier.txt')
    writeFileSync(
      join(d.clone, 'fichier.txt'),
      texte(avec(1, 'deux sur le disque', avec(0, 'un prepare')), '\r\n')
    )
    const octets = readFileSync(join(d.clone, 'fichier.txt'))
    const index = git(d.clone, 'ls-files', '-s')
    const tete = git(d.clone, 'rev-parse', 'HEAD')
    const ecritures: string[] = []
    // L'avance de git refuse, après que le fichier a repris sa version de HEAD.
    const run: GitRunner = async (args, cwd, options) => {
      if (args[0] === 'checkout-index') ecritures.push(args.join(' '))
      if (args[0] === 'merge') throw new Error('refus simulé de git merge')
      return vraiGit(args, cwd, options)
    }

    const r = await applyUpdate(d.clone, {}, run, async () => {})

    expect(ecritures.length).toBeGreaterThan(0)
    expect(r.ok).toBe(false)
    expect(r.error).toContain('INTACT')
    expect(r.error).toContain('refus simulé de git merge')
    expect(readFileSync(join(d.clone, 'fichier.txt')).equals(octets)).toBe(true)
    expect(git(d.clone, 'ls-files', '-s')).toBe(index)
    expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
    expect(sauvegardes(d)).toHaveLength(1)
  })

  it('nom de copie déjà pris : suffixe, la copie existante n’est jamais remplacée', async () => {
    const d = depot('false')
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    git(d.clone, 'fetch', '-q')
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), '\n'))
    const maintenant = new Date(2026, 11, 25, 10, 30, 0)
    const pris = nomDeSauvegarde(maintenant)
    const tete = git(d.clone, 'rev-parse', 'HEAD').trim()
    git(d.clone, 'update-ref', pris, tete)

    const r = await fusionnerLeTravailLocal(
      vraiGit,
      d.clone,
      'origin/main',
      'fast-forward',
      maintenant
    )

    expect(r).toMatchObject({ etat: 'appliquee', sauvegarde: 'sauvegarde/maj-2026-12-25-103000-2' })
    expect(git(d.clone, 'rev-parse', pris).trim()).toBe(tete)
  })

  it('non suivi que l’équipe ajoute aussi : identique → appliqué ; différent → refus', async () => {
    for (const identique of [true, false]) {
      const d = depot('false')
      equipe(d, { 'neuf.txt': 'contenu neuf\n' })
      writeFileSync(join(d.clone, 'neuf.txt'), identique ? 'contenu neuf\n' : 'mon contenu\n')
      const tete = git(d.clone, 'rev-parse', 'HEAD')

      const r = await applyUpdate(d.clone, {}, undefined, async () => {})

      if (identique) {
        expect(r.ok).toBe(true)
        expect(git(d.clone, 'status', '--porcelain')).toBe('')
        continue
      }
      expect(r.ok).toBe(false)
      expect(r.error).toContain('ajouté des deux côtés avec un contenu différent')
      expect(lire(d, 'neuf.txt')).toBe('mon contenu\n')
      expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
      expect(existsSync(join(d.clone, '.git', 'MERGE_HEAD'))).toBe(false)
    }
  })
})

describe('un autre fil écrit pendant la mise à jour', () => {
  /** Lance le vrai git, puis écrit `contenu` dans fichier.txt juste après la commande `apres`. */
  function avecUnAutreFil(d: Depot, apres: string, contenu: string): GitRunner {
    return async (args, cwd, options) => {
      const sortie = await vraiGit(args, cwd, options)
      if (args[0] === apres) writeFileSync(join(d.clone, 'fichier.txt'), contenu)
      return sortie
    }
  }

  it('après l’avance : son fichier n’est pas écrasé, et il est nommé', async () => {
    const d = depot('false')
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), '\n'))

    const r = await applyUpdate(
      d.clone,
      {},
      avecUnAutreFil(d, 'merge', 'écrit par un autre fil\n'),
      async () => {}
    )

    expect(r).toMatchObject({ ok: true, fusionLocale: { nonReecrits: ['fichier.txt'] } })
    expect(lire(d, 'fichier.txt')).toBe('écrit par un autre fil\n')
    expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(git(d.clone, 'rev-parse', 'origin/main'))
    const [copie] = sauvegardes(d)
    expect(git(d.clone, 'show', `${copie}:fichier.txt`)).toBe(texte(avec(0, 'un local'), '\n'))
  })

  it('pendant la préparation : refus, rien d’écrit, HEAD immobile', async () => {
    const d = depot('false')
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un local'), '\n'))
    const tete = git(d.clone, 'rev-parse', 'HEAD')

    // La copie de secours vient d'être posée quand l'autre fil écrit.
    const r = await applyUpdate(
      d.clone,
      {},
      avecUnAutreFil(d, 'update-ref', 'écrit par un autre fil\n'),
      async () => {}
    )

    expect(r.ok).toBe(false)
    expect(r.error).toContain('a changé pendant la préparation')
    expect(lire(d, 'fichier.txt')).toBe('écrit par un autre fil\n')
    expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(tete)
  })
})

it('un fichier devenu un lien dans la mise à jour : refus qui le nomme, la version locale reste', async () => {
  const d = depot()
  const lien = git(d.origine, 'rev-parse', 'HEAD:fichier.txt').trim()
  git(d.origine, 'update-index', '--cacheinfo', `120000,${lien},fichier.txt`)
  git(d.origine, 'commit', '-q', '-m', 'devient un lien')
  git(d.clone, 'fetch', '-q')
  const local = texte(avec(0, 'un local'), '\n')
  writeFileSync(join(d.clone, 'fichier.txt'), local)
  expect(
    await fusionnerLeTravailLocal(vraiGit, d.clone, 'origin/main', 'fast-forward')
  ).toMatchObject({
    etat: 'refusee',
    raison: expect.stringContaining('fichier.txt (lien ou sous-module)')
  })
  expect(lire(d, 'fichier.txt')).toBe(local)
})

/**
 * Une commande git qui tombe, ou qui répond faux, à chaque étape : le travail local n'est jamais perdu.
 * Avant la première écriture, c'est un refus et le dépôt ne bouge pas ; après, tout est remis et la copie nommée.
 */
describe('git tombe en route : rien ne se perd, et la cause est dite', () => {
  type Panne = (args: string[], fois: number) => string | undefined
  /** Le vrai git, sauf là où `panne` répond à sa place ou jette ; `fois` compte les appels de cette commande. */
  function enPanne(panne: Panne): GitRunner {
    const vus = new Map<string, number>()
    return async (args, cwd, options) => {
      const commande = args[0] === '--literal-pathspecs' ? args[1]! : args[0]!
      const fois = (vus.get(commande) ?? 0) + 1
      vus.set(commande, fois)
      const reponse = panne([commande, ...args.slice(1)], fois)
      return reponse === undefined ? vraiGit(args, cwd, options) : { stdout: reponse }
    }
  }
  const tombe = (commande: string, a = 1): Panne => {
    return ([nom], fois) => {
      if (nom === commande && fois >= a) throw new Error(`${commande} en panne`)
      return undefined
    }
  }
  const muette =
    (commande: string, a = 1, reponse = ''): Panne =>
    ([nom], fois) =>
      nom === commande && fois === a ? reponse : undefined

  /** Un fichier préparé puis encore modifié, que l'équipe a aussi changé : les deux versions sont à garder. */
  function preparer(): { d: Depot; etat: () => string[] } {
    const d = depot()
    equipe(d, { 'fichier.txt': texte(avec(4, 'cinq de l equipe'), '\n') })
    git(d.clone, 'fetch', '-q')
    writeFileSync(join(d.clone, 'fichier.txt'), texte(avec(0, 'un prepare'), '\n'))
    git(d.clone, 'add', 'fichier.txt')
    writeFileSync(
      join(d.clone, 'fichier.txt'),
      texte(avec(1, 'deux local', avec(0, 'un prepare')), '\n')
    )
    const etat = (): string[] => [
      git(d.clone, 'rev-parse', 'HEAD'),
      git(d.clone, 'ls-files', '-s'),
      lire(d, 'fichier.txt')
    ]
    return { d, etat }
  }
  const fusionner = (d: Depot, panne: Panne): ReturnType<typeof fusionnerLeTravailLocal> =>
    fusionnerLeTravailLocal(enPanne(panne), d.clone, 'origin/main', 'fast-forward')

  it('avant la première écriture : refus avec sa cause, dépôt intact', async () => {
    const { d, etat } = preparer()
    const avant = etat()
    const cas: [string, Panne, string][] = [
      ['tête illisible', muette('rev-parse'), 'la tête locale ou la référence est illisible'],
      ['référence illisible', muette('rev-parse', 2), 'la référence est illisible'],
      ['arbre illisible', muette('rev-parse', 3), "l'arbre de la mise à jour est illisible"],
      ['état illisible', tombe('status'), 'lecture du dépôt impossible (status en panne)'],
      ['contenu illisible', muette('hash-object'), 'contenu des fichiers locaux est illisible'],
      ['fusion en panne', tombe('merge-file'), 'fusion impossible pour fichier.txt'],
      ['copie non écrite', tombe('commit-tree'), 'copie de secours impossible (commit-tree'],
      ['copie sans nom libre', tombe('update-ref'), 'copie de secours impossible (aucun nom libre'],
      ['copie relue vide', muette('ls-tree'), 'fichier.txt absent de la copie'],
      ['copie sans la version préparée', muette('ls-tree', 2), 'version préparée de fichier.txt'],
      ['relecture en panne', tombe('hash-object', 2), 'relecture avant écriture impossible'],
      ['la tête bouge', muette('rev-parse', 5, 'f'.repeat(40)), 'HEAD a changé pendant'],
      ['l’index bouge', muette('ls-files', 2), 'fichier.txt a changé pendant']
    ]
    for (const [nom, panne, raison] of cas) {
      const issue = await fusionner(d, panne)
      expect(issue, nom).toMatchObject({
        etat: 'refusee',
        raison: expect.stringContaining(raison)
      })
      expect(etat(), nom).toEqual(avant)
    }
  })

  it('après la première écriture, sans avance : disque, index et tête remis tels quels', async () => {
    const { d, etat } = preparer()
    const avant = etat()
    const cas: [string, Panne, string][] = [
      ['remise sur HEAD', (args, n) => tombe('checkout-index')(args, n === 1 ? 1 : 0), 'checkout'],
      ['HEAD non relu', muette('hash-object', 3, 'f'.repeat(40)), 'version de HEAD non relue'],
      ['avance', tombe('merge'), 'avance de git']
    ]
    for (const [nom, panne, cause] of cas) {
      const issue = await fusionner(d, panne)
      expect(issue.etat, nom).toBe('echouee')
      const { message } = issue as { message: string }
      expect(message, nom).toContain(cause)
      expect(message, nom).toContain("HEAD n'a pas bougé")
      expect(message, nom).toMatch(/copie reste dans la branche sauvegarde\/maj-/)
      expect(etat(), nom).toEqual(avant)
    }
  })

  it.each<[string, Panne, string]>([
    ['la version attendue manque', muette('ls-tree', 3), 'HEAD ne porte pas la version attendue'],
    ['la fusion ne s’écrit pas', (a, n) => tombe('checkout-index')(a, n === 2 ? 1 : 0), 'en panne'],
    ['la fusion ne se relit pas', muette('hash-object', 5, 'f'.repeat(40)), 'fusion non relue'],
    ['l’index ne se relit pas', muette('ls-files', 3), 'fusion non relue sur fichier.txt']
  ])(
    'après l’avance, %s : la version locale revient, montrée comme modifiée',
    async (_n, p, cause) => {
      const { d } = preparer()
      const local = lire(d, 'fichier.txt')
      const issue = await fusionner(d, p)
      expect(issue.etat).toBe('echouee')
      const { message } = issue as { message: string }
      expect(message).toContain(cause)
      expect(message).toContain('HEAD a avancé')
      expect(lire(d, 'fichier.txt')).toBe(local)
      expect(git(d.clone, 'rev-parse', 'HEAD')).toBe(git(d.clone, 'rev-parse', 'origin/main'))
      expect(git(d.clone, 'status', '--porcelain')).toBe(' M fichier.txt\n')
    }
  )

  it.each<[string, Panne, string]>([
    ['tombe', tombe('checkout-index'), 'checkout-index en panne'],
    [
      'se relit fausse',
      (a, n) => muette('hash-object', 4)(a, n) ?? tombe('merge')(a, n),
      'non relu'
    ]
  ])(
    'la remise en place aussi %s : le message mène à la copie, qui a tout',
    async (_nom, p, cause) => {
      const { d } = preparer()
      const local = lire(d, 'fichier.txt')
      const issue = await fusionner(d, p)
      const { message } = issue as { message: string }
      expect(message).toContain('la remise en place de ton travail aussi')
      expect(message).toContain(cause)
      const [copie] = sauvegardes(d)
      expect(git(d.clone, 'show', `${copie}:fichier.txt`)).toBe(local)
      expect(git(d.clone, 'show', `${copie}^:fichier.txt`)).toBe(texte(avec(0, 'un prepare'), '\n'))
    }
  )
})

describe('lireStatutZ', () => {
  it('lit les noms bruts, et l’ancien nom d’un renommage', () => {
    const etats = lireStatutZ(' M é.txt\0R  neuf.txt\0ancien.txt\0?? a b.txt\0')
    expect([...etats]).toEqual([
      ['é.txt', ' M'],
      ['neuf.txt', 'R '],
      ['ancien.txt', 'R '],
      ['a b.txt', '??']
    ])
  })
})
