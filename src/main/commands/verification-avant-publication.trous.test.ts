import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VuePlanDeLots } from '../../shared/plan-de-lots-contrats'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { comparerALaBase } from '../git/comparaison-a-la-base'
import type { AppCommandBus } from './commands'
import type { MesureVerifiee } from './publication'
import {
  baselineAvantEdition,
  mesurerAvecRapport,
  verifierAvantPublication
} from './verification-avant-publication'
import { VERIFY_TIMEOUT_MS } from './verify-command'

/**
 * Le contrôle d'avant publication, sans lancer de test : ce que chaque issue d'un lancement devient.
 * Un lancement mort, coupé ou vide ne doit jamais se lire comme un vert.
 */

const citants = vi.hoisted(() => ({ de: (_motif: string): string[] | undefined => [] }))
vi.mock('../git/comparaison-a-la-base', () => ({ comparerALaBase: vi.fn() }))
vi.mock('../git/git-read-main', () => ({
  readTestsCitant: vi.fn(async (_repo: string, motif: string) => citants.de(motif))
}))

const VITEST = { scripts: { test: 'vitest run' } }
let repo: string
beforeEach(() => {
  vi.stubEnv('AUTOWIN_VERIFY_TIMEOUT_MS', '')
  repo = mkdtempSync(join(tmpdir(), 'autowin-trous-verif-'))
  citants.de = () => []
  vi.mocked(comparerALaBase).mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  supprimerArbre(repo)
})

const ecrire = (chemin: string, contenu: string | object = ''): void => {
  mkdirSync(dirname(join(repo, chemin)), { recursive: true })
  writeFileSync(join(repo, chemin), typeof contenu === 'string' ? contenu : JSON.stringify(contenu))
}

type Etat = 'rouge' | 'vert' | 'saute'
const STATUT = { rouge: 'failed', vert: 'passed', saute: 'skipped' } as const
const rapport = (suites: Record<string, Etat>): string => {
  const rouges = Object.values(suites).filter((etat) => etat === 'rouge').length
  return JSON.stringify({
    success: rouges === 0,
    numTotalTests: Object.keys(suites).length,
    numFailedTests: rouges,
    numFailedTestSuites: rouges,
    testResults: Object.entries(suites).map(([suite, etat]) => ({
      name: join(repo, suite),
      status: etat === 'rouge' ? 'failed' : 'passed',
      assertionResults: [
        {
          status: STATUT[etat],
          fullName: 'cas',
          failureMessages: etat === 'rouge' ? ['Error: rouge'] : []
        }
      ]
    }))
  })
}
const mesure = (sur: Partial<MesureVerifiee> = {}): MesureVerifiee => ({
  allowed: true,
  ok: true,
  exitCode: 0,
  command: 'vitest',
  output: '',
  parPortee: true,
  ...sur
})
const joue = (suites: Record<string, Etat>, sur: Partial<MesureVerifiee> = {}): MesureVerifiee => {
  const ok = !Object.values(suites).includes('rouge')
  return mesure({ ok, exitCode: ok ? 0 : 1, rapport: rapport(suites), ...sur })
}

function bus(...mesures: MesureVerifiee[]) {
  const mesurer = vi.fn(async (..._args: unknown[]) => {
    const suivante = mesures.shift()
    if (!suivante) throw new Error('lancement en trop')
    return suivante
  })
  return { mesurerAvecRapport: mesurer } as unknown as AppCommandBus & {
    mesurerAvecRapport: typeof mesurer
  }
}
const A = 'src/a.test.ts'
const B = 'src/b.test.ts'

describe('quels tests jugent ce qui part', () => {
  it('une recherche qui n’aboutit pas n’est pas « aucun test »', async () => {
    ecrire('package.json', VITEST)
    citants.de = () => undefined
    expect(await verifierAvantPublication(bus(), repo, ['src/a.ts', 'src/b.ts'])).toEqual({
      statut: 'non-verifie',
      raison: 'recherche des tests impossible pour src/a.ts, src/b.ts'
    })
  })

  it('aucun test ne le couvre : sans objet, et nommé', async () => {
    ecrire('package.json', VITEST)
    expect(await verifierAvantPublication(bus(), repo, ['outil.py'])).toEqual({
      statut: 'sans-objet',
      raison: 'aucun test déclaré par le projet ne couvre outil.py',
      sansTest: ['outil.py']
    })
  })

  it('un test hors de tout projet vitest ne compte pas', async () => {
    ecrire('package.json', { scripts: {} })
    citants.de = () => [A]
    expect(await verifierAvantPublication(bus(), repo, ['src/a.ts'])).toMatchObject({
      statut: 'sans-objet',
      sansTest: ['src/a.ts']
    })
  })

  describe('envoi allégé : les tests propres au fichier, la nuit juge le reste', () => {
    beforeEach(() => {
      ecrire('package.json', { ...VITEST, autowin: { envoiAllege: { sensibles: ['coeur/'] } } })
      for (const fichier of ['src/a.ts', A, 'src/b.ts', 'coeur/c.ts', 'coeur/lien.test.ts'])
        ecrire(fichier)
      citants.de = () => ['coeur/lien.test.ts']
    })
    it('le voisin est joué, le fichier sans voisin est nommé', async () => {
      const b = bus(joue({ [A]: 'vert' }))
      expect(await verifierAvantPublication(b, repo, ['src/a.ts', 'src/b.ts'])).toEqual({
        statut: 'vert',
        commande: 'vitest',
        testsJoues: 1,
        sansTest: ['src/b.ts'],
        aLaSuiteComplete: ['src/b.ts']
      })
      expect(b.mesurerAvecRapport.mock.calls[0].slice(0, 2)).toEqual([repo, [A]])
    })
    it('rien de propre : la nuit en jugera', async () => {
      expect(await verifierAvantPublication(bus(), repo, ['src/b.ts'])).toEqual({
        statut: 'sans-objet',
        raison: 'aucun test propre à src/b.ts : la suite complète de la nuit en jugera',
        sansTest: ['src/b.ts'],
        aLaSuiteComplete: ['src/b.ts']
      })
    })
    it('un fichier sensible garde tous ses tests', async () => {
      const b = bus(joue({ 'coeur/lien.test.ts': 'vert' }))
      const verdict = await verifierAvantPublication(b, repo, ['coeur/c.ts'])
      expect(verdict).toMatchObject({ statut: 'vert' })
      expect(b.mesurerAvecRapport.mock.calls[0][1]).toEqual(['coeur/c.ts', 'coeur/lien.test.ts'])
    })
  })
})

describe('un projet sans vitest : sa propre suite', () => {
  beforeEach(() => ecrire('package.json', { scripts: { test: 'node lancer.js' } }))
  const verifier = (m: MesureVerifiee): ReturnType<typeof verifierAvantPublication> =>
    verifierAvantPublication(bus(m), repo, ['a.py'])

  it('verte, elle vaut pour tous les fichiers', async () => {
    const b = bus(mesure({ command: 'npm test' }))
    expect(await verifierAvantPublication(b, repo, ['a.py'])).toEqual({
      statut: 'vert',
      commande: 'npm test',
      testsJoues: 0,
      suiteDuProjet: true
    })
    expect(b.mesurerAvecRapport).toHaveBeenCalledExactlyOnceWith(
      repo,
      [],
      join(repo, 'node_modules', '.bin'),
      undefined,
      undefined,
      true
    )
  })
  it('refusée, rouge ou coupée : jamais un vert', async () => {
    const refusee = { allowed: false, ok: false, exitCode: null }
    expect(await verifier(mesure({ ...refusee, reason: 'pas de npm' }))).toEqual({
      statut: 'non-verifie',
      raison: 'pas de npm'
    })
    expect(await verifier(mesure(refusee))).toEqual({
      statut: 'non-verifie',
      raison: 'suite du projet indisponible'
    })
    expect(await verifier(mesure({ ok: false, exitCode: 3 }))).toEqual({
      statut: 'echec',
      commande: 'vitest',
      detail: 'code de sortie 3',
      testsEnEchec: []
    })
    expect(await verifier(mesure({ ok: false, exitCode: null }))).toMatchObject({
      statut: 'non-verifie',
      raison: expect.stringContaining('tests arrêtés sans résultat')
    })
  })
  it('une documentation seule ne la lance pas', async () => {
    const b = bus()
    expect(await verifierAvantPublication(b, repo, ['LISEZ.md'])).toMatchObject({
      statut: 'sans-objet'
    })
    expect(b.mesurerAvecRapport).not.toHaveBeenCalled()
  })
  it('elle passe, puis les tests ciblés d’un sous-projet jugent leur fichier', async () => {
    ecrire('web/package.json', VITEST)
    ecrire('web/a.test.ts')
    citants.de = (motif) => (motif.includes('a.ts') ? ['web/a.test.ts'] : [])
    const verts = bus(mesure(), joue({ 'web/a.test.ts': 'vert' }))
    expect(await verifierAvantPublication(verts, repo, ['web/a.ts', 'b.py'])).toEqual({
      statut: 'vert',
      commande: 'vitest (web/)',
      testsJoues: 1
    })
    const rouge = bus(mesure({ ok: false, exitCode: 1 }))
    expect(await verifierAvantPublication(rouge, repo, ['web/a.ts', 'b.py'])).toMatchObject({
      statut: 'echec'
    })
  })
})

describe('le contrôle d’un lot de plan est noté pour la fin du plan', () => {
  const vue = (role: 'chef' | 'enfant'): VuePlanDeLots =>
    ({
      role,
      rang: 1,
      plan: { statut: 'en-cours', lots: [{ rang: 1, etat: 'en-cours' }] }
    }) as unknown as VuePlanDeLots

  it('seul un vert d’un fil de lot est noté', async () => {
    ecrire('package.json', { scripts: { test: 'node lancer.js' } })
    const noterControleDesLots = vi.fn()
    const verifier = (role: 'chef' | 'enfant', m: MesureVerifiee): Promise<unknown> =>
      verifierAvantPublication(
        Object.assign(bus(m), {
          plansDeLots: { planDuFil: () => vue(role), noterControleDesLots }
        }) as unknown as AppCommandBus,
        repo,
        ['a.py'],
        ['fil']
      )
    await verifier('chef', mesure())
    await verifier('enfant', mesure({ ok: false, exitCode: 1 }))
    expect(noterControleDesLots).not.toHaveBeenCalled()
    await verifier('enfant', mesure())
    expect(noterControleDesLots).toHaveBeenCalledExactlyOnceWith(['fil'], { suiteEntiere: true })
  })
})

describe('ce que devient chaque issue des tests concernés', () => {
  beforeEach(() => {
    ecrire('package.json', VITEST)
    for (const suite of [A, B]) ecrire(suite)
    citants.de = () => [A, B]
  })
  const verifier = (...mesures: MesureVerifiee[]): ReturnType<typeof verifierAvantPublication> =>
    verifierAvantPublication(bus(...mesures), repo, ['src/a.ts'])
  const ROUGES = { [A]: 'rouge', [B]: 'rouge' } as const

  it.each<[string, () => MesureVerifiee, object]>([
    [
      'refusés',
      () => mesure({ allowed: false, ok: false, exitCode: null, reason: 'bloqué' }),
      { statut: 'non-verifie', raison: 'bloqué' }
    ],
    [
      'refusés sans raison',
      () => mesure({ allowed: false, ok: false, exitCode: null }),
      { statut: 'non-verifie', raison: 'vérification indisponible' }
    ],
    [
      'verts',
      () => joue({ [A]: 'vert', [B]: 'vert' }),
      { statut: 'vert', commande: 'vitest', testsJoues: 2 }
    ],
    [
      'verts sans aucun test joué',
      () => joue({}),
      { statut: 'non-verifie', raison: 'aucun test joué par vitest' }
    ],
    [
      'verts sans rapport',
      () => mesure(),
      {
        statut: 'non-verifie',
        raison: 'aucun rapport de tests produit — rien à comparer'
      }
    ],
    [
      'coupés avec un rouge : seul un fichier qui existe est nommé',
      () =>
        mesure({
          ok: false,
          exitCode: null,
          rougesAvantCoupure: [A, 'imprime.test.ts']
        }),
      {
        statut: 'echec',
        commande: 'vitest',
        detail: `tests coupés par le temps, déjà en échec : ${A}`,
        testsEnEchec: [A]
      }
    ]
  ])('%s', async (_cas, rendue, attendu) => {
    expect(await verifier(rendue())).toEqual(attendu)
  })

  it.each([
    ['départ\n\x1b[31mError: config illisible\x1b[0m\nfin', 'Error: config illisible'],
    ['un\r\nFATAL out of memory\ndeux', 'FATAL out of memory'],
    ['un\n dernière ligne \n\n', 'dernière ligne'],
    ['', 'aucune sortie'],
    [`error: ${'x'.repeat(300)}`, `error: ${'x'.repeat(193)}`]
  ])('un lanceur mort sans rapport n’accuse aucun test (%#)', async (output, cause) => {
    expect(await verifier(mesure({ ok: false, exitCode: 134, output }))).toEqual({
      statut: 'non-verifie',
      raison: `vitest : code 134, aucun rapport de tests (${cause})`
    })
  })

  it('rouges, puis vertes rejouées seules : vert, et les instables sont nommées', async () => {
    const b = bus(joue(ROUGES), joue({ [A]: 'vert', [B]: 'vert' }))
    expect(await verifierAvantPublication(b, repo, ['src/a.ts'])).toEqual({
      statut: 'vert',
      commande: 'vitest',
      testsJoues: 2,
      instablesSousCharge: [A, B]
    })
    expect(b.mesurerAvecRapport.mock.calls[1][1]).toEqual([A, B])
    expect(comparerALaBase).not.toHaveBeenCalled()
  })

  const DIRECT = {
    statut: 'echec',
    commande: 'vitest',
    detail: '2 test(s) en échec',
    testsEnEchec: [A, B]
  }
  it.each<[string, () => MesureVerifiee]>([
    ['refusé', () => mesure({ allowed: false, ok: false, exitCode: null })],
    ['coupé', () => mesure({ ok: false, exitCode: null })],
    ['vert sans test joué', () => joue({})]
  ])('le second passage est %s : les rouges du premier tiennent', async (_cas, seconde) => {
    expect(await verifier(joue(ROUGES), seconde())).toEqual(DIRECT)
  })
  it('une suite hors de tout projet n’est pas rejouée : rouge', async () => {
    expect(await verifier(joue({ [A]: 'rouge', '../dehors.test.ts': 'rouge' }))).toMatchObject({
      statut: 'echec'
    })
  })

  describe('rouges deux fois : le dernier commit tranche', () => {
    const comparer = async (
      comparaison: Awaited<ReturnType<typeof comparerALaBase>>
    ): Promise<unknown> => {
      vi.mocked(comparerALaBase).mockResolvedValue(comparaison)
      return verifier(joue(ROUGES), joue({ [A]: 'rouge', [B]: 'vert' }))
    }
    it.each<[Awaited<ReturnType<typeof comparerALaBase>>, object]>([
      [
        { issue: 'aucun-rouge-du-tour', dejaRouges: [A], rougesDAilleurs: [B] },
        { statut: 'vert', testsJoues: 2, dejaRouges: [A], rougesDAilleurs: [B] }
      ],
      [
        { issue: 'aucun-rouge-du-tour', dejaRouges: [], rougesDAilleurs: [] },
        { statut: 'vert', testsJoues: 2 }
      ],
      [
        { issue: 'rouges-du-tour', suites: [A], detail: 'le tour' },
        { statut: 'echec', detail: 'le tour', testsEnEchec: [A] }
      ],
      [
        { issue: 'raisons-changees', suites: [A], detail: 'raisons' },
        { statut: 'echec', detail: 'raisons', testsEnEchec: [A] }
      ],
      [
        { issue: 'indeterminee', raison: 'copie impossible' },
        {
          statut: 'echec',
          detail:
            '1 suite(s) rouge(s), même rejouée(s) seule(s) — ' +
            'impossible de dire si le tour en est la cause : copie impossible',
          testsEnEchec: [A]
        }
      ]
    ])('%o', async (comparaison, attendu) => {
      expect(await comparer(comparaison)).toEqual({
        commande: 'vitest',
        instablesSousCharge: [B],
        ...attendu
      })
      expect(vi.mocked(comparerALaBase).mock.calls[0][0]).toMatchObject({
        repo,
        fichiers: ['src/a.ts'],
        suites: [A]
      })
    })
  })
})

describe('plusieurs projets de tests, une seule mesure', () => {
  const W = 'web/w.test.ts'
  beforeEach(() => {
    ecrire('package.json', VITEST)
    ecrire('web/package.json', VITEST)
    for (const suite of [A, W]) ecrire(suite)
    citants.de = () => [A, W]
  })
  const verifier = (...mesures: MesureVerifiee[]): ReturnType<typeof verifierAvantPublication> =>
    verifierAvantPublication(bus(...mesures), repo, ['src/a.ts'])

  it('chaque projet est lancé chez lui, avec ses propres outils', async () => {
    const b = bus(joue({ [A]: 'vert' }), joue({ [W]: 'vert' }))
    expect(await verifierAvantPublication(b, repo, ['src/a.ts'])).toEqual({
      statut: 'vert',
      commande: 'vitest (2 lancements)',
      testsJoues: 2
    })
    expect(b.mesurerAvecRapport.mock.calls.map((appel) => appel.slice(0, 3))).toEqual([
      [join(repo, ''), ['src/a.ts', A], join(repo, 'node_modules', '.bin')],
      [join(repo, 'web'), ['w.test.ts'], join(repo, 'web', 'node_modules', '.bin')]
    ])
  })

  it('un seul refus vaut refus ; un rouge vaut rouge', async () => {
    const refuse = mesure({ allowed: false, ok: false, exitCode: null, reason: 'web bloqué' })
    expect(await verifier(joue({ [A]: 'vert' }), refuse)).toEqual({
      statut: 'non-verifie',
      raison: 'web bloqué'
    })
  })

  it('un lancement mort sans rapport : sa sortie seule est citée, son code aussi', async () => {
    const verdict = await verifier(
      joue({ [A]: 'vert' }, { output: 'Error: bruit du premier' }),
      mesure({ ok: false, exitCode: 134, output: 'Error: web mort' })
    )
    expect(verdict).toEqual({
      statut: 'non-verifie',
      raison: 'vitest (2 lancements) : code 134, aucun rapport de tests (Error: web mort)'
    })
  })

  it('un lancement coupé garde le rouge déjà établi par l’autre, et le chemin entier', async () => {
    const coupe = mesure({ ok: false, exitCode: null, rougesAvantCoupure: ['w.test.ts'] })
    expect(await verifier(joue({ [A]: 'rouge' }), coupe)).toMatchObject({
      statut: 'echec',
      testsEnEchec: [A, W]
    })
    const vide = { ...coupe, rougesAvantCoupure: [], coupure: '10 min sans sortie' }
    expect(await verifier(joue({ [A]: 'vert' }), vide)).toEqual({
      statut: 'non-verifie',
      raison:
        'tests coupés par le temps, aucun test en échec (vitest (2 lancements) : 10 min sans sortie)'
    })
    const arrete = mesure({ ok: false, exitCode: null, output: 'tué' })
    expect(await verifier(joue({ [A]: 'vert' }), arrete)).toMatchObject({
      statut: 'non-verifie',
      raison: expect.stringContaining('tests arrêtés sans résultat')
    })
  })

  it('la comparaison à la base reçoit le code exact : 0 quand tout est vert', async () => {
    const recues: unknown[] = []
    vi.mocked(comparerALaBase).mockImplementation(async ({ mesurer }) => {
      ecrire('copie/package.json', VITEST)
      ecrire('copie/web/package.json', VITEST)
      const copie = join(repo, 'copie')
      for (let i = 0; i < 4; i++) recues.push(await mesurer(copie, [A, W]))
      recues.push(await mesurer(join(repo, '..'), ['../dehors.test.ts']))
      return { issue: 'indeterminee', raison: 'non jugée' }
    })
    const vert = (): MesureVerifiee => mesure({ rapport: rapport({ [A]: 'vert' }) })
    const rouge = (exitCode: number | null): MesureVerifiee => mesure({ ok: false, exitCode })
    await verifier(
      joue({ [A]: 'rouge' }),
      joue({ [W]: 'rouge' }),
      joue({ [A]: 'rouge' }),
      joue({ [W]: 'rouge' }),
      ...[vert(), vert(), vert(), rouge(7), vert(), rouge(null)],
      mesure({ allowed: false, ok: false, exitCode: null, reason: 'pas de npx' }),
      vert()
    )
    expect(recues).toMatchObject([
      { lancee: true, ok: true, exitCode: 0, rapport: expect.any(String) },
      { lancee: true, ok: false, exitCode: 7 },
      { lancee: true, ok: false, exitCode: null },
      { lancee: false, ok: false, exitCode: null, raison: 'pas de npx' },
      { lancee: false, exitCode: null, raison: 'aucun projet de tests pour ces fichiers' }
    ])
    expect(recues[0]).not.toHaveProperty('raison')
  })
})

describe('lancer une mesure', () => {
  type Lancement = [string[], string, string, undefined, AbortSignal?, unknown?, unknown?]
  const RAPPORT = '{"success":true}'
  const lancer = async (
    cible: string[],
    sur: { exitCode?: number | null; sansRapport?: boolean; jette?: boolean } = {},
    ...reste: unknown[]
  ) => {
    const appels: Lancement[] = []
    let fichier = ''
    let lanceur = ''
    const spawnVerify = async (...args: Lancement): Promise<unknown> => {
      appels.push(args)
      const [argv] = args
      if (argv[0] === 'node') lanceur = readFileSync(argv[1], 'utf8')
      fichier = /--outputFile=([^"]+\.json)/.exec(argv.join(' ') + lanceur)?.[1] ?? ''
      if (sur.jette) throw new Error('lancement impossible')
      const code = 'exitCode' in sur ? sur.exitCode : 0
      if (fichier && !sur.sansRapport) writeFileSync(fichier.replaceAll('\\\\', '\\'), RAPPORT)
      return { allowed: true, ok: code === 0, exitCode: code, command: 'brut', output: '' }
    }
    const rendue = mesurerAvecRapport(
      { spawnVerify } as unknown as AppCommandBus,
      repo,
      cible,
      ...(reste as [])
    )
    return { rendue: await rendue.catch((e: Error) => e), appels, fichier, lanceur }
  }
  const dossierDuRapport = (fichier: string): string => dirname(fichier.replaceAll('\\\\', '\\'))

  it('que des tests présents : joués directement ; un code source : ses tests liés', async () => {
    ecrire('package.json', VITEST)
    ecrire(A)
    const tests = await lancer([A])
    expect(tests.appels[0][0].slice(0, 5)).toEqual([
      'vitest',
      'run',
      A,
      '--reporter=default',
      '--reporter=json'
    ])
    expect(tests.rendue).toEqual({
      allowed: true,
      ok: true,
      exitCode: 0,
      command: `vitest run ${A}`,
      output: '',
      parPortee: true,
      rapport: RAPPORT
    })
    // Le dossier du rapport ne survit pas à la mesure.
    expect(existsSync(dossierDuRapport(tests.fichier))).toBe(false)
    for (const cible of [['src/a.ts'], [B]]) {
      const liee = await lancer(cible)
      expect(liee.appels[0][0].slice(0, 4)).toEqual(['vitest', 'related', cible[0], '--run'])
    }
  })

  it('coupée au plafond, son rapport ne compte pas ; sans rapport, il manque', async () => {
    ecrire('package.json', VITEST)
    expect((await lancer(['a.ts'], { exitCode: null })).rendue).not.toHaveProperty('rapport')
    expect((await lancer(['a.ts'], { sansRapport: true })).rendue).not.toHaveProperty('rapport')
    const echouee = await lancer(['a.ts'], { jette: true })
    expect(echouee.rendue).toEqual(new Error('lancement impossible'))
    expect(existsSync(dossierDuRapport(echouee.fichier))).toBe(false)
  })

  it('sans portée : la commande du projet ; sans commande : un refus, rien n’est lancé', async () => {
    ecrire('package.json', VITEST)
    const globale = await lancer([])
    expect(globale.appels[0][0].slice(0, 4)).toEqual(['npm', 'test', '--', '--reporter=default'])
    expect(globale.rendue).toMatchObject({ command: 'npm test', parPortee: false })
    ecrire('package.json', { scripts: { test: 'node lancer.js' } })
    expect((await lancer(['a.ts'])).appels[0][0]).toEqual(['npm', 'test'])
    ecrire('package.json', { scripts: {} })
    const refusee = await lancer(['a.ts'])
    expect(refusee.appels).toEqual([])
    expect(refusee.rendue).toMatchObject({
      allowed: false,
      ok: false,
      exitCode: null,
      parPortee: false,
      command: ''
    })
  })

  it('le plafond : celui de l’appelant, un silence quand elle avance, sinon la durée', async () => {
    ecrire('package.json', VITEST)
    const plafond = async (...reste: unknown[]): Promise<unknown> =>
      (await lancer(['a.ts'], {}, ...reste)).appels[0][6]
    expect(await plafond()).toBe(VERIFY_TIMEOUT_MS)
    expect(await plafond('bin', undefined, undefined, true)).toEqual({
      silenceMs: VERIFY_TIMEOUT_MS,
      totalMs: 9 * VERIFY_TIMEOUT_MS
    })
    const propre = { silenceMs: 1, totalMs: 2 }
    expect(await plafond('bin', undefined, propre, true)).toBe(propre)
  })

  it('une trop longue liste passe par un lanceur, avec un plafond plus long', async () => {
    ecrire('package.json', VITEST)
    const cible = Array.from({ length: 300 }, (_, i) => `src/${'x'.repeat(20)}${i}.ts`)
    const { appels, rendue, lanceur } = await lancer(cible)
    expect(appels[0][0]).toEqual(['node', expect.stringMatching(/lanceur\.mjs$/)])
    expect(lanceur).toContain(cible[299])
    expect(rendue).toMatchObject({ command: 'vitest related (300 chemins) --run' })
    expect(appels[0][6]).toBe(2 * VERIFY_TIMEOUT_MS)
    for (const test of cible.map((c) => c.replace('.ts', '.test.ts'))) ecrire(test)
    const directe = await lancer(cible.map((c) => c.replace('.ts', '.test.ts')))
    expect(directe.rendue).toMatchObject({ command: 'vitest run (300 chemins)' })
  })
})

describe('mesurer l’état d’avant une édition', () => {
  const AVANT = Buffer.from('avant')
  const base = async (
    rejouer: () => Promise<MesureVerifiee>,
    ecrireFichier?: () => void
  ): Promise<MesureVerifiee | undefined> =>
    baselineAvantEdition(
      { ecrireFichier } as unknown as AppCommandBus,
      join(repo, 'a.ts'),
      AVANT,
      rejouer,
      'vitest'
    )
  const contenu = (): string => readFileSync(join(repo, 'a.ts'), 'utf8')
  beforeEach(() => ecrire('a.ts', 'après'))

  it('mesurée sur l’ancien contenu, puis l’édition est remise', async () => {
    const rendue = await base(async () => {
      expect(contenu()).toBe('avant')
      return mesure()
    })
    expect(rendue).toEqual(mesure())
    expect(contenu()).toBe('après')
  })
  it.each<[string, () => Promise<MesureVerifiee>]>([
    ['une autre commande', async () => mesure({ command: 'autre' })],
    ['un refus', async () => mesure({ allowed: false })],
    ['une panne', () => Promise.reject(new Error('mort'))]
  ])('%s n’est pas une mesure d’avant, et l’édition est remise', async (_cas, rejouer) => {
    expect(await base(rejouer)).toBeUndefined()
    expect(contenu()).toBe('après')
  })
  it('un fichier illisible : aucune mesure', async () => {
    supprimerArbre(join(repo, 'a.ts'))
    const rejouer = vi.fn(async () => mesure())
    expect(await base(rejouer)).toBeUndefined()
    expect(rejouer).not.toHaveBeenCalled()
  })
  it('l’édition ne peut pas être remise : erreur, jamais un silence', async () => {
    await expect(
      base(
        async () => mesure(),
        () => {
          throw new Error('verrou')
        }
      )
    ).rejects.toThrow('état pré-édition non restauré')
  })
})
