import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Les outils communs des copies : lancer git et rendre son vrai résultat, reconnaître un dossier, tracer. */

const joue = vi.hoisted(() => ({
  lance: [] as Array<{ args: string[]; options: Record<string, unknown> }>,
  rend: (): string => '',
  erreurAsync: null as unknown
}))
vi.mock('node:child_process', async (importer) => ({
  ...(await importer<typeof import('node:child_process')>()),
  execFileSync: (_exe: string, args: string[], options: Record<string, unknown>) => {
    joue.lance.push({ args, options })
    return joue.rend()
  },
  execFile: (
    _exe: string,
    args: string[],
    options: Record<string, unknown>,
    fini: (e: unknown, o: string, r: string) => void
  ) => {
    joue.lance.push({ args, options })
    fini(joue.erreurAsync, 'sortie', 'plainte')
  }
}))

import { supprimerArbre } from '../fichiers/fs-supprimer'
import * as outils from './worktree-manager-outils'

let racine: string
let vus: Array<outils.EvenementGit>
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'outils-trous-'))
  vus = []
  Object.assign(joue, { lance: [], rend: () => '', erreurAsync: null })
  outils.observerGit((e) => void vus.push(e))
})
afterEach(() => {
  outils.observerGit(undefined)
  vi.unstubAllEnvs()
  supprimerArbre(racine)
})

const jeter = (erreur: unknown) => (): string => {
  throw erreur
}

describe('lancer git', () => {
  it('rend la sortie, garde les octets nuls, et annonce début et fin', () => {
    joue.rend = () => ' a \n'
    expect(outils.defaultGit('.', ['-c', 'x=1', 'log'])).toBe('a')
    expect(outils.defaultGit('.', ['ls', '-z'], { timeoutMs: 5 })).toBe(' a \n')
    expect(joue.lance.map(({ options }) => options.timeout)).toEqual([
      outils.GIT_COMMAND_TIMEOUT_MS,
      5
    ])
    expect(vus.map((e) => [e.phase, e.commande, 'code' in e ? e.code : undefined])).toEqual([
      ['debut', 'git log', undefined],
      ['fin', 'git log', 0],
      ['debut', 'git ls -z', undefined],
      ['fin', 'git ls -z', 0]
    ])
    expect(vus[0]!.id).toBe(vus[1]!.id)
    expect(vus[1]!.id).not.toBe(vus[2]!.id)
  })

  it('un échec remonte, avec son code annoncé ; sans code, c’est 1', () => {
    joue.rend = jeter(Object.assign(new Error('non'), { status: 128 }))
    expect(() => outils.defaultGit('.', ['log'])).toThrow('non')
    joue.rend = jeter(new Error('délai'))
    expect(() => outils.defaultGit('.', ['log'])).toThrow('délai')
    expect(vus.filter((e) => e.phase === 'fin').map((e) => 'code' in e && e.code)).toEqual([128, 1])
  })

  it('la forme qui ne jette pas rend code, sortie et plainte', () => {
    joue.rend = () => 'ok'
    expect(outils.tryGit('.', ['log'], { input: '', timeoutMs: 7 })).toEqual({
      code: 0,
      stdout: 'ok',
      stderr: ''
    })
    expect(joue.lance[0]!.options).toMatchObject({
      input: '',
      timeout: 7,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    joue.rend = jeter({ status: 3, stdout: Buffer.from('s'), stderr: 'p' })
    expect(outils.tryGit('.', ['log'])).toEqual({ code: 3, stdout: 's', stderr: 'p' })
    expect(joue.lance[1]!.options).toMatchObject({ stdio: ['ignore', 'pipe', 'pipe'] })
    joue.rend = jeter({})
    expect(outils.tryGit('.', ['log'])).toEqual({ code: 1, stdout: '', stderr: '' })
    expect(vus.map((e) => ('code' in e ? e.code : '-'))).toEqual(['-', 0, '-', 3, '-', 1])
  })

  it('la forme en fond aussi, même si celui qui observe tombe', async () => {
    const code = async (): Promise<number> => (await outils.tryGitAsync('.', ['log'])).code
    expect(await outils.tryGitAsync('.', ['log'])).toEqual({
      code: 0,
      stdout: 'sortie',
      stderr: 'plainte'
    })
    joue.erreurAsync = { code: 5 }
    expect(await code()).toBe(5)
    joue.erreurAsync = { code: 'ENOENT' }
    expect(await code()).toBe(1)
    expect(vus.map((e) => ('code' in e ? e.code : '-'))).toEqual(['-', 0, '-', 5, '-', 1])
  })

  it('le nom d’une commande tait les réglages et reste court', () => {
    expect(outils.libelleCommandeGit(['-c', 'a', '-c', 'b', '1', '2', '3', '4', '5'])).toBe(
      'git 1 2 3 4'
    )
    expect(outils.libelleCommandeGit(['x'.repeat(200)])).toHaveLength(120)
    expect(outils.parseNullSeparatedPaths('a\0\0b\0')).toEqual(['a', 'b'])
  })
})

describe('le message du commit d’un agent', () => {
  it('la première ligne utile, propre et à 72 caractères au plus', () => {
    const dire = outils.messageCommitAgent
    expect(dire('x')).toBe('agent x')
    expect(dire('x', ' \n\t\n  Corrige\tla   page \nsuite')).toBe('agent x: Corrige la page')
    expect(dire('x', 'a\u007fb')).toBe('agent x: a b')
    expect(dire('x', 'e'.repeat(72))).toBe(`agent x: ${'e'.repeat(72)}`)
    expect(dire('x', 'e'.repeat(73))).toBe(`agent x: ${'e'.repeat(71)}…`)
    expect(dire('x', 'nom', (texte) => texte.includes('nom'))).toBe('agent x')
    expect(dire('x', 'nom', () => false)).toBe('agent x: nom')
  })
})

describe('reconnaître un dossier', () => {
  it('une copie du dépôt : son lien pointe sous worktrees de ce dépôt, et pas ailleurs', () => {
    const commun = join(racine, 'depot', '.git')
    const lien = (vers: string): boolean => {
      writeFileSync(join(racine, '.git'), vers)
      return outils.estCopieDuDepot(racine, commun)
    }
    expect(outils.estCopieDuDepot(racine, commun)).toBe(false)
    expect(lien(`gitdir: ${join(commun, 'worktrees', 'x')}\n`)).toBe(true)
    expect(outils.estCopieDuDepot(racine, undefined)).toBe(false)
    expect(lien(`gitdir: ${join(racine, 'autre', '.git', 'worktrees', 'x')}`)).toBe(false)
    expect(lien('n’importe quoi')).toBe(false)
  })

  it('le dossier git : le vrai, celui du lien, ou rien si git est détourné ou cassé', () => {
    expect(outils.dossierGitSurDisque(racine)).toBeUndefined()
    const propre = join(racine, '.git')
    mkdirSync(propre)
    expect(outils.dossierGitSurDisque(racine)).toBeUndefined()
    writeFileSync(join(propre, 'HEAD'), '')
    expect(outils.dossierGitSurDisque(racine)).toBe(propre)
    const copie = join(racine, 'copie')
    mkdirSync(copie)
    writeFileSync(join(copie, '.git'), `gitdir: ${propre}`)
    expect(outils.dossierGitSurDisque(copie)).toBe(propre)
    vi.stubEnv('GIT_DIR', 'ailleurs')
    expect(outils.dossierGitSurDisque(racine)).toBeUndefined()
  })

  it('une copie gardée par un point de reprise se reconnaît sous ses deux noms', () => {
    const gardees = new Set(['x', 'run-519626cfbebe-1'])
    expect(outils.copieGardeeParUnPointDeReprise(gardees, join('r', 'agent__x'))).toBe(true)
    expect(outils.copieGardeeParUnPointDeReprise(gardees, join('r', 'run-519626cfbebe-1'))).toBe(
      true
    )
    expect(outils.copieGardeeParUnPointDeReprise(gardees, join('r', 'agent__y'))).toBe(false)
    expect(outils.copieGardeeParUnPointDeReprise(gardees, join('r', 'x y'))).toBe(false)
  })

  it('le fichier du travailleur : à côté, au-dessus, ou à côté par défaut', () => {
    const [ici, dessus] = [join('d', 'w.js'), join('d', '..', 'w.js')]
    expect(outils.resoudreCheminWorker('d', () => true, 'w.js')).toBe(ici)
    expect(outils.resoudreCheminWorker('d', (c) => c === dessus, 'w.js')).toBe(dessus)
    expect(outils.resoudreCheminWorker('d', () => false, 'w.js')).toBe(ici)
  })

  it('un identifiant douteux est refusé avec son nom', () => {
    expect(() => outils.assertSafeId('a-b_1', 'jeton')).not.toThrow()
    expect(() => outils.assertSafeId('a/b', 'jeton')).toThrow('jeton invalide')
  })
})

describe('trier les anciennes branches', () => {
  it('chaque famille, avec son âge s’il se lit ; le reste est ignoré', () => {
    const lignes = [
      'refs/heads/autowin/recovery/x s1 10',
      'refs/remotes/origin/autowin/x s2 rien',
      'refs/autowin/trie/x s3 0',
      'refs/remotes/origin/main s4 10',
      'refs/heads/autowin/sans-commit',
      ''
    ]
    expect(outils.refsDeRetention(lignes.join('\n'), 20_000)).toEqual([
      { nom: 'refs/heads/autowin/recovery/x', sha: 's1', famille: 'branche', ageMs: 10_000 },
      { nom: 'refs/remotes/origin/autowin/x', sha: 's2', famille: 'branche' },
      { nom: 'refs/autowin/trie/x', sha: 's3', famille: 'trie', ageMs: 20_000 }
    ])
    const candidat = { nom: 'n', sha: 's', famille: 'f' }
    expect(outils.entreeDeRetention(candidat, true, (sha) => sha === 's')).toEqual({
      nom: 'n',
      famille: 'f',
      apporteQuelqueChose: true,
      shaConsigne: true
    })
    expect(outils.entreeDeRetention({ ...candidat, ageMs: 0 }, true, () => false).ageMs).toBe(0)
  })

  it('le chemin d’une ligne d’état, renommage compris', () => {
    expect(outils.cheminDeStatutPorcelain(' M a.ts')).toBe('a.ts')
    expect(outils.cheminDeStatutPorcelain('R  a.ts -> b.ts')).toBe('b.ts')
    expect(outils.cheminDeStatutPorcelain('?? un nom.ts')).toBe('un nom.ts')
  })
})

describe('dire et tracer', () => {
  it('une fin qui jette dit sa cause, son endroit, et tient en 600 caractères', () => {
    const debut = 'La finalisation Git a échoué de façon inattendue'
    const sansPile = Object.assign(new Error('non'), { stack: '' })
    expect(outils.detailFinalisationJetee(sansPile)).toBe(`${debut} : non`)
    expect(
      outils.detailFinalisationJetee(
        Object.assign(new Error('non'), { stack: 'E\n  at f (a:1)\n at g' })
      )
    ).toBe(`${debut} : non — at f (a:1)`)
    expect(
      outils.detailFinalisationJetee(Object.assign(new Error('non'), { stack: 'E seul' }))
    ).toBe(`${debut} : non`)
    expect(outils.detailFinalisationJetee('brut')).toBe(`${debut} : brut`)
    expect(outils.detailFinalisationJetee({ a: 1 })).toBe(`${debut} : {"a":1}`)
    expect(outils.detailFinalisationJetee(undefined)).toBe(`${debut} : undefined`)
    expect(outils.detailFinalisationJetee(10n)).toBe(`${debut} : 10`)
    expect(outils.detailFinalisationJetee('')).toBe(`${debut}.`)
    const place = 600 - `${debut} : `.length
    expect(outils.detailFinalisationJetee('x'.repeat(place))).not.toMatch(/\.\.\.$/u)
    const coupe = outils.detailFinalisationJetee('x'.repeat(place + 1))
    expect(coupe).toHaveLength(600)
    expect(coupe).toMatch(/x\.\.\.$/u)
  })

  it('les traces s’ajoutent ; un disque qui refuse rend sa cause', async () => {
    const dossier = join(racine, 'neuf')
    expect(outils.tracerRepliDeLancement(dossier, 'x', 'origin/main', 'hors ligne')).toBeUndefined()
    expect(outils.tracerRetraitDeCopie(dossier, join('r', 'agent__x'), 'fini')).toBeUndefined()
    expect(await outils.tracerRetraitDeCopieAsync(dossier, join('r', 'y'), 'fini')).toBeUndefined()
    const lire = (nom: string): unknown[] =>
      readFileSync(join(dossier, nom), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l) as unknown)
    expect(lire('.lancements.jsonl')).toEqual([
      { quand: expect.any(String), run: 'x', repli: 'origin/main', cause: 'hors ligne' }
    ])
    expect(lire('.retraits.jsonl')).toEqual([
      { quand: expect.any(String), run: 'x', raison: 'fini' },
      { quand: expect.any(String), run: 'y', raison: 'fini' }
    ])
    const absent = join(racine, 'absent')
    expect(outils.tracerRetraitDeCopie(absent, 'x', 'r')).toContain('retrait non écrite : ')
    expect(await outils.tracerRetraitDeCopieAsync(absent, 'x', 'r')).toContain(
      'retrait non écrite : '
    )
    expect(existsSync(absent)).toBe(false)
    writeFileSync(absent, '')
    expect(outils.tracerRepliDeLancement(absent, 'x', 'r', 'c')).toContain('repli non écrite : ')
  })

  it('attache les fonctions seules, remplaçables et hors énumération', () => {
    const cible: Record<string, unknown> = {}
    outils.attacherMethodes(cible, { dire: () => 1, VALEUR: 2 })
    expect((cible.dire as () => number)()).toBe(1)
    expect('VALEUR' in cible).toBe(false)
    expect(Object.keys(cible)).toEqual([])
    cible.dire = 3
    expect(cible.dire).toBe(3)
    expect(outils.shellQuote("l'a")).toBe("'l'\\''a'")
    expect(outils.shellPath('a\\b')).toBe('a/b')
    expect(outils.canonicalPath('/Un\\Deux/')).toMatch(/\/un\/deux$/u)
    expect(outils.argsDeRetraitDeCopie('p', true)).toEqual(['worktree', 'remove', '--force', 'p'])
    expect(outils.argsDeRetraitDeCopie('p', false)).toEqual(['worktree', 'remove', 'p'])
  })
})
