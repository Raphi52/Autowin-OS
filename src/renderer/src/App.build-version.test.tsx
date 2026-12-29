// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { configuration } from '../../../electron.vite.config'

/**
 * Le pied de la barre de gauche porte un numéro de build qui augmente à chaque commit, pour savoir
 * quelle version est lancée. Ici : ce que la configuration grave. Son affichage est vérifié par
 * `App.decor-accueil.test.tsx`, le repli sans valeur gravée par `App.navigation-sync.test.tsx`.
 */
describe('numéro de build en bas à gauche', () => {
  it('la configuration grave le nombre de commits et le commit courant', () => {
    const git = (...args: string[]): string =>
      execFileSync('git', args, { encoding: 'utf8' }).trim()
    const constantes = configuration.renderer?.define ?? {}
    expect(JSON.parse(String(constantes.__BUILD_NUMBER__))).toBe(git('rev-list', '--count', 'HEAD'))
    expect(JSON.parse(String(constantes.__BUILD_SHA__))).toBe(git('rev-parse', '--short', 'HEAD'))
  })
})
