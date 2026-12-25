import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  truncateSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  cheminRegistreReservations,
  refusReservationEdition
} from '../fichiers/reservation-fichiers-app'
import {
  creerHistoriqueLocal,
  dossierInterdit,
  gitDans,
  motifDExclusion,
  TAILLE_MAX_OCTETS
} from './historique-local'

const racines: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const r of racines.splice(0)) supprimerArbre(r)
})
const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
function dossierNeuf(nom = 'projet'): string {
  const racine = mkdtempSync(join(tmpdir(), 'historique-local-'))
  racines.push(racine)
  const dossier = join(racine, nom)
  mkdirSync(dossier)
  return dossier
}
const suivis = (dossier: string): string[] =>
  git(dossier, '-c', 'core.quotepath=false', 'ls-files').split('\n').filter(Boolean)

describe('créer l’historique local d’un dossier sans git', () => {
  it.each(['projet', 'Projet des mimi', "l'été d'Eloïse [1]"])(
    'nominal dans « %s » : un commit sur main, aucun distant, dossier propre',
    async (nom) => {
      const dossier = dossierNeuf(nom)
      writeFileSync(join(dossier, 'a é.txt'), 'bonjour')
      const cree = await creerHistoriqueLocal(dossier)
      expect(cree).toEqual({ dossier, dejaLa: false, fichiers: 1, exclus: [] })
      expect(git(dossier, 'rev-list', '--count', 'HEAD')).toBe('1')
      expect(git(dossier, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('main')
      expect(git(dossier, 'remote')).toBe('')
      expect(git(dossier, 'status', '--porcelain')).toBe('')
    }
  )

  it('secrets, gros fichier, dépendances et dépôts imbriqués : dehors et nommés', async () => {
    const dossier = dossierNeuf()
    const poser = (chemin: string, contenu: string): void => {
      mkdirSync(join(dossier, chemin, '..'), { recursive: true })
      writeFileSync(join(dossier, chemin), contenu)
    }
    // Un `!.env` du projet passerait devant nos exclusions si l'ajout était global.
    const gitignore = 'dist/\r\n!.env\r\n'
    poser('.gitignore', gitignore)
    poser('dist/x.js', 'x')
    poser('.env', 'A=1')
    poser('sous/.env.local', 'A=1')
    poser('.dev.vars', 'A=1')
    poser('cle.pem', 'x')
    poser('notes.txt', `-----BEGIN RSA ${'PRIVATE KEY'}-----\nabc`)
    poser('node_modules/p/index.js', 'x')
    poser('sous/node_modules/p/index.js', 'x')
    poser('code.ts', 'export const a = 1\n')
    poser('gros[1].bin', '')
    truncateSync(join(dossier, 'gros[1].bin'), TAILLE_MAX_OCTETS + 1)
    poser('juste.bin', '')
    truncateSync(join(dossier, 'juste.bin'), TAILLE_MAX_OCTETS)
    poser('avec-commit/f.txt', 'x')
    const imbrique = join(dossier, 'avec-commit')
    git(imbrique, 'init', '-q')
    git(imbrique, 'add', '.')
    git(imbrique, '-c', 'user.name=T', '-c', 'user.email=t@t', 'commit', '-qm', 'x')
    poser('sans-commit/f.txt', 'x')
    git(join(dossier, 'sans-commit'), 'init', '-q')

    const { exclus, fichiers } = await creerHistoriqueLocal(dossier)
    expect(suivis(dossier).sort()).toEqual(['.gitignore', 'code.ts', 'juste.bin'])
    expect(fichiers).toBe(3)
    expect(Object.fromEntries(exclus.map((e) => [e.chemin, e.raison]))).toEqual({
      'node_modules/': 'dependances',
      'sous/node_modules/': 'dependances',
      '.env': 'secret',
      'sous/.env.local': 'secret',
      '.dev.vars': 'secret',
      'cle.pem': 'secret',
      'notes.txt': 'secret',
      'gros[1].bin': 'trop-gros',
      'avec-commit/': 'depot-imbrique',
      'sans-commit/': 'depot-imbrique'
    })
    expect(readFileSync(join(dossier, '.gitignore'), 'utf8')).toBe(gitignore)
    // Exclus durablement aussi : seul le `.env` que le projet réclame lui-même reste visible.
    expect(git(dossier, 'status', '--porcelain')).toBe('?? .env')
  })

  it('un fichier inchangé réservé par un autre fil se libère dès l’historique créé', async () => {
    const dossier = dossierNeuf()
    const fichier = join(dossier, 'a.txt')
    writeFileSync(fichier, 'x')
    vi.stubEnv('APPDATA', join(dossier, '..', 'appdata'))
    mkdirSync(join(cheminRegistreReservations(), '..'), { recursive: true })
    expect(refusReservationEdition('conv-A', fichier)).toBeUndefined()
    expect(refusReservationEdition('conv-B', fichier)).toMatch(/réservé par conv-A/)
    await creerHistoriqueLocal(dossier)
    expect(refusReservationEdition('conv-B', fichier)).toBeUndefined()
  })

  it('dossier vide, ou tout exclu : un commit vide', async () => {
    const vide = dossierNeuf()
    expect((await creerHistoriqueLocal(vide)).fichiers).toBe(0)
    expect(git(vide, 'rev-list', '--count', 'HEAD')).toBe('1')
    const exclu = dossierNeuf()
    writeFileSync(join(exclu, '.env'), 'A=1')
    expect(await creerHistoriqueLocal(exclu)).toMatchObject({
      fichiers: 0,
      exclus: [{ chemin: '.env', raison: 'secret' }]
    })
    expect(git(exclu, 'rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('sans identité git réglée : le commit passe, aucun réglage n’est écrit', async () => {
    const dossier = dossierNeuf()
    writeFileSync(join(dossier, 'a.txt'), 'x')
    vi.stubEnv('GIT_CONFIG_GLOBAL', join(dossier, '..', 'aucun-reglage'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    for (const nom of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'EMAIL']) vi.stubEnv(nom, undefined)
    await creerHistoriqueLocal(dossier)
    expect(git(dossier, 'log', '-1', '--format=%ae')).toBe('autowin@localhost')
    expect(readFileSync(join(dossier, '.git', 'config'), 'utf8')).not.toMatch(/\[user\]/)
  })

  it('deux appels simultanés, puis un troisième : un seul commit', async () => {
    const dossier = dossierNeuf()
    writeFileSync(join(dossier, 'a.txt'), 'x')
    const [a, b] = await Promise.all([creerHistoriqueLocal(dossier), creerHistoriqueLocal(dossier)])
    expect(a).toEqual(b)
    expect(await creerHistoriqueLocal(dossier)).toMatchObject({ dejaLa: true })
    expect(git(dossier, 'rev-list', '--count', 'HEAD')).toBe('1')
  })

  it('sous-dossier d’un dépôt : rien de créé, l’historique du dessus sert', async () => {
    const dossier = dossierNeuf()
    await creerHistoriqueLocal(dossier)
    const sous = join(dossier, 'sous')
    mkdirSync(sous)
    expect(await creerHistoriqueLocal(sous)).toMatchObject({ dejaLa: true })
    expect(existsSync(join(sous, '.git'))).toBe(false)
  })

  it('un .git illisible est refusé et laissé tel quel', async () => {
    const dossier = dossierNeuf()
    mkdirSync(join(dossier, '.git'))
    await expect(creerHistoriqueLocal(dossier)).rejects.toThrow(/ne sait pas le lire/)
    expect(readdirSync(join(dossier, '.git'))).toEqual([])
  })

  it.each(['commit impossible', 'git arrêté, délai de 600 s dépassé'])(
    'échec (%s) : le .git commencé part, les fichiers restent',
    async (cause) => {
      const dossier = dossierNeuf()
      writeFileSync(join(dossier, 'a.txt'), 'précieux')
      const vrai = gitDans(dossier)
      const essai = creerHistoriqueLocal(dossier, async (args, delai) => {
        if (args.includes('commit')) throw new Error(cause)
        return vrai(args, delai)
      })
      await expect(essai).rejects.toThrow(cause)
      expect(readdirSync(dossier)).toEqual(['a.txt'])
      expect(readFileSync(join(dossier, 'a.txt'), 'utf8')).toBe('précieux')
      // Et le clic suivant repart de zéro.
      expect(await creerHistoriqueLocal(dossier)).toMatchObject({ dejaLa: false, fichiers: 1 })
    }
  )

  it('un délai réellement dépassé se dit comme tel', async () => {
    await expect(gitDans(dossierNeuf())(['version'], 1)).rejects.toThrow(/délai de 0.001 s dépassé/)
  })

  it('racine de disque, dossier utilisateur et Bureau refusés ; un projet du Bureau accepté', async () => {
    const maison = homedir()
    for (const interdit of [
      parse(maison).root,
      maison,
      join(maison, '..'),
      join(maison, 'Desktop'),
      join(maison, 'OneDrive', 'Bureau')
    ])
      expect(dossierInterdit(interdit), interdit).toBeTruthy()
    expect(dossierInterdit(join(maison, 'Desktop', 'projet'))).toBeUndefined()
    // Le refus passe AVANT tout appel à git.
    const jamais = vi.fn(async () => '')
    await expect(creerHistoriqueLocal(maison, jamais)).rejects.toThrow(/dossier utilisateur entier/)
    expect(jamais).not.toHaveBeenCalled()
  })

  it('un chemin exclu devient un motif exact', () => {
    expect(motifDExclusion('a/b[1]*.bin')).toBe('/a/b\\[1\\]\\*.bin')
  })
})
