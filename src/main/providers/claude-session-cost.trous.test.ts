import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { coutDuTourDepuisCumul, imposerCheminMagasinCoutsDeSession } from './claude-session-cost'

describe('coutDuTourDepuisCumul : un magasin abîmé ne fait jamais échouer le tour', () => {
  let dossier: string
  let magasin: string
  const T = 1_000_000
  const sansReprise = (): ReadonlySet<string> => new Set()

  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'cout-session-trous-'))
    magasin = join(dossier, 'claude-session-cost.json')
    imposerCheminMagasinCoutsDeSession(magasin)
  })
  afterEach(async () => {
    await attendreFichier(magasin)
    imposerCheminMagasinCoutsDeSession(undefined)
    rmSync(dossier, { recursive: true, force: true })
  })

  it.each([
    ['tronqué', '{"s1":{"lastTotalUsd":2'],
    ['remplacé par une liste', '[1,2]'],
    ['vide de sens', 'null']
  ])('%s : le tour compte son cumul, puis le magasin est réparé', async (_nom, contenu) => {
    writeFileSync(magasin, contenu)
    expect(coutDuTourDepuisCumul('s1', 5, T, sansReprise)).toBe(5)
    expect(coutDuTourDepuisCumul('s1', 7, T + 1, sansReprise)).toBe(2)
    await attendreFichier(magasin)
    expect(JSON.parse(readFileSync(magasin, 'utf8'))).toEqual({
      s1: { lastTotalUsd: 7, updatedAt: T + 1 }
    })
  })

  it('une session illisible est oubliée sans emporter les cumuls des autres', async () => {
    writeFileSync(
      magasin,
      JSON.stringify({
        bonne: { lastTotalUsd: 4, updatedAt: T },
        texte: { lastTotalUsd: '4', updatedAt: T },
        nulle: null
      })
    )
    expect(coutDuTourDepuisCumul('bonne', 6, T, sansReprise)).toBe(2)
    expect(coutDuTourDepuisCumul('texte', 6, T, sansReprise)).toBe(6)
    expect(coutDuTourDepuisCumul('nulle', 6, T, sansReprise)).toBe(6)
  })

  it('un compteur revenu à zéro repart de zéro ; un cumul négatif ne touche à rien', () => {
    expect(coutDuTourDepuisCumul('s1', 3, T, sansReprise)).toBe(3)
    expect(coutDuTourDepuisCumul('s1', -1, T, sansReprise)).toBe(-1)
    expect(coutDuTourDepuisCumul('s1', 4, T, sansReprise)).toBe(1)
    expect(coutDuTourDepuisCumul('s1', 0, T, sansReprise)).toBe(0)
    expect(coutDuTourDepuisCumul('s1', 5, T, sansReprise)).toBe(5)
  })
})
