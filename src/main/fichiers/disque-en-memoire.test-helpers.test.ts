import './disque-en-memoire.test-helpers'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
import { appendFile, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'

const racine = mkdtempSync(join(tmpdir(), 'disque-en-memoire-'))
/** Le vrai disque, vu par un AUTRE processus : lui seul ne passe pas par l'aide. */
const surLeVraiDisque = (chemin: string): string =>
  execFileSync(
    process.execPath,
    ['-e', 'process.stdout.write(String(require("fs").existsSync(process.argv[1])))', chemin],
    { encoding: 'utf8' }
  )

it('écrit, remplace et relit sans rien poser sur le vrai disque', async () => {
  const fichier = join(racine, 'a', 'Etat.json')
  mkdirSync(join(racine, 'a'), { recursive: true })
  writeFileSync(fichier, 'un')
  await writeFile(`${fichier}.tmp`, 'deux', 'utf8')
  await rename(`${fichier}.tmp`, fichier)
  await appendFile(fichier, '-trois')

  expect(readFileSync(fichier, 'utf8')).toBe('deux-trois')
  expect(readdirSync(join(racine, 'a'))).toEqual(['Etat.json'])
  expect((await stat(fichier)).size).toBe(10)
  expect(surLeVraiDisque(process.execPath)).toBe('true')
  expect(surLeVraiDisque(racine)).toBe('false')
})

it('une écriture asynchrone n’a pas encore eu lieu quand l’appel rend la main', async () => {
  const fichier = join(racine, 'differe.txt')
  const pose = writeFile(fichier, 'x')
  expect(existsSync(fichier)).toBe(false)
  await pose
  expect(existsSync(fichier)).toBe(true)
})

it('rend les mêmes refus que le disque', async () => {
  const dossier = join(racine, 'dossier')
  mkdirSync(dossier)
  await expect(writeFile(dossier, 'x')).rejects.toMatchObject({ code: 'EISDIR' })
  await expect(readFile(join(racine, 'absent'))).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(writeFile(join(racine, 'sans', 'parent'), 'x')).rejects.toMatchObject({
    code: 'ENOENT'
  })
  expect(() => mkdirSync(dossier)).toThrow(/EEXIST/)
  await expect(rm(join(racine, 'absent'))).rejects.toMatchObject({ code: 'ENOENT' })
  await rm(join(racine, 'absent'), { force: true })
})

it('lit et écrit par morceaux avec un descripteur', async () => {
  const fichier = join(racine, 'morceaux.txt')
  const sortie = await open(fichier, 'a')
  await sortie.write('abc')
  await sortie.write('def')
  await sortie.close()
  const entree = await open(fichier, 'r')
  const tampon = Buffer.alloc(3)
  expect((await entree.read(tampon, 0, 3, 2)).bytesRead).toBe(3)
  await entree.close()
  expect(tampon.toString()).toBe('cde')
})

// `node:sqlite` : l'app (Node d'Electron) l'a, le Node 20 du poste non ; sans lui, rien à garder en mémoire.
const sansModuleSqlite = !process.getBuiltinModule('node:sqlite')

it.skipIf(sansModuleSqlite)(
  'garde une base SQLite d’une ouverture à l’autre, et la perd avec son fichier',
  async () => {
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const chemin = join(racine, 'texte.sqlite')
    const premiere = new DatabaseSync(chemin)
    premiere.exec('CREATE TABLE t (n INTEGER); INSERT INTO t VALUES (7)')
    premiere.close()
    expect(new DatabaseSync(chemin).prepare('SELECT n FROM t').get()).toEqual({ n: 7 })
    await rm(chemin)
    expect(() => new DatabaseSync(chemin).prepare('SELECT n FROM t')).toThrow(/no such table/)
  }
)

it('laisse les sources du dépôt au vrai disque', () => {
  expect(readFileSync(join(process.cwd(), 'package.json'), 'utf8')).toContain('"name"')
})
