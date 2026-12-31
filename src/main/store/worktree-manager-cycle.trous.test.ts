import '../fichiers/disque-en-memoire.test-helpers'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Créer, décrire, reprendre et retirer une copie, sans vrai git : ce qui part, ce qui reste, et la phrase
 * qui dit pourquoi un lancement ou une reprise s'arrête.
 */

const joue = vi.hoisted(() => ({
  historiques: [] as Array<[string, string[]]>,
  delies: [] as string[],
  lies: [] as string[][]
}))
vi.mock('./historique-cli-copie', () => ({
  copiesVivantes: () => ['voisine'],
  supprimerHistoriqueCli: (chemin: string, voisines: string[]) =>
    void joue.historiques.push([chemin, voisines])
}))
vi.mock('./dependances-copie-agent', async (importer) => ({
  ...(await importer<typeof import('./dependances-copie-agent')>()),
  delierLesDependances: (chemin: string) => void joue.delies.push(chemin),
  lierLesDependances: (...chemins: string[]) => {
    joue.lies.push(chemins)
    return { fait: 'lie' }
  },
  messageLiaison: () => 'dépendances liées'
}))

import { supprimerArbre } from '../fichiers/fs-supprimer'
import { WorktreeManager } from './worktree-manager'
import type { WorktreeRecoveryContext } from './worktree-manager-types'
import { DETAIL_POINT_DE_REPRISE_VIVANT } from './worktree-manager-outils'

type Reponse = string | number | ((args: string[], dossier: string) => string | number)
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const C = 'c'.repeat(40)

let racine: string
let depot: string
let copies: string
let copie: string
let moteur: WorktreeManager
let git: Record<string, Reponse>
let appels: string[]
let etrangere: string | undefined
let restes: string[]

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
const passeOutre = (plus: object): void => void Object.assign(moteur, plus)
const poser = (): void => {
  mkdirSync(copie, { recursive: true })
  writeFileSync(join(copie, '.git'), 'gitdir: ailleurs')
}
const retirer = (): string => (rmSync(copie, { recursive: true, force: true }), '')

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'cycle-trous-'))
  depot = join(racine, 'depot')
  copies = join(racine, 'worktrees')
  copie = join(copies, 'agent__x')
  for (const dossier of [depot, copies]) mkdirSync(dossier, { recursive: true })
  git = {}
  appels = []
  etrangere = undefined
  restes = []
  Object.assign(joue, { historiques: [], delies: [], lies: [] })
  moteur = Object.assign(Object.create(WorktreeManager.prototype) as object, {
    baseRepo: depot,
    worktreeRoot: copies,
    copiesProtegees: new Set<string>(),
    echecsDeBalayage: new Map(),
    pathFor: (id: string) => join(copies, `agent__${id}`),
    tryGitFn: (dossier: string, args: string[]) => jouerGit(args, dossier),
    tryGitAsyncFn: async (dossier: string, args: string[]) => jouerGit(args, dossier),
    git: (dossier: string, args: string[]) => {
      const sortie = jouerGit(args, dossier)
      if (sortie.code !== 0) throw new Error(sortie.stderr)
      return args.includes('-z') ? sortie.stdout : sortie.stdout.trim()
    },
    ownershipIssue: () => etrangere,
    unpublishedFiles: () => restes,
    removeDirFn: (chemin: string) => rmSync(chemin, { recursive: true }),
    removeDirAsyncFn: async (chemin: string) => rmSync(chemin, { recursive: true }),
    currentBaseBranch: () => 'main'
  }) as unknown as WorktreeManager
})
afterEach(() => supprimerArbre(racine))

describe('la tête d’une copie dont la branche a disparu', () => {
  it('nomme la branche seulement si le commit manque et qu’une branche est désignée', () => {
    git = { 'rev-parse': A, 'symbolic-ref': 'refs/heads/x' }
    expect(moteur.refManquanteDeHead(copie)).toBeUndefined()
    git = { 'rev-parse': 1, 'symbolic-ref': 'refs/heads/x\n' }
    expect(moteur.refManquanteDeHead(copie)).toBe('refs/heads/x')
    git = { 'rev-parse': 1, 'symbolic-ref': '\n' }
    expect(moteur.refManquanteDeHead(copie)).toBeUndefined()
    git = { 'rev-parse': 1, 'symbolic-ref': 1 }
    expect(moteur.refManquanteDeHead(copie)).toBeUndefined()
  })

  it('le dernier commit noté se relit dans son journal ; illisible ou mal formé : rien', () => {
    poser()
    const liens = join(racine, 'liens')
    mkdirSync(join(liens, 'logs'), { recursive: true })
    const journal = (texte: string): string | undefined => {
      writeFileSync(join(liens, 'logs', 'HEAD'), texte)
      return moteur.shaDuReflog(copie)
    }
    expect(moteur.shaDuReflog(copie)).toBeUndefined()
    writeFileSync(join(copie, '.git'), `gitdir: ${liens}\n`)
    expect(journal(`${A} ${B} moi\n${B} ${C} moi\n\n`)).toBe(C)
    expect(journal('')).toBeUndefined()
    expect(journal('un')).toBeUndefined()
    expect(journal(`${A} court moi`)).toBeUndefined()
    writeFileSync(join(copie, '.git'), liens)
    expect(moteur.shaDuReflog(copie)).toBeUndefined()
  })
})

describe.each([
  [
    'd’un trait',
    async (...a: Parameters<WorktreeManager['cleanupWorktree']>) => moteur.cleanupWorktree(...a)
  ],
  [
    'en fond',
    (...a: Parameters<WorktreeManager['cleanupWorktree']>) => moteur.cleanupWorktreeAsync(...a)
  ]
] as const)('retirer une copie %s', (_forme, nettoyer) => {
  const journal = (): Array<{ run: string; raison: string }> =>
    readFileSync(join(copies, '.retraits.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((ligne) => JSON.parse(ligne) as { run: string; raison: string })
  const fiches = (): string[] =>
    existsSync(join(copies, '.a-supprimer')) ? readdirSync(join(copies, '.a-supprimer')) : []

  it('git la retire : dépendances déliées avant, historique effacé, trace écrite, aucune fiche', async () => {
    poser()
    git = {
      'worktree remove': () => {
        expect(joue.delies).toEqual([copie])
        expect(fiches()).toEqual(['x.json'])
        return retirer()
      }
    }
    expect(await nettoyer(copie)).toEqual({ ok: true })
    expect(appels).toEqual([`worktree remove --force ${copie}`])
    expect(joue.historiques).toEqual([[copie, ['voisine']]])
    expect(fiches()).toEqual([])
    poser()
    joue.delies = []
    expect(await nettoyer(copie, false, { raison: 'fini' })).toEqual({ ok: true })
    expect(appels.at(-1)).toBe(`worktree remove ${copie}`)
    expect(journal().map(({ run, raison }) => [run, raison])).toEqual([
      ['x', 'retrait sans raison nommée'],
      ['x', 'fini']
    ])
  })

  it('un point de reprise la garde ; seul un motif nommé passe outre', async () => {
    poser()
    passeOutre({ copiesProtegees: new Set(['x']) })
    expect(await nettoyer(copie)).toEqual({ ok: false, detail: DETAIL_POINT_DE_REPRISE_VIVANT })
    expect(appels).toEqual([])
    git = { 'worktree remove': 1 }
    expect(await nettoyer(copie, true, { passeOutre: 'publiée' })).toEqual({ ok: true })
    expect(existsSync(copie)).toBe(false)
  })

  it('la note de retrait refusée : rien ne part, et cela se dit', async () => {
    poser()
    writeFileSync(join(copies, '.a-supprimer'), '')
    expect(await nettoyer(copie)).toEqual({
      ok: false,
      detail: expect.stringContaining('la copie est gardée')
    })
    expect(appels).toEqual([])
    expect(joue.delies).toEqual([])
  })

  it('git dit oui mais le dossier reste : une coquille vide part, un fichier retient', async () => {
    poser()
    rmSync(join(copie, '.git'))
    expect(await nettoyer(copie)).toEqual({ ok: true })
    expect(existsSync(copie)).toBe(false)
    poser()
    writeFileSync(join(copie, 'travail.ts'), 'x')
    expect(await nettoyer(copie)).toEqual({
      ok: false,
      detail: 'git a retiré la copie, mais son dossier reste sur le disque'
    })
    expect(joue.historiques).toHaveLength(1)
    rmSync(copie, { recursive: true })
    mkdirSync(copie)
    passeOutre({
      removeDirFn: () => {
        throw new Error('tenu')
      }
    })
    expect(await nettoyer(copie)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('reste')
    })
  })

  it('git refuse : sans forcer, on s’arrête là ; en forçant, le disque puis le rangement de git concluent', async () => {
    poser()
    git = { 'worktree remove': 1 }
    expect(await nettoyer(copie, false)).toEqual({ ok: false, detail: 'git a refusé worktree' })
    expect(existsSync(copie)).toBe(true)
    expect(await nettoyer(copie)).toEqual({ ok: true })
    expect(existsSync(copie)).toBe(false)
    expect(appels.at(-1)).toBe('worktree prune')
    expect(joue.historiques).toHaveLength(1)

    poser()
    git = { 'worktree remove': 1, 'worktree prune': 1 }
    expect((await nettoyer(copie)).ok).toBe(false)
    poser()
    git = { 'worktree remove': 1 }
    const tenir = (): never => {
      throw new Error('EBUSY')
    }
    passeOutre({ removeDirFn: tenir, removeDirAsyncFn: async () => tenir() })
    expect(await nettoyer(copie)).toEqual({ ok: false, detail: 'git a refusé worktree\nEBUSY' })
    expect(existsSync(copie)).toBe(true)
  })

  it('la trace ne s’écrit pas : le retrait est fait, et l’absence de trace se dit', async () => {
    poser()
    mkdirSync(join(copies, '.retraits.jsonl'))
    git = { 'worktree remove': retirer }
    expect(await nettoyer(copie)).toEqual({
      ok: true,
      detail: expect.stringContaining('retrait fait ; trace du retrait non écrite'),
      traceManquante: expect.stringContaining('trace du retrait non écrite')
    })
    expect(moteur.blocagesDeBalayage()).toMatchObject([{ path: resolve(copie), echecs: 1 }])
  })
})

describe('acquérir une copie', () => {
  const contexte = (plus: object = {}): never =>
    ({
      workspacePath: depot,
      worktreePath: copie,
      baseBranch: 'main',
      baseSha: A,
      ...plus
    }) as never
  const creer = {
    '-c core.longpaths=true worktree add': () => (poser(), ''),
    'rev-parse HEAD': A
  }

  it('sans contexte, part de la branche courante et relie les dépendances', () => {
    git = { ...creer }
    expect(moteur.etatDesDependances()).toBeUndefined()
    rmSync(copies, { recursive: true })
    expect(moteur.acquire('x')).toBe(copie)
    expect(appels).toEqual([`-c core.longpaths=true worktree add --detach ${copie} main`])
    expect(joue.lies).toEqual([[depot, copie]])
    expect(moteur.etatDesDependances()).toBe('dépendances liées')
  })

  it('un contexte d’un autre dépôt, d’une autre copie, ou un commit douteux : refus, rien n’est créé', () => {
    git = { ...creer }
    for (const [plus, cause] of [
      [{ workspacePath: racine }, 'incohérent'],
      [{ worktreePath: racine }, 'incohérent'],
      [{ baseSha: 'abc' }, 'invalide'],
      [{ sourceSha: 'abc' }, 'invalide']
    ] as const)
      expect(() => moteur.acquire('x', contexte(plus))).toThrow(cause)
    git = { 'cat-file': 1, ...creer }
    expect(() => moteur.acquire('x', contexte())).toThrow('plus disponible')
    expect(existsSync(copie)).toBe(false)
    git = { ...creer }
    expect(moteur.acquire('x', contexte({ sourceSha: A, baseSha: B }))).toBe(copie)
    expect(appels).toContain(`cat-file -e ${A}^{commit}`)
  })

  it('la copie créée n’est pas au bon commit : elle repart, avec la cause', () => {
    git = { ...creer, 'rev-parse HEAD': B, 'worktree remove': retirer }
    passeOutre({ copiesProtegees: new Set(['x']) })
    expect(() => moteur.acquire('x', contexte())).toThrow('ne correspond pas')
    expect(existsSync(copie)).toBe(false)
    expect(joue.lies).toEqual([])
    expect(readFileSync(join(copies, '.retraits.jsonl'), 'utf8')).toContain('non conforme')
  })

  it('déjà là : reprise telle quelle, sauf si elle appartient à un autre dépôt', () => {
    poser()
    expect(moteur.acquire('x')).toBe(copie)
    expect(moteur.acquire('x', contexte())).toBe(copie)
    expect(appels.some((a) => a.includes('worktree'))).toBe(false)
    etrangere = 'autre dépôt'
    expect(() => moteur.acquire('x')).toThrow('autre dépôt')
  })

  it('déjà là sur une base périmée : refaite si elle est propre, refusée si elle porte du travail', () => {
    poser()
    const perimee = { 'merge-base': 1, 'worktree remove': retirer }
    git = { ...perimee, ...creer }
    restes = ['a.ts', 'b.ts']
    expect(() => moteur.acquire('x', contexte())).toThrow(
      `ne descend pas de ${A.slice(0, 12)}, et il porte 2 fichier(s)`
    )
    expect(existsSync(copie)).toBe(true)
    restes = []
    expect(moteur.acquire('x', contexte())).toBe(copie)
    expect(appels).toContain(`worktree remove --force ${copie}`)
    expect(appels.at(-1)).toBe('rev-parse HEAD')
    for (const muet of ['cat-file', 'rev-parse HEAD']) {
      git = { [muet]: 1, ...perimee }
      expect(moteur.rafraichirSiBasePerimee('x', copie, contexte())).toBe(false)
    }
    git = { ...perimee, 'rev-parse HEAD': B }
    expect(moteur.rafraichirSiBasePerimee('x', copie, contexte({ sourceSha: C }))).toBe(true)
    expect(appels).toContain(`merge-base --is-ancestor ${C} ${B}`)
  })

  it('une copie de vérification se refait même salie ; un retrait impossible arrête et le dit', () => {
    poser()
    restes = ['a.ts']
    git = { 'merge-base': 1, 'worktree remove': retirer }
    expect(moteur.rafraichirSiBasePerimee('command-verify-1', copie, contexte())).toBe(true)
    restes = []
    poser()
    for (const cleanupWorktree of [() => ({ ok: true }), () => (retirer(), { ok: false })]) {
      passeOutre({ cleanupWorktree })
      expect(() => moteur.rafraichirSiBasePerimee('x', copie, contexte())).toThrow('impossible')
    }
  })
})

describe('décrire le départ d’un travail', () => {
  it('la branche du dossier, ou celle qui est réglée', () => {
    git = {
      'symbolic-ref': 'travail\n',
      'rev-parse refs/heads/travail': A,
      'rev-parse refs/heads/fixe': B
    }
    expect(moteur.describe('x')).toEqual({
      workspacePath: depot,
      worktreePath: copie,
      baseBranch: 'travail',
      baseSha: A
    })
    passeOutre({ configuredBaseBranch: 'fixe' })
    expect(moteur.describe('x')).toMatchObject({ baseBranch: 'fixe', baseSha: B })
  })

  const detache = (plus: Record<string, Reponse> = {}): Record<string, Reponse> => ({
    'symbolic-ref': 1,
    'rev-parse --verify HEAD^{commit}': `${A}\n`,
    ...plus,
    'rev-parse refs/heads/main': B,
    'rev-parse refs/heads/master': C
  })

  it('tête détachée sur la pointe de main ou master : le dossier y est remis ; échec : la cause est dite', () => {
    git = detache({ 'rev-parse refs/heads/main': A })
    git['rev-parse refs/heads/main'] = A
    expect(moteur.describe('x').baseBranch).toBe('main')
    expect(appels).toContain('switch -q main')
    git = detache()
    git['rev-parse refs/heads/master'] = A
    expect(moteur.describe('x').baseBranch).toBe('master')
    git = detache()
    git['rev-parse refs/heads/main'] = A
    git['switch'] = 1
    expect(() => moteur.describe('x')).toThrow(
      /tête détachée sur aaaaaaa, la pointe de main\), et sa remise sur main a échoué : git a refusé switch/u
    )
  })

  it('tête détachée ailleurs : l’écart avec la branche se lit dans le refus', () => {
    const dire = (compte: Reponse): string => {
      git = detache({ 'rev-list --count refs/heads/main..HEAD': compte })
      try {
        moteur.describe('x')
        return 'accepté'
      } catch (erreur) {
        return (erreur as Error).message
      }
    }
    expect(dire('2\n')).toContain('aaaaaaa, 2 commits absents de main)')
    expect(dire('1\n')).toContain('aaaaaaa, 1 commit absent de main)')
    expect(dire('0\n')).toContain('aaaaaaa, en retard sur main)')
    git = detache({ 'rev-parse --verify --quiet': 1 })
    expect(() => moteur.describe('x')).toThrow(/aaaaaaa\)\. .*switch main/u)
    expect(appels.some((a) => a.startsWith('switch'))).toBe(false)
    git = { 'symbolic-ref': 1, 'rev-parse --verify HEAD^{commit}': 1, 'rev-parse': A }
    expect(moteur.describe('x')).toMatchObject({ baseBranch: 'main', baseSha: A })
  })

  it('une copie déjà là part de son point commun avec la branche ; sans certitude, de la branche', () => {
    git = { 'symbolic-ref': 'main', 'rev-parse refs/heads/main': A, 'rev-parse --verify HEAD': C }
    const depart = (): string => moteur.decrireCopieExistante('x').baseSha
    git['merge-base'] = B
    expect(depart()).toBe(A)
    expect(appels.some((a) => a.startsWith('merge-base'))).toBe(false)
    poser()
    expect(depart()).toBe(B)
    expect(appels).toContain(`merge-base refs/heads/main ${C}`)
    git['merge-base'] = 'x'
    expect(depart()).toBe(A)
    git['merge-base'] = 1
    expect(depart()).toBe(A)
    git['merge-base'] = B
    git['rev-parse --verify HEAD'] = 1
    expect(depart()).toBe(A)
  })
})

describe('décrire un lancement', () => {
  const lancer = (
    ancetres: string[],
    distant: object | undefined = { ref: 'origin/main', sha: B },
    plus: Record<string, Reponse> = {}
  ): ReturnType<WorktreeManager['describeForLaunch']> => {
    passeOutre({ configuredBaseBranch: 'main', canonicalRemoteBase: () => distant })
    git = {
      'rev-parse': A,
      'merge-base --is-ancestor': (args) =>
        ancetres.includes(`${args[2]![0]}<${args[3]![0]}`) ? '' : 1,
      ...plus
    }
    return moteur.describeForLaunch('x')
  }

  it('part du distant s’il est en avance, du local sinon ; séparés : du distant, et nomme les commits laissés', () => {
    expect(lancer(['a<b'])).toMatchObject({ sourceSha: B, canonicalBaseRef: 'origin/main' })
    const enAvance = lancer(['b<a'])
    expect(enAvance.sourceSha).toBe(A)
    expect(enAvance).not.toHaveProperty('excludedLocalCommits')
    const separes = lancer([], undefined, { 'rev-list': 'c1 un\nc2 deux\n' })
    expect(separes.sourceSha).toBe(B)
    expect(separes).toMatchObject({
      excludedLocalCommits: ['c1 un', 'c2 deux'],
      excludedLocalCommitCount: 2
    })
    const beaucoup = lancer([], undefined, { 'rev-list': 'c\n'.repeat(21) })
    expect(beaucoup.excludedLocalCommits).toHaveLength(20)
    expect(beaucoup.excludedLocalCommitCount).toBe(21)
    expect(lancer([], undefined, { 'rev-list': 1 })).not.toHaveProperty('excludedLocalCommits')
    passeOutre({ canonicalRemoteBase: () => undefined })
    const seul = moteur.describeForLaunch('x')
    expect(seul.sourceSha).toBe(A)
    expect(seul).not.toHaveProperty('canonicalBaseRef')
  })

  it('les fichiers en cours laissés de côté : 500 nommés au plus, tous comptés', () => {
    const sales = (n: number): Record<string, Reponse> => ({
      status: Array.from({ length: n }, (_, i) => ` M f${i}.ts\0`).join('')
    })
    const pile = lancer(['a<b'], undefined, sales(500))
    expect(pile.excludedDirtyFiles).toHaveLength(500)
    expect(pile.excludedDirtyFilesTruncated).toBe(false)
    expect(lancer(['a<b'], undefined, sales(501))).toMatchObject({
      excludedDirtyFileCount: 501,
      excludedDirtyFilesTruncated: true
    })
  })

  it('un repli hors ligne laisse une trace ; sans trace possible, le lancement s’arrête', () => {
    const repli = { ref: 'origin/main', sha: B, repli: 'hors ligne' }
    lancer(['a<b'], repli)
    expect(readFileSync(join(copies, '.lancements.jsonl'), 'utf8')).toContain('hors ligne')
    rmSync(join(copies, '.lancements.jsonl'))
    mkdirSync(join(copies, '.lancements.jsonl'))
    expect(() => lancer(['a<b'], repli)).toThrow('Lancement bloqué : trace du repli non écrite')
  })
})

describe('reprendre un travail après un arrêt', () => {
  let absents: Set<string>
  let ancetres: Set<string>
  let marque: string | undefined
  let tete: Reponse
  let statut: Reponse
  beforeEach(() => {
    absents = new Set()
    // a = départ, b = commit préparé, m = la branche, c = la marque de publication
    ancetres = new Set(['a<m', 'a<b', 'a<c', 'b<c'])
    marque = undefined
    tete = B
    statut = ''
    poser()
    passeOutre({
      revisionExists: (sha: string) => !absents.has(sha),
      publicationMarkerRef: (id: string) => `refs/marque/${id}`
    })
    git = {
      'merge-base --is-ancestor': (args) => {
        const lettre = (r: string): string => (r.startsWith('refs/') ? 'm' : r[0]!)
        return ancetres.has(`${lettre(args[2]!)}<${lettre(args[3]!)}`) ? '' : 1
      },
      'rev-parse --verify refs/marque/x': () => marque ?? 1,
      'rev-parse --verify HEAD': () => (typeof tete === 'function' ? 1 : tete),
      'rev-parse refs/heads/main': B,
      status: () => (typeof statut === 'function' ? 1 : statut)
    }
  })
  const valider = (plus: Partial<WorktreeRecoveryContext> = {}, id = 'x'): unknown =>
    moteur.validateRecoveryContext(id, {
      workspacePath: depot,
      worktreePath: copie,
      baseBranch: 'main',
      baseSha: A,
      ...plus
    } as WorktreeRecoveryContext)
  const refus = (morceau: string, plus: object = {}): unknown => ({
    ok: false,
    detail: expect.stringContaining(morceau),
    ...plus
  })
  const REPRENDRE = { ok: true, decision: 'resume-publication' }

  it('tout concorde : la publication reprend', () => {
    expect(valider()).toEqual(REPRENDRE)
    expect(valider({ agentSha: B })).toEqual(REPRENDRE)
  })

  it('un contexte douteux est refusé ; seul un départ invalide est définitif', () => {
    expect(valider({}, '../x')).toEqual(refus('agentId'))
    expect(valider({ worktreePath: racine })).toEqual(refus('ne correspond pas'))
    expect(valider({ baseSha: 'x' })).toEqual(refus('départ durable', { definitif: true }))
    expect(valider({ sourceSha: 'x' })).toEqual(refus('source durable'))
    absents.add(C)
    expect(valider({ sourceSha: C })).toEqual(refus('source durable'))
    absents = new Set([A])
    expect(valider({ sourceSha: B })).toEqual(refus('n’existe plus dans ce dépôt'))
    absents.clear()
    for (const verifie of ['check-ref-format', 'show-ref']) {
      git[verifie] = 1
      expect(valider()).toEqual(refus('n’existe plus dans ce dépôt'))
      delete git[verifie]
    }
    ancetres.delete('a<m')
    expect(valider()).toEqual(refus('n’appartient plus'))
  })

  it('une marque de publication : fausse, elle arrête ; dans la branche, il ne reste qu’à ranger', () => {
    marque = C
    expect(valider({ agentSha: B })).toEqual(REPRENDRE)
    absents.add(C)
    expect(valider()).toEqual(refus('transaction de publication'))
    absents.clear()
    ancetres.delete('b<c')
    expect(valider({ agentSha: B })).toEqual(refus('transaction de publication'))
    expect(valider()).toEqual(REPRENDRE)
    ancetres.delete('a<c')
    expect(valider()).toEqual(refus('transaction de publication'))
    ancetres.add('a<c').add('c<m')
    expect(valider()).toEqual({ ok: true, decision: 'cleanup-only', publishedSha: C })
  })

  it('dit publié : à prouver sur la branche', () => {
    for (const publication of ['published', 'cleanup-pending'] as const) {
      expect(valider({ publication, agentSha: B })).toEqual(refus('ne peut pas être prouvée'))
      expect(valider({ publication })).toEqual(refus('ne peut pas être prouvée'))
    }
    ancetres.add('b<m')
    expect(valider({ publication: 'published', agentSha: B })).toEqual({
      ok: true,
      decision: 'cleanup-only'
    })
    expect(valider({ publication: 'published', agentSha: B, publishedSha: C })).toEqual(
      refus('ne peut pas être prouvée')
    )
  })

  it('un commit préparé : invalide, il arrête ; déjà sur la branche, il doit en être la pointe exacte', () => {
    expect(valider({ agentSha: 'x' })).toEqual(refus('préparé pour la publication'))
    absents.add(B)
    expect(valider({ agentSha: B })).toEqual(refus('préparé pour la publication'))
    absents.clear()
    ancetres.add('b<m')
    expect(valider({ agentSha: B })).toEqual({
      ok: true,
      decision: 'cleanup-only',
      publishedSha: B
    })
    git['rev-parse refs/heads/main'] = C
    expect(valider({ agentSha: B })).toEqual(refus('historique est indisponible'))
    ancetres.add('c<m')
    expect(valider({ agentSha: B, publishedSha: C })).toEqual({
      ok: true,
      decision: 'cleanup-only',
      publishedSha: C
    })
  })

  it('la copie à reprendre : absente, étrangère, ailleurs ou changée, elle n’est pas reprise', () => {
    etrangere = 'autre dépôt'
    expect(valider()).toEqual(refus('autre dépôt'))
    etrangere = undefined
    tete = C
    expect(valider({ agentSha: B })).toEqual(refus('exactement le commit préparé'))
    ancetres.delete('a<c')
    const ailleurs = refus('ne descend pas du SHA', { definitif: true })
    expect(valider()).toEqual(ailleurs)
    tete = () => 1
    expect(valider()).toEqual(ailleurs)
    tete = 'pas un sha'
    expect(valider()).toEqual(ailleurs)
    tete = B
    statut = ' M a.ts\0'
    expect(valider()).toEqual(REPRENDRE)
    expect(valider({ agentSha: B })).toEqual(refus('a changé avant la reprise'))
    statut = () => 1
    expect(valider({ agentSha: B })).toEqual(refus('a changé avant la reprise'))
    retirer()
    expect(valider()).toEqual(refus('n’existe plus'))
  })
})

describe('les fichiers d’une copie', () => {
  it('ceux en cours dans la base : git muet se distingue de « rien »', async () => {
    git = { status: ' M a.ts\0' }
    expect(moteur.baseDirtyFiles()).toEqual(['a.ts'])
    expect(await moteur.baseDirtyFilesAsync()).toEqual(['a.ts'])
    git = { status: 1 }
    expect(moteur.baseDirtyFiles()).toEqual([])
    expect(await moteur.baseDirtyFilesAsync()).toBeUndefined()
  })

  it('ceux de la copie : modifiés, ignorés retenus et commités, sans doublon ; copie cassée : aucun', () => {
    let casse: string | undefined = undefined
    passeOutre({
      workingTreeFiles: () => ['a.ts', 'b.ts'],
      preservedIgnoredFiles: () => ['b.ts', '.env'],
      refManquanteDeHead: () => casse
    })
    git = { 'rev-parse HEAD': A, diff: 'a.ts\0c.ts\0' }
    expect(moteur.changedFiles('x')).toEqual([])
    expect(moteur.fichiersDuTravailDeLaCopie('x')).toEqual([])
    mkdirSync(copie)
    expect(moteur.changedFiles('x')).toEqual([])
    poser()
    expect(moteur.changedFiles('x')).toEqual(['a.ts', 'b.ts', '.env'])
    expect(moteur.fichiersDuTravailDeLaCopie('x')).toEqual(['a.ts', 'b.ts', '.env', 'c.ts'])
    casse = 'refs/heads/partie'
    expect(moteur.changedFiles('x')).toEqual([])
    expect(moteur.fichiersDuTravailDeLaCopie('x')).toEqual([])
  })

  it('la différence d’un conflit : lue pour ses seuls fichiers, chaque refus a son motif', () => {
    const lire = (plus: object = {}, id = 'x'): unknown =>
      moteur.readConflictDiff(id, { files: ['a.ts', 'a.ts'], baseSha: A, agentSha: B, ...plus })
    const refus = (reason: string): unknown => ({ available: false, reason })
    git = { diff: '+x' }
    expect(lire({}, '../x')).toEqual(refus('invalid-agent'))
    expect(lire()).toEqual(refus('ownership-unproven'))
    poser()
    expect(lire()).toEqual({ available: true, agentId: 'x', paths: ['a.ts'], diff: '+x' })
    expect(appels.at(-1)).toBe(`diff --no-color --no-ext-diff --no-textconv ${A} ${B} -- a.ts`)
    for (const files of [[], [''], ['a\0b'], ['../a'], ['a/../../b'], [resolve('/a')], ['.']])
      expect(lire({ files }), JSON.stringify(files)).toEqual(refus('invalid-path'))
    expect(lire({ agentSha: 'x' })).toEqual(refus('revision-unavailable'))
    git = { 'cat-file': 1 }
    expect(lire()).toEqual(refus('revision-unavailable'))
    git = { diff: 1 }
    expect(lire()).toEqual(refus('read-failed'))
    etrangere = 'autre'
    expect(lire()).toEqual(refus('ownership-unproven'))
  })
})
