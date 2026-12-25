import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chargerShaConsignes } from './registres-consignes'

/*
 * Les lectures SYNCHRONES de `node:fs` lèvent dans tout ce fichier : cette lecture part au démarrage, pendant la
 * construction de la fenêtre, et ses 44 `readFileSync` la figeaient 1,6 s (gels.jsonl, 25/12/2026). Une lecture
 * synchrone réintroduite rendrait un ensemble vide, et le test des registres passerait au rouge.
 */
vi.mock('node:fs', async (original) => {
  const interdit = (nom: string) => (): never => {
    throw new Error(`${nom} interdit : la lecture des registres ne doit pas tenir la fenêtre`)
  }
  return {
    ...(await original<typeof import('node:fs')>()),
    existsSync: interdit('existsSync'),
    readdirSync: interdit('readdirSync'),
    readFileSync: interdit('readFileSync')
  }
})

/**
 * Entrees qui feraient echouer ces tests si la lecture etait laxiste :
 *  - un dossier absent rendant autre chose qu'un ensemble VIDE : une panne de lecture rendrait
 *    supprimable tout un stock que plus rien ne trace ;
 *  - un SHA tronque accepte : on autoriserait une suppression sur une adresse incomplete.
 */
const racines: string[] = []
afterEach(() => {
  for (const r of racines.splice(0)) rmSync(r, { recursive: true, force: true })
})

function depot(): string {
  const d = mkdtempSync(join(tmpdir(), 'autowin-reg-'))
  racines.push(d)
  return d
}

describe('chargerShaConsignes', () => {
  it('FAIL-CLOSED : sans dossier `docs/salvage`, RIEN n’est consigne', async () => {
    expect((await chargerShaConsignes(depot())).size).toBe(0)
  })

  it('lit les SHA de TOUS les registres, et ignore les autres fichiers', async () => {
    const d = depot()
    mkdirSync(join(d, 'docs', 'salvage'), { recursive: true })
    const a = 'a'.repeat(40)
    const b = 'b'.repeat(40)
    const c = 'c'.repeat(40)
    writeFileSync(join(d, 'docs/salvage/registre-branches.md'), `| ${a} | autowin/x |\n`)
    writeFileSync(join(d, 'docs/salvage/registre-refs.md'), `| ${b} | refs/autowin/y |\n`)
    writeFileSync(join(d, 'docs/salvage/notes.md'), `| ${c} | pas un registre |\n`)
    const set = await chargerShaConsignes(d)
    expect(set.has(a)).toBe(true)
    expect(set.has(b)).toBe(true)
    expect(set.has(c)).toBe(false)
  })

  it('n’accepte QUE des SHA complets — une adresse tronquee n’autorise rien', async () => {
    const d = depot()
    mkdirSync(join(d, 'docs', 'salvage'), { recursive: true })
    writeFileSync(join(d, 'docs/salvage/registre-x.md'), 'abc1234 est trop court\n')
    expect((await chargerShaConsignes(d)).size).toBe(0)
  })
})
