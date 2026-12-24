import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DELAI_COMMANDE_DEFAUT_MS, DELAI_COMMANDE_MAX_MS, envDelaisCommandes } from './claude'

describe('délais d’une commande du terminal des agents Claude', () => {
  it('laisse finir une commande de 12 min sans que l’agent règle quoi que ce soit', () => {
    expect(envDelaisCommandes({})).toEqual({
      BASH_DEFAULT_TIMEOUT_MS: String(DELAI_COMMANDE_DEFAUT_MS),
      BASH_MAX_TIMEOUT_MS: String(DELAI_COMMANDE_MAX_MS)
    })
    expect(DELAI_COMMANDE_DEFAUT_MS).toBeGreaterThan(12 * 60_000)
    expect(DELAI_COMMANDE_MAX_MS).toBeGreaterThan(DELAI_COMMANDE_DEFAUT_MS)
  })

  it('laisse le dernier mot à une valeur déjà posée, variable par variable', () => {
    expect(envDelaisCommandes({ BASH_DEFAULT_TIMEOUT_MS: '5000' })).toEqual({
      BASH_MAX_TIMEOUT_MS: String(DELAI_COMMANDE_MAX_MS)
    })
    expect(
      envDelaisCommandes({ BASH_DEFAULT_TIMEOUT_MS: '5000', BASH_MAX_TIMEOUT_MS: '9000' })
    ).toEqual({})
  })

  it('est câblé dans l’environnement du CLI lancé, sans condition d’outil direct', () => {
    const source = readFileSync(join(__dirname, 'claude.ts'), 'utf8')
    expect(source).toMatch(/\n\s+\.\.\.envDelaisCommandes\(process\.env\),/)
  })
})
