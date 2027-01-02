import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import { controlerRetourDuLot } from '../chat/controle-lot-direct'
import { AppCommandBus } from '../commands/commands'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import type { AutoCloseReport, VerificationAvantPublication } from '../runs/run-autoclose'
import {
  appelUnique,
  appels,
  chercher,
  lireLeCode,
  option
} from '../app/structure-du-code.test-helpers'
import { controleurCommunDUnArbre } from '../store/controle-de-la-fusion-du-run'
import { controlerAvantPublication } from './controles-de-publication'

/**
 * Un projet sans vitest déclare ses tests ciblés (`test:cibles`) : un lot de plan les joue, tout autre
 * envoi garde la suite entière. Vrai lanceur, vrai coordinateur.
 */
vi.setConfig({ testTimeout: 180_000 })

const RACINE = realpathSync.native(mkdtempSync(join(tmpdir(), 'autowin-tests-cibles-')))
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

/** `x.gd` est couvert par `tests/test_x.gd` ; un test qui contient ROUGE échoue. */
const COMMANDE_CIBLEE = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
const [liste, rapport] = process.argv.slice(2)
const couvertures = {}
const enEchec = []
for (const f of readFileSync(liste, 'utf8').split('\\n').filter(Boolean)) {
  const test = 'tests/test_' + f.split('/').pop()
  couvertures[f] = f.endsWith('.gd') && existsSync(test) ? [test] : []
  if (couvertures[f].length && readFileSync(test, 'utf8').includes('ROUGE')) enEchec.push(test)
}
writeFileSync(rapport, JSON.stringify({ couvertures, enEchec }))
process.exit(enEchec.length ? 1 : 0)
`

const git = (repo: string, ...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim()

function depot(scripts: Record<string, string>, extra: Record<string, string> = {}): string {
  mkdirSync(RACINE, { recursive: true })
  const repo = mkdtempSync(join(RACINE, 'repo-'))
  temporaires.push(repo)
  const fichiers = {
    'package.json': JSON.stringify({ private: true, scripts }),
    'cibles.mjs': COMMANDE_CIBLEE,
    'jeu.gd': 'extends Node\n',
    'image.png': 'avant',
    'tests/test_jeu.gd': 'vert\n',
    ...extra
  }
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    mkdirSync(dirname(join(repo, chemin)), { recursive: true })
    writeFileSync(join(repo, chemin), contenu, 'utf8')
  }
  git(repo, 'init', '-q', '-b', 'main')
  git(repo, 'config', 'user.email', 't@t')
  git(repo, 'config', 'user.name', 'T')
  git(repo, 'config', 'commit.gpgsign', 'false')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'base')
  return repo
}

const SUITE = 'node -e "process.exit(0)"'
const CIBLES = 'node cibles.mjs'
const declarant = (extra: Record<string, string> = {}, cibles = CIBLES): string =>
  depot({ test: SUITE, 'test:cibles': cibles }, extra)

async function banc(repo: string, lotEnPlus: object = {}) {
  let contenu = ''
  const fils = ['fil-lot', 'fil-voisin']
  const bus = new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)
  const plans = new CoordinateurDesPlans({
    creerFil: () => fils.shift()!,
    tourActif: () => false,
    existe: () => true,
    ecrire: () => undefined,
    lancer: async () => ({ ok: true, turnId: 'tour' }),
    dossierDeBranche: () => repo,
    ouvrirBranche: async () => ({ ok: true }),
    stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
    jugerPlan: async () => ({ ok: true, detail: 'ok' })
  })
  await plans.outil('chef', {
    plan: {
      lots: [
        {
          titre: 'Un lot',
          demande: 'Change le jeu',
          critere: 'Le jeu garde ses tests verts après.',
          ...lotEnPlus
        },
        {
          titre: 'Son voisin',
          demande: 'Change le menu',
          critere: 'Le menu garde ses tests verts après.'
        }
      ]
    }
  })
  bus.plansDeLots = plans
  return { bus, plans, lot: (): PlanDeLots['lots'][number] => plans.plans()[0].lots[0] }
}

const retour = (verification: VerificationAvantPublication) =>
  controlerRetourDuLot(
    { ok: true } as never,
    Promise.resolve({
      project: { status: 'committed', chemins: ['x'] },
      verification
    } as unknown as AutoCloseReport),
    async () => verification
  )

describe('tests ciblés déclarés par un projet sans vitest', () => {
  it('un lot de plan joue les tests ciblés, pas la suite entière', async () => {
    const repo = declarant()
    const { bus, lot } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
    expect(v).toMatchObject({
      statut: 'vert',
      commande: 'npm run test:cibles',
      testsJoues: 1,
      testsCibles: true
    })
    expect(v).not.toHaveProperty('suiteDuProjet')
    expect(lot().controle).toEqual({ suiteEntiere: false })
    expect(await retour(v)).toMatchObject({ orchestrationReussie: true })
  })

  it.each([
    ['sans fil', undefined],
    ['fil hors plan', ['autre-fil']],
    ['fil chef', ['chef']],
    ['groupe où un seul est un lot', ['fil-lot', 'autre-fil']],
    ['liste vide', []]
  ])('un envoi hors plan garde la suite entière (%s)', async (_, fils) => {
    const repo = declarant()
    const { bus } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], fils)
    expect(v).toMatchObject({ statut: 'vert', commande: 'npm test', suiteDuProjet: true })
  })

  it('un lot à branche garde la suite entière : la suite de fin de plan ne verra pas sa branche', async () => {
    const repo = declarant()
    const { bus } = await banc(repo, { branche: 'feature/a', base: 'main' })
    const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
    expect(v).toMatchObject({ commande: 'npm test', suiteDuProjet: true })
  })

  it('un lot d’un projet sans déclaration garde la suite entière, et le plan le note', async () => {
    const repo = depot({ test: SUITE })
    const { bus, lot } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['image.png'], ['fil-lot'])
    expect(v).toMatchObject({ statut: 'vert', commande: 'npm test', suiteDuProjet: true })
    expect(lot().controle).toEqual({ suiteEntiere: true })
  })

  it('un fichier non couvert est nommé et noté, sans échec ni réveil', async () => {
    const repo = declarant()
    const { bus, lot } = await banc(repo)
    const mixte = await bus.verifierAvantPublication(repo, ['jeu.gd', 'image.png'], ['fil-lot'])
    expect(mixte).toMatchObject({
      statut: 'vert',
      testsJoues: 1,
      sansTest: ['image.png'],
      aLaSuiteComplete: ['image.png']
    })
    expect(await retour(mixte)).toMatchObject({ orchestrationReussie: true })

    const seule = await bus.verifierAvantPublication(repo, ['image.png'], ['fil-lot'])
    expect(seule).toMatchObject({
      statut: 'sans-objet',
      raison: expect.stringMatching(/image\.png.*fin de plan/),
      sansTest: ['image.png'],
      aLaSuiteComplete: ['image.png']
    })
    expect(await retour(seule)).toMatchObject({ orchestrationReussie: true })
    expect(lot().controle).toEqual({ suiteEntiere: false, nonCouverts: ['image.png'] })
    const envoi = await controlerAvantPublication(
      repo,
      ['image.png'],
      async () => ({ statut: 'sans-objet' }),
      async () => seule
    )
    expect(envoi.refus).toBeUndefined()
  })

  it('un fichier sans test que rien ne reporte ne prouve toujours pas le lot', async () => {
    const v = {
      statut: 'vert',
      commande: 'x',
      testsJoues: 1,
      sansTest: ['a.png', 'b.png'],
      aLaSuiteComplete: ['a.png']
    } as const
    expect(await retour(v as never)).toMatchObject({ orchestrationReussie: false })
  })

  it('un test ciblé rouge retient l’envoi et porte son nom', async () => {
    const repo = declarant({ 'tests/test_jeu.gd': 'ROUGE\n' })
    const { bus, lot } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
    expect(v).toMatchObject({ statut: 'echec', testsEnEchec: ['tests/test_jeu.gd'] })
    expect(lot().controle).toBeUndefined()
  })

  it.each([
    ['aucun rapport', 'process.exit(0)', 'non-verifie'],
    ['rapport illisible', `writeFileSync(process.argv[3], '{')`, 'non-verifie'],
    [
      'code 0 avec un test déclaré en échec',
      `writeFileSync(process.argv[3], JSON.stringify({ couvertures: { 'jeu.gd': ['tests/test_jeu.gd'] }, enEchec: readFileSync('jeu.gd', 'utf8').includes('casse') ? ['tests/test_jeu.gd'] : [] }))`,
      'echec'
    ],
    [
      'un test cité qui n’existe pas',
      `writeFileSync(process.argv[3], JSON.stringify({ couvertures: { 'jeu.gd': ['tests/fantome.gd'] } }))`,
      'sans-objet'
    ],
    ['un fichier oublié', `writeFileSync(process.argv[3], '{"couvertures":{}}')`, 'sans-objet'],
    ['code 3', 'process.exit(3)', 'echec']
  ])('ne devient jamais un vert : %s', async (_, corps, statut) => {
    const repo = declarant({
      'cibles.mjs': `import { readFileSync, writeFileSync } from 'node:fs'\n${corps}\n`
    })
    // Le lot casse le jeu : un échec que la base aurait déjà ne lui serait pas imputé.
    writeFileSync(join(repo, 'jeu.gd'), 'casse\n')
    const { bus } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
    expect(v.statut).toBe(statut)
  })

  it.each([
    ['rien d’écrit', '', 'non-verifie'],
    ['un échec affiché', `console.log('not ok 1 - tests/test_jeu.gd')`, 'echec'],
    [
      'un échec déjà au rapport',
      `writeFileSync(process.argv[3], '{"couvertures":{},"enEchec":["tests/test_jeu.gd"]}')`,
      'echec'
    ],
    [
      'un rapport sans échec ne prouve rien',
      `writeFileSync(process.argv[3], '{"couvertures":{"jeu.gd":["tests/test_jeu.gd"]}}')`,
      'non-verifie'
    ]
  ])('tests ciblés coupés par le temps, %s', async (_, corps, statut) => {
    vi.stubEnv('AUTOWIN_VERIFY_TIMEOUT_MS', '15000')
    try {
      const repo = declarant({
        'cibles.mjs': `import { writeFileSync } from 'node:fs'\n${corps}\nsetTimeout(() => {}, 60000)\n`
      })
      const { bus } = await banc(repo)
      const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
      expect(v.statut).toBe(statut)
      if (v.statut === 'echec') expect(v.testsEnEchec).toEqual(['tests/test_jeu.gd'])
      if (v.statut === 'non-verifie') expect(v.raison).toContain('aucun test en échec')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('tests ciblés d’un lot qui avancent : ils finissent au-delà de l’ancienne limite fixe', async () => {
    vi.stubEnv('AUTOWIN_VERIFY_TIMEOUT_MS', '20000')
    try {
      const repo = declarant({
        'cibles.mjs': `import { writeFileSync } from 'node:fs'
let ligne = 0
const avance = setInterval(() => {
  console.log('test ' + ++ligne)
  if (ligne < 50) return
  clearInterval(avance)
  writeFileSync(process.argv[3], '{"couvertures":{"jeu.gd":["tests/test_jeu.gd"]}}')
}, 500)
`
      })
      const { bus } = await banc(repo)
      const v = await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
      expect(v, JSON.stringify(v)).toMatchObject({ statut: 'vert', testsCibles: true })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('leurs bornes par défaut : 20 min de silence, 90 min en tout', async () => {
    const repo = declarant()
    const { bus } = await banc(repo)
    const lancer = vi.spyOn(bus, 'spawnVerify')
    await bus.verifierAvantPublication(repo, ['jeu.gd'], ['fil-lot'])
    expect(lancer.mock.calls.map((appel) => appel.at(-1))).toEqual([
      { silenceMs: 20 * 60_000, totalMs: 90 * 60_000 }
    ])
  })

  it('un dépôt vitest qui porterait ce script garde ses tests concernés', async () => {
    const repo = depot({ test: 'vitest run', 'test:cibles': 'node -e "process.exit(1)"' })
    const { bus } = await banc(repo)
    const v = await bus.verifierAvantPublication(repo, ['image.png'], ['fil-lot'])
    expect(v).toMatchObject({ statut: 'sans-objet', sansTest: ['image.png'] })
    expect(v).not.toHaveProperty('aLaSuiteComplete')
  })

  it('la fin d’un run transmet le fil jusqu’au choix des tests', async () => {
    const repo = declarant()
    const { bus } = await banc(repo)
    writeFileSync(join(repo, 'jeu.gd'), 'extends Node2D\n')
    git(repo, 'add', '-A')
    const arbre = git(repo, 'write-tree')
    const vus: unknown[] = []
    const controler = controleurCommunDUnArbre({
      typer: (async () => ({ code: 0, sortie: '' })) as never,
      verifier: async (racine, fichiers, fils) => {
        const v = await bus.verifierAvantPublication(racine, fichiers, fils)
        vus.push(v)
        return v
      }
    })
    const base = git(repo, 'rev-parse', 'HEAD')
    const entree = { repo, base, arbre, fichiers: ['jeu.gd'] }
    expect(await controler({ ...entree, fils: ['fil-lot'] })).toEqual({ statut: 'vert' })
    expect(await controler(entree)).toEqual({ statut: 'vert' })
    expect(vus).toMatchObject([{ testsCibles: true }, { suiteDuProjet: true }])
  })
})

/**
 * Les branchements qu'aucun test n'exécute : sans eux, tout ce qui précède est vert et l'app joue toujours
 * la suite entière. Les autres sont joués : `ipc/chat-tour.deroule.test.ts`, `ipc/chat-menage.test.ts` et
 * `ipc/chat-plans-et-taches.test.ts`.
 */
describe('branchements de l’app', () => {
  it('le contrôle d’une fusion transmet les fils et le signal d’arrêt à la vérification', () => {
    const verifier = option(
      appelUnique(lireLeCode('src/main/index.ts'), 'controleurCommunDUnArbre'),
      'verifier'
    ) as ts.ArrowFunction
    const recus = verifier.parameters.map((p) => p.name.getText())
    const appel = appelUnique(verifier, 'bus.verifierAvantPublication')
    expect(recus).toHaveLength(4)
    expect(appel.arguments!.map((a) => a.getText())).toEqual(recus)
  })

  it('le contrôle d’un run connaît les fils du run', () => {
    const lectures = chercher(lireLeCode('src/main/app/os.ts'), ts.isPropertyAssignment).filter(
      (p) => p.name.getText() === 'filsDuRun'
    )
    expect(lectures).toHaveLength(1)
    expect(appels(lectures[0]!, '<ThisKeyword>.filsDuRun')).toHaveLength(1)
  })
})
