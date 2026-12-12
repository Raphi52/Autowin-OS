import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { balayer } from './gc-disque.mjs'
import { creerLeParent, entreesRestaurables, restaurer } from './gc-restaurer.mjs'

/*
 * LA PROMESSE « RESTAURABLE JUSQU'À LA PURGE » (2026-12-10) : un dépôt mis en corbeille
 * comme « se re-clone » portait un `.env` et une base locale que git ignore. Le remettre en place s'est
 * fait à la main, faute d'outil. Ces tests mettent de vrais fichiers en corbeille avec `balayer`, le
 * geste du `/gc`, puis les restaurent : chaque refus a son cas accepté, tout se passe dans un dossier jetable.
 */
const SCRIPT = fileURLToPath(new URL('./gc-restaurer.mjs', import.meta.url))
const JOUR_1 = new Date(2026, 11, 10, 8, 0, 0).getTime()
const JOUR_2 = new Date(2026, 11, 11, 8, 0, 0).getTime()

let racine
let donnees
let depot

function ctx(maintenant = JOUR_2) {
  return { donnees, localAppData: undefined, maintenant }
}

function mettreEnCorbeille(chemin, maintenant = JOUR_1) {
  const r = balayer(
    [{ chemin, taille: 42, zone: 'inutiles', motif: 'dépôt dormant, se re-clone' }],
    { donnees, localAppData: undefined, maintenant }
  )
  expect(r.echecs).toEqual([])
  expect(existsSync(chemin)).toBe(false)
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'autowin-gc-restaurer-'))
  donnees = join(racine, 'donnees')
  mkdirSync(donnees)
  depot = join(racine, 'Portail')
  mkdirSync(join(depot, 'data'), { recursive: true })
  writeFileSync(join(depot, '.env'), 'CLE=fictive\n')
  writeFileSync(join(depot, 'data', 'portail.db'), 'base locale')
})

describe('restaurer', () => {
  it('remet un dossier mis en corbeille à sa place, contenu intact, et le note dans MANIFEST.txt', () => {
    mettreEnCorbeille(depot)
    const r = restaurer(depot, ctx())
    expect(r.ok).toBe(true)
    expect(readFileSync(join(depot, '.env'), 'utf8')).toBe('CLE=fictive\n')
    expect(readFileSync(join(depot, 'data', 'portail.db'), 'utf8')).toBe('base locale')
    expect(existsSync(r.depuis)).toBe(false)
    const manifeste = readFileSync(
      join(donnees, 'gc-corbeille', '2026-12-10', 'MANIFEST.txt'),
      'utf8'
    )
    expect(manifeste).toMatch(/^# restauré le .+\t.+Portail\t/mu)
  })

  it('refuse si la place d’origine est occupée, et ne bouge rien', () => {
    mettreEnCorbeille(depot)
    mkdirSync(depot)
    const r = restaurer(depot, ctx())
    expect(r.ok).toBe(false)
    expect(r.motif).toMatch(/occupée/u)
    expect(entreesRestaurables(ctx())).toHaveLength(1)
  })

  it('refuse un chemin qui n’est dans aucune corbeille du /gc', () => {
    const r = restaurer(join(racine, 'jamais-balaye'), ctx())
    expect(r.ok).toBe(false)
    expect(r.motif).toMatch(/aucune corbeille/u)
  })

  it('ne restaure pas deux fois le même élément', () => {
    mettreEnCorbeille(depot)
    expect(restaurer(depot, ctx()).ok).toBe(true)
    mkdirSync(join(racine, 'ailleurs'))
    // La place est de nouveau libre, mais l'élément n'est plus dans la corbeille.
    const deplace = join(racine, 'ailleurs', 'Portail')
    spawnSync(process.execPath, [
      '-e',
      `require('fs').renameSync(${JSON.stringify(depot)}, ${JSON.stringify(deplace)})`
    ])
    const r = restaurer(depot, ctx())
    expect(r.ok).toBe(false)
    expect(r.motif).toMatch(/déjà restauré/u)
  })

  it('reprend la version la plus récente quand le même chemin a été balayé deux fois', () => {
    writeFileSync(join(depot, 'version.txt'), 'ancienne')
    mettreEnCorbeille(depot, JOUR_1)
    mkdirSync(depot)
    writeFileSync(join(depot, 'version.txt'), 'récente')
    mettreEnCorbeille(depot, JOUR_2)
    expect(entreesRestaurables(ctx())).toHaveLength(2)
    expect(restaurer(depot, ctx()).ok).toBe(true)
    expect(readFileSync(join(depot, 'version.txt'), 'utf8')).toBe('récente')
    expect(entreesRestaurables(ctx())).toHaveLength(1)
  })
})

describe('creerLeParent', () => {
  it('accepte un élément posé à la racine d’un disque (PortailNouvelArrivant à la racine de D:, 10/12/2026)', () => {
    // Sous Windows, mkdirSync(<racine du disque>, { recursive: true }) lève EPERM alors qu'elle existe.
    expect(() => creerLeParent(join(parse(racine).root, 'PortailNouvelArrivant'))).not.toThrow()
  })

  it('crée un parent manquant', () => {
    creerLeParent(join(racine, 'a', 'b', 'Portail'))
    expect(existsSync(join(racine, 'a', 'b'))).toBe(true)
  })
})

describe('ligne de commande', () => {
  // LOCALAPPDATA jetable : la vraie corbeille du poste ne doit ni répondre ni gonfler la sortie.
  const options = () => ({
    encoding: 'utf8',
    env: { ...process.env, LOCALAPPDATA: join(racine, 'lad') }
  })

  it('restaure et rend du JSON, code 0 ; refuse sans chemin, code 2', () => {
    mettreEnCorbeille(depot)
    const ok = spawnSync(
      process.execPath,
      ['--no-warnings', SCRIPT, depot, '--donnees', donnees],
      options()
    )
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout).ok).toBe(true)
    expect(existsSync(join(depot, '.env'))).toBe(true)
    const sans = spawnSync(
      process.execPath,
      ['--no-warnings', SCRIPT, '--donnees', donnees],
      options()
    )
    expect(sans.status).toBe(2)
  })

  it('--liste rend ce qui se restaure, sans rien déplacer', () => {
    mettreEnCorbeille(depot)
    const r = spawnSync(
      process.execPath,
      ['--no-warnings', SCRIPT, '--liste', '--donnees', donnees],
      options()
    )
    expect(r.status).toBe(0)
    const liste = JSON.parse(r.stdout)
    expect(liste.entrees).toHaveLength(1)
    expect(liste.entrees[0].chemin).toBe(depot)
    expect(existsSync(depot)).toBe(false)
  })
})
