import { execFile } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { entrerLeTravailDeLaCopie, ouvrirLaCopieDeTache } from './copie-de-tache'

/* Un vrai dépôt : plusieurs appels git par cas, au-delà du budget par défaut sous Windows. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', args, { cwd })).stdout.trim()

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

/** Un dépôt d'un fichier, et une copie ouverte dessus. */
async function depotEtCopie(): Promise<{
  depot: string
  copie: string
  entree: { dossierDeDonnees: string; depot: string; tache: string; sansDistant: true }
}> {
  const racine = realpathSync(mkdtempSync(join(tmpdir(), 'autowin-copie-trous-')))
  dossiers.push(racine)
  const depot = join(racine, 'depot')
  mkdirSync(depot)
  await git(depot, 'init', '-q', '-b', 'main')
  await git(depot, 'config', 'user.name', 'Test')
  await git(depot, 'config', 'user.email', 'test@example.invalid')
  await git(depot, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(depot, 'a.txt'), 'a\n')
  await git(depot, 'add', '-A')
  await git(depot, 'commit', '-q', '-m', 'base')
  const entree = {
    dossierDeDonnees: join(racine, 'donnees'),
    depot,
    tache: 'tache-1',
    sansDistant: true as const
  }
  mkdirSync(entree.dossierDeDonnees)
  const ouverte = await ouvrirLaCopieDeTache(entree)
  if (!ouverte.ok) throw new Error(ouverte.raison)
  return { depot, copie: ouverte.chemin, entree }
}

describe('un fichier que la copie supprime', () => {
  it('modifié entre-temps dans le dossier partagé : refusé, la retouche reste', async () => {
    const { depot, copie, entree } = await depotEtCopie()
    unlinkSync(join(copie, 'a.txt'))
    writeFileSync(join(depot, 'a.txt'), 'retouche d’un autre\n')
    const avant = await git(depot, 'rev-parse', 'HEAD')
    expect(await entrerLeTravailDeLaCopie(entree)).toMatchObject({
      ok: false,
      motif: 'modifie-non-commite',
      fichiers: ['a.txt']
    })
    expect(readFileSync(join(depot, 'a.txt'), 'utf8')).toBe('retouche d’un autre\n')
    expect(await git(depot, 'rev-parse', 'HEAD')).toBe(avant)
  })

  it('intact dans le dossier partagé : la suppression entre', async () => {
    const { depot, copie, entree } = await depotEtCopie()
    unlinkSync(join(copie, 'a.txt'))
    expect(await entrerLeTravailDeLaCopie(entree)).toMatchObject({ ok: true, etat: 'entree' })
    expect(existsSync(join(depot, 'a.txt'))).toBe(false)
  })
})
