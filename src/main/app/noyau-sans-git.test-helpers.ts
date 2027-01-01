import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi } from 'vitest'
import { AUTOWIN_WORKSPACE_ENV, AUTOWIN_WORKSPACE_ORIGIN_ENV } from '../../shared/app-identity'
import { accepteTout } from './fausse-fenetre.test-helpers'

type Options = Record<string, unknown>

/**
 * Le vrai noyau, construit sur un dossier jetable : ses copies git sont remplacées par des doublures qui
 * retiennent ce qu'elles reçoivent. Aucun dépôt git, aucun worker. Rend aussi `fermer`, à appeler à la fin.
 */
export async function construireLeNoyau(): Promise<{
  os: Options
  donnees: string
  depot: string
  recu: { gestionnaire: Options; etatDesRuns: Options; coordinateur: Options }
  fermer: () => void
}> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-noyau-'))
  const depot = join(racine, 'depot')
  mkdirSync(join(depot, '.git'), { recursive: true })
  const recu = {} as { gestionnaire: Options; etatDesRuns: Options; coordinateur: Options }
  const doublures: Record<string, (reel: () => Promise<Options>) => Promise<Options>> = {
    '../store/worktree-repository': async (reel) => ({
      ...(await reel()),
      repositoryWorktreeIdentity: () => ({ repoId: 'depot', root: racine, gitCommonDir: racine })
    }),
    '../store/worktree-manager': async (reel) => ({
      ...(await reel()),
      WorktreeManager: class {
        constructor(options: Options) {
          recu.gestionnaire = options
        }
      }
    }),
    '../store/worktree-run-state': async (reel) => ({
      ...(await reel()),
      WorktreeRunStateStore: class {
        constructor(_racine: string, _depot: string, options: Options) {
          recu.etatDesRuns = options
        }
      }
    }),
    '../store/run-worktree-coordinator': async (reel) => ({
      ...(await reel()),
      RunWorktreeCoordinator: class {
        constructor(options: Options) {
          recu.coordinateur = options
          return accepteTout() as object
        }
      }
    })
  }
  vi.resetModules()
  for (const [module, doublure] of Object.entries(doublures)) vi.doMock(module, doublure as never)
  // Le noyau publie son dossier dans l'environnement : `fermer` rend les valeurs d'avant.
  vi.stubEnv(AUTOWIN_WORKSPACE_ENV, depot)
  vi.stubEnv(AUTOWIN_WORKSPACE_ORIGIN_ENV, '')
  try {
    const donnees = await import('./app-data')
    donnees.configureAutowinAppDataBase(racine)
    const { AutowinOS } = await import('./os')
    return {
      os: new AutowinOS() as unknown as Options,
      donnees: donnees.ensureAutowinAppData(),
      depot,
      recu,
      fermer: () => {
        donnees.configureAutowinAppDataBase(undefined)
        vi.unstubAllEnvs()
      }
    }
  } finally {
    for (const module of Object.keys(doublures)) vi.doUnmock(module)
  }
}
