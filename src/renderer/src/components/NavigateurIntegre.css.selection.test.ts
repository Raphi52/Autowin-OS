import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * DEUX ADRESSES SUPERPOSÉES dans la capsule (capture de l'utilisateur, 12/12/2026) : un clic dans la
 * capsule sélectionne toute l'adresse ; la page cliquée ensuite, le champ perd `:focus-within` et
 * s'efface (texte transparent) derrière sa lecture mise en forme — mais sa SÉLECTION reste, et le
 * thème nebuleuse-verre peint `::selection` en blanc sur rose. Rejoué dans Chrome avec la
 * sélection 0-22 gardée, `::selection` calculé `rgb(255, 255, 255)` avant, `rgba(0, 0, 0, 0)` après.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : retirer la règle `::selection` de l'état au repos, ou n'y
 * rendre transparent que le texte (le fond rose resterait, sans texte, sur la lecture).
 */
const css = readFileSync(new URL('./NavigateurIntegre.css', import.meta.url), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  ''
)

function declarations(selecteur: string): Record<string, string> {
  const echappe = selecteur.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const bloc = new RegExp(`(?:^|})\\s*${echappe}\\s*\\{([^}]*)\\}`).exec(css)
  if (!bloc) return {}
  return Object.fromEntries(
    bloc[1]
      .split(';')
      .map((d) => d.split(':').map((p) => p.trim()))
      .filter(([p, v]) => p && v)
  )
}

describe('capsule d’adresse au repos — une seule adresse à l’écran', () => {
  it('le champ effacé derrière sa lecture efface aussi sa sélection, texte ET fond', () => {
    const regle = declarations(
      '.navigateur-adresse.a-une-vue:not(:focus-within) .navigateur-adresse-champ::selection'
    )
    expect(regle.color).toBe('transparent')
    expect(regle.background).toBe('transparent')
  })

  it('le champ lui-même reste effacé au repos (la lecture le remplace)', () => {
    expect(
      declarations('.navigateur-adresse.a-une-vue:not(:focus-within) .navigateur-adresse-champ')
        .color
    ).toBe('transparent')
  })
})
