import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import * as promesses from 'node:fs/promises'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * UN INDEX DÉJÀ LU NE REPASSE PLUS PAR LE DISQUE EN BLOQUANT. `chat-sessions.json` et
 * `murs-rencontres.json` se relisaient en entier à chaque message et à chaque échec d'outil : 125
 * lectures, 42,7 s figées en deux jours (`gels.jsonl`, 2026-12-22).
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return {
    ...original,
    readFileSync: vi.fn(original.readFileSync),
    existsSync: vi.fn(original.existsSync)
  }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn(original.readFile) }
})

// Le réglage commun des tests charge ce module avant l'espion : on le recharge pour qu'il le voie.
beforeEach(() => vi.resetModules())
const dossiers: string[] = []
afterEach(async () => {
  for (const d of dossiers.splice(0)) await supprimerArbre(d)
})

async function magasin(contenu?: string): Promise<{
  store: import('./json-index-store').IndexStore<number>
  base: string
  chemin: string
  bloquants: () => number
}> {
  const base = mkdtempSync(join(tmpdir(), 'index-sans-gel-'))
  dossiers.push(base)
  const chemin = join(base, 'index.json')
  if (contenu !== undefined) writeFileSync(chemin, contenu)
  const { creerIndexStore } = await import('./json-index-store')
  const store = creerIndexStore('index.json', (v): v is number => typeof v === 'number')
  vi.mocked(fs.readFileSync).mockClear()
  vi.mocked(fs.existsSync).mockClear()
  const bloquants = (): number =>
    [fs.readFileSync, fs.existsSync]
      .flatMap((f) => vi.mocked(f as typeof fs.readFileSync).mock.calls)
      .filter(([c]) => String(c) === chemin).length
  return { store, base, chemin, bloquants }
}

describe('l’index JSON — sans gel', () => {
  it('ne lit le fichier en bloquant qu’à la première demande, puis suit ses écritures', async () => {
    const { store, base, chemin, bloquants } = await magasin('{"a":1}')
    expect(store.lire(base)).toEqual({ a: 1 })
    const premiere = bloquants()
    for (let i = 0; i < 5; i++) expect(store.lire(base)).toEqual({ a: 1 })
    store.ecrire({ ...store.lire(base), b: 2 }, base)
    expect(store.lire(base)).toEqual({ a: 1, b: 2 })
    const { attendreFichier } = await import('../gel/ecriture-hors-fil')
    expect(await attendreFichier(chemin)).toBe(true)
    expect(store.lire(base)).toEqual({ a: 1, b: 2 })
    store.oublier('a', base)
    expect(store.lire(base)).toEqual({ b: 2 })
    await attendreFichier(chemin)
    expect(JSON.parse(await readFile(chemin, 'utf8'))).toEqual({ b: 2 })
    expect(bloquants()).toBe(premiere)
  })

  it('un fichier modifié hors de l’app finit par être vu, sans lecture bloquante de plus', async () => {
    const { store, base, chemin, bloquants } = await magasin('{"a":1}')
    store.lire(base)
    const premiere = bloquants()
    writeFileSync(chemin, '{"a":1,"venu-d-ailleurs":2}')
    await attendreQue(() => store.lire(base)['venu-d-ailleurs'] === 2)
    expect(store.lire(base)).toEqual({ a: 1, 'venu-d-ailleurs': 2 })
    expect(bloquants()).toBe(premiere)
  })

  it('un fichier illisible un instant ne vide pas l’index : l’app garde ce qu’elle a lu', async () => {
    const { store, base, chemin } = await magasin('{"a":1}')
    store.lire(base)
    // Présent mais illisible : un dossier à sa place refuse la lecture, comme un fichier tenu.
    rmSync(chemin)
    mkdirSync(chemin)
    for (let i = 0; i < 10; i++) {
      expect(store.lire(base)).toEqual({ a: 1 })
      await new Promise((r) => setTimeout(r, 10))
    }
  })

  it('une écriture arrivée pendant la relecture se pose : Windows refuse de remplacer un fichier ouvert', async () => {
    const { store, base, chemin } = await magasin('{"a":1}')
    let ouvert = false
    // Un disque lent : la relecture tient encore le fichier quand l'écriture arrive.
    vi.mocked(promesses.readFile).mockImplementationOnce(async () => {
      const tenu = await promesses.open(chemin)
      try {
        ouvert = true
        await new Promise((r) => setTimeout(r, 300))
        return await tenu.readFile('utf8')
      } finally {
        await tenu.close()
      }
    })
    store.lire(base)
    await attendreQue(() => ouvert)
    store.ecrire({ a: 1, b: 2 }, base)
    const { attendreFichier } = await import('../gel/ecriture-hors-fil')
    expect(await attendreFichier(chemin)).toBe(true)
    expect(JSON.parse(await readFile(chemin, 'utf8'))).toEqual({ a: 1, b: 2 })
    expect(store.lire(base)).toEqual({ a: 1, b: 2 })
  })

  it('un index absent rend vide, sans rien demander de nouveau au disque', async () => {
    const { store, base, bloquants } = await magasin()
    expect(store.lire(base)).toEqual({})
    const premiere = bloquants()
    expect(store.lire(base)).toEqual({})
    expect(bloquants()).toBe(premiere)
  })
})
