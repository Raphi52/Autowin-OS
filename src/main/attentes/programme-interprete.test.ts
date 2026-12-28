import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lireLesProgrammes, pausesDuProgramme } from './programme-interprete'

describe('pauses écrites dans un programme', () => {
  it.each([
    ['node.exe', 'await new Promise((r) => setTimeout(r, 300_000))', 300_000],
    ['node.exe', 'await new Promise((r) => setTimeout(r, 60 * 1000))', null],
    ['node.exe', 'while (!fini) await sleep(5000)', null],
    ['python.exe', 'time.sleep(60 * 5)', null],
    ['powershell.exe', '$p.WaitForExit()', null],
    ['node.exe', "node -e setTimeout(()=>console.log('fin'),170000)", 170_000],
    ['perl.exe', 'perl -e "sleep 170; print qq(fin)"', 170_000],
    ['perl.exe', 'perl -e "sleep($n)"', null]
  ])('%s : %s', (nom, code, dureeMs) => {
    expect(pausesDuProgramme(nom, code)).toMatchObject({ dureeMs })
  })

  it('un garde-fou n’est pas une pause', () => {
    expect(pausesDuProgramme('node.exe', 'setTimeout(() => process.exit(1), 9e5)')).toBeNull()
  })
})

describe('le script lancé', () => {
  let dossier: string
  beforeAll(async () => {
    dossier = await mkdtemp(join(tmpdir(), 'programme-'))
    await writeFile(join(dossier, 'a.mjs'), "import { dormir } from './b.mjs'\ndormir()")
    await writeFile(join(dossier, 'b.mjs'), 'export const dormir = () => sonner')
  })
  afterAll(() => rm(dossier, { recursive: true, force: true }))

  const lire = async (commande: string, nom = commande) =>
    (await lireLesProgrammes([{ pid: 7, nom: 'node.exe', commande }], { nom, dossier })).get(7)

  it('se lit avec ses modules voisins, depuis le dossier du tour', async () => {
    expect((await lire('node a.mjs'))?.texte).toContain('sonner')
  })
  it('introuvable : illisible, donc son silence ne prouve rien', async () => {
    expect(await lire('node absent.mjs')).toEqual({ illisible: true })
  })

  const python = 'python.exe'
  const powershell = 'powershell.exe'
  it.each([
    ['node.exe', 'node C:\\p\\node_modules\\eslint\\bin\\eslint.js a.mjs'],
    ['node.exe', 'node -e "x"'],
    ['node.exe', "node -e \"require('net').createServer().listen('x')\""],
    [python, 'python -c "import threading; l = threading.Lock(); l.acquire(); l.acquire()"'],
    [powershell, 'powershell -NoProfile -Command "[Console]::ReadLine()"'],
    ['perl.exe', 'perl -ne "print"']
  ])('lu en entier, sans minuteur, il se juge sur ses mesures : %s, %s', async (nom, commande) => {
    expect((await lireLesProgrammes([{ pid: 7, nom, commande }], { nom: '', dossier })).size).toBe(
      0
    )
  })
  it.each([
    ['node.exe', 'node C:\\p\\node_modules\\vitest\\vitest.mjs run a.mjs'],
    ['node.exe', 'node -e "setTimeout(f, duree)"'],
    ['node.exe', 'node -e "setTimeout(() => process.exit(1), 9e5)"'],
    ['node.exe', 'node -e "require(\'colis\').go()"'],
    // `-p` est ici une option du script, qu'il faut donc lire.
    ['node.exe', 'node tiers.mjs -p 3000'],
    ['node.exe', 'node perdu.mjs'],
    [python, 'python -m paquet'],
    [python, 'python -c "import paquet; paquet.go()"'],
    [python, 'python -c "import threading; threading.Event().wait(170)"'],
    [powershell, 'powershell -NoProfile -Command -'],
    [powershell, 'powershell -Command "[Threading.Thread]::Sleep(170000)"'],
    ['perl.exe', 'perl -e "select(undef, undef, undef, 170)"']
  ])('non lu en entier, ou un minuteur cité, il dort peut-être : %s, %s', async (nom, commande) => {
    await writeFile(join(dossier, 'tiers.mjs'), "import x from 'colis'")
    await writeFile(join(dossier, 'perdu.mjs'), "import x from './absent.mjs'")
    const lus = await lireLesProgrammes([{ pid: 7, nom, commande }], { nom: '', dossier })
    expect(lus.get(7)).toMatchObject({ illisible: true })
  })
  it('donné par l’entrée : c’est le texte de la commande', async () => {
    expect((await lire('node -', 'node - <<E\nawait sleep(5)\nE'))?.texte).toContain('sleep(5)')
  })
})
