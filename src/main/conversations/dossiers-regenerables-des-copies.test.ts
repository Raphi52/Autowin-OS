import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ouvrirLaCopieDeTache } from '../copies/copie-de-tache'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  DOSSIERS_REGENERABLES,
  viderLesDossiersRegenerables
} from './dossiers-regenerables-des-copies'
import { CALME_AVANT_MENAGE_MS, type FilDuMenage } from './menage-des-copies-de-fil'

/**
 * Seuls les dossiers compilés d'un fil au repos partent. Ce qui doit faire échouer : un travail non
 * publié touché, un fil actif vidé, un lien suivi, une app ouverte depuis la copie privée de ses fichiers.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const MAINTENANT = Date.now()
const racines: string[] = []
afterEach(() => {
  for (const racine of racines.splice(0)) supprimerArbre(racine)
})

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8' })

function ecrire(chemin: string, contenu: string): void {
  mkdirSync(dirname(chemin), { recursive: true })
  writeFileSync(chemin, contenu)
}

type Options = Partial<Parameters<typeof viderLesDossiersRegenerables>[0]> & { calme?: number }

async function copieCompilee(
  gitignore = 'out\n.autowin-data\nnode_modules\n',
  tache = 'conv-7'
): Promise<{
  racine: string
  copie: string
  passe: (options?: Options) => ReturnType<typeof viderLesDossiersRegenerables>
}> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-regenerables-'))
  racines.push(racine)
  const depot = join(racine, 'depot')
  mkdirSync(depot)
  git(depot, 'init', '-b', 'main')
  git(depot, 'config', 'user.name', 'Test')
  git(depot, 'config', 'user.email', 'test@example.invalid')
  ecrire(join(depot, 'src', 'a.ts'), 'publié\n')
  ecrire(join(depot, '.gitignore'), gitignore)
  git(depot, 'add', '-A')
  git(depot, 'commit', '-m', 'base')
  const ouverte = await ouvrirLaCopieDeTache({
    dossierDeDonnees: racine,
    depot,
    tache,
    sansDistant: true
  })
  if (!ouverte.ok) throw new Error(ouverte.raison)
  const copie = ouverte.chemin
  for (const dossier of DOSSIERS_REGENERABLES) ecrire(join(copie, dossier, 'x', 'f.js'), '12345')
  // Le travail non publié : une source modifiée, une nouvelle, et des données ignorées voisines.
  ecrire(join(copie, 'src', 'a.ts'), 'modifié\n')
  ecrire(join(copie, 'src', 'neuf.ts'), 'neuf\n')
  ecrire(join(copie, '.autowin-data', 'autowin-os', 'notes.json'), '{}')
  return {
    racine,
    copie,
    passe: ({ calme = CALME_AVANT_MENAGE_MS, ...options } = {}) => {
      const fil: FilDuMenage = {
        id: 'conv-7',
        projectPath: copie,
        copieDuFil: { chemin: copie },
        updatedAt: MAINTENANT - calme
      }
      return viderLesDossiersRegenerables({
        dossierDeDonnees: racine,
        depot,
        lireFils: () => [fil],
        occupe: () => false,
        maintenant: () => MAINTENANT,
        lireCommandes: async () => '',
        ...options
      })
    }
  }
}

const restants = (copie: string): string[] =>
  DOSSIERS_REGENERABLES.filter((dossier) => existsSync(join(copie, dossier)))

describe('viderLesDossiersRegenerables', () => {
  it('vide les trois dossiers d’un fil au repos et laisse son travail non publié intact', async () => {
    const { copie, passe } = await copieCompilee()
    const avant = git(copie, 'status', '--porcelain')
    const bilan = await passe()
    expect(bilan.echecs).toEqual([])
    expect(bilan.vides.map((vide) => vide.octets)).toEqual([5, 5, 5])
    expect(restants(copie)).toEqual([])
    expect(avant).toContain('src/neuf.ts')
    expect(git(copie, 'status', '--porcelain')).toBe(avant)
    expect(readFileSync(join(copie, 'src', 'a.ts'), 'utf8')).toBe('modifié\n')
    expect(existsSync(join(copie, '.autowin-data', 'autowin-os', 'notes.json'))).toBe(true)
    // Aucun reste de mise de côté : la passe suivante n'a rien à refaire.
    expect(await passe()).toEqual({ vides: [], gardees: [], echecs: [] })
  })

  const RETENUES: Array<[string, Options]> = [
    ['un tour ou un envoi est en cours', { occupe: () => true }],
    ['le fil est calme depuis moins d’une heure', { calme: CALME_AVANT_MENAGE_MS - 1 }],
    [
      'un programme tourne depuis la copie',
      { lireCommandes: async () => 'node "D:\\d\\copies-de-taches\\conv-7\\node_modules\\vite"' }
    ],
    ['les programmes ne se lisent pas', { lireCommandes: () => Promise.reject(new Error('délai')) }]
  ]
  it.each(RETENUES)('ne touche à rien quand %s', async (_cas, options) => {
    const { copie, passe } = await copieCompilee()
    const bilan = await passe(options)
    expect(bilan.vides).toEqual([])
    expect(bilan.gardees.length + bilan.echecs.length).toBe(1)
    expect(restants(copie)).toHaveLength(3)
  })

  it('un programme lancé depuis conv-70 ne retient pas conv-7', async () => {
    const { copie, passe } = await copieCompilee()
    await passe({ lireCommandes: async () => 'node D:/d/copies-de-taches/conv-70/x.js' })
    expect(restants(copie)).toEqual([])
  })

  it('s’arrête si le fil repart pendant la pesée', async () => {
    const { copie, passe } = await copieCompilee()
    let reparti = false
    await passe({
      occupe: () => reparti,
      runGit: async () => {
        reparti = true
        return ''
      }
    })
    expect(restants(copie)).toHaveLength(3)
  })

  it('garde un dossier « out » que git n’ignore pas', async () => {
    const { copie, passe } = await copieCompilee('.autowin-data\n')
    const bilan = await passe()
    expect(restants(copie)).toEqual(['out'])
    expect(bilan.gardees.map((g) => g.chemin)).toEqual([join(copie, 'out')])
  })

  it('ne suit pas un lien : sa cible reste pleine', async () => {
    const { racine, copie, passe } = await copieCompilee()
    supprimerArbre(join(copie, 'out'))
    ecrire(join(racine, 'ailleurs', 'precieux.txt'), 'x')
    symlinkSync(join(racine, 'ailleurs'), join(copie, 'out'), 'junction')
    await passe()
    expect(existsSync(join(racine, 'ailleurs', 'precieux.txt'))).toBe(true)
    expect(existsSync(join(copie, 'out'))).toBe(true)
  })

  it('laisse la copie d’un autre dépôt', async () => {
    const { racine, copie, passe } = await copieCompilee()
    const autre = join(racine, 'autre')
    mkdirSync(autre)
    git(autre, 'init')
    expect((await passe({ depot: autre })).vides).toEqual([])
    expect(restants(copie)).toHaveLength(3)
  })
})

describe('viderLesDossiersRegenerables — copies d’exécution', () => {
  const RUN = 'run-abc-1'
  type Fiche = ReturnType<
    NonNullable<Parameters<typeof viderLesDossiersRegenerables>[0]['executions']>['fiche']
  >
  const executions = (fiche: Fiche, vivant = false): Options => ({
    executions: { fiche: () => fiche, processusVivant: () => vivant },
    lireFils: () => []
  })
  const FINIE: Fiche = { verdict: 'green', publication: 'complete' }
  const copieDExecution = (): ReturnType<typeof copieCompilee> => copieCompilee(undefined, RUN)

  it.each<[string, Fiche]>([
    ['publiée', FINIE],
    ['en attente de rangement', { verdict: 'green', publication: 'cleanup-pending' }],
    ['rouge', { verdict: 'red', publication: 'not-requested' }]
  ])('vide une exécution %s et laisse ses sources', async (_cas, fiche) => {
    const { copie, passe } = await copieDExecution()
    const avant = git(copie, 'status', '--porcelain')
    const bilan = await passe(executions(fiche))
    expect(bilan.echecs).toEqual([])
    expect(bilan.vides).toHaveLength(3)
    expect(restants(copie)).toEqual([])
    expect(git(copie, 'status', '--porcelain')).toBe(avant)
  })

  it.each<[string, Options]>([
    ['son agent tourne encore, même déclarée finie', executions(FINIE, true)],
    ['elle n’a pas de verdict', executions({ verdict: 'running', publication: 'not-requested' })],
    ['elle est interrompue', executions({ verdict: 'interrupted', publication: 'not-requested' })],
    ['sa publication est bloquée', executions({ verdict: 'green', publication: 'blocked' })],
    ['elle s’intègre', executions({ verdict: 'green', publication: 'integrating' })],
    ['elle n’a pas de fiche', executions(undefined)],
    [
      'son fil travaille',
      { ...executions({ ...FINIE, conversationId: 'conv-9' }), occupe: (id) => id === 'conv-9' }
    ],
    [
      'son fil vient de finir',
      {
        ...executions({ ...FINIE, conversationId: 'conv-9' }),
        lireFils: () => [{ id: 'conv-9', updatedAt: MAINTENANT - 60_000 }]
      }
    ],
    ['l’état des exécutions n’est pas fourni', { lireFils: () => [] }]
  ])('ne touche à rien quand %s', async (_cas, options) => {
    const { copie, passe } = await copieDExecution()
    expect((await passe(options)).vides).toEqual([])
    expect(restants(copie)).toHaveLength(3)
  })

  it('ne touche à rien tant que son point de reprise existe', async () => {
    const { racine, copie, passe } = await copieDExecution()
    ecrire(join(racine, 'run-state', `${RUN}.json`), '{}')
    expect((await passe(executions(FINIE))).vides).toEqual([])
    expect(restants(copie)).toHaveLength(3)
  })

  it('vide une copie bloquée dont le lien git est mort : aucune reprise n’est plus possible', async () => {
    const { racine, copie, passe } = await copieDExecution()
    const lien = readFileSync(join(copie, '.git'), 'utf8')
      .replace(/^gitdir:\s*/u, '')
      .trim()
    renameSync(lien, join(racine, 'lien-retire'))
    const bilan = await passe(executions({ verdict: 'green', publication: 'blocked' }))
    expect(bilan.echecs).toEqual([])
    expect(restants(copie)).toEqual([])
    expect(readFileSync(join(copie, 'src', 'neuf.ts'), 'utf8')).toBe('neuf\n')
  })
})
