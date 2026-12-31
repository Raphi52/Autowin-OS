import '../fichiers/disque-en-memoire.test-helpers'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import * as finalisation from './worktree-manager-finalisation'
import { JOURNAL_DES_RETRAITS, refDuReglement } from './worktree-manager-outils'
import type { FinalizeResult } from './worktree-manager-types'

/**
 * La publication du travail d'un agent, fonction par fonction : chaque refus rend sa raison exacte, chaque
 * suppression attend sa preuve. Git et le moteur de copies sont joués d'avance, seule la décision est vraie.
 * Le parcours complet sur de vrais dépôts reste couvert par `worktree-manager.publication.test.ts`.
 */

const AGENT = 'agent-1'
const SHA = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const PUBLIE = 'c'.repeat(40)
const AUTRE = 'd'.repeat(40)
const MARQUE = `refs/autowin/publications/${AGENT}`
const SECOURS = `refs/autowin/rescue/${AGENT}`
const RECUPERATION = `autowin/recovery/${AGENT}`

type Reponse = { code: number; stdout: string; stderr: string }
const ok = (stdout = ''): Reponse => ({ code: 0, stdout, stderr: '' })
const refuse = (stderr = ''): Reponse => ({ code: 1, stdout: '', stderr })
/** `undefined` : la réponse ordinaire. */
type Git = (commande: string, dossier: string) => Reponse | undefined

const dossiers: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

interface Reglage {
  git?: Git
  /** Marques laissées par les crochets de publication dans la copie d'intégration. */
  marques?: string[]
  sansCopie?: boolean
  [membre: string]: unknown
}

function banc(reglage: Reglage = {}) {
  const { git: surGit, marques = [], sansCopie, ...membres } = reglage
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-finalisation-'))
  dossiers.push(racine)
  const base = join(racine, 'depot')
  const worktreeRoot = join(racine, 'copies')
  const racineCopiesDeTaches = join(racine, 'taches')
  const copie = join(worktreeRoot, AGENT)
  for (const dossier of [base, worktreeRoot]) mkdirSync(dossier)
  if (!sansCopie) mkdirSync(copie)

  const gestes: string[] = []
  const lieu = (dossier: string): string =>
    dossier === base ? 'base' : dossier === copie ? 'copie' : 'integration'
  const ordinaire = (commande: string, dossier: string): Reponse => {
    if (commande === 'rev-parse HEAD')
      return ok({ base: BASE, copie: SHA, integration: PUBLIE }[lieu(dossier)] + '')
    if (commande.startsWith('diff --name-only')) return ok('a.txt\0')
    if (commande === 'write-tree') return ok('arbre-index')
    if (commande.endsWith('^{tree}')) return ok('arbre-fusion')
    if (commande.startsWith('rev-parse --verify')) return refuse()
    return ok()
  }
  const tryGitFn = vi.fn((dossier: string, args: string[], _options?: unknown): Reponse => {
    const commande = args
      .join(' ')
      .replaceAll(copie, '<copie>')
      .replace(/\S*integration__\S*?(?=[/\\ ]|$)/g, '<integration>')
    gestes.push(`${lieu(dossier)}: ${commande}`)
    return surGit?.(commande, lieu(dossier)) ?? ordinaire(commande, dossier)
  })
  const nettoyages: Array<[string, unknown]> = []
  const moteur = {
    ...finalisation,
    baseRepo: base,
    worktreeRoot,
    racineCopiesDeTaches,
    copiesProtegees: new Set<string>(['garde']),
    tryGitFn,
    git: (dossier: string, args: string[]): string => {
      const { code, stdout, stderr } = tryGitFn(dossier, args)
      if (code !== 0) throw Object.assign(new Error('git a échoué'), { stderr })
      return stdout
    },
    pathFor: () => copie,
    currentBaseBranch: () => 'main',
    ownershipIssue: () => undefined,
    resumePendingCompensation: () => undefined,
    operationInProgress: () => undefined,
    preservedIgnoredFiles: () => [],
    commitCopyIfDirty: () => ({ sha: SHA, committed: true }),
    changedFiles: () => ['change.txt'],
    headAdvance: () => ({ advanced: false, files: [] }),
    unpublishedFiles: () => [],
    cleanupAgentWorktree: vi.fn(() => ({ ok: true, advanced: false, files: [] })),
    cleanupWorktree: vi.fn((chemin: string, _force: boolean, motif: unknown) => {
      nettoyages.push([lieu(chemin), motif])
      return { ok: true }
    }),
    objetsPresents: () => true,
    revisionExists: () => true,
    blockingDirtyFiles: () => [],
    isExpectedBaseBranch: () => true,
    preparePublishHooks: vi.fn((_agent: string, integration: string) => {
      const crochets = join(integration, '.autowin-publish-hooks')
      mkdirSync(crochets, { recursive: true })
      for (const marque of marques) writeFileSync(join(crochets, marque), '')
      return crochets
    }),
    compensatePostHookChange: vi.fn(() => ({ ok: true, files: ['compense.txt'] })),
    readCompensationPlan: () => ({ plan: 'durable' }),
    compensationPlanRefsMatch: () => true,
    workingTreeFiles: () => ['arbre.txt'],
    hasActiveProcesses: () => false,
    apporteQuelqueChose: () => true,
    deleteRecoveryRefIfExpected: vi.fn(() => ({ deleted: true, advanced: false, files: [] })),
    recoveredPublishedResidue: vi.fn((...args: unknown[]) => ({ residu: args })),
    gitCommonDir: () => join(base, '.git'),
    noterEchecDeBalayage: vi.fn(),
    ...membres
  }
  const appeler =
    <T extends (...args: never[]) => unknown>(fonction: T) =>
    (...args: Parameters<T>): ReturnType<T> =>
      fonction.call(moteur as never, ...args) as ReturnType<T>
  return { moteur, gestes, nettoyages, copie, base, worktreeRoot, racineCopiesDeTaches, appeler }
}

const bloque = (
  reason: string,
  detail?: string,
  files: string[] = ['a.txt'],
  reste: object = {}
): object => ({
  outcome: 'blocked',
  agentId: AGENT,
  files,
  reason,
  ...(detail === undefined ? {} : { detail }),
  ...reste
})

const publier = (
  reglage?: Reglage,
  options?: Parameters<typeof finalisation.finalizeSansSecours>[1]
): { b: ReturnType<typeof banc>; issue: FinalizeResult } => {
  const b = banc(reglage)
  return { b, issue: b.appeler(finalisation.finalizeSansSecours)(AGENT, options) }
}

/** Le même appel rend d'abord `avant`, puis `apres` à partir du rang donné (1 = le premier). */
const aPartirDe = <T>(rang: number, avant: T, apres: T): (() => T) => {
  let appels = 0
  return () => (++appels >= rang ? apres : avant)
}

describe('publier le travail d’un agent', () => {
  it('fusion propre : la base avance, les deux copies sont rangées, l’app connaît les commits', () => {
    const onPrepared = vi.fn()
    const onIntegrated = vi.fn()
    const { b, issue } = publier({}, { onPrepared, onIntegrated, arbreControle: 'arbre-fusion' })
    expect(issue).toEqual({
      outcome: 'merged',
      agentId: AGENT,
      committed: true,
      baseSha: BASE,
      publishedSha: PUBLIE
    })
    expect(onPrepared).toHaveBeenCalledExactlyOnceWith(SHA, BASE)
    expect(onIntegrated).toHaveBeenCalledExactlyOnceWith(PUBLIE, SHA, BASE)
    expect(b.gestes).toContain(`integration: -c commit.gpgsign=false merge --no-edit ${SHA}`)
    expect(b.gestes.filter((g) => g.includes('--ff-only'))).toHaveLength(1)
    expect(b.gestes.some((g) => g.endsWith(`update-ref ${MARQUE} ${PUBLIE}`))).toBe(true)
    expect(b.nettoyages).toEqual([['integration', { raison: 'copie d’intégration terminée' }]])
    expect(b.moteur.cleanupAgentWorktree).toHaveBeenCalledExactlyOnceWith(AGENT, b.copie, SHA)
    expect(b.moteur.preparePublishHooks).toHaveBeenCalledExactlyOnceWith(
      AGENT,
      expect.stringContaining(`integration__${AGENT}__`),
      BASE,
      PUBLIE,
      'main',
      MARQUE,
      ['a.txt'],
      'arbre-index'
    )
  })

  it('le choix humain d’un conflit est passé à git', () => {
    const { b } = publier({}, { conflictStrategy: 'theirs' })
    expect(b.gestes).toContain(
      `integration: -c commit.gpgsign=false merge --no-edit -X theirs ${SHA}`
    )
  })

  describe('sans dossier de copie', () => {
    it('ni branche de récupération : rien à publier', () => {
      const { b, issue } = publier({ sansCopie: true })
      expect(issue).toEqual({ outcome: 'nothing', agentId: AGENT })
      expect(b.gestes).toEqual([`base: rev-parse --verify ${RECUPERATION}`])
    })

    it('sa branche de récupération est rouverte, puis publiée', () => {
      const { b, issue } = publier({
        sansCopie: true,
        git: (c) => (c === `rev-parse --verify ${RECUPERATION}` ? ok(SHA) : undefined)
      })
      expect(issue.outcome).toBe('merged')
      expect(b.gestes[1]).toBe(`base: -c core.longpaths=true worktree add <copie> ${RECUPERATION}`)
    })

    it('git ne la rouvre pas : refus nommé', () => {
      const { issue } = publier({
        sansCopie: true,
        git: (c) =>
          c.endsWith(RECUPERATION) ? (c.includes('worktree') ? refuse() : ok(SHA)) : undefined
      })
      expect(issue).toEqual(
        bloque(
          'merge-failed',
          'La référence de récupération existe mais sa copie n’a pas pu être restaurée.',
          []
        )
      )
    })
  })

  describe('avant toute écriture', () => {
    const NETTOYE = { outcome: 'merged', agentId: AGENT, committed: false }
    const cleanupPublished = (): object => NETTOYE

    it('copie d’un autre dépôt : aucun commit, aucune fusion', () => {
      const commitCopyIfDirty = vi.fn()
      const { b, issue } = publier({ ownershipIssue: () => 'copie étrangère', commitCopyIfDirty })
      expect(issue).toEqual(bloque('merge-failed', 'copie étrangère', []))
      expect(commitCopyIfDirty).not.toHaveBeenCalled()
      expect(b.gestes).toEqual([])
    })

    it('copie étrangère dont le commit est déjà publié : seul le rangement reste', () => {
      const etrangere = { ownershipIssue: () => 'copie étrangère', cleanupPublished }
      expect(publier(etrangere, { expectedAgentSha: SHA }).issue).toBe(NETTOYE)
      expect(
        publier({ ...etrangere, isPublished: () => false }, { expectedAgentSha: SHA }).issue
      ).toEqual(bloque('merge-failed', 'copie étrangère', []))
    })

    it('une compensation en attente est reprise avant tout', () => {
      const reprise = { outcome: 'nothing', agentId: AGENT }
      expect(publier({ resumePendingCompensation: () => reprise }).issue).toBe(reprise)
    })

    it('le commit préparé est déjà dans la base : rangement seul', () => {
      expect(publier({ cleanupPublished }, { expectedAgentSha: SHA }).issue).toBe(NETTOYE)
    })

    it.each<[string, Git]>([
      [
        'un nouveau commit',
        (c, l) => (l === 'copie' && c === 'rev-parse HEAD' ? ok(AUTRE) : undefined)
      ],
      ['un fichier modifié', (c) => (c.startsWith('status') ? ok(' M a.txt\0') : undefined)]
    ])('la copie a changé depuis sa préparation (%s) : refus', (_cas, git) => {
      const { issue } = publier({ git, isPublished: () => false }, { expectedAgentSha: SHA })
      expect(issue).toEqual(
        bloque('merge-failed', 'La copie a changé après la préparation de sa publication.', [
          'change.txt'
        ])
      )
    })

    it('la copie est restée telle que préparée : elle part', () => {
      const { issue } = publier({ isPublished: () => false }, { expectedAgentSha: SHA })
      expect(issue.outcome).toBe('merged')
    })

    it('une opération git en cours dans la base : refus, avec l’adresse du travail mis à l’abri', () => {
      const enCours = { operationInProgress: () => ['conflit.txt'] }
      expect(publier({ ...enCours, secureWorkBeforeRefusal: () => true }).issue).toEqual(
        bloque('base-in-progress', undefined, ['conflit.txt'], { rescueRef: SECOURS })
      )
      expect(publier({ ...enCours, secureWorkBeforeRefusal: () => false }).issue).toEqual(
        bloque('base-in-progress', undefined, ['conflit.txt'])
      )
    })

    it('des fichiers ignorés que rien ne refabrique : refus qui les nomme', () => {
      expect(publier({ preservedIgnoredFiles: () => ['rendu.png'] }).issue).toEqual(
        bloque('ignored-deliverables', 'La copie contient des fichiers ignorés non régénérables.', [
          'rendu.png'
        ])
      )
    })
  })

  describe('le commit de la copie', () => {
    const vraiCommit = { commitCopyIfDirty: finalisation.commitCopyIfDirty }
    const sale = (c: string): Reponse | undefined =>
      c.startsWith('status') ? ok(' M a.txt\0') : undefined

    it('refusé par le crochet du dépôt : refus avec la cause de git, rien n’est publié', () => {
      const { b, issue } = publier({
        ...vraiCommit,
        git: (c) => (c.includes('commit -q') ? refuse('mot \n réservé') : sale(c))
      })
      expect(issue).toEqual(
        bloque('commit-refused', 'Commit de la copie refusé, rien n’a été publié : mot réservé', [])
      )
      expect(b.gestes.some((g) => g.includes('merge'))).toBe(false)
    })

    it('refusé sans un mot : la phrase le dit', () => {
      const { issue } = publier({
        ...vraiCommit,
        git: (c) => (c.includes('commit -q') ? refuse() : sale(c))
      })
      expect(issue).toMatchObject({ detail: expect.stringMatching(/git n’a pas donné de cause$/) })
    })

    it('un autre échec de git remonte tel quel : ce n’est pas un refus', () => {
      expect(() =>
        publier({ ...vraiCommit, git: (c) => (c === 'add -A' ? refuse() : sale(c)) })
      ).toThrow('git a échoué')
    })
  })

  describe.each<[string, Reglage]>([
    [
      'au même commit que la base',
      { git: (c, l) => (l === 'base' && c === 'rev-parse HEAD' ? ok(SHA) : undefined) }
    ],
    [
      'sans aucun fichier à publier',
      { git: (c) => (c.startsWith('diff --name-only') ? ok('') : undefined) }
    ]
  ])('une copie %s', (_cas, sansApport) => {
    it('est rangée, sans fusion', () => {
      const { b, issue } = publier(sansApport)
      expect(issue).toEqual({ outcome: 'nothing', agentId: AGENT })
      expect(b.moteur.cleanupAgentWorktree).toHaveBeenCalledExactlyOnceWith(AGENT, b.copie, SHA)
      expect(b.gestes.some((g) => g.includes('merge'))).toBe(false)
    })

    it.each<[string, Reglage, string, string[], boolean]>([
      [
        'un commit arrivé avant',
        { headAdvance: () => ({ advanced: true, files: ['n.txt'] }) },
        'La copie a reçu un nouveau commit avant son nettoyage.',
        ['n.txt'],
        false
      ],
      [
        'un fichier arrivé avant',
        { unpublishedFiles: () => ['n.txt'] },
        'La copie a reçu de nouveaux fichiers avant son nettoyage.',
        ['n.txt'],
        false
      ],
      [
        'un commit arrivé pendant',
        { cleanupAgentWorktree: vi.fn(() => ({ ok: false, advanced: true, files: ['n.txt'] })) },
        'La copie a reçu un nouveau commit pendant son nettoyage.',
        ['n.txt'],
        true
      ],
      [
        'un dossier tenu',
        { cleanupAgentWorktree: vi.fn(() => ({ ok: false, advanced: false, files: [] })) },
        'La copie agent sans changement n’a pas pu être nettoyée.',
        [],
        true
      ]
    ])('%s : la copie reste, et la raison est dite', (_c, membres, detail, files, tente) => {
      const { b, issue } = publier({ ...sansApport, ...membres })
      expect(issue).toEqual(bloque('merge-failed', detail, files))
      expect(vi.mocked(b.moteur.cleanupAgentWorktree).mock.calls.length > 0).toBe(tente)
    })
  })

  it.each([
    [BASE, 'bbbbbbbb'],
    [SHA, 'aaaaaaaa']
  ])('un commit inconnu de ce dépôt est nommé', (inconnu, court) => {
    const { issue } = publier({
      objetsPresents: () => false,
      revisionExists: (sha: string) => sha !== inconnu
    })
    expect(issue).toEqual(
      bloque(
        'merge-failed',
        `Le commit ${court} n’existe pas dans ce dépôt : copie étrangère ou objets élagués.`,
        []
      )
    )
  })

  it('un fichier visé est modifié dans le dossier de l’utilisateur : refus avant de créer quoi que ce soit', () => {
    const { b, issue } = publier({ blockingDirtyFiles: () => ['a.txt'] })
    expect(issue).toEqual(bloque('base-dirty'))
    expect(b.gestes.some((g) => g.includes('worktree add'))).toBe(false)
  })

  describe('la copie d’intégration', () => {
    it('impossible à créer : refus avec la cause, rien à ranger', () => {
      const { b, issue } = publier({
        git: (c) => (c.includes('worktree add') ? refuse('fatal: disque plein') : undefined)
      })
      expect(issue).toEqual(bloque('merge-failed', 'fatal: disque plein'))
      expect(b.nettoyages).toEqual([])
      expect(b.gestes.some((g) => g.includes('read-tree'))).toBe(false)
    })

    it('créée mais impossible à remplir : refus, et elle est retirée', () => {
      const { b, issue } = publier({
        git: (c) => (c.includes('read-tree') ? refuse('fatal: chemin trop long') : undefined)
      })
      expect(issue).toEqual(bloque('merge-failed', 'fatal: chemin trop long'))
      expect(b.nettoyages).toEqual([['integration', { raison: 'copie d’intégration non peuplée' }]])
    })
  })

  describe('la fusion échoue', () => {
    const echec = (abandon: Reponse = ok()): Git => {
      return (c) =>
        c === 'merge --abort' ? abandon : c.includes('--no-edit') ? refuse('CONFLIT') : undefined
    }
    /** Seule la copie d'intégration porte une fusion en cours. */
    const enCours =
      (files: string[]) =>
      (dossier?: string): string[] | undefined =>
        dossier ? files : undefined

    it('conflit : les fichiers sont nommés, la copie de l’agent reste', () => {
      const { b, issue } = publier({ git: echec(), operationInProgress: enCours(['x.txt']) })
      expect(issue).toEqual({
        outcome: 'conflict',
        agentId: AGENT,
        files: ['x.txt'],
        baseSha: BASE,
        agentSha: SHA
      })
      expect(b.gestes).toContain('integration: merge --abort')
      expect(b.moteur.cleanupAgentWorktree).not.toHaveBeenCalled()
      expect(b.nettoyages).toHaveLength(1)
    })

    it('sans fichier en conflit : refus avec la cause de git', () => {
      expect(publier({ git: echec(), operationInProgress: enCours([]) }).issue).toEqual(
        bloque('merge-failed', 'CONFLIT')
      )
      const sansOperation = publier({ git: echec() })
      expect(sansOperation.issue).toEqual(bloque('merge-failed', 'CONFLIT'))
      expect(sansOperation.b.gestes).not.toContain('integration: merge --abort')
    })

    it.each([
      [refuse('verrou'), ['x.txt'], ['x.txt'], 'CONFLIT\ngit merge --abort: verrou'],
      [refuse(), [], ['a.txt'], 'CONFLIT\ngit merge --abort: échec inconnu']
    ])(
      'l’abandon échoue aussi : les deux causes sont dites',
      (abandon, enConflit, files, detail) => {
        expect(
          publier({ git: echec(abandon), operationInProgress: enCours(enConflit) }).issue
        ).toEqual(bloque('merge-failed', detail, files))
      }
    )
  })

  describe('la base a bougé pendant la préparation : refus réessayable, rien n’est publié', () => {
    const deuxiemeTete = (): Git => {
      let lectures = 0
      return (c, l) =>
        l === 'base' && c === 'rev-parse HEAD' && ++lectures > 1 ? ok(AUTRE) : undefined
    }
    it.each<[string, () => Reglage, object]>([
      [
        'une opération a commencé',
        () => ({ operationInProgress: aPartirDe<string[] | undefined>(2, undefined, ['m.txt']) }),
        bloque('base-in-progress', undefined, ['m.txt'])
      ],
      [
        'un fichier visé vient d’être modifié',
        () => ({ blockingDirtyFiles: aPartirDe<string[]>(2, [], ['a.txt']) }),
        bloque('base-dirty')
      ],
      [
        'elle a avancé',
        () => ({ git: deuxiemeTete() }),
        bloque('base-in-progress', 'La base a avancé pendant la préparation de l’intégration.')
      ],
      [
        'la branche a changé',
        () => ({ isExpectedBaseBranch: () => false }),
        bloque(
          'base-in-progress',
          'La branche courante a changé pendant la préparation de l’intégration.'
        )
      ]
    ])('%s', (_cas, reglage, attendu) => {
      const { b, issue } = publier(reglage())
      expect(issue).toEqual(attendu)
      expect(b.gestes.some((g) => g.includes('--ff-only'))).toBe(false)
      expect(b.nettoyages).toHaveLength(1)
    })

    it('la fusion n’est plus celle qui a été contrôlée', () => {
      const { b, issue } = publier({}, { arbreControle: 'arbre-controle' })
      expect(issue).toEqual(
        bloque(
          'base-in-progress',
          'La fusion a changé depuis son contrôle (la base a avancé) : elle sera recontrôlée.'
        )
      )
      expect(b.gestes.some((g) => g.includes('--ff-only'))).toBe(false)
    })
  })

  describe('une publication déjà commencée', () => {
    const commencee: Git = (c) => (c === `rev-parse --verify ${MARQUE}` ? ok(AUTRE) : undefined)

    it('reprend son commit, sans en marquer un nouveau', () => {
      const onIntegrated = vi.fn()
      const { b, issue } = publier({ git: commencee }, { onIntegrated })
      expect(issue).toMatchObject({ outcome: 'merged', publishedSha: AUTRE })
      expect(onIntegrated).toHaveBeenCalledExactlyOnceWith(AUTRE, SHA, BASE)
      expect(b.gestes.some((g) => g.includes('update-ref'))).toBe(false)
    })

    it.each<[string, Reglage]>([
      ['un commit disparu', { git: commencee, revisionExists: () => false }],
      [
        'qui ne contient pas la base',
        { git: (c, l) => (c.includes(`--is-ancestor ${BASE}`) ? refuse() : commencee(c, l)) }
      ],
      [
        'qui ne contient pas le travail',
        { git: (c, l) => (c.includes(`--is-ancestor ${SHA}`) ? refuse() : commencee(c, l)) }
      ]
    ])('%s : refus', (_cas, reglage) => {
      expect(publier(reglage).issue).toEqual(
        bloque('merge-failed', 'La transaction de publication durable ne correspond plus à ce run.')
      )
    })
  })

  it.each([
    ['AUTOWIN_GUARD: arbre modifié', 'base-in-progress', ['arbre.txt'], /AUTOWIN_GUARD/],
    ['ref verrouillée', 'merge-failed', ['a.txt'], /^ref verrouillée$/],
    ['', 'merge-failed', ['a.txt'], /n’a pas pu être rendue durable\.$/]
  ])('la marque de publication ne s’écrit pas (« %s »)', (stderr, reason, files, detail) => {
    const { b, issue } = publier({
      git: (c) => (c.includes('update-ref') ? refuse(stderr) : undefined)
    })
    expect(issue).toEqual(bloque(reason, expect.stringMatching(detail) as never, files))
    expect(b.gestes.some((g) => g.includes('--ff-only'))).toBe(false)
  })

  const refusDeLaBase =
    (stderr: string, puis?: Git): Git =>
    (c, l) =>
      c.includes('--ff-only') ? refuse(stderr) : puis?.(c, l)

  describe('un crochet de l’utilisateur a changé l’arbre pendant la publication', () => {
    const PRETE = 'compensation-complete'
    const INDEX = 'L’index utilisateur a changé dans un hook pendant la publication.'
    const REFUS = 'Le hook reference-transaction utilisateur a refusé la publication.'
    const ARBRE = 'Le hook utilisateur a modifié le workspace ; la publication a été refusée.'
    const garde = { preserveAgentFiles: true }

    it.each<[string, Git | undefined, string[], string, string, unknown[]]>([
      ['publiée puis changée', undefined, [], 'base-in-progress', INDEX, []],
      ['publiée puis refusée', undefined, ['post-hook-rejected'], 'merge-failed', REFUS, []],
      ['refusée et changée', refusDeLaBase('non'), [], 'base-in-progress', ARBRE, [false]],
      ['refusée', refusDeLaBase('non'), ['post-hook-rejected'], 'merge-failed', REFUS, [false]]
    ])('%s : tout est remis, et la raison est dite', (_c, git, marques, reason, detail, reste) => {
      const { b, issue } = publier({ git, marques: ['post-hook-change', PRETE, ...marques] })
      expect(issue).toEqual(bloque(reason, detail, ['compense.txt'], garde))
      expect(b.moteur.compensatePostHookChange).toHaveBeenCalledExactlyOnceWith(
        AGENT,
        expect.stringMatching(/\.autowin-publish-hooks$/),
        ['a.txt'],
        BASE,
        PUBLIE,
        'main',
        ...reste
      )
    })

    it.each<[string, Git | undefined, string]>([
      ['publiée', undefined, 'La publication compensée n’a pas pu être libérée sans course.'],
      [
        'refusée',
        refusDeLaBase('non'),
        'Le refus du hook n’a pas pu être compensé et libéré sans course.'
      ]
    ])('%s, et la remise échoue : la cause passe avant la phrase générale', (_c, git, general) => {
      const echoue = (detail?: string): FinalizeResult =>
        publier({
          git,
          marques: ['post-hook-change', PRETE],
          compensatePostHookChange: () => ({ ok: false, files: ['r.txt'], detail })
        }).issue
      expect(echoue()).toEqual(bloque('merge-failed', general, ['r.txt'], garde))
      expect(echoue('verrou')).toEqual(bloque('merge-failed', 'verrou', ['r.txt'], garde))
    })

    it('la remise n’est pas finie : la copie d’intégration n’est jamais effacée sans plan sûr', () => {
      const pasFinie = (membres: Reglage): ReturnType<typeof publier> =>
        publier({ marques: ['post-hook-change'], ...membres })
      for (const membres of [
        { readCompensationPlan: () => undefined },
        { readCompensationPlan: () => 'invalid' },
        { compensationPlanRefsMatch: () => false }
      ]) {
        const { b, issue } = pasFinie(membres)
        expect(issue).toEqual(bloque('merge-failed', INDEX, ['compense.txt'], garde))
        expect(b.nettoyages).toEqual([])
      }
      const sure = pasFinie({})
      expect(sure.issue).toEqual(bloque('base-in-progress', INDEX, ['compense.txt'], garde))
      expect(sure.b.nettoyages).toHaveLength(1)
    })
  })

  describe('git refuse d’avancer la base', () => {
    const libre = { acknowledgePublication: () => true }

    it('la cause de git est rendue', () => {
      expect(publier({ ...libre, git: refusDeLaBase('fatal: non') }).issue).toEqual(
        bloque('merge-failed', 'fatal: non')
      )
    })

    it('la marque ne se retire pas : c’est dit', () => {
      const acknowledgePublication = vi.fn(() => false)
      expect(publier({ acknowledgePublication, git: refusDeLaBase('non') }).issue).toEqual(
        bloque('merge-failed', 'La transaction refusée n’a pas pu être libérée sans course.')
      )
      expect(acknowledgePublication).toHaveBeenCalledExactlyOnceWith(AGENT, PUBLIE)
    })

    it.each<[string, () => Reglage, object]>([
      [
        'l’index a changé',
        () => ({ git: refusDeLaBase('AUTOWIN_GUARD:index-changed') }),
        bloque('base-in-progress', 'L’index utilisateur a changé pendant la publication.', [
          'arbre.txt'
        ])
      ],
      [
        'une opération a commencé',
        () => ({
          git: refusDeLaBase('non'),
          operationInProgress: aPartirDe<string[] | undefined>(3, undefined, ['m.txt'])
        }),
        bloque('base-in-progress', undefined, ['m.txt'])
      ],
      [
        'la base a avancé',
        () => {
          let lectures = 0
          return {
            git: refusDeLaBase('non', (c, l) =>
              l === 'base' && c === 'rev-parse HEAD' && ++lectures > 2 ? ok(AUTRE) : undefined
            )
          }
        },
        bloque('base-in-progress', 'La base a avancé pendant la publication de l’intégration.')
      ],
      [
        'la branche a changé',
        () => ({ git: refusDeLaBase('non'), isExpectedBaseBranch: aPartirDe(2, true, false) }),
        bloque(
          'base-in-progress',
          'La branche courante a changé pendant la publication de l’intégration.'
        )
      ],
      [
        'un fichier visé vient d’être modifié',
        () => ({
          git: refusDeLaBase('non'),
          blockingDirtyFiles: aPartirDe<string[]>(3, [], ['a.txt'])
        }),
        bloque('base-dirty')
      ]
    ])('parce que %s : la raison est celle-là', (_cas, reglage, attendu) => {
      expect(publier({ ...libre, ...reglage() }).issue).toEqual(attendu)
    })
  })

  it('une exception pendant la publication devient un refus, et la copie d’intégration part', () => {
    const { b, issue } = publier({
      preparePublishHooks: () => {
        throw new Error('crochets illisibles')
      }
    })
    expect(issue).toEqual(
      bloque('merge-failed', expect.stringContaining('crochets illisibles') as never)
    )
    expect(b.nettoyages).toHaveLength(1)
  })

  describe('la base est publiée, le rangement ne suit pas', () => {
    const publiee = (outcome: string, detail: string, files: string[]): object => ({
      outcome,
      agentId: AGENT,
      files,
      baseSha: BASE,
      publishedSha: PUBLIE,
      agentSha: SHA,
      detail
    })
    it.each<[string, Reglage, object]>([
      [
        'la copie d’intégration est tenue',
        { cleanupWorktree: () => ({ ok: false }) },
        publiee('cleanup-pending', 'La copie d’intégration n’a pas pu être nettoyée.', ['a.txt'])
      ],
      [
        'un commit tardif',
        { headAdvance: () => ({ advanced: true, files: ['t.txt'] }) },
        publiee('published-residue', 'La copie a reçu un nouveau commit pendant sa publication.', [
          't.txt'
        ])
      ],
      [
        'un fichier tardif',
        { unpublishedFiles: () => ['t.txt'] },
        publiee(
          'published-residue',
          'La copie a reçu de nouveaux fichiers pendant sa publication.',
          ['t.txt']
        )
      ],
      [
        'un commit pendant le nettoyage',
        { cleanupAgentWorktree: () => ({ ok: false, advanced: true, files: ['t.txt'] }) },
        publiee('published-residue', 'La copie a reçu un nouveau commit pendant son nettoyage.', [
          't.txt'
        ])
      ],
      [
        'un fichier pendant le rangement',
        { cleanupAgentWorktree: () => ({ ok: false, advanced: false, files: ['t.txt'] }) },
        publiee(
          'published-residue',
          'La copie a reçu de nouveaux fichiers pendant son rangement.',
          ['t.txt']
        )
      ],
      [
        'le dossier est tenu',
        { cleanupAgentWorktree: () => ({ ok: false, advanced: false, files: [] }) },
        publiee(
          'cleanup-pending',
          'La base est publiée, mais la copie agent n’a pas pu être nettoyée.',
          ['a.txt']
        )
      ]
    ])('%s', (_cas, reglage, attendu) => {
      expect(publier(reglage).issue).toEqual(attendu)
    })

    it('rien n’est publié et la copie d’intégration est tenue : refus', () => {
      expect(
        publier({ cleanupWorktree: () => ({ ok: false }), isExpectedBaseBranch: () => false }).issue
      ).toEqual(bloque('merge-failed', 'La copie d’intégration en échec n’a pas pu être nettoyée.'))
    })
  })
})

describe('un refus repart avec l’adresse du travail', () => {
  const finir = (issue: object, reglage: Reglage = {}) => {
    const secureWorkBeforeRefusal = vi.fn(() => true)
    const b = banc({ finalizeSansSecours: () => issue, secureWorkBeforeRefusal, ...reglage })
    const rendu = b.appeler(finalisation.finalize)(AGENT, { task: 'la tâche' })
    return { rendu, secours: b.moteur.secureWorkBeforeRefusal as typeof secureWorkBeforeRefusal, b }
  }

  it.each([
    { outcome: 'merged' },
    { outcome: 'blocked', reason: 'base-in-progress', rescueRef: 'refs/deja' }
  ])('une issue qui n’en a pas besoin passe telle quelle', (issue) => {
    const { rendu, secours } = finir(issue)
    expect(rendu).toBe(issue)
    expect(secours).not.toHaveBeenCalled()
  })

  it.each([
    { outcome: 'blocked', reason: 'merge-failed' },
    { outcome: 'conflict', files: ['x'] }
  ])('un refus ou un conflit reçoit l’adresse de secours', (issue) => {
    const { rendu, secours, b } = finir(issue)
    expect(rendu).toEqual({ ...issue, rescueRef: SECOURS })
    expect(secours).toHaveBeenCalledExactlyOnceWith(AGENT, b.copie, 'la tâche')
  })

  it('aucune adresse promise sans copie, ni quand le secours échoue', () => {
    const issue = { outcome: 'blocked', reason: 'merge-failed' }
    expect(finir(issue, { sansCopie: true }).rendu).toBe(issue)
    expect(finir(issue, { secureWorkBeforeRefusal: () => false }).rendu).toBe(issue)
  })

  it('un fichier de l’utilisateur gêne : adresse d’attente, et surtout aucun commit de secours', () => {
    const issue = { outcome: 'blocked', reason: 'base-dirty' }
    const { rendu, secours } = finir(issue)
    expect(rendu).toEqual({ ...issue, stagedRef: `refs/autowin/integration/${AGENT}` })
    expect(secours).not.toHaveBeenCalled()
    expect(finir(issue, { poserAttenteDIntegration: () => undefined }).rendu).toEqual(issue)
  })
})

describe('l’adresse d’attente', () => {
  const ADRESSE = `refs/autowin/integration/${AGENT}`
  const poser = (reglage?: Reglage) => {
    const b = banc(reglage)
    return { ref: b.appeler(finalisation.poserAttenteDIntegration)(AGENT), gestes: b.gestes }
  }
  it('désigne le commit de la copie', () => {
    const { ref, gestes } = poser()
    expect(ref).toBe(ADRESSE)
    expect(gestes.at(-1)).toBe(`base: update-ref ${ADRESSE} ${SHA}`)
  })
  it.each<[string, Reglage]>([
    ['sans copie', { sansCopie: true }],
    ['copie illisible', { git: (c) => (c === 'rev-parse HEAD' ? refuse() : undefined) }],
    ['aucun commit', { git: (c) => (c === 'rev-parse HEAD' ? ok(' ') : undefined) }],
    ['commit absent du dépôt', { revisionExists: () => false }]
  ])('%s : aucune écriture, aucune promesse', (_cas, reglage) => {
    const { ref, gestes } = poser(reglage)
    expect(ref).toBeUndefined()
    expect(gestes.some((g) => g.includes('update-ref'))).toBe(false)
  })
  it('git refuse de l’écrire : elle n’est pas annoncée', () => {
    expect(poser({ git: (c) => (c.startsWith('update-ref') ? refuse() : undefined) }).ref).toBe(
      undefined
    )
  })
})

describe('mettre le travail à l’abri avant un refus', () => {
  const abriter = (reglage?: Reglage) => {
    const b = banc(reglage)
    return { fait: b.appeler(finalisation.secureWorkBeforeRefusal)(AGENT, b.copie), b }
  }
  const commits =
    (reponse: Reponse): Git =>
    (c) =>
      c.startsWith('rev-list') ? reponse : undefined
  const ADRESSE = `base: update-ref ${SECOURS} ${SHA}`

  it('des fichiers modifiés, ou un commit qu’aucune branche ne porte : adresse posée', () => {
    const modifie = abriter({ git: (c) => (c.startsWith('status') ? ok(' M a') : undefined) })
    expect(modifie.fait).toBe(true)
    expect(modifie.b.gestes.at(-1)).toBe(ADRESSE)
    const commite = abriter({ git: commits(ok('1\n')) })
    expect(commite.fait).toBe(true)
    expect(commite.b.gestes.at(-1)).toBe(ADRESSE)
  })

  it.each<[string, Reglage]>([
    ['rien à sauver', { git: commits(ok('0')) }],
    ['un compte vide', { git: commits(ok('')) }],
    ['un compte illisible', { git: commits(refuse()) }],
    ['une copie d’un autre dépôt', { git: commits(ok('1')), ownershipIssue: () => 'étrangère' }]
  ])('%s : aucune écriture', (_cas, reglage) => {
    const { fait, b } = abriter(reglage)
    expect(fait).toBe(false)
    expect(b.gestes.some((g) => g.includes('update-ref'))).toBe(false)
  })

  it('un échec de git reste un « non », jamais une exception', () => {
    expect(
      abriter({ git: (c) => (c.startsWith('update-ref') ? refuse() : commits(ok('1'))(c, '')) })
        .fait
    ).toBe(false)
    expect(abriter({ git: (c) => (c.startsWith('status') ? refuse() : undefined) }).fait).toBe(
      false
    )
  })
})

describe('committer la copie', () => {
  const committer = (git?: Git) => {
    const b = banc({ git })
    return { rendu: b.appeler(finalisation.commitCopyIfDirty)(AGENT, b.copie), gestes: b.gestes }
  }
  it('rien de modifié : aucun commit', () => {
    const { rendu, gestes } = committer()
    expect(rendu).toEqual({ sha: SHA, committed: false })
    expect(gestes.some((g) => /add|commit|reset|clean|update-ref/.test(g))).toBe(false)
  })
  it('des modifications : tout est ajouté, puis committé', () => {
    const { rendu, gestes } = committer((c) => (c.startsWith('status') ? ok(' M a') : undefined))
    expect(rendu).toEqual({ sha: SHA, committed: true })
    const ajout = gestes.indexOf('copie: add -A')
    expect(ajout).toBeGreaterThan(-1)
    expect(gestes.findIndex((g) => g.includes('commit -q -m'))).toBeGreaterThan(ajout)
  })
  it('un règlement de conflit coupé : le travail d’avant est rendu, et son ancre retirée', () => {
    const ref = refDuReglement(AGENT)
    const { gestes } = committer((c) =>
      c === `rev-parse --verify --quiet ${ref}` ? ok(`${AUTRE}\n`) : undefined
    )
    expect(gestes.slice(1, 4)).toEqual([
      `copie: -c core.longpaths=true reset --hard ${AUTRE}`,
      'copie: -c core.longpaths=true clean -fd',
      `base: update-ref -d ${ref}`
    ])
  })
})

describe('retirer la marque d’une publication', () => {
  const lectures = (...reponses: Reponse[]): Git => {
    let rang = 0
    return (c) => (c.startsWith('rev-parse --verify') ? reponses[rang++] : undefined)
  }
  it.each<[string, Git, boolean, boolean]>([
    ['déjà absente', lectures(refuse()), true, false],
    ['celle d’un autre commit', lectures(ok(AUTRE)), false, false],
    ['la sienne', lectures(ok(PUBLIE), refuse()), true, true],
    ['revenue aussitôt', lectures(ok(PUBLIE), ok(AUTRE)), false, true]
  ])('%s', (_cas, git, attendu, retiree) => {
    const b = banc({ git })
    expect(b.appeler(finalisation.acknowledgePublication)(AGENT, PUBLIE)).toBe(attendu)
    expect(b.gestes.includes(`base: update-ref -d ${MARQUE} ${PUBLIE}`)).toBe(retiree)
  })
  it('git refuse de la retirer : non', () => {
    const lire = lectures(ok(PUBLIE), refuse())
    const b = banc({ git: (c, l) => (c.startsWith('update-ref') ? refuse() : lire(c, l)) })
    expect(b.appeler(finalisation.acknowledgePublication)(AGENT, PUBLIE)).toBe(false)
  })
})

describe('les noms de refs', () => {
  it('refusent un identifiant qui sortirait de leur espace', () => {
    const b = banc()
    expect(b.appeler(finalisation.publicationMarkerRef)(AGENT)).toBe(MARQUE)
    expect(b.appeler(finalisation.rescueRef)(AGENT)).toBe(SECOURS)
    expect(() => b.appeler(finalisation.publicationMarkerRef)('../main')).toThrow()
    expect(() => b.appeler(finalisation.rescueRef)('../main')).toThrow()
    expect(() => b.appeler(finalisation.cleanupPublished)('../main', PUBLIE)).toThrow()
  })
  it('« publié » se lit sur la branche demandée, sinon sur la tête', () => {
    const b = banc()
    expect(b.appeler(finalisation.isPublished)(SHA, 'main')).toBe(true)
    expect(b.appeler(finalisation.isPublished)(SHA)).toBe(true)
    expect(b.gestes).toEqual([
      `base: merge-base --is-ancestor ${SHA} refs/heads/main`,
      `base: merge-base --is-ancestor ${SHA} HEAD`
    ])
  })
})

describe('ranger une copie déjà publiée', () => {
  const ranger = (reglage?: Reglage, preparer?: (b: ReturnType<typeof banc>) => void) => {
    const b = banc(reglage)
    preparer?.(b)
    return { b, issue: b.appeler(finalisation.cleanupPublished)(AGENT, PUBLIE, 'main', SHA) }
  }
  const FINI = { outcome: 'merged', agentId: AGENT, committed: false }
  const reste = (outcome: string, detail: string, files: string[] = []): object => ({
    outcome,
    agentId: AGENT,
    files,
    publishedSha: PUBLIE,
    agentSha: SHA,
    detail
  })

  it('la copie part ; le commit de l’agent, à défaut, est celui publié', () => {
    const { b, issue } = ranger()
    expect(issue).toEqual(FINI)
    expect(b.moteur.cleanupAgentWorktree).toHaveBeenCalledExactlyOnceWith(AGENT, b.copie, SHA)
  })

  it('pas dans la base : rien n’est touché', () => {
    const { b, issue } = ranger({ isPublished: () => false })
    expect(issue).toEqual(
      bloque('merge-failed', 'La publication annoncée n’est pas présente dans la base.', [])
    )
    expect(b.moteur.cleanupAgentWorktree).not.toHaveBeenCalled()
  })

  describe('les copies d’intégration restées là', () => {
    const poser = (b: ReturnType<typeof banc>): void => {
      for (const nom of [`integration__${AGENT}__1`, 'integration__agent-2__1', 'autre'])
        mkdirSync(join(b.worktreeRoot, nom))
      writeFileSync(join(b.worktreeRoot, `integration__${AGENT}__fichier`), '')
    }
    it('seules celles de cet agent partent', () => {
      const { b } = ranger({}, poser)
      expect(vi.mocked(b.moteur.cleanupWorktree).mock.calls).toEqual([
        [
          join(b.worktreeRoot, `integration__${AGENT}__1`),
          true,
          { raison: 'copie d’intégration publiée' }
        ]
      ])
    })
    it('l’une est tenue : réessai annoncé, la copie de l’agent attend', () => {
      const { b, issue } = ranger({ cleanupWorktree: vi.fn(() => ({ ok: false })) }, poser)
      expect(issue).toEqual(
        reste(
          'cleanup-pending',
          'Le retour est publié ; le rangement de la copie technique sera réessayé.'
        )
      )
      expect(b.moteur.cleanupAgentWorktree).not.toHaveBeenCalled()
    })
  })

  it('aucune racine de copies : rien à ranger', () => {
    expect(ranger({ sansCopie: true }, (b) => supprimerArbre(b.worktreeRoot)).issue).toEqual(FINI)
  })

  describe('le dossier est déjà parti', () => {
    const branche =
      (sha: string): Git =>
      (c) =>
        c === `rev-parse --verify refs/heads/${RECUPERATION}` ? ok(sha) : undefined

    it('sans branche de récupération : fini', () => {
      const { b, issue } = ranger({ sansCopie: true })
      expect(issue).toEqual(FINI)
      expect(b.moteur.deleteRecoveryRefIfExpected).not.toHaveBeenCalled()
    })
    it('sa branche porte autre chose : le reste est nommé, la branche garde le travail', () => {
      const { b, issue } = ranger({ sansCopie: true, git: branche(AUTRE) })
      expect(issue).toEqual({ residu: [AGENT, RECUPERATION, PUBLIE, SHA, ['a.txt']] })
      expect(b.gestes).toContain(`base: diff --name-only -z ${SHA}..${AUTRE}`)
      expect(b.moteur.deleteRecoveryRefIfExpected).not.toHaveBeenCalled()
    })
    it.each<[string, object, object]>([
      ['la branche part', { deleted: true, advanced: false, files: [] }, FINI],
      [
        'elle avance au même moment',
        { deleted: false, advanced: true, files: ['n.txt'] },
        { residu: [AGENT, RECUPERATION, PUBLIE, SHA, ['n.txt']] }
      ],
      [
        'elle résiste',
        { deleted: false, advanced: false, files: [] },
        reste(
          'cleanup-pending',
          'Le retour est publié ; sa référence de récupération sera rangée plus tard.'
        )
      ]
    ])('%s', (_cas, retrait, attendu) => {
      const { issue } = ranger({
        sansCopie: true,
        git: branche(SHA),
        deleteRecoveryRefIfExpected: () => retrait
      })
      expect(issue).toEqual(attendu)
    })
  })

  it('une copie d’un autre dépôt n’est pas touchée', () => {
    const { b, issue } = ranger({ ownershipIssue: () => 'étrangère' })
    expect(issue).toEqual(reste('cleanup-pending', 'étrangère'))
    expect(b.moteur.cleanupAgentWorktree).not.toHaveBeenCalled()
  })

  it.each<[string, Reglage, string, string, string[]]>([
    [
      'du travail arrivé après',
      {
        headAdvance: () => ({ advanced: true, files: ['c.txt', 'n.txt'] }),
        unpublishedFiles: () => ['n.txt']
      },
      'published-residue',
      'La copie a reçu du nouveau travail après sa publication et reste conservée.',
      ['c.txt', 'n.txt']
    ],
    [
      'un seul fichier non committé',
      { unpublishedFiles: () => ['n.txt'] },
      'published-residue',
      'La copie a reçu du nouveau travail après sa publication et reste conservée.',
      ['n.txt']
    ],
    [
      'un commit pendant le rangement',
      { cleanupAgentWorktree: () => ({ ok: false, advanced: true, files: ['c.txt'] }) },
      'published-residue',
      'La copie a reçu un nouveau commit pendant son rangement.',
      ['c.txt']
    ],
    [
      'un fichier pendant le rangement',
      { cleanupAgentWorktree: () => ({ ok: false, advanced: false, files: ['n.txt'] }) },
      'published-residue',
      'La copie a reçu de nouveaux fichiers pendant son rangement.',
      ['n.txt']
    ],
    [
      'un dossier tenu',
      { cleanupAgentWorktree: () => ({ ok: false, advanced: false, files: [] }) },
      'cleanup-pending',
      'Le retour est publié ; le rangement du bureau sera réessayé.',
      []
    ]
  ])('%s : rien n’est perdu, et c’est dit', (_cas, reglage, outcome, detail, files) => {
    expect(ranger(reglage).issue).toEqual(reste(outcome, detail, files))
  })
})

describe('supprimer une copie à la demande', () => {
  it('déjà absente : rien à faire', () => {
    const b = banc({ sansCopie: true, hasActiveProcesses: () => true })
    expect(() => b.appeler(finalisation.remove)(AGENT)).not.toThrow()
    expect(() => b.appeler(finalisation.discard)(AGENT)).not.toThrow()
    expect(b.gestes).toEqual([])
  })

  it('encore utilisée : refus dit à l’appelant, rien n’est supprimé', () => {
    const b = banc({ hasActiveProcesses: () => true })
    const refus = `La copie ${AGENT} est encore utilisée par un CLI actif.`
    expect(() => b.appeler(finalisation.remove)(AGENT)).toThrow(refus)
    expect(() => b.appeler(finalisation.discard)(AGENT)).toThrow(refus)
    expect(b.moteur.cleanupAgentWorktree).not.toHaveBeenCalled()
    expect(b.nettoyages).toEqual([])
  })

  it('elle porte encore du travail : conservée, et l’appelant le sait', () => {
    const libre = banc()
    libre.appeler(finalisation.remove)(AGENT)
    expect(libre.moteur.cleanupAgentWorktree).toHaveBeenCalledExactlyOnceWith(
      AGENT,
      libre.copie,
      SHA
    )
    const retenue = banc({ cleanupAgentWorktree: () => ({ ok: false }) })
    expect(() => retenue.appeler(finalisation.remove)(AGENT)).toThrow(
      `La copie ${AGENT} contient encore du travail et a été conservée.`
    )
  })

  it('jeter : le commit reçoit son adresse AVANT que le dossier parte', () => {
    const b = banc({
      cleanupWorktree: (chemin: string, force: boolean, motif: unknown) => {
        b.gestes.push('retrait')
        expect([chemin, force, motif]).toEqual([
          b.copie,
          true,
          {
            raison: 'jeter le travail retenu',
            passeOutre: 'jeté sur demande explicite de l’utilisateur'
          }
        ])
        return { ok: true }
      }
    })
    b.appeler(finalisation.discard)(AGENT)
    expect(b.gestes.slice(-2)).toEqual([`base: branch -f ${RECUPERATION} ${SHA}`, 'retrait'])
  })

  it('jeter : la copie d’un autre dépôt et un retrait raté sont dits', () => {
    const etrangere = banc({ ownershipIssue: () => 'étrangère' })
    expect(() => etrangere.appeler(finalisation.discard)(AGENT)).toThrow('étrangère')
    expect(etrangere.nettoyages).toEqual([])
    const jeter = (detail?: string) => () =>
      banc({ cleanupWorktree: () => ({ ok: false, detail }) }).appeler(finalisation.discard)(AGENT)
    expect(jeter('verrou')).toThrow('verrou')
    expect(jeter()).toThrow(`La copie ${AGENT} n’a pas pu être supprimée.`)
  })
})

describe('l’adresse de secours d’un commit', () => {
  const ANCRE = `base: branch -f ${RECUPERATION} ${SHA}`
  const ancrer = (reglage?: Reglage): string[] => {
    const b = banc(reglage)
    b.appeler(finalisation.ancrerAvantSuppression)(AGENT, b.copie)
    return b.gestes
  }
  const deja =
    (sha: string, contenu: boolean): Git =>
    (c) =>
      c.startsWith('rev-parse --verify refs/heads/')
        ? ok(`${sha}\n`)
        : c.startsWith('merge-base')
          ? contenu
            ? ok()
            : refuse()
          : undefined

  it('est posée si le commit apporte quelque chose, et seulement alors', () => {
    expect(ancrer().at(-1)).toBe(ANCRE)
    expect(ancrer({ apporteQuelqueChose: () => false })).not.toContain(ANCRE)
    expect(ancrer({ git: (c) => (c === 'rev-parse HEAD' ? refuse() : undefined) })).toHaveLength(1)
  })

  it('un travail plus ancien et différent y était : il est mis de côté d’abord', () => {
    const gestes = ancrer({ git: deja(AUTRE, false) })
    expect(gestes.slice(-2)).toEqual([
      `base: branch -f ${RECUPERATION}-${AUTRE.slice(0, 12)} ${AUTRE}`,
      ANCRE
    ])
  })

  it.each<[string, Reglage]>([
    ['le même commit', { git: deja(SHA, false) }],
    ['un commit que le nouveau contient', { git: deja(AUTRE, true) }],
    [
      'un commit qui n’apporte plus rien',
      { git: deja(AUTRE, false), apporteQuelqueChose: (sha: string) => sha === SHA }
    ]
  ])('%s : rien à mettre de côté', (_cas, reglage) => {
    const gestes = ancrer(reglage)
    expect(gestes.filter((g) => g.includes('branch -f'))).toEqual([ANCRE])
  })
})

describe('balayer les coquilles vides', () => {
  /** Une copie liée à `commun` : un `.git` fichier, comme git l'écrit. */
  const lier = (chemin: string, commun: string): void => {
    mkdirSync(chemin, { recursive: true })
    mkdirSync(join(commun, 'worktrees', 'x'), { recursive: true })
    writeFileSync(join(chemin, '.git'), `gitdir: ${join(commun, 'worktrees', 'x')}\n`)
  }

  it('seules partent les coquilles de ce dépôt qu’aucune reprise ne garde, leur commit ancré avant', () => {
    const ancres: string[] = []
    const b = banc({
      sansCopie: true,
      ancrerAvantSuppression: (agent: string, chemin: string) => {
        expect(existsSync(chemin)).toBe(true)
        ancres.push(agent)
      }
    })
    const ici = join(b.base, '.git')
    lier(join(b.worktreeRoot, 'agent__vide'), ici)
    lier(join(b.worktreeRoot, 'agent__plein'), ici)
    writeFileSync(join(b.worktreeRoot, 'agent__plein', 'travail.txt'), 'x')
    lier(join(b.worktreeRoot, 'agent__garde'), ici)
    writeFileSync(join(b.worktreeRoot, 'note.txt'), 'x')
    lier(join(b.racineCopiesDeTaches, 'run-a'), ici)
    lier(join(b.racineCopiesDeTaches, 'run-b'), join(b.base, '..', 'autre', '.git'))

    const parties = b.appeler(finalisation.balayerLesCoquilles)()

    expect(parties.sort()).toEqual(['agent__vide', 'run-a'])
    expect(existsSync(join(b.worktreeRoot, 'agent__vide'))).toBe(false)
    expect(readFileSync(join(b.worktreeRoot, 'agent__plein', 'travail.txt'), 'utf8')).toBe('x')
    expect(existsSync(join(b.racineCopiesDeTaches, 'run-b'))).toBe(true)
    expect(existsSync(join(b.worktreeRoot, 'agent__garde'))).toBe(true)
    expect(ancres.sort()).toEqual(['garde', 'run-a', 'vide'])
    expect(b.moteur.noterEchecDeBalayage).not.toHaveBeenCalled()
  })

  it('la trace d’un retrait ne s’écrit pas : l’échec est noté, la copie est bien partie', () => {
    const b = banc({ sansCopie: true, ancrerAvantSuppression: () => undefined })
    mkdirSync(join(b.worktreeRoot, 'agent__vide'))
    // Un dossier à la place du journal : l'ajout échoue, comme sur un fichier verrouillé.
    mkdirSync(join(b.worktreeRoot, JOURNAL_DES_RETRAITS, 'plein'), { recursive: true })
    writeFileSync(join(b.worktreeRoot, JOURNAL_DES_RETRAITS, 'plein', 'x'), '')
    expect(b.appeler(finalisation.balayerLesCoquilles)()).toEqual(['agent__vide'])
    expect(b.moteur.noterEchecDeBalayage).toHaveBeenCalledExactlyOnceWith(
      join(b.worktreeRoot, 'agent__vide'),
      expect.stringMatching(/^trace du retrait non écrite/)
    )
  })
})
