import { describe, expect, it, vi } from 'vitest'
import { estGros, PETIT_LANCEMENT } from './place-de-tests'

/* Seuls les gros lancements font la queue : un petit test qui attend une suite entière perd des minutes. */
describe('place de tests — gros ou petit lancement', () => {
  const jouant = (fichiers: number) => ({
    filenamePattern: ['src/shared'],
    config: {},
    globTestSpecifications: vi.fn(async () => Array.from({ length: fichiers }))
  })

  it('compte les fichiers joués, pas les arguments', async () => {
    expect(await estGros(jouant(PETIT_LANCEMENT))).toBe(false)
    expect(await estGros(jouant(PETIT_LANCEMENT + 1))).toBe(true)
  })

  it('la suite entière et `vitest related` sont gros, sans rien compter', async () => {
    const suite = { ...jouant(0), filenamePattern: undefined }
    const related = { ...jouant(0), filenamePattern: undefined, config: { related: ['src/a.ts'] } }
    expect(await estGros(suite)).toBe(true)
    expect(await estGros(related)).toBe(true)
    expect(suite.globTestSpecifications).not.toHaveBeenCalled()
  })
})
