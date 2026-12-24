import { spawn } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer.ts'
import { effacerEnParallele } from './effacer-en-parallele.mjs'

/*
 * CE QUE CES TESTS TIENNENT : plusieurs fichiers partent vraiment à la fois, le manifeste reste tant
 * que tout n'est pas parti, et un lien n'est jamais suivi — y compris depuis les fils, que les petites
 * arborescences des autres tests ne démarrent pas (il faut plus d'un lot de 40).
 */
// Chaque cas crée et efface une centaine de vrais fichiers, que l'antivirus retient un à un.
vi.setConfig({ testTimeout: 90_000 })

const bacs = []
let racine

beforeEach(() => {
  const bac = mkdtempSync(join(tmpdir(), 'autowin-effacer-parallele-'))
  bacs.push(bac)
  racine = join(bac, 'corbeille')
  mkdirSync(racine)
})
afterAll(() => {
  for (const bac of bacs) supprimerArbre(bac)
})

/** `nombre` fichiers dans des dossiers imbriqués, dont un `MANIFEST.txt` profond, et celui de la racine. */
function remplir(nombre) {
  for (let i = 0; i < nombre; i++) {
    const dossier = join(racine, `a${i % 5}`, `b${i % 3}`)
    mkdirSync(dossier, { recursive: true })
    writeFileSync(join(dossier, `f${i}.txt`), 'x')
  }
  mkdirSync(join(racine, 'z', 'vide'), { recursive: true })
  writeFileSync(join(racine, 'z', 'MANIFEST.txt'), 'un autre')
  writeFileSync(join(racine, 'zz.txt'), 'x')
  writeFileSync(join(racine, 'MANIFEST.txt'), 'chemin\t12\tmotif\n')
}

/** Tient `noms` ouverts sans partage dans `dossier` ; rend de quoi les relâcher. */
async function verrouiller(dossier, noms) {
  const liste = noms.map((nom) => `'${join(dossier, nom)}'`).join(',')
  const ps = spawn(
    'powershell',
    [
      '-NoProfile',
      '-Command',
      `$s=@(${liste}) | % { [IO.File]::Open($_,'Open','Read','None') }; [Console]::Out.WriteLine('pret'); [Console]::Out.Flush(); Start-Sleep -Seconds 60`
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] }
  )
  await new Promise((ok, ko) => {
    ps.stdout.on('data', (b) => b.toString().includes('pret') && ok())
    ps.once('exit', () => ko(new Error('le verrou PowerShell est mort avant d’être posé')))
  })
  return async () => {
    const fin = new Promise((ok) => ps.once('exit', ok))
    ps.kill()
    await fin
  }
}

describe('effacerEnParallele', () => {
  it.each([
    ['petite, sans fil', 5],
    ['grande, avec des fils', 100]
  ])('arborescence %s : tout part, lecture seule et dossiers vides compris', async (_cas, n) => {
    remplir(n)
    chmodSync(join(racine, 'a0', 'b0', 'f0.txt'), 0o444)
    await effacerEnParallele(racine, { enDernier: 'MANIFEST.txt' })
    expect(existsSync(racine)).toBe(false)
  })

  it.each([
    ['sans fil', 5],
    ['avec des fils', 100]
  ])('une jonction est retirée sans toucher sa cible (%s)', async (_cas, n) => {
    remplir(n)
    const cible = mkdtempSync(join(tmpdir(), 'autowin-effacer-cible-'))
    bacs.push(cible)
    writeFileSync(join(cible, 'module.js'), 'precieux')
    symlinkSync(cible, join(racine, 'a1', 'node_modules'), 'junction')
    await effacerEnParallele(racine)
    expect(existsSync(racine)).toBe(false)
    expect(readFileSync(join(cible, 'module.js'), 'utf8')).toBe('precieux')
  })

  it('une racine qui est une jonction : seul le lien part', async () => {
    writeFileSync(join(racine, 'precieux.txt'), 'garde-moi')
    const lien = join(bacs.at(-1), 'lien')
    symlinkSync(racine, lien, 'junction')
    await effacerEnParallele(lien)
    expect(readdirSync(bacs.at(-1))).toEqual(['corbeille'])
    expect(readdirSync(racine)).toEqual(['precieux.txt'])
  })

  it.each([
    ['vide', '', /vide/u],
    ['relatif', 'gc-corbeille', /relatif/u],
    ['du dossier courant', process.cwd(), /dossier courant/u]
  ])('chemin %s : refusé', async (_cas, chemin, motif) => {
    await expect(effacerEnParallele(chemin)).rejects.toThrow(motif)
  })

  it('un dossier déjà parti : rien à faire', async () => {
    await expect(effacerEnParallele(join(racine, 'absente'))).resolves.toBeUndefined()
  })

  /*
   * LA PREUVE QUE PLUSIEURS PARTENT À LA FOIS : `supprimerArbre` attend 4 × 100 ms avant d'abandonner un
   * fichier tenu. Un par un, 80 fichiers tenus prennent donc 32 s au moins, quelle que soit la machine.
   */
  it.runIf(process.platform === 'win32')(
    'fichiers tenus : attendus ensemble, le reste part, le manifeste reste, et la reprise finit',
    async () => {
      const tenus = []
      for (let i = 0; i < 160; i++) {
        const nom = `t${i % 4}/${i < 80 ? 'tenu' : 'libre'}${i}.txt`
        mkdirSync(join(racine, `t${i % 4}`), { recursive: true })
        writeFileSync(join(racine, nom), 'x')
        if (i < 80) tenus.push(nom)
      }
      remplir(5)
      const relacher = await verrouiller(racine, tenus)
      try {
        const debut = Date.now()
        await expect(effacerEnParallele(racine, { enDernier: 'manifest.TXT' })).rejects.toThrow(
          /^80 élément.*EBUSY.*tenu\d+\.txt/u
        )
        expect(Date.now() - debut).toBeLessThan(80 * 400)
      } finally {
        await relacher()
      }
      expect(readdirSync(join(racine, 't0'))).toHaveLength(20)
      expect(readFileSync(join(racine, 'MANIFEST.txt'), 'utf8')).toContain('motif')
      expect(existsSync(join(racine, 'zz.txt'))).toBe(false)

      await effacerEnParallele(racine, { enDernier: 'MANIFEST.txt' })
      expect(existsSync(racine)).toBe(false)
    }
  )
})
