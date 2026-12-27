import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commandeDeTypage, environnementDeTypage, PROJETS } from './typecheck.mjs'

const racine = resolve(import.meta.dirname, '..')
const natif = join(racine, 'node_modules', 'typescript-7', 'bin', 'tsc')

describe('contrôle des types', () => {
  it('sert TypeScript 7 dès qu’il est installé', () => {
    const { version, args } = commandeDeTypage('web', racine, (chemin) => chemin === natif)
    expect(version).toBe(7)
    expect(args).toEqual([natif, '--noEmit', '-p', 'tsconfig.web.json', '--composite', 'false'])
  })

  it('garde la 5.9 et ses 6 Go tant que la 7 manque', () => {
    const { version, args } = commandeDeTypage('node', racine, () => false)
    expect(version).toBe(5)
    expect(args[0]).toBe('--max-old-space-size=6144')
    expect(args[1]).toBe(join(racine, 'node_modules', 'typescript', 'bin', 'tsc'))
    expect(args).toContain('tsconfig.node.json')
  })

  it('laisse des cœurs à la fenêtre, sans écraser un réglage déjà posé', () => {
    expect(environnementDeTypage({ A: '1' })).toEqual({ A: '1', GOMAXPROCS: '3' })
    expect(environnementDeTypage({ GOMAXPROCS: '8' }).GOMAXPROCS).toBe('8')
  })

  it('refuse un projet inconnu au lieu de ne rien contrôler', () => {
    expect(() => commandeDeTypage(undefined, racine)).toThrow(/node ou web/)
  })

  it('est ce que lance `npm run typecheck`, et la 5.9 reste au lint', () => {
    const paquet = JSON.parse(readFileSync(join(racine, 'package.json'), 'utf8'))
    for (const projet of PROJETS) {
      expect(paquet.scripts[`typecheck:${projet}`]).toBe(`node scripts/typecheck.mjs ${projet}`)
      expect(paquet.scripts.typecheck).toContain(`typecheck:${projet}`)
    }
    expect(paquet.devDependencies['typescript-7']).toMatch(/^npm:typescript@\^7\./)
    expect(paquet.devDependencies.typescript).toMatch(/^\^5\./)
  })

  it('n’utilise aucune option que TypeScript 7 a retirée', () => {
    expect(readFileSync(join(racine, 'tsconfig.web.json'), 'utf8')).not.toContain('"baseUrl"')
  })
})
