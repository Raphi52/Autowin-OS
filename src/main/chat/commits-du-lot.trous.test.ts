import { execFile } from 'node:child_process'
import { mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { lireLesCommitsDuLot } from './commits-du-lot'

const run = promisify(execFile)
const MOI = 'conv-3303'

/** Un seul dépôt, sans distant : la branche elle-même est l'arrivée, tout commit y est publié. */
describe('lireLesCommitsDuLot : tous les fichiers touchés sont rendus au contrôle', () => {
  let racine: string
  const git = async (args: string[], cwd: string): Promise<string> =>
    (await run('git', args, { cwd })).stdout
  const ici = (...args: string[]): Promise<string> => git(args, racine)
  const ecrire = (nom: string, texte: string): void => writeFileSync(join(racine, nom), texte)
  const lire = async (): Promise<string[]> => {
    const lu = await lireLesCommitsDuLot({
      conversationId: MOI,
      depuis: Date.now() - 60_000,
      depot: racine,
      commandes: [],
      runGit: git
    })
    expect(lu.nonPublies).toEqual([])
    return lu.fichiers.sort()
  }

  beforeAll(async () => {
    racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'commits-du-lot-trous-')))
    await ici('init', '-q', '-b', 'main')
    await ici('config', 'user.name', 'Test')
    await ici('config', 'user.email', 'test@exemple.fr')
    await ici('config', 'core.autocrlf', 'false')
    ecrire('ancien.ts', 'une ligne\nune autre\nune troisième\n')
    ecrire('commun.ts', 'base\n')
    await ici('add', '.')
    await ici('commit', '-q', '-m', 'base (conv-1)')
  })
  afterAll(() => supprimerArbre(racine))

  it('un fichier renommé compte sous ses deux noms : l’ancien aussi peut casser un import', async () => {
    await ici('mv', 'ancien.ts', 'nouveau.ts')
    await ici('commit', '-q', '-m', `refactor: renomme (${MOI})`)
    expect(await lire()).toEqual(['ancien.ts', 'nouveau.ts'])
  })

  it('une fusion qui règle un conflit rend le fichier qu’elle a écrit elle-même', async () => {
    await ici('checkout', '-q', '-b', 'voisin')
    ecrire('commun.ts', 'voisin\n')
    await ici('commit', '-q', '-am', 'feat: voisin (conv-1)')
    await ici('checkout', '-q', 'main')
    ecrire('commun.ts', 'ici\n')
    await ici('commit', '-q', '-am', 'feat: ici (conv-1)')
    await expect(ici('merge', '-q', 'voisin')).rejects.toThrow()
    ecrire('commun.ts', 'réuni\n')
    await ici('commit', '-q', '-am', `merge: réunit (${MOI})`)
    expect(await lire()).toEqual(['ancien.ts', 'commun.ts', 'nouveau.ts'])
  })
})
