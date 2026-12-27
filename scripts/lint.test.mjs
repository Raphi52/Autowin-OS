import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'
import { commandeDeLint } from './lint.mjs'

const racine = resolve(import.meta.dirname, '..')

describe('lint du dépôt', () => {
  it('est ce que lance `npm run lint`, erreurs seules', () => {
    const { scripts } = JSON.parse(readFileSync(join(racine, 'package.json'), 'utf8'))
    expect(scripts.lint).toBe('node scripts/lint.mjs')
    const args = commandeDeLint(racine, ['--no-cache'])
    expect(args).toContain('--quiet')
    expect(args.slice(-2)).toEqual(['--no-cache', '.'])
  })

  it('ne lit pas une compilation d’essai oubliée à la racine, mais lit toujours les sources', async () => {
    const eslint = new ESLint({ cwd: racine })
    const ignore = (chemin) => eslint.isPathIgnored(join(racine, chemin))
    expect(await ignore('.autowin-tmp-essai-development/main/index.js')).toBe(true)
    expect(await ignore('.autowin-tmp/brouillon.mjs')).toBe(true)
    expect(await ignore('src/main/index.ts')).toBe(false)
  })
})
