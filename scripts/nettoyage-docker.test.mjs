import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { transform } from 'esbuild'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { demarrerLeNettoyageDocker, passeDeNettoyageDocker } from './nettoyage-docker.mjs'

const DF = [
  'Filesystem           1K-blocks      Used Available Use% Mounted on',
  '/dev/sdd             1055762868 146409224 855650172  15% /mnt/docker-desktop-disk'
].join('\n')
const FSTRIM = '/mnt/docker-desktop-disk: 21 GiB (22548578304 bytes) trimmed\n'

let dossier
let disque
let journal
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'nettoyage-docker-'))
  disque = join(dossier, 'docker_data.vhdx')
  journal = join(dossier, 'nettoyage-docker.jsonl')
  writeFileSync(disque, 'x'.repeat(1000))
})
afterEach(() => rmSync(dossier, { recursive: true, force: true }))

/** Un faux `wsl.exe` : répond selon la commande, et garde ce qu'on lui a demandé. */
function fauxWsl({ enMarche = 'docker-desktop\r\n', fstrim = FSTRIM } = {}) {
  const appels = []
  const executer = async (fichier, args) => {
    appels.push([fichier, ...args].join(' '))
    const reponse = args.includes('--running') ? enMarche : args.includes('df') ? DF : fstrim
    if (reponse instanceof Error) throw reponse
    return { stdout: reponse, stderr: '' }
  }
  return { appels, executer }
}
const lignes = () =>
  readFileSync(journal, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l))

describe('passeDeNettoyageDocker', () => {
  it('Docker en marche : rend la place libérée et note la taille du fichier face à la place utilisée', async () => {
    const { appels, executer } = fauxWsl()
    const passe = await passeDeNettoyageDocker({ executer, journal, disque })
    expect(appels.at(-1)).toBe('wsl.exe -d docker-desktop fstrim -v /mnt/docker-desktop-disk')
    expect(passe).toMatchObject({
      issue: 'fait',
      fichierOctets: 1000,
      utiliseOctets: 146409224 * 1024,
      renduOctets: 22548578304
    })
    expect(lignes()).toEqual([passe])
  })

  it('Docker arrêté : ne lance rien dans sa distribution, ce qui la démarrerait', async () => {
    for (const enMarche of [
      'Ubuntu\r\n',
      'docker-desktop-data\r\n',
      Object.assign(new Error('Command failed'), { code: 4294967295 })
    ]) {
      const { appels, executer } = fauxWsl({ enMarche })
      const passe = await passeDeNettoyageDocker({ executer, journal, disque })
      expect(passe.issue).toBe('docker arrêté')
      expect(appels).toEqual(['wsl.exe --list --running --quiet'])
    }
    expect(lignes()).toHaveLength(3)
  })

  it('lit la liste de wsl même rendue en UTF-16', async () => {
    const { executer } = fauxWsl({ enMarche: [...'docker-desktop\r\n'].join('\0') + '\0' })
    expect((await passeDeNettoyageDocker({ executer, journal, disque })).issue).toBe('fait')
  })

  it('un échec est noté avec sa cause, sans lever', async () => {
    const refus = Object.assign(new Error('Command failed'), {
      code: 1,
      stderr: 'fstrim: FITRIM: Read-only file system\n'
    })
    const { executer } = fauxWsl({ fstrim: refus })
    const passe = await passeDeNettoyageDocker({ executer, journal, disque })
    expect(passe).toMatchObject({
      issue: 'échec',
      raison: 'fstrim: FITRIM: Read-only file system'
    })
    expect(lignes()).toEqual([passe])
  })

  it('une réponse sans volume rendu est un échec, pas un succès', async () => {
    const { executer } = fauxWsl({ fstrim: '' })
    expect((await passeDeNettoyageDocker({ executer, journal, disque })).issue).toBe('échec')
  })

  it('un poste sans Docker Desktop : ni commande ni journal', async () => {
    rmSync(disque)
    const { appels, executer } = fauxWsl()
    expect(await passeDeNettoyageDocker({ executer, journal, disque })).toBeNull()
    expect(appels).toEqual([])
    expect(() => lignes()).toThrow()
  })
})

describe('demarrerLeNettoyageDocker', () => {
  it('passe peu après l’ouverture puis toutes les heures, jamais deux à la fois', async () => {
    const attentes = []
    const dans = (fn, ms) => attentes.push({ fn, ms })
    let enVol = 0
    let maxEnVol = 0
    let passes = 0
    demarrerLeNettoyageDocker(async () => {
      passes++
      maxEnVol = Math.max(maxEnVol, ++enVol)
      await Promise.resolve()
      enVol--
      if (passes === 1) throw new Error('imprévu')
    }, dans)
    expect(attentes.map((a) => a.ms)).toEqual([5 * 60_000])
    await attentes[0].fn()
    // Une passe qui lève ne coupe pas les suivantes.
    expect(attentes.map((a) => a.ms)).toEqual([5 * 60_000, 60 * 60_000])
    await attentes[1].fn()
    expect(attentes).toHaveLength(3)
    expect({ passes, maxEnVol }).toEqual({ passes: 2, maxEnVol: 1 })
  })
})

it('se compile dans le programme de l’app, qui refuse une attente de premier niveau', async () => {
  const source = readFileSync(join(import.meta.dirname, 'nettoyage-docker.mjs'), 'utf8')
  await expect(transform(source, { format: 'cjs', logLevel: 'silent' })).resolves.toBeTruthy()
  await expect(
    transform(`${source}\nawait principal([])`, { format: 'cjs', logLevel: 'silent' })
  ).rejects.toThrow(/Top-level await/)
})
