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
    ['powershell.exe', '$p.WaitForExit()', null]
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
  it('un outil installé ou un code écrit dans la ligne se juge sur ses mesures', async () => {
    expect(await lire('node C:\\p\\node_modules\\vitest\\vitest.mjs run a.mjs')).toBeUndefined()
    expect(await lire('node -e "x"')).toBeUndefined()
  })
  it('donné par l’entrée : c’est le texte de la commande', async () => {
    expect((await lire('node -', 'node - <<E\nawait sleep(5)\nE'))?.texte).toContain('sleep(5)')
  })
})
