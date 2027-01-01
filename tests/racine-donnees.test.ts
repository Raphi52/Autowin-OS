import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import config from '../vitest.config'
import { ouvrirRacineDonnees, racineDonneesDuLancement } from './racine-donnees'
import { DOSSIER_A_EPARGNER } from './temp-cleanup'

describe('dossier de données des tests', () => {
  it('appartient à ce lancement, et existe déjà quand un test démarre', () => {
    const racine = process.env.APPDATA ?? ''
    expect(basename(racine)).toMatch(new RegExp(`^${DOSSIER_A_EPARGNER}-${process.pid}-\\d+$`))
    expect(existsSync(racine)).toBe(true)
  })

  it('deux lancements n’ont jamais le même, un même lancement garde le sien', () => {
    const sien = racineDonneesDuLancement('/t', 10, 1_000.4)
    expect(racineDonneesDuLancement('/t', 10, 1_000.4)).toBe(sien)
    expect(racineDonneesDuLancement('/t', 11, 1_000.4)).not.toBe(sien)
    expect(racineDonneesDuLancement('/t', 10, 2_000)).not.toBe(sien)
  })

  it('part avec son contenu à la fin, et la configuration branche ce ménage', () => {
    const racine = join(mkdtempSync(join(tmpdir(), 'autowin-racine-donnees-')), 'donnees')
    const fermer = ouvrirRacineDonnees(racine)
    writeFileSync(join(racine, 'conv-1.jsonl'), '{}')
    fermer()
    expect(existsSync(racine)).toBe(false)
    expect((config as { test: { globalSetup: string[] } }).test.globalSetup).toContain(
      './tests/racine-donnees.ts'
    )
  })
})
