import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DOSSIERS_REGENERABLES,
  viderLesDossiersRegenerables
} from './dossiers-regenerables-des-copies'
import { CALME_AVANT_MENAGE_MS } from './menage-des-copies-de-fil'

const suppressions = vi.hoisted(() => [] as string[])
vi.mock('../fichiers/fs-supprimer', async (vrai) => {
  const reel = await vrai<typeof import('../fichiers/fs-supprimer')>()
  return {
    ...reel,
    supprimerArbreAsync: (chemin: string) => {
      suppressions.push(chemin)
      return reel.supprimerArbreAsync(chemin)
    }
  }
})

/**
 * Ce que le ménage des dossiers compilés garde, efface et rapporte, sans git ni vrai disque
 * (`scripts/defauts-injectes.mjs`, controle-8). Le vrai dépôt : `dossiers-regenerables-des-copies.test.ts`.
 */
const MAINTENANT = 1_800_000_000_000
const RETENUE = '.autowin-data/a-vider'
const racines: string[] = []
afterEach(() => {
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})

type Entree = Parameters<typeof viderLesDossiersRegenerables>[0]
type Executions = NonNullable<Entree['executions']>

const ecrire = (chemin: string, contenu: string): void => {
  mkdirSync(dirname(chemin), { recursive: true })
  writeFileSync(chemin, contenu)
}

function banc(): {
  depot: string
  copies: string
  copie: (nom: string, options?: { lienMort?: boolean }) => string
  passe: (options?: Partial<Entree>) => ReturnType<typeof viderLesDossiersRegenerables>
  appels: Array<{ args: readonly string[]; ou: string }>
} {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-regenerables-'))
  racines.push(racine)
  const depot = join(racine, 'depot')
  const copies = join(racine, 'copies-de-taches')
  mkdirSync(join(depot, '.git', 'worktrees'), { recursive: true })
  const appels: Array<{ args: readonly string[]; ou: string }> = []
  return {
    depot,
    copies,
    appels,
    copie: (nom, { lienMort = false } = {}) => {
      const copie = join(copies, nom)
      const lien = join(depot, '.git', 'worktrees', nom)
      if (!lienMort) mkdirSync(lien, { recursive: true })
      ecrire(join(copie, '.git'), `gitdir: ${lien}\n`)
      for (const dossier of DOSSIERS_REGENERABLES) {
        ecrire(join(copie, dossier, 'a.js'), '123')
        ecrire(join(copie, dossier, 'x', 'b.js'), '4567')
      }
      return copie
    },
    passe: (options = {}) =>
      viderLesDossiersRegenerables({
        dossierDeDonnees: racine,
        depot,
        lireFils: () => [
          {
            id: 'conv-7',
            projectPath: join(copies, 'conv-7'),
            updatedAt: 0,
            copieDuFil: { chemin: join(copies, 'conv-7') }
          }
        ],
        occupe: () => false,
        maintenant: () => MAINTENANT,
        lireCommandes: async () => '',
        runGit: async (args, ou) => {
          appels.push({ args, ou })
          return ''
        },
        ...options
      })
  }
}
const restants = (copie: string): string[] =>
  DOSSIERS_REGENERABLES.filter((dossier) => existsSync(join(copie, dossier)))

describe('une copie dont l’état ne se lit pas', () => {
  it.each([
    ['à chaque lecture', Infinity],
    ['une seule fois', 1]
  ])('est gardée entière, et la raison est dite : %s', async (_cas, ratees) => {
    const b = banc()
    const copie = b.copie('conv-7')
    let lectures = 0
    const bilan = await b.passe({
      occupe: () => {
        if (++lectures <= ratees) throw new Error('fils illisibles')
        return false
      }
    })
    expect(bilan).toEqual({
      vides: [],
      gardees: [{ chemin: copie, raison: 'état non lu : fils illisibles' }],
      echecs: []
    })
    expect(restants(copie)).toHaveLength(3)
    expect(b.appels).toEqual([])
  })

  it('n’empêche pas de vider la copie suivante', async () => {
    const b = banc()
    const executions: Executions = {
      fiche: () => ({ verdict: 'green', publication: 'complete' }),
      processusVivant: () => false
    }
    const illisible = b.copie('conv-7')
    const finie = b.copie('run-abc-1')
    const bilan = await b.passe({
      executions,
      occupe: () => {
        throw new Error('fils illisibles')
      }
    })
    expect(bilan.gardees.map((g) => g.chemin)).toEqual([illisible])
    expect(restants(illisible)).toHaveLength(3)
    expect(restants(finie)).toEqual([])
  })
})

describe('ce que le bilan rapporte', () => {
  it('nomme chaque dossier vidé et son poids, sous-dossiers compris', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    expect(await b.passe()).toEqual({
      vides: DOSSIERS_REGENERABLES.map((d) => ({ chemin: join(copie, d), octets: 7 })),
      gardees: [],
      echecs: []
    })
    expect(readdirSync(copie).sort()).toEqual(['.autowin-data', '.git'])
    expect(existsSync(join(copie, RETENUE))).toBe(false)
  })

  it('aucune copie : un bilan vide, sans demander les programmes', async () => {
    const lireCommandes = async (): Promise<string> => {
      throw new Error('appelé pour rien')
    }
    const b = banc()
    expect(await b.passe({ lireCommandes })).toEqual({ vides: [], gardees: [], echecs: [] })
    mkdirSync(join(b.copies, 'conv-7', 'src'), { recursive: true })
    expect(await b.passe({ lireCommandes })).toEqual({ vides: [], gardees: [], echecs: [] })
  })

  it('la liste des copies illisible est un échec nommé', async () => {
    const b = banc()
    ecrire(b.copies, 'un fichier à la place du dossier')
    expect(await b.passe()).toEqual({
      vides: [],
      gardees: [],
      echecs: [{ chemin: b.copies, raison: expect.stringContaining('ENOTDIR') }]
    })
  })

  it('les programmes illisibles arrêtent la passe, raison dite, rien d’effacé', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    const bilan = await b.passe({ lireCommandes: () => Promise.reject(new Error('délai')) })
    expect(bilan).toEqual({
      vides: [],
      gardees: [],
      echecs: [{ chemin: b.copies, raison: 'programmes non lus : délai' }]
    })
    expect(restants(copie)).toHaveLength(3)
  })

  it('git en panne sur un dossier : ce dossier reste, les autres partent', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    const bilan = await b.passe({
      runGit: async (args) => {
        if (args.at(-1) === 'out') throw new Error('git en panne')
        return '\n'
      }
    })
    expect(bilan.echecs).toEqual([{ chemin: join(copie, 'out'), raison: 'git en panne' }])
    expect(bilan.vides.map((v) => v.chemin)).toEqual(
      DOSSIERS_REGENERABLES.slice(1).map((d) => join(copie, d))
    )
    expect(restants(copie)).toEqual(['out'])
  })

  it('un dossier qui porte du travail est gardé et nommé', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    const bilan = await b.passe({
      runGit: async (args) => (args.at(-1) === 'out' ? 'out/a.js\n' : '')
    })
    expect(bilan.gardees).toEqual([
      { chemin: join(copie, 'out'), raison: 'il porte des fichiers que git n’ignore pas' }
    ])
    expect(restants(copie)).toEqual(['out'])
  })
})

describe('ce qui peut changer pendant la passe', () => {
  it('le fil repart après le premier dossier : la copie est rapportée une fois, le reste ne bouge plus', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    let reparti = false
    const bilan = await b.passe({
      occupe: () => reparti,
      runGit: async (args) => {
        reparti = args.at(-1) !== 'out'
        return ''
      }
    })
    expect(bilan.vides.map((v) => v.chemin)).toEqual([join(copie, 'out')])
    expect(bilan.gardees).toEqual([
      { chemin: copie, raison: 'conv-7 a un tour ou un envoi en cours' }
    ])
    expect(restants(copie)).toEqual(DOSSIERS_REGENERABLES.slice(1))
  })

  it('un reste d’une passe coupée part aussi, sans être mis de côté une seconde fois', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    for (const dossier of DOSSIERS_REGENERABLES)
      rmSync(join(copie, dossier), { recursive: true, force: true })
    ecrire(join(copie, RETENUE, 'out-1', 'a.js'), '12')
    expect(await b.passe()).toEqual({
      vides: [{ chemin: join(copie, RETENUE), octets: 2 }],
      gardees: [],
      echecs: []
    })
    expect(existsSync(join(copie, RETENUE))).toBe(false)
  })
})

describe('qui répond pour git', () => {
  it('la copie quand son lien est vivant, le dépôt avec les règles de la copie quand il est mort', async () => {
    const b = banc()
    const executions: Executions = {
      fiche: () => ({ verdict: 'green', publication: 'blocked' }),
      processusVivant: () => false
    }
    const vivante = b.copie('conv-7')
    const morte = b.copie('run-abc-1', { lienMort: true })
    await b.passe({ executions })
    const demande = ['ls-files', '--cached', '--others', '--exclude-standard', '--', 'out']
    expect(b.appels.filter((a) => a.args.at(-1) === 'out')).toEqual([
      { args: demande, ou: vivante },
      {
        args: [`--git-dir=${join(b.depot, '.git')}`, `--work-tree=${morte}`, ...demande],
        ou: morte
      }
    ])
  })
})

describe('une copie d’exécution', () => {
  const passeDe = async (
    executions: Partial<Executions>,
    options: Partial<Entree> = {}
  ): Promise<string | undefined> => {
    const b = banc()
    const copie = b.copie('run-abc-1')
    const bilan = await b.passe({
      lireFils: () => [],
      executions: {
        fiche: () => ({ verdict: 'green', publication: 'complete' }),
        processusVivant: () => false,
        ...executions
      },
      ...options
    })
    expect(bilan.echecs).toEqual([])
    expect(restants(copie)).toHaveLength(bilan.gardees.length ? 3 : 0)
    return bilan.gardees[0]?.raison
  }
  const fiche = (champs: object): Partial<Executions> => ({
    fiche: () => ({ verdict: 'green', publication: 'complete', ...champs }) as never
  })

  it('reste, et dit pourquoi', async () => {
    expect(await passeDe({ processusVivant: () => true })).toBe('son agent tourne encore')
    expect(await passeDe({ fiche: () => undefined })).toMatch(/^aucune fiche/)
    expect(await passeDe(fiche({ verdict: 'running' }))).toBe('verdict « running »')
    expect(await passeDe(fiche({ publication: 'blocked' }))).toBe('publication « blocked »')
    expect(await passeDe(fiche({ conversationId: 'conv-9' }), { occupe: () => true })).toBe(
      'conv-9 a un tour ou un envoi en cours'
    )
  })

  it('son fil est fini à la limite du calme, pas une milliseconde avant ; un fil supprimé ne la retient pas', async () => {
    const calmeDepuis = (ms: number): Partial<Entree> => ({
      lireFils: () => [{ id: 'conv-9', updatedAt: MAINTENANT - ms }]
    })
    const deConv9 = fiche({ conversationId: 'conv-9' })
    expect(await passeDe(deConv9, calmeDepuis(CALME_AVANT_MENAGE_MS))).toBeUndefined()
    expect(await passeDe(deConv9, calmeDepuis(CALME_AVANT_MENAGE_MS - 1))).toBe(
      'conv-9 n’est pas fini'
    )
    expect(await passeDe(deConv9)).toBeUndefined()
    expect(await passeDe(fiche({}))).toBeUndefined()
  })
})

describe('une suppression peut être coupée à tout moment', () => {
  it('le dossier quitte donc sa place avant d’être vidé, et la retenue se vide sur place', async () => {
    const b = banc()
    const copie = b.copie('conv-7')
    const retenue = join(copie, RETENUE)
    ecrire(join(retenue, 'out-1', 'reste.js'), '12')
    suppressions.length = 0
    const bilan = await b.passe()
    expect(bilan.echecs).toEqual([])
    expect(suppressions).toHaveLength(DOSSIERS_REGENERABLES.length + 1)
    // Un tour qui démarre pendant l’effacement ne doit jamais trouver un `out/` à moitié vide.
    for (const dossier of DOSSIERS_REGENERABLES)
      expect(suppressions).not.toContain(join(copie, dossier))
    expect(suppressions.filter((chemin) => dirname(chemin) === retenue)).toHaveLength(
      DOSSIERS_REGENERABLES.length
    )
    expect(suppressions.at(-1)).toBe(retenue)
  })
})
