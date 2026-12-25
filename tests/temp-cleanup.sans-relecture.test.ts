import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  nettoyerDossiersTemporairesDeTest,
  prefixesTemporairesDeLaSuite,
  prefixesVivantsDeLapp,
  purgerDossiersTemporairesAnciens
} from './temp-cleanup'

vi.mock('node:fs', async (original) => {
  const reel = await original<typeof import('node:fs')>()
  return { ...reel, readFileSync: vi.fn(reel.readFileSync) }
})
vi.mock('node:child_process', async (original) => {
  const reel = await original<typeof import('node:child_process')>()
  return { ...reel, execFileSync: vi.fn(reel.execFileSync) }
})

/**
 * LE MÉNAGE PASSE APRÈS CHAQUE LANCEMENT DE TESTS, même d'un seul fichier : son coût s'ajoute à tous.
 *
 * MESURÉ le 2026-12-25 : un test de 0,1 s rendait la main 3 min après sa fin. Le ménage relisait les
 * 3 874 sources du dépôt une par une (98 puis 170 s, poste chargé) pour y trouver des préfixes.
 */
describe('le ménage de fin de tests ne relit pas le dépôt', () => {
  beforeEach(() => vi.clearAllMocks())

  it('trouve les préfixes sans ouvrir une seule source, même écrits sur plusieurs lignes', () => {
    const faux = mkdtempSync(join(tmpdir(), 'autowin-prefixes-derives-'))
    mkdirSync(join(faux, 'src'))
    for (let i = 0; i < 50; i++) writeFileSync(join(faux, 'src', `neutre-${i}.ts`), 'export {}\n')
    writeFileSync(
      join(faux, 'src', 'a.test.ts'),
      "const r = mkdtempSync(\n  join(\n    tmpdir(),\n    'ledger-refus-'\n  )\n)\n"
    )
    writeFileSync(join(faux, 'src', 'moteur.ts'), "mkdtemp(join(tmpdir(), 'autowin-moteur-'))\n")

    expect(prefixesTemporairesDeLaSuite(faux)).toContain('ledger-refus-')
    expect(prefixesVivantsDeLapp(faux)).toContain('autowin-moteur-')
    expect(readFileSync).not.toHaveBeenCalled()
  })

  it('recherche impossible : rien ne part, faute de savoir ce qui appartient à l’app', () => {
    vi.mocked(execFileSync).mockImplementation(() => {
      throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })
    })
    const bac = mkdtempSync(join(tmpdir(), 'autowin-nettoyage-bac-'))
    mkdirSync(join(bac, 'autowin-moteur-AbCd12'))

    expect(nettoyerDossiersTemporairesDeTest(bac, Date.now() - 60_000).supprimes).toEqual([])
    expect(purgerDossiersTemporairesAnciens(bac, Date.now() + 1e10, 1).supprimes).toEqual([])
    expect(existsSync(join(bac, 'autowin-moteur-AbCd12'))).toBe(true)
  })
})
