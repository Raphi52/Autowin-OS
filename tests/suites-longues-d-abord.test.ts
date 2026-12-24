import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rangDeDepart, SUITES_LONGUES } from './suites-longues-d-abord'

const RACINE = resolve(__dirname, '..')

describe('ordre de départ des suites', () => {
  it('chaque suite nommée existe : une suite renommée repartirait en dernier sans un mot', () => {
    expect(SUITES_LONGUES.filter((suite) => !existsSync(join(RACINE, suite)))).toEqual([])
  })

  it('une suite longue passe devant les autres, quel que soit le séparateur du chemin', () => {
    const longue = join(RACINE, SUITES_LONGUES[1])
    const autre = join(RACINE, 'src/shared/plan-de-lots.test.ts')
    expect(rangDeDepart(longue)).toBe(1)
    expect(rangDeDepart(longue.replace(/\\/gu, '/'))).toBe(1)
    expect(rangDeDepart(autre)).toBe(SUITES_LONGUES.length)
  })
})
