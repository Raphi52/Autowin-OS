import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { WorktreeManager } from './worktree-manager'

/**
 * Le travail fini et pas encore publié : le dire quand il existe, se taire quand il est déjà dans la base ou
 * déjà trié, et ne jamais confondre « git n'a pas répondu » avec « il n'y a rien ».
 */

type Reponse = string | number | ((args: string[], dossier: string) => string | number)
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const ZERO = '0'.repeat(40)

let racine: string
let depot: string
let moteur: WorktreeManager
let git: Record<string, Reponse>
let appels: string[]
let etrangere: string | undefined

const jouerGit = (
  args: string[],
  dossier: string
): { code: number; stdout: string; stderr: string } => {
  const ligne = args.join(' ')
  appels.push(ligne)
  const cle = Object.keys(git).find((debut) => ligne.startsWith(debut))
  const brut = cle === undefined ? '' : git[cle]!
  const rendu = typeof brut === 'function' ? brut(args, dossier) : brut
  return typeof rendu === 'number'
    ? { code: rendu, stdout: '', stderr: `git a refusé ${args[0]}` }
    : { code: 0, stdout: rendu, stderr: '' }
}
const copie = (id = 'x'): string => join(racine, `agent__${id}`)
const poser = (id = 'x'): void => {
  mkdirSync(copie(id), { recursive: true })
  writeFileSync(join(copie(id), '.git'), 'gitdir: ailleurs')
}
const passeOutre = (plus: object): void => void Object.assign(moteur, plus)

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'travaux-trous-'))
  depot = join(racine, 'depot')
  mkdirSync(depot)
  git = {}
  appels = []
  etrangere = undefined
  moteur = Object.assign(Object.create(WorktreeManager.prototype) as object, {
    baseRepo: depot,
    racineCopiesDeTaches: join(racine, 'copies-de-taches'),
    pathFor: copie,
    listAgentIds: () => [],
    tryGitFn: (dossier: string, args: string[]) => jouerGit(args, dossier),
    git: (dossier: string, args: string[]) => {
      const sortie = jouerGit(args, dossier)
      if (sortie.code !== 0) throw new Error(sortie.stderr)
      return sortie.stdout.trim()
    },
    revisionExists: () => false,
    ownershipIssue: () => etrangere
  }) as unknown as WorktreeManager
})
afterEach(() => supprimerArbre(racine))

describe('marquer un travail comme trié', () => {
  it('le commit de la branche de secours, du sauvetage, de l’intégration, puis du bureau', () => {
    const porteurs = [
      'refs/heads/autowin/recovery/x',
      'refs/autowin/rescue/x',
      'refs/autowin/integration/x'
    ]
    for (const porteur of porteurs) {
      git = { [`rev-parse --verify ${porteur}^{commit}`]: `${A}\n`, 'rev-parse': 1 }
      appels = []
      expect(moteur.marquerTravailTrie('x')).toBe(true)
      expect(appels.at(-1)).toBe(`update-ref refs/autowin/trie/x ${A}`)
    }
    git = { 'rev-parse': 1, 'worktree list': `worktree ${copie()}\nHEAD ${B}\n` }
    expect(moteur.marquerTravailTrie('x')).toBe(true)
    expect(appels.at(-1)).toBe(`update-ref refs/autowin/trie/x ${B}`)
    git = { ...git, 'update-ref': 1 }
    expect(moteur.marquerTravailTrie('x')).toBe(false)
    git = { 'rev-parse': 1 }
    expect(moteur.marquerTravailTrie('x')).toBe(false)
  })

  it('un bureau sali se marque par son empreinte ; la relire et l’oublier', () => {
    passeOutre({ empreinteBureauSali: () => 'e'.repeat(64) })
    git = { 'rev-parse': 1 }
    expect(moteur.marquerTravailTrie('x')).toBe(true)
    expect(appels).toContain(`config --local autowin-trie-sali.x.empreinte ${'e'.repeat(64)}`)
    git = { 'rev-parse': 1, config: 1 }
    expect(moteur.marquerTravailTrie('x')).toBe(false)
    git = { config: `${'e'.repeat(64)}\n` }
    expect(moteur.empreinteTravailTrie('x')).toBe('e'.repeat(64))
    git = { config: 'court' }
    expect(moteur.empreinteTravailTrie('x')).toBeUndefined()
    git = { config: 1 }
    expect(moteur.empreinteTravailTrie('x')).toBeUndefined()
    expect(moteur.oublierTravailTrie('x')).toBe(true)
    expect(appels.slice(-2)).toEqual([
      'update-ref -d refs/autowin/trie/x',
      'config --local --unset autowin-trie-sali.x.empreinte'
    ])
    git = { 'update-ref': 1 }
    expect(moteur.oublierTravailTrie('x')).toBe(true)
    git = { 'update-ref': 1, config: 1 }
    expect(moteur.oublierTravailTrie('x')).toBe(false)
    git = { 'rev-parse': `${A}\n` }
    expect(moteur.shaTravailTrie('x')).toBe(A)
    git = { 'rev-parse': 1 }
    expect(moteur.shaTravailTrie('x')).toBeUndefined()
  })

  it('un identifiant douteux n’atteint jamais git', async () => {
    const mauvais = '../x'
    expect(moteur.marquerTravailTrie(mauvais)).toBe(false)
    expect(moteur.oublierTravailTrie(mauvais)).toBe(false)
    expect(moteur.shaTravailTrie(mauvais)).toBeUndefined()
    expect(moteur.empreinteTravailTrie(mauvais)).toBeUndefined()
    expect(moteur.empreinteBureauSali(mauvais)).toBeUndefined()
    expect(moteur.bureauPorteDuTravailNonCommitte(mauvais)).toBe(false)
    expect(moteur.bureauPeutPorterDuTravail(mauvais)).toBe(false)
    expect(moteur.commitDuTravail(mauvais)).toBeUndefined()
    expect(moteur.patchTravailNonPublie(mauvais)).toEqual({ patch: '', tronque: false })
    expect(moteur.restaurerCopieDepuisSecours(mauvais)).toBe(false)
    expect(await moteur.restaurerCopieDepuisSecoursAsync(mauvais)).toBe(false)
    expect(appels).toEqual([])
  })
})

describe('l’état d’un bureau', () => {
  const sali = (): Record<string, Reponse> => ({
    'rev-parse HEAD': A,
    status: ' M a.ts\n?? "neuf.ts"\n?? parti.ts',
    diff: 'd1',
    'hash-object -- neuf.ts': 'h1'
  })

  it('l’empreinte change avec la tête, l’état, la différence ou un fichier neuf, et avec eux seuls', () => {
    poser()
    writeFileSync(join(copie(), 'neuf.ts'), '')
    git = sali()
    const reference = moteur.empreinteBureauSali('x')
    expect(reference).toMatch(/^[0-9a-f]{64}$/u)
    expect(moteur.empreinteBureauSali('x')).toBe(reference)
    expect(appels.filter((a) => a.startsWith('hash-object'))).toEqual(
      Array(2).fill('hash-object -- neuf.ts')
    )
    for (const plus of [
      { 'rev-parse HEAD': B },
      { status: ' M a.ts' },
      { diff: 'd2' },
      { 'hash-object -- neuf.ts': 'h2' },
      { 'hash-object -- neuf.ts': 1 }
    ] as Array<Record<string, Reponse>>) {
      git = { ...sali(), ...plus }
      const autre = moteur.empreinteBureauSali('x')
      expect(autre).toMatch(/^[0-9a-f]{64}$/u)
      expect(autre).not.toBe(reference)
    }
  })

  it('sans bureau à nous, sans commit ou sans changement : pas d’empreinte ni de travail', () => {
    git = sali()
    const lu = (): unknown[] => [
      moteur.empreinteBureauSali('x'),
      moteur.bureauPorteDuTravailNonCommitte('x')
    ]
    expect(lu()).toEqual([undefined, false])
    mkdirSync(copie())
    expect(lu()).toEqual([undefined, false])
    poser()
    expect(moteur.bureauPorteDuTravailNonCommitte('x')).toBe(true)
    for (const plus of [
      { 'rev-parse HEAD': ZERO },
      { 'rev-parse HEAD': 'HEAD' },
      { 'rev-parse HEAD': 1 },
      { status: '' },
      { status: 1 }
    ] as Array<Record<string, Reponse>>) {
      git = { ...sali(), ...plus }
      expect(lu(), JSON.stringify(plus)).toEqual([undefined, false])
    }
    git = sali()
    etrangere = 'autre dépôt'
    expect(moteur.empreinteBureauSali('x')).toBeUndefined()
  })

  it('peut-il porter du travail ? le dossier, la branche de secours ou le sauvetage suffisent', () => {
    git = { 'rev-parse': 1 }
    expect(moteur.bureauPeutPorterDuTravail('x')).toBe(false)
    for (const ref of ['refs/heads/autowin/recovery/x', 'refs/autowin/rescue/x']) {
      git = { [`rev-parse --verify --quiet ${ref}`]: A, 'rev-parse': 1 }
      expect(moteur.bureauPeutPorterDuTravail('x')).toBe(true)
    }
    git = { 'rev-parse': 1 }
    poser()
    expect(moteur.bureauPeutPorterDuTravail('x')).toBe(true)
  })
})

describe('retrouver le commit d’un travail', () => {
  it('la branche de secours d’abord, puis le sauvetage, puis la tête du bureau si rien ne la porte', () => {
    let connues = ['autowin/recovery/x', 'refs/autowin/rescue/x']
    passeOutre({ revisionExists: (ref: string) => connues.includes(ref) })
    expect(moteur.commitDuTravail('x')).toBe('autowin/recovery/x')
    connues = ['refs/autowin/rescue/x']
    expect(moteur.commitDuTravail('x')).toBe('refs/autowin/rescue/x')
    connues = []
    expect(moteur.commitDuTravail('x')).toBeUndefined()
    poser()
    git = { 'rev-parse HEAD': A }
    expect(moteur.commitDuTravail('x')).toBe(A)
    git = { 'rev-parse HEAD': A, 'for-each-ref': 'refs/heads/main' }
    expect(moteur.commitDuTravail('x')).toBeUndefined()
    git = { 'rev-parse HEAD': 'HEAD' }
    expect(moteur.commitDuTravail('x')).toBeUndefined()
    git = { 'rev-parse HEAD': 1 }
    expect(moteur.commitDuTravail('x')).toBeUndefined()
  })

  it('git muet ne fait pas disparaître un travail', () => {
    git = { cherry: 1, 'for-each-ref': 1 }
    expect(moteur.apporteQuelqueChose('t', 'HEAD')).toBe(true)
    expect(moteur.estOrphelin(A)).toBe(true)
    expect(moteur.estOrphelin(ZERO)).toBe(false)
    git = { cherry: `- ${A}\n+ ${B}\n` }
    expect(moteur.apporteQuelqueChose('t', 'HEAD')).toBe(true)
    git = { cherry: `- ${A}\n` }
    expect(moteur.apporteQuelqueChose('t', 'HEAD')).toBe(false)
  })

  it('les têtes des bureaux : les deux racines, et rien d’autre', () => {
    const uniques = join(racine, 'copies-de-taches')
    git = {
      'worktree list': [
        `worktree ${depot}`,
        `HEAD ${A}`,
        '',
        `worktree ${copie('x')}/`,
        `HEAD ${B}`,
        `HEAD ${A}`,
        `worktree ${join(uniques, 'run-519626cfbebe-1')}`,
        `HEAD ${A}`,
        `worktree ${join(uniques, 'conv-9')}`,
        `HEAD ${A}`,
        `worktree ${join(racine, 'run-519626cfbebe-2')}`,
        `HEAD ${A}`,
        `worktree ${copie('a b')}`,
        `HEAD ${A}`,
        `worktree ${copie('y')}`,
        'HEAD douteux'
      ].join('\n')
    }
    expect([...moteur.headsDesBureaux()]).toEqual([
      ['x', B],
      ['run-519626cfbebe-1', A]
    ])
    git = { 'worktree list': 1 }
    expect(moteur.headsDesBureaux().size).toBe(0)
  })
})

describe('la rétention des anciennes branches', () => {
  const refs = `refs/heads/autowin/recovery/x ${A} 100\nrefs/autowin/trie/y ${B} 100\n`
  const attendu = (apporte: boolean): unknown => [
    {
      nom: 'refs/heads/autowin/recovery/x',
      famille: 'branche',
      apporteQuelqueChose: apporte,
      shaConsigne: true,
      ageMs: expect.any(Number)
    },
    {
      nom: 'refs/autowin/trie/y',
      famille: 'trie',
      apporteQuelqueChose: false,
      shaConsigne: false,
      ageMs: expect.any(Number)
    }
  ]
  const consigne = (sha: string): boolean => sha === A

  it('dit ce que chaque branche apporte encore, dans les deux formes ; git muet : rien', async () => {
    const executer = async (
      repo: string,
      args: string[]
    ): Promise<{ code: number; stdout: string }> => jouerGit(args, repo)
    for (const [cherry, apporte] of [
      [`+ ${A}`, true],
      [`- ${A}`, false]
    ] as const) {
      git = { 'for-each-ref': refs, cherry: (args) => (args[2]!.includes('trie') ? '+' : cherry) }
      expect(moteur.recenserRetention(consigne)).toEqual(attendu(apporte))
      expect(await moteur.recenserRetentionAsync(consigne, executer)).toEqual(attendu(apporte))
    }
    git = { 'for-each-ref': 1 }
    expect(moteur.recenserRetention(consigne)).toEqual([])
    expect(await moteur.recenserRetentionAsync(consigne, executer)).toEqual([])
  })

  it('le client en fond répond quand il existe, sauf exécuteur donné', async () => {
    git = { 'for-each-ref': refs }
    const verdicts = moteur.verdictsRetention()
    const run = vi.fn(async () => verdicts)
    passeOutre({ operationClient: { run } })
    expect(await moteur.recenserRetentionAsync(consigne)).toEqual(attendu(false))
    expect(run).toHaveBeenCalledWith({ operation: 'verdictsRetention' }, {}, { timeoutMs: 300_000 })
    await moteur.recenserRetentionAsync(consigne, async () => ({ code: 1, stdout: '' }))
    expect(run).toHaveBeenCalledTimes(1)
  })
})

describe('les travaux non publiés', () => {
  type Etat = {
    branches?: string[]
    bureaux?: Record<string, string>
    refs?: Record<string, string>
    fusionnees?: string[]
    apportent?: string[]
    salis?: Record<string, string | undefined>
    tries?: Record<string, string>
  }
  const jouer = (etat: Etat): string[] => {
    const bureaux = etat.bureaux ?? {}
    passeOutre({
      listAgentIds: () => [...new Set([...Object.keys(bureaux), ...(etat.branches ?? [])])],
      headsDesBureaux: () => new Map(Object.entries(bureaux)),
      estOrphelin: (sha: string) => sha !== ZERO,
      apporteQuelqueChose: (quoi: string) => (
        appels.push(`apporte ${quoi}`),
        (etat.apportent ?? []).includes(quoi)
      ),
      bureauPorteDuTravailNonCommitte: (id: string) => id in (etat.salis ?? {}),
      empreinteBureauSali: (id: string) => etat.salis?.[id],
      empreinteTravailTrie: (id: string) => etat.tries?.[id]
    })
    git = {
      'for-each-ref --no-merged': (etat.branches ?? []).join('\n'),
      'for-each-ref --merged': (etat.fusionnees ?? []).join('\n'),
      'for-each-ref': Object.entries(etat.refs ?? {})
        .map((paire) => paire.join(' '))
        .join('\n')
    }
    return moteur.travauxNonPublies()
  }
  const secours = 'refs/heads/autowin/recovery/'

  it('une branche de secours qui apporte encore est dite ; fusionnée, vide ou déjà triée, non', () => {
    const branche = `${secours}x`
    expect(jouer({ branches: ['x'], refs: { [branche]: A }, apportent: [branche] })).toEqual(['x'])
    expect(jouer({ branches: ['x'], refs: { [branche]: A } })).toEqual([])
    expect(
      jouer({
        branches: ['x'],
        refs: { [branche]: A },
        apportent: [branche],
        fusionnees: [branche]
      })
    ).toEqual([])
    const trie = { branches: ['x'], apportent: [branche] }
    expect(jouer({ ...trie, refs: { [branche]: A, 'refs/autowin/trie/x': A } })).toEqual([])
    expect(jouer({ ...trie, refs: { [branche]: A, 'refs/autowin/trie/x': B } })).toEqual(['x'])
    expect(jouer({ branches: ['x'], apportent: [branche] })).toEqual(['x'])
  })

  it('archives, copies d’outil et noms douteux sont tus', () => {
    const noms = ['salvage-x', 'command-edit-1', 'a b']
    expect(
      jouer({
        branches: noms,
        refs: Object.fromEntries(noms.map((n) => [`${secours}${n}`, A])),
        apportent: noms.map((n) => `${secours}${n}`)
      })
    ).toEqual([])
  })

  it('un bureau détaché dont le commit n’est nulle part est dit, sauf trié ; un même commit se juge une fois', () => {
    expect(jouer({ bureaux: { x: A, y: A, z: B }, apportent: [A] })).toEqual(['x', 'y'])
    expect(appels.filter((a) => a === `apporte ${A}`)).toHaveLength(1)
    expect(
      jouer({ bureaux: { x: A }, apportent: [A], refs: { 'refs/autowin/trie/x': A } })
    ).toEqual([])
    expect(jouer({ bureaux: { x: ZERO }, apportent: [ZERO] })).toEqual([])
  })

  it('un sauvetage ou une intégration en attente se dit une fois, sous le nom du bureau', () => {
    const rescue = 'refs/autowin/rescue/x'
    const integration = 'refs/autowin/integration/x'
    const refs = { [rescue]: A, [integration]: B }
    expect(jouer({ refs, apportent: [rescue] })).toEqual(['x'])
    expect(jouer({ refs, apportent: [integration] })).toEqual(['x'])
    expect(jouer({ refs, apportent: [rescue, integration] })).toEqual(['x'])
    expect(jouer({ refs, bureaux: { x: ZERO }, apportent: [rescue, integration] })).toEqual([])
    expect(
      jouer({ refs: { 'refs/autowin/rescue/a.b': A }, apportent: ['refs/autowin/rescue/a.b'] })
    ).toEqual([])
    appels = []
    jouer({ refs: { [rescue]: A, 'refs/autowin/rescue/y': A } })
    expect(appels.filter((a) => a.startsWith('apporte'))).toHaveLength(1)
  })

  it('un bureau sali est dit tant que cet état-là n’a pas été trié', () => {
    const bureaux = { x: ZERO }
    expect(jouer({ bureaux, salis: { x: 'e1' } })).toEqual(['x'])
    expect(jouer({ bureaux, salis: { x: 'e1' }, tries: { x: 'e0' } })).toEqual(['x'])
    expect(jouer({ bureaux, salis: { x: 'e1' }, tries: { x: 'e1' } })).toEqual([])
    expect(jouer({ bureaux, salis: { x: undefined } })).toEqual(['x'])
    git = { 'for-each-ref': 1 }
    expect(moteur.travauxNonPublies()).toEqual([])
  })
})

describe('montrer un travail non publié', () => {
  it('ses fichiers et sa date ; à défaut de commit, les fichiers du bureau ; illisible, cela se dit', () => {
    git = { diff: 'a.ts\n\nb.ts\n', log: '2026-01-02\n' }
    expect(moteur.apercuTravauxNonPublies('HEAD', 1, ['x', 'y'])).toEqual([
      expect.objectContaining({ agentId: 'x', date: '2026-01-02', fichiers: ['a.ts', 'b.ts'] })
    ])
    expect(moteur.apercuTravauxNonPublies('HEAD', 1, ['x'])[0]).not.toHaveProperty('lectureEchouee')
    expect(appels).toContain('diff --name-only HEAD...autowin/recovery/x')
    expect(moteur.apercuTravauxNonPublies('HEAD', -1, ['x'])).toEqual([])
    expect(moteur.apercuTravauxNonPublies('HEAD', undefined, ['a', 'b', 'c', 'd'])).toHaveLength(3)
    git = { diff: 1 }
    expect(moteur.apercuTravauxNonPublies('HEAD', 1, ['x'])[0]).toMatchObject({
      date: '',
      fichiers: [],
      lectureEchouee: true
    })
    poser()
    git = { diff: 1, status: 1 }
    expect(moteur.apercuTravauxNonPublies('HEAD', 1, ['x'])[0]).toMatchObject({
      lectureEchouee: true
    })
    git = { diff: 1, status: '' }
    expect(moteur.apercuTravauxNonPublies('HEAD', 1, ['x'])[0]).toMatchObject({
      lectureEchouee: true
    })
    git = { diff: 1, status: ' M c.ts\nR  d.ts -> e.ts\n' }
    const relu = moteur.apercuTravauxNonPublies('HEAD', 1, ['x'])[0]!
    expect(relu.fichiers).toEqual(['c.ts', 'e.ts'])
    expect(relu).not.toHaveProperty('lectureEchouee')
  })

  it('le texte des changements se coupe au plafond, et le dit', () => {
    passeOutre({ revisionExists: () => true })
    git = { diff: 'abcde' }
    expect(moteur.patchTravailNonPublie('x', 'main', 5)).toEqual({ patch: 'abcde', tronque: false })
    expect(moteur.patchTravailNonPublie('x', 'main', 4)).toEqual({ patch: 'abcd', tronque: true })
    expect(appels.at(-1)).toBe('diff main...autowin/recovery/x')
    // Sans plafond donné : 20 000 caractères lisibles, pas un de plus.
    git = { diff: 'a'.repeat(20_000) }
    expect(moteur.patchTravailNonPublie('x')).toEqual({ patch: 'a'.repeat(20_000), tronque: false })
    git = { diff: 'a'.repeat(20_001) }
    expect(moteur.patchTravailNonPublie('x')).toEqual({ patch: 'a'.repeat(20_000), tronque: true })
    git = { diff: 1 }
    expect(moteur.patchTravailNonPublie('x')).toEqual({ patch: '', tronque: false })
    passeOutre({ revisionExists: () => false })
    git = { diff: 'abcde' }
    expect(moteur.patchTravailNonPublie('x')).toEqual({ patch: '', tronque: false })
  })
})

describe('rouvrir la copie depuis la branche de secours', () => {
  it('déjà là : rien à faire ; sinon posée par git, et vérifiée sur le disque', async () => {
    const executer = async (
      repo: string,
      args: string[]
    ): Promise<{ code: number; stdout: string }> => jouerGit(args, repo)
    for (const rouvrir of [
      async () => moteur.restaurerCopieDepuisSecours('x'),
      () => moteur.restaurerCopieDepuisSecoursAsync('x', executer)
    ]) {
      appels = []
      git = {}
      expect(await rouvrir()).toBe(false)
      expect(appels).toEqual([`-c core.longpaths=true worktree add ${copie()} autowin/recovery/x`])
      git = { '-c': 1 }
      expect(await rouvrir()).toBe(false)
      git = { '-c': () => (poser(), '') }
      expect(await rouvrir()).toBe(true)
      appels = []
      expect(await rouvrir()).toBe(true)
      expect(appels).toEqual([])
      rmSync(copie(), { recursive: true })
    }
  })

  it('sans référence donnée, tout se compare au code que le dossier porte', () => {
    git = { 'for-each-ref': '' }
    moteur.travauxNonPublies()
    expect(appels.find((appel) => appel.startsWith('for-each-ref --no-merged'))).toContain(
      '--no-merged HEAD '
    )
    git = { diff: '', log: '' }
    moteur.apercuTravauxNonPublies(undefined, 1, ['x'])
    expect(appels).toContain('diff --name-only HEAD...autowin/recovery/x')
    passeOutre({ revisionExists: () => true })
    moteur.patchTravailNonPublie('x')
    expect(appels.at(-1)).toBe('diff HEAD...autowin/recovery/x')
  })
})
