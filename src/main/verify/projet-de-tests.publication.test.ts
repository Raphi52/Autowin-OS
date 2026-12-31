import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { verifierCeQuiPart } from '../chat/chat-turn-publication'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { controlerAvantPublication, type PreuvesDePublication } from './controles-de-publication'

/**
 * LE CONTRÔLE APPLICABLE EST CELUI QUE LE PROJET DÉCLARE — avec le vrai lanceur.
 *
 * Vécu le 2026-12-15 : le contrôle d'envoi, devenu bloquant le matin même, supposait que tout projet
 * déclare vitest à sa racine. Un projet à écrans (`web/package.json`) : « le projet ne déclare pas vitest »,
 * alors que ses 1 186 tests étaient verts ; un jeu Godot (`npm test`) : « aucun test ciblable »,
 * trois fils sur trois. Aucun projet autre qu'Autowin ne pouvait plus rien envoyer.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS SI LE CORRECTIF EST FAUX : un test rouge dans `web/`
 * laissé passer, une suite déclarée rouge laissée passer, ou `web/node_modules` absent de la copie.
 */
vi.setConfig({ testTimeout: 180_000, hookTimeout: 60_000 })

const SAUT = String.fromCharCode(10)
const RACINE = realpathSync.native(mkdtempSync(join(tmpdir(), 'autowin-projet-tests-')))

function binLePlusProche(depart: string): string | undefined {
  for (let courant = depart; ; courant = dirname(courant)) {
    const candidat = join(courant, 'node_modules', '.bin')
    if (existsSync(candidat)) return candidat
    if (dirname(courant) === courant) return undefined
  }
}

beforeAll(() => {
  const bin = binLePlusProche(process.cwd())
  if (!bin) throw new Error(`node_modules/.bin introuvable depuis ${process.cwd()}`)
  if (!(process.env.PATH ?? '').split(delimiter).includes(bin))
    process.env.PATH = `${bin}${delimiter}${process.env.PATH ?? ''}`
})

const temporaires: string[] = []
afterEach(() => {
  for (const chemin of temporaires.splice(0)) {
    try {
      supprimerArbre(chemin)
    } catch {
      /* Windows relâche ses verrous en différé — le ménage n'est pas le verdict */
    }
  }
})

function depot(fichiers: Record<string, string>): string {
  mkdirSync(RACINE, { recursive: true })
  const repo = mkdtempSync(join(RACINE, 'repo-'))
  temporaires.push(repo)
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(repo, chemin)), { recursive: true })
    writeFileSync(join(repo, chemin), contenu, 'utf8')
  }
  const git = (...args: string[]): void => void execFileSync('git', args, { cwd: repo })
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 't@t')
  git('config', 'user.name', 'T')
  git('config', 'commit.gpgsign', 'false')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return repo
}

const bus = (repo: string): AppCommandBus =>
  new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)

/** Le chemin de fin de tour : copie propre, fichiers du tour posés dessus, tests, décision. */
const controler = (repo: string, fichiers: string[]): Promise<PreuvesDePublication> =>
  controlerAvantPublication(
    repo,
    fichiers,
    async () => ({ statut: 'sans-objet' }),
    () =>
      verifierCeQuiPart(repo, fichiers, (racine, liste) =>
        bus(racine).verifierAvantPublication(racine, liste)
      )
  )

/** Un projet mixte : du C# à la racine, les écrans et leurs tests dans `web/`. */
function depotAvecEcransDansWeb(): string {
  return depot({
    '.gitignore': `web/node_modules/${SAUT}`,
    'App.cs': `class App {}${SAUT}`,
    'web/package.json': JSON.stringify({ name: 'ecrans', scripts: { test: 'vitest run' } }),
    'web/src/ecran.ts': `export const titre = (): string => 'Accueil'${SAUT}`,
    // Le paquet n'existe que dans `web/node_modules`, hors de git : sans lien, ce test ne charge pas.
    'web/node_modules/paquet-du-projet/package.json': JSON.stringify({
      name: 'paquet-du-projet',
      type: 'module',
      main: 'index.js'
    }),
    'web/node_modules/paquet-du-projet/index.js': `export const attendu = 'Accueil'${SAUT}`,
    'web/src/ecran.test.ts': [
      "import { expect, it } from 'vitest'",
      "import { attendu } from 'paquet-du-projet'",
      "import { titre } from './ecran'",
      "it('nomme le carnet', () => expect(titre()).toBe(attendu))",
      ''
    ].join(SAUT)
  })
}

describe('un projet dont les tests ne sont pas à la racine', () => {
  it('rejoue les tests de `web/` et laisse partir un écran sain (refus de conv-2580)', async () => {
    const repo = depotAvecEcransDansWeb()
    writeFileSync(
      join(repo, 'web/src/ecran.ts'),
      `// retouche${SAUT}export const titre = (): string => 'Accueil'${SAUT}`,
      'utf8'
    )

    const preuves = await controler(repo, ['web/src/ecran.ts'])

    expect(preuves.refus).toBeUndefined()
    expect(preuves.verification).toMatchObject({ statut: 'vert', testsJoues: 1 })
    // Les paquets du projet survivent au retrait de la copie : le lien est retiré, jamais suivi.
    expect(existsSync(join(repo, 'web/node_modules/paquet-du-projet/index.js'))).toBe(true)
  })

  it('RETIENT un écran qui casse un test de `web/`, et nomme ce test', async () => {
    const repo = depotAvecEcransDansWeb()
    writeFileSync(
      join(repo, 'web/src/ecran.ts'),
      `export const titre = (): string => 'Autre'${SAUT}`,
      'utf8'
    )

    const preuves = await controler(repo, ['web/src/ecran.ts'])

    expect(preuves.refus).toContain('web/src/ecran.test.ts')
    expect(preuves.verification).toMatchObject({
      statut: 'echec',
      testsEnEchec: ['web/src/ecran.test.ts']
    })
  })

  it('publie le C# qu’aucun test ne couvre avec l’écran vérifié, et le NOMME', async () => {
    const repo = depotAvecEcransDansWeb()
    writeFileSync(join(repo, 'App.cs'), `class App { int A; }${SAUT}`, 'utf8')
    writeFileSync(
      join(repo, 'web/src/ecran.ts'),
      `// retouche${SAUT}export const titre = (): string => 'Accueil'${SAUT}`,
      'utf8'
    )

    const preuves = await controler(repo, ['App.cs', 'web/src/ecran.ts'])

    expect(preuves.refus).toBeUndefined()
    expect(preuves.verification).toMatchObject({ statut: 'vert', sansTest: ['App.cs'] })
  })
})

describe('un projet qui ne teste pas avec vitest', () => {
  const avecSuite = (code: number, dit = ''): string =>
    depot({
      'package.json': JSON.stringify({ scripts: { test: 'node suite.cjs' } }),
      'suite.cjs': `console.log(${JSON.stringify(dit)})${SAUT}process.exitCode = ${code}${SAUT}`,
      'tests/test_jeu.gd': `extends Node${SAUT}`,
      'jeu.gd': `extends Node${SAUT}`
    })

  it('joue la suite que le projet déclare, et publie si elle est verte (refus de conv-2584)', async () => {
    const repo = avecSuite(0)
    writeFileSync(join(repo, 'jeu.gd'), `extends Node2D${SAUT}`, 'utf8')

    const preuves = await controler(repo, ['jeu.gd'])

    expect(preuves.refus).toBeUndefined()
    expect(preuves.verification).toMatchObject({
      statut: 'vert',
      commande: 'npm test',
      suiteDuProjet: true
    })
  })

  // conv-603, 31/12/2026 : « code de sortie 1 » seul, trois refus de suite sans qu'un test soit nommé.
  it('NOMME les tests que la suite dit rouges, et eux seuls', async () => {
    const dit =
      '  ok ROUGE vif\n  ROUGE tests/test_jeu.gd 2/3\n  ROUGE tests/absent.gd\nBANC : 1 raté.'
    const repo = avecSuite(1, dit)
    writeFileSync(join(repo, 'jeu.gd'), `extends Node2D${SAUT}`, 'utf8')

    const preuves = await controler(repo, ['jeu.gd'])

    expect(preuves.verification).toMatchObject({
      statut: 'echec',
      testsEnEchec: ['tests/test_jeu.gd']
    })
  })

  it('RETIENT le travail quand la suite déclarée est rouge', async () => {
    const repo = avecSuite(1)
    writeFileSync(join(repo, 'jeu.gd'), `extends Node2D${SAUT}`, 'utf8')

    const preuves = await controler(repo, ['jeu.gd'])

    expect(preuves.refus).toContain('npm test')
    expect(preuves.verification?.statut).toBe('echec')
  })

  it('sans aucun test déclaré, le contrôle est sans objet et le dit', async () => {
    const repo = depot({ 'App.cs': `class App {}${SAUT}` })
    writeFileSync(join(repo, 'App.cs'), `class App { int A; }${SAUT}`, 'utf8')

    const preuves = await controler(repo, ['App.cs'])

    expect(preuves.refus).toBeUndefined()
    expect(preuves.verification).toMatchObject({ statut: 'sans-objet', sansTest: ['App.cs'] })
  })
})

describe('`verify` dans un projet dont les tests sont dans `web/`', () => {
  it('joue le test nommé depuis la racine du dépôt au lieu de refuser', async () => {
    const repo = depotAvecEcransDansWeb()

    const resultat = await bus(repo).runVerifyAt(repo, undefined, 'web/src/ecran.test.ts')

    expect(resultat).toMatchObject({ allowed: true, ok: true, exitCode: 0 })
    expect(resultat.output).toContain('ecran.test.ts')
  })

  it('sans cible, joue la suite du seul projet qui en déclare une', async () => {
    const repo = depotAvecEcransDansWeb()

    expect(await bus(repo).runVerifyAt(repo)).toMatchObject({ allowed: true, ok: true })
  })
})
