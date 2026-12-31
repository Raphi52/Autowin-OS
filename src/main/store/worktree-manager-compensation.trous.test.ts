import '../fichiers/disque-en-memoire.test-helpers'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CompensationIndexLock,
  CompensationIndexLockOwner,
  PublicationCompensationPlan
} from './worktree-manager-types'

/**
 * La remise en état du dépôt quand un hook a changé un fichier pendant la publication, jouée sur un git de
 * théâtre : des arbres, des références et un index en mémoire, avec les refus du vrai (`apply` vérifie ce
 * qu'il remplace, `update-ref` l'ancienne valeur). Chaque arrêt en route doit rendre la main sans rien écraser.
 */

const joue = vi.hoisted(() => ({
  exec: (_args: string[], _options: { env?: Record<string, string> }): string => '',
  /** Fichiers ouverts et pas encore refermés ; `true` = son contenu a été forcé sur le disque. */
  ouverts: new Map<number, boolean>(),
  fermesSansForcer: 0,
  /** Rang de l'écriture que le disque refuse, 0 = aucune. */
  refuse: 0
}))
// Le disque en mémoire ne connaît pas `writeFileSync` sur un fichier déjà ouvert : même écriture, autre appel.
vi.mock('node:fs', async (importer) => {
  const vrai = await importer<typeof import('node:fs')>()
  return {
    ...vrai,
    openSync: (chemin: string, mode: string) => {
      const fd = vrai.openSync(chemin, mode)
      joue.ouverts.set(fd, false)
      return fd
    },
    fsyncSync: (fd: number) => {
      joue.ouverts.set(fd, true)
      if (joue.refuse && --joue.refuse === 0) throw new Error('ENOSPC')
    },
    closeSync: (fd: number) => {
      if (!joue.ouverts.get(fd)) joue.fermesSansForcer++
      joue.ouverts.delete(fd)
      vrai.closeSync(fd)
    },
    writeFileSync: (cible: string | number, texte: string) =>
      typeof cible === 'number'
        ? void vrai.writeSync(cible, texte)
        : vrai.writeFileSync(cible, texte)
  }
})
vi.mock('node:child_process', async (importer) => ({
  ...(await importer<typeof import('node:child_process')>()),
  execFileSync: (
    _commande: string,
    args: string[],
    options: { env?: Record<string, string>; encoding?: string }
  ) => {
    const sortie = joue.exec(args, options)
    return options.encoding ? sortie : Buffer.from(sortie)
  }
}))

import { supprimerArbre } from '../fichiers/fs-supprimer'
import { WorktreeManager } from './worktree-manager'
import {
  COMPENSATION_INDEX_ACQUIRE_MAX_AGE_MS as DUREE,
  COMPENSATION_INDEX_MARKER_SWEEP_LIMIT as LIMITE,
  GIT_COMMAND_TIMEOUT_MS as DELAI_GIT
} from './worktree-manager-outils'

type Arbre = Record<string, string>
type Sortie = { code: number; stdout: string; stderr: string }
const AGENT = 'agent-1'
const BRANCHE = 'main'
const VERROU = 'refs/autowin/locks/index'
const PID = process.pid

let racine: string
let base: string
let commun: string
let moteur: WorktreeManager
let arbres: Map<string, Arbre>
let refs: Map<string, string>
let blobs: Map<string, string>
let maintenant: number
let identites: Map<number, string | null | undefined>
/** Une panne posée par un test : rend une sortie, ou rien pour laisser faire le git de théâtre. */
let panne: (args: string[]) => Partial<Sortie> | undefined
let appels: string[]

const empreinte = (texte: string): string => createHash('sha1').update(texte).digest('hex')
const enregistrer = (arbre: Arbre): string => {
  const trie = Object.fromEntries(Object.entries(arbre).sort(([a], [b]) => (a < b ? -1 : 1)))
  const sha = empreinte(JSON.stringify(trie))
  arbres.set(sha, trie)
  return sha
}
const index = (): string => join(commun, 'index')
const lireIndex = (chemin = index()): Arbre => JSON.parse(readFileSync(chemin, 'utf8')) as Arbre
const poserIndex = (arbre: Arbre, chemin = index()): void =>
  writeFileSync(chemin, JSON.stringify(arbre))
const poser = (fichier: string, texte: string): void => {
  mkdirSync(dirname(join(base, fichier)), { recursive: true })
  writeFileSync(join(base, fichier), texte)
}
const lu = (fichier: string): string | undefined =>
  existsSync(join(base, fichier)) ? readFileSync(join(base, fichier), 'utf8') : undefined

/** Applique un patch seulement si tout ce qu'il remplace est encore là. */
const appliquerPatch = (args: string[]): number => {
  const patch = JSON.parse(readFileSync(args.at(-1)!, 'utf8')) as Array<[string, string?, string?]>
  const surIndex = args.includes('--cached')
  if (!surIndex && !args.includes('--no-index')) return 1
  const cible = surIndex ? lireIndex() : {}
  const lire = (f: string): string | undefined => (surIndex ? cible[f] : lu(f))
  if (patch.some(([f, avant]) => (lire(f) ?? null) !== (avant ?? null))) return 1
  for (const [f, , apres] of patch) {
    if (surIndex) {
      if (apres == null) delete cible[f]
      else cible[f] = apres
    } else if (apres == null) unlinkSync(join(base, f))
    else poser(f, apres)
  }
  if (surIndex) poserIndex(cible)
  return 0
}

const essayer = (args: string[], entree?: string): Partial<Sortie> => {
  const [commande, ...reste] = args[0] === '-c' ? args.slice(2) : args
  if (commande === 'check-ref-format') return { code: /[ ~^:]/u.test(reste[0]!) ? 1 : 0 }
  if (commande === 'cat-file') {
    const blob = blobs.get(reste[1]!)
    return blob === undefined ? { code: 1 } : { stdout: `${blob}\n` }
  }
  if (commande === 'hash-object') {
    const texte = readFileSync(reste.at(-1)!, 'utf8')
    blobs.set(empreinte(texte), texte)
    return { stdout: `${empreinte(texte)}\n` }
  }
  if (commande === 'rev-parse') {
    const demandes = reste.filter((a) => a.endsWith('^{tree}'))
    if (demandes.length) return { code: demandes.every((a) => arbres.has(a.slice(0, -7))) ? 0 : 1 }
    const sha = refs.get(reste.at(-1)!)
    return sha ? { stdout: `${sha}\n` } : { code: 1 }
  }
  if (commande === 'for-each-ref') {
    const motifs = reste.filter((a) => !a.startsWith('--'))
    const vues = [...refs].filter(([ref]) =>
      motifs.some((m) => ref === m || ref.startsWith(m.endsWith('/') ? m : `${m}/`))
    )
    const format = reste.find((a) => a.startsWith('--format='))!.slice(9)
    return {
      stdout: vues
        .map(([ref, sha]) =>
          format.replace('%(refname)', ref).replace('%(objectname)', sha).replace(/%00/gu, '\0')
        )
        .join('\n')
    }
  }
  if (commande === 'update-ref') {
    const changer = (ref: string, neuf: string | undefined, vieux: string): boolean => {
      if ((refs.get(ref) ?? '0'.repeat(40)) !== vieux) return false
      if (neuf) refs.set(ref, neuf)
      else refs.delete(ref)
      return true
    }
    if (reste[0] === '--stdin') {
      const gestes = (entree ?? '').split('\n').filter((l) => /^(create|delete) /u.test(l))
      const lus = gestes.map((l) => l.split(' ') as [string, string, string])
      if (lus.some(([v, ref, sha]) => (v === 'create' ? refs.has(ref) : refs.get(ref) !== sha)))
        return { code: 1 }
      for (const [v, ref, sha] of lus) v === 'create' ? refs.set(ref, sha) : refs.delete(ref)
      return { stdout: 'start: ok\ncommit: ok\n' }
    }
    if (reste[0] === '-d') return { code: changer(reste[1]!, undefined, reste[2]!) ? 0 : 1 }
    return { code: changer(reste[0]!, reste[1]!, reste[2]!) ? 0 : 1 }
  }
  if (commande === 'apply') return { code: appliquerPatch(reste) }
  throw new Error(`git imprévu : ${args.join(' ')}`)
}

const executer = (args: string[], options: { env?: Record<string, string> }): string => {
  appels.push(args.join(' '))
  const p = panne(args)
  if (p) {
    if (p.code) throw new Error(p.stderr ?? 'git en panne')
    return p.stdout ?? ''
  }
  const chemin = options.env?.['GIT_INDEX_FILE'] ?? index()
  const apresTirets = args.slice(args.indexOf('--') + 1)
  switch (args[0]) {
    case 'write-tree':
      return `${enregistrer(lireIndex(chemin))}\n`
    case 'ls-files':
      return apresTirets
        .filter((f) => f in lireIndex(chemin))
        .map((f) => `${f}\0`)
        .join('')
    case 'add': {
      const arbre = lireIndex(chemin)
      for (const f of apresTirets) {
        const texte = lu(f)
        if (texte !== undefined) arbre[f] = texte
        else if (f in arbre) delete arbre[f]
        else throw new Error(`pathspec '${f}' did not match any files`)
      }
      poserIndex(arbre, chemin)
      return ''
    }
    case 'read-tree':
      poserIndex(arbres.get(args[1]!)!, chemin)
      return ''
    case 'restore': {
      const source = arbres.get(args[1]!.slice('--source='.length))!
      const arbre = lireIndex(chemin)
      for (const f of apresTirets) {
        if (f in source) arbre[f] = source[f]!
        else delete arbre[f]
      }
      poserIndex(arbre, chemin)
      return ''
    }
    case 'diff': {
      const [de, vers] = [arbres.get(args[3]!)!, arbres.get(args[4]!)!]
      const change = apresTirets.filter((f) => de[f] !== vers[f])
      return change.length ? JSON.stringify(change.map((f) => [f, de[f], vers[f]])) : ''
    }
    default:
      throw new Error(`git imprévu : ${args.join(' ')}`)
  }
}

let shaBase: string
let shaPublie: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'compensation-trous-'))
  base = join(racine, 'depot')
  commun = join(base, '.git')
  mkdirSync(commun, { recursive: true })
  arbres = new Map()
  refs = new Map()
  blobs = new Map()
  appels = []
  panne = () => undefined
  maintenant = 1_000_000
  identites = new Map([[PID, 'nous|1']])
  joue.exec = executer
  moteur = Object.assign(Object.create(WorktreeManager.prototype) as object, {
    baseRepo: base,
    now: () => maintenant,
    tryGitFn: (_repo: string, args: string[], options?: { input?: string }): Sortie => {
      appels.push(args.join(' '))
      return { code: 0, stdout: '', stderr: '', ...(panne(args) ?? essayer(args, options?.input)) }
    },
    gitCommonDir: () => commun,
    cheminsDuDossierGit: (_depot: string, noms: string[]) => noms.map((n) => join(commun, n)),
    activeHooksDir: () => join(commun, 'hooks'),
    processIdentity: (pid: number) => identites.get(pid),
    prechargerEmpreintes: () => undefined,
    removeIndexLockFn: (chemin: string) => unlinkSync(chemin),
    linkFileFn: (de: string, vers: string) => {
      if (existsSync(vers)) throw new Error('EEXIST')
      copyFileSync(de, vers)
    },
    workingTreeFiles: () => ['état lu'],
    isExpectedBaseBranch: (nom: string) => nom === BRANCHE,
    publicationMarkerRef: (agent: string) => `refs/autowin/publications/${agent}`,
    acknowledgePublication: vi.fn(() => true)
  }) as unknown as WorktreeManager
  shaBase = enregistrer({ 'a.txt': 'avant', 'autre.txt': 'à l’utilisateur' })
  shaPublie = enregistrer({
    'a.txt': 'agent',
    'neuf.txt': 'agent',
    'autre.txt': 'à l’utilisateur'
  })
  poserIndex({ 'a.txt': 'agent', 'neuf.txt': 'agent', 'autre.txt': 'à l’utilisateur' })
  poser('a.txt', 'agent')
  poser('neuf.txt', 'agent')
  poser('autre.txt', 'à l’utilisateur')
  refs.set(`refs/heads/${BRANCHE}`, shaPublie)
})
afterEach(() => {
  supprimerArbre(racine)
  // Un fichier resté ouvert bloque son renommage sous Windows ; non forcé, il peut être vide après une coupure.
  expect([...joue.ouverts], 'fichiers restés ouverts').toEqual([])
  expect(joue.fermesSansForcer, 'fichiers refermés sans être forcés sur le disque').toBe(0)
})

const racineComp = (): string => join(commun, 'autowin-compensations')
const verrous = (): string => join(racineComp(), 'locks')
const contenuDe = (dossier: string): string[] => (existsSync(dossier) ? readdirSync(dossier) : [])
const planSurDisque = (): PublicationCompensationPlan =>
  JSON.parse(
    readFileSync(join(racineComp(), `${AGENT}.json`), 'utf8')
  ) as PublicationCompensationPlan
const refsDuPlan = (): string[] =>
  [...refs.keys()].filter((ref) => ref.startsWith('refs/autowin/compensations/')).sort()

/** Le hook a réécrit `a.txt` dans l'index ET le dossier, et posé `neuf.txt` autrement dans le dossier. */
const hookPasse = (): { dossier: string; indexTree: string; worktreeTree: string } => {
  const dossier = join(racine, 'integration', '.autowin-publish-hooks')
  mkdirSync(dossier, { recursive: true })
  const apresIndex = { ...lireIndex(), 'a.txt': 'hook' }
  poserIndex(apresIndex)
  poser('a.txt', 'hook')
  poser('neuf.txt', 'hook')
  const indexTree = enregistrer(apresIndex)
  const worktreeTree = enregistrer({ ...apresIndex, 'neuf.txt': 'hook' })
  writeFileSync(join(dossier, 'post-hook-change'), '')
  writeFileSync(join(dossier, 'post-hook-index-tree'), `${indexTree}\n`)
  writeFileSync(join(dossier, 'post-hook-worktree-tree'), `${worktreeTree}\n`)
  writeFileSync(join(dossier, 'post-hook-indexed-agent-paths'), 'a.txt\0')
  writeFileSync(join(dossier, 'post-hook-worktree-agent-paths'), 'a.txt\0neuf.txt\0')
  writeFileSync(join(dossier, 'post-hook-untracked-agent-paths'), '')
  return { dossier, indexTree, worktreeTree }
}
const FICHIERS = ['a.txt', 'neuf.txt']
/** Sans `publiee`, comme l'appelle une publication réussie : la branche compte alors pour publiée. */
const compenser = (
  dossier: string,
  ...publiee: [boolean?]
): ReturnType<typeof moteur.compensatePostHookChange> =>
  moteur.compensatePostHookChange(AGENT, dossier, FICHIERS, shaBase, shaPublie, BRANCHE, ...publiee)
const planDuHook = (dossier: string): PublicationCompensationPlan =>
  moteur.compensationPlanFromHooks(AGENT, dossier, FICHIERS, shaBase, shaPublie, BRANCHE)!

describe('preparePublishHooks', () => {
  const preparer = (): string =>
    moteur.preparePublishHooks(
      AGENT,
      join(racine, 'integration'),
      shaBase,
      shaPublie,
      BRANCHE,
      'refs/autowin/publications/agent-1',
      FICHIERS,
      shaBase
    )

  it('pose un hook exécutable et l’intention qui permet la reprise ; sans hook à enchaîner, rien de plus', () => {
    const dossier = preparer()
    expect(JSON.parse(readFileSync(join(dossier, 'compensation-intent.json'), 'utf8'))).toEqual({
      version: 1,
      agentId: AGENT,
      baseSha: shaBase,
      publicationSha: shaPublie,
      expectedBaseBranch: BRANCHE,
      agentFiles: FICHIERS
    })
    expect(statSync(join(dossier, 'reference-transaction')).mode & 0o777).toBe(0o755)
    expect(readFileSync(join(dossier, 'reference-transaction'), 'utf8')).not.toContain(
      'original_status=$?'
    )
    expect(existsSync(join(dossier, 'post-merge'))).toBe(false)
  })

  it('enchaîne les hooks de l’utilisateur quand il en a', () => {
    mkdirSync(join(commun, 'hooks'))
    writeFileSync(join(commun, 'hooks', 'reference-transaction'), '')
    writeFileSync(join(commun, 'hooks', 'post-merge'), '')
    const dossier = preparer()
    expect(readFileSync(join(dossier, 'reference-transaction'), 'utf8')).toContain(
      'original_status=$?'
    )
    expect(readFileSync(join(dossier, 'post-merge'), 'utf8')).toMatch(/exec '.*post-merge' "\$@"/u)
    expect(statSync(join(dossier, 'post-merge')).mode & 0o777).toBe(0o755)
  })
})

describe('les chemins de la compensation', () => {
  it('une référence par plan, sous sa génération quand il en a une ; un identifiant douteux est refusé', () => {
    expect(moteur.compensationTreeRef(AGENT, 'index')).toBe(
      'refs/autowin/compensations/agent-1/index'
    )
    expect(moteur.compensationTreeRef(AGENT, 'index', 'g1')).toBe(
      'refs/autowin/compensations/agent-1/g1/index'
    )
    expect(() => moteur.compensationTreeRef('../x', 'index')).toThrow()
    expect(() => moteur.compensationTreeRef(AGENT, 'index', '../x')).toThrow()
  })

  it('sans dossier git commun, rien ne se fait et rien ne jette', () => {
    Object.assign(moteur, { gitCommonDir: () => undefined })
    const { dossier } = hookPasse()
    const plan = planDuHook(dossier)
    expect(moteur.compensationHooksPath()).toBeUndefined()
    expect(moteur.compensationIndexRecoveryMarkerPath('t', 'acquiring')).toBeUndefined()
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'acquiring', null)).toBe(false)
    expect(() => moteur.clearCompensationIndexRecoveryMarkers('t')).not.toThrow()
    expect(moteur.releaseCompensationIndexOwnership(VERROU, shaBase)).toBe(false)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(moteur.persistCompensationPlan(plan)).toBe(false)
    expect(moteur.installCompensationRefs({ ...plan, generation: 'g' })).toBe(false)
    expect(moteur.removeCompensationGeneration(plan)).toBe(false)
    expect(() => moteur.cleanupObsoleteCompensationRefs(plan)).not.toThrow()
    expect(moteur.readCompensationPlan(AGENT)).toBeUndefined()
    expect(moteur.clearCompensationPlan(plan)).toBe(false)
    expect(moteur.snapshotCompensationWorkspace(FICHIERS)).toBeUndefined()
    expect(moteur.transformCompensationTree(shaBase, shaPublie, FICHIERS)).toBeUndefined()
    expect(moteur.transformCompensationTree(shaBase, shaPublie, [])).toBe(shaBase)
    expect(
      moteur.applyCompensationTreePatch(AGENT, shaBase, shaBase, shaPublie, FICHIERS, 'index')
    ).toBe(false)
    expect(moteur.applyCompensationPlan(plan).detail).toContain('hooks neutres')
    expect(refs.get(`refs/heads/${BRANCHE}`)).toBe(shaPublie)
  })

  it('un jeton douteux n’a pas de marqueur', () => {
    expect(moteur.compensationIndexRecoveryMarkerPath('../x', 'acquiring')).toBeUndefined()
    expect(moteur.compensationIndexRecoveryMarkerPath('t', 'acquiring')).toBe(
      join(verrous(), 'acquiring-t.marker')
    )
  })

  it('sans index lisible, aucun verrou ni aucune photo', () => {
    Object.assign(moteur, { cheminsDuDossierGit: () => [undefined] })
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(moteur.snapshotCompensationWorkspace(FICHIERS)).toBeUndefined()
    appels = []
    moteur.reconcileCompensationIndexLock()
    expect(appels).toEqual([])
  })

  it('les restes de patchs partent, le reste demeure, et le dossier vide aussi part', () => {
    const dossier = join(racineComp(), 'patches', AGENT)
    mkdirSync(dossier, { recursive: true })
    for (const nom of ['conditional-a1.patch', 'conditional-a1.index', 'note.txt'])
      writeFileSync(join(dossier, nom), '')
    moteur.cleanupCompensationPatchResidues(AGENT)
    expect(readdirSync(dossier)).toEqual(['note.txt'])
    unlinkSync(join(dossier, 'note.txt'))
    moteur.cleanupCompensationPatchResidues(AGENT)
    expect(existsSync(dossier)).toBe(false)
    expect(() => moteur.cleanupCompensationPatchResidues(AGENT)).not.toThrow()
  })
})

const proprietaire = (
  plus: Partial<CompensationIndexLockOwner> = {}
): CompensationIndexLockOwner => ({
  owner: 'autowin-compensation',
  pid: 7,
  identity: 'sept|1',
  token: 'jeton7',
  ...plus
})
const marqueur = (
  jeton: string,
  etat: 'acquiring' | 'abandoned',
  expire: number,
  avant: string | null = null
): void => {
  mkdirSync(verrous(), { recursive: true })
  writeFileSync(
    join(verrous(), `${etat}-${jeton}.marker`),
    JSON.stringify({
      version: 1,
      token: jeton,
      state: etat,
      predecessorSerialized: avant,
      expiresAt: expire
    })
  )
}
/** Un verrou d'index déjà tenu : sa référence, et son fichier natif si `natif`. */
const tenir = (owner: CompensationIndexLockOwner, natif = true): string => {
  const texte = JSON.stringify(owner)
  blobs.set(empreinte(texte), texte)
  refs.set(VERROU, empreinte(texte))
  if (natif) writeFileSync(`${index()}.lock`, texte)
  return texte
}

describe('le propriétaire du verrou d’index', () => {
  it('se relit entier ; un champ faux le rend illisible', () => {
    const lire = (plus: object): unknown =>
      moteur.parseCompensationIndexLockOwner(JSON.stringify({ ...proprietaire(), ...plus }))
    expect(lire({})).toEqual(proprietaire())
    expect(lire({ pid: 1, identity: null })).toMatchObject({ pid: 1, identity: null })
    expect(lire({ predecessorSerialized: null, acquireExpiresAt: 5 })).toBeDefined()
    expect(lire({ predecessorSerialized: 'x', acquireExpiresAt: 5 })).toBeDefined()
    for (const faux of [
      { owner: 'autre' },
      { pid: 0 },
      { pid: 1.5 },
      { identity: 3 },
      { token: 4 },
      { token: '../x' },
      { predecessorSerialized: 3, acquireExpiresAt: 5 },
      { predecessorSerialized: null },
      { acquireExpiresAt: 5 }
    ])
      expect(lire(faux), JSON.stringify(faux)).toBeUndefined()
    expect(moteur.parseCompensationIndexLockOwner('{')).toBeUndefined()
  })

  it('se lit dans git, ou pas du tout', () => {
    const texte = tenir(proprietaire())
    expect(moteur.readCompensationIndexLockOwner(empreinte(texte))).toEqual({
      owner: proprietaire(),
      serialized: texte
    })
    expect(moteur.readCompensationIndexLockOwner(shaBase)).toBeUndefined()
    panne = (args) => (args[0] === 'cat-file' ? { code: 1, stdout: texte } : undefined)
    expect(moteur.readCompensationIndexLockOwner(empreinte(texte))).toBeUndefined()
    appels = []
    expect(moteur.readCompensationIndexLockOwner('pas-un-sha')).toBeUndefined()
    expect(appels).toEqual([])
  })

  it('est périmé s’il est abandonné, échu, mort ou remplacé ; dans le doute, il reste', () => {
    const perime = (
      owner: Partial<CompensationIndexLockOwner>,
      m?: { state: 'acquiring' | 'abandoned'; expiresAt: number }
    ): boolean => moteur.isStaleCompensationIndexLock(proprietaire(owner), m as never)
    identites.set(7, 'sept|1')
    expect(perime({})).toBe(false)
    expect(perime({}, { state: 'abandoned', expiresAt: maintenant + 1 })).toBe(true)
    expect(perime({}, { state: 'acquiring', expiresAt: maintenant })).toBe(true)
    expect(perime({}, { state: 'acquiring', expiresAt: maintenant + 1 })).toBe(false)
    expect(perime({ acquireExpiresAt: maintenant })).toBe(true)
    expect(perime({ acquireExpiresAt: maintenant + 1 })).toBe(false)
    expect(
      perime({ acquireExpiresAt: maintenant }, { state: 'acquiring', expiresAt: maintenant + 1 })
    ).toBe(false)
    identites.set(7, 'sept|2')
    expect(perime({})).toBe(false)
    identites.set(7, 'autre|1')
    expect(perime({})).toBe(true)
    expect(perime({ identity: null })).toBe(false)
    identites.set(7, null)
    expect(perime({})).toBe(false)
    identites.set(7, undefined)
    expect(perime({})).toBe(true)
  })

  it('sa référence est rendue quand git l’efface, ou quand elle n’est plus là', () => {
    refs.set(VERROU, shaBase)
    expect(moteur.releaseCompensationIndexOwnership(VERROU, shaPublie)).toBe(false)
    expect(moteur.releaseCompensationIndexOwnership(VERROU, shaBase)).toBe(true)
    expect(refs.has(VERROU)).toBe(false)
    expect(moteur.releaseCompensationIndexOwnership(VERROU, shaBase)).toBe(true)
    panne = (args) => (args.includes('rev-parse') ? { code: 0, stdout: shaBase } : undefined)
    refs.set(VERROU, shaBase)
    expect(moteur.releaseCompensationIndexOwnership(VERROU, shaBase)).toBe(true)
  })
})

describe('le ménage des verrous', () => {
  const fiche = (pid: number, jeton: string, contenu: unknown): string => {
    mkdirSync(verrous(), { recursive: true })
    const nom = `index-${pid}-${jeton}.owner`
    writeFileSync(
      join(verrous(), nom),
      typeof contenu === 'string' ? contenu : JSON.stringify(contenu)
    )
    return nom
  }
  const restants = (): string[] => readdirSync(verrous()).sort()

  it('retire les fiches d’un processus mort, remplacé ou échu ; garde les autres et ce qui n’est pas à lui', () => {
    identites.set(11, undefined)
    identites.set(12, null)
    identites.set(13, 'treize|1')
    fiche(11, 'mort', proprietaire({ pid: 11 }))
    const muet = fiche(12, 'muet', proprietaire({ pid: 12, acquireExpiresAt: 0 }))
    const vivant = fiche(13, 'vivant', proprietaire({ pid: 13, identity: 'treize|1' }))
    fiche(13, 'remplace', proprietaire({ pid: 13, identity: 'autre|1' }))
    fiche(
      13,
      'echu',
      proprietaire({
        pid: 13,
        identity: 'treize|1',
        predecessorSerialized: null,
        acquireExpiresAt: maintenant
      })
    )
    const enCours = fiche(
      13,
      'encours',
      proprietaire({
        pid: 13,
        identity: 'treize|1',
        predecessorSerialized: null,
        acquireExpiresAt: maintenant + 1
      })
    )
    fiche(13, 'illisible', '{')
    writeFileSync(join(verrous(), 'note.txt'), '')
    mkdirSync(join(verrous(), 'index-11-dossier.owner'))
    moteur.cleanupCompensationIndexOwnerResidues(verrous())
    expect(restants()).toEqual(['index-11-dossier.owner', enCours, muet, vivant, 'note.txt'].sort())
  })

  it('une fiche illisible reste si elle est celle du verrou tenu, ou si le verrou est inconnu', () => {
    identites.set(13, 'treize|1')
    tenir(proprietaire({ token: 'tenu' }))
    const tenue = fiche(13, 'tenu', '{')
    const autre = fiche(13, 'libre', '{')
    panne = (args) => (args[0] === 'cat-file' ? { code: 1 } : undefined)
    moteur.cleanupCompensationIndexOwnerResidues(verrous())
    expect(restants()).toEqual([autre, tenue])
    panne = (args) => (args[0] === 'for-each-ref' ? { code: 1 } : undefined)
    moteur.cleanupCompensationIndexOwnerResidues(verrous())
    expect(restants()).toEqual([autre, tenue])
    panne = () => undefined
    moteur.cleanupCompensationIndexOwnerResidues(verrous())
    expect(restants()).toEqual([tenue])
  })

  it('un dossier de verrous absent ne demande rien à git', () => {
    moteur.cleanupCompensationIndexOwnerResidues(verrous())
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(appels).toEqual([])
  })

  it('les marqueurs échus partent, sauf celui du verrou tenu ; git muet ou propriétaire illisible : aucun', () => {
    tenir(proprietaire({ token: 'tenu' }))
    marqueur('tenu', 'acquiring', maintenant - 1)
    marqueur('echu', 'acquiring', maintenant)
    marqueur('jeune', 'abandoned', maintenant + 1)
    writeFileSync(join(verrous(), 'acquiring-casse.marker'), '{')
    writeFileSync(join(verrous(), 'note.txt'), '')
    const tous = restants()
    panne = (args) => (args[0] === 'for-each-ref' ? { code: 1 } : undefined)
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(restants()).toEqual(tous)
    panne = (args) => (args[0] === 'cat-file' ? { code: 1 } : undefined)
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(restants()).toEqual(tous)
    panne = () => undefined
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(restants()).toEqual(tous.filter((nom) => nom !== 'acquiring-echu.marker'))
  })

  it('sans verrou tenu, les échus partent aussi, au plus la limite par passage', () => {
    for (let n = 0; n <= LIMITE; n++) marqueur(`m${n}`, 'acquiring', maintenant - 1)
    writeFileSync(join(verrous(), 'aaa.txt'), '')
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(restants()).toHaveLength(2)
    moteur.cleanupCompensationIndexRecoveryMarkerResidues(verrous())
    expect(restants()).toEqual(['aaa.txt'])
  })
})

describe('le marqueur de reprise', () => {
  it('écrit, il se relit ; l’abandon passe devant ; effacé, il n’y en a plus, et aucun brouillon ne traîne', () => {
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'acquiring', null)).toBe(true)
    expect(moteur.readCompensationIndexRecoveryMarker('t')).toEqual({
      version: 1,
      token: 't',
      state: 'acquiring',
      predecessorSerialized: null,
      expiresAt: maintenant + DUREE
    })
    const avant = JSON.stringify(proprietaire())
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'abandoned', avant, 9)).toBe(true)
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'abandoned', avant, 10)).toBe(true)
    expect(moteur.readCompensationIndexRecoveryMarker('t')).toMatchObject({
      state: 'abandoned',
      expiresAt: 10
    })
    expect(readdirSync(verrous()).sort()).toEqual(['abandoned-t.marker', 'acquiring-t.marker'])
    moteur.clearCompensationIndexRecoveryMarkers('t')
    expect(readdirSync(verrous())).toEqual([])
    expect(moteur.readCompensationIndexRecoveryMarker('t')).toBeUndefined()
  })

  it('un champ faux ou un propriétaire précédent illisible : aucune reprise', () => {
    const bon = {
      version: 1,
      token: 't',
      state: 'acquiring',
      predecessorSerialized: null as unknown,
      expiresAt: 5 as unknown
    }
    const lire = (plus: object): unknown =>
      moteur.parseCompensationIndexRecoveryMarker(
        JSON.stringify({ ...bon, ...plus }),
        't',
        'acquiring'
      )
    expect(lire({})).toEqual(bon)
    expect(lire({ predecessorSerialized: JSON.stringify(proprietaire()) })).toBeDefined()
    for (const faux of [
      { version: 2 },
      { token: 'u' },
      { state: 'abandoned' },
      { predecessorSerialized: 3 },
      { predecessorSerialized: '{' },
      { expiresAt: 'x' }
    ])
      expect(lire(faux), JSON.stringify(faux)).toBeUndefined()
  })

  it('un disque qui refuse rend « non écrit », sans brouillon', () => {
    joue.refuse = 1
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'abandoned', null)).toBe(false)
    expect(readdirSync(verrous())).toEqual([])
    mkdirSync(join(verrous(), 'acquiring-t.marker'), { recursive: true })
    expect(moteur.persistCompensationIndexRecoveryMarker('t', 'acquiring', null)).toBe(false)
    expect(readdirSync(verrous())).toEqual(['acquiring-t.marker'])
  })
})

describe('prendre et rendre le verrou d’index', () => {
  const natif = (): string => `${index()}.lock`
  const pris = (): CompensationIndexLock => {
    const verrou = moteur.acquireCompensationIndexLock()
    expect(verrou).toBeDefined()
    return verrou!
  }

  it('libre : pris, tenu par nous, puis rendu sans rien laisser', () => {
    const verrou = pris()
    expect(readFileSync(natif(), 'utf8')).toBe(verrou.serialized)
    expect(JSON.parse(verrou.serialized)).toMatchObject({
      pid: PID,
      identity: 'nous|1',
      predecessorSerialized: null,
      acquireExpiresAt: maintenant + DUREE
    })
    expect(refs.get(VERROU)).toBe(verrou.ownershipOid)
    expect(readdirSync(verrous())).toEqual([])
    expect(moteur.ownsCompensationIndexLock(verrou)).toBe(true)
    moteur.releaseCompensationIndexLock(verrou)
    expect(existsSync(natif())).toBe(false)
    expect(refs.has(VERROU)).toBe(false)
    expect(readdirSync(verrous())).toEqual([])
  })

  it('il n’est à nous que le temps prévu, avec la marge demandée, et tant que rien ne l’a remplacé', () => {
    const verrou = pris()
    expect(moteur.ownsCompensationIndexLock(verrou, DUREE - 1)).toBe(true)
    expect(moteur.ownsCompensationIndexLock(verrou, DUREE)).toBe(false)
    maintenant += DUREE - 1
    expect(moteur.ownsCompensationIndexLock(verrou)).toBe(true)
    expect(moteur.ownsCompensationIndexLock({ ...verrou, serialized: '{' })).toBe(false)
    refs.set(VERROU, shaBase)
    expect(moteur.ownsCompensationIndexLock(verrou)).toBe(false)
    refs.set(VERROU, verrou.ownershipOid)
    writeFileSync(natif(), 'autre')
    expect(moteur.ownsCompensationIndexLock(verrou)).toBe(false)
    unlinkSync(natif())
    expect(moteur.ownsCompensationIndexLock(verrou)).toBe(false)
  })

  it('un verrou de git ou d’un propriétaire vivant n’est jamais pris', () => {
    writeFileSync(natif(), '')
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(readFileSync(natif(), 'utf8')).toBe('')
    unlinkSync(natif())
    identites.set(7, 'sept|1')
    const texte = tenir(proprietaire())
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(readFileSync(natif(), 'utf8')).toBe(texte)
    refs.set(VERROU, shaBase)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
  })

  it('un propriétaire mort est remplacé, son fichier et ses marqueurs partent', () => {
    const texte = tenir(proprietaire())
    marqueur('jeton7', 'acquiring', maintenant + 1)
    const verrou = pris()
    expect(JSON.parse(verrou.serialized)).toMatchObject({ predecessorSerialized: texte })
    expect(readFileSync(natif(), 'utf8')).toBe(verrou.serialized)
    expect(readdirSync(verrous())).toEqual([])
  })

  it('mort sans fichier natif : remplacé aussi, et son texte est gardé comme prédécesseur', () => {
    const texte = tenir(proprietaire(), false)
    expect(JSON.parse(pris().serialized)).toMatchObject({ predecessorSerialized: texte })
  })

  it('le fichier natif n’est à personne de connu : on n’y touche pas ; au prédécesseur : on le reprend', () => {
    tenir(proprietaire(), false)
    writeFileSync(natif(), 'git au travail')
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(readFileSync(natif(), 'utf8')).toBe('git au travail')
    const aieul = JSON.stringify(proprietaire({ token: 'aieul' }))
    tenir(proprietaire({ predecessorSerialized: aieul, acquireExpiresAt: 1 }), false)
    writeFileSync(natif(), aieul)
    expect(JSON.parse(pris().serialized)).toMatchObject({ predecessorSerialized: aieul })
  })

  it('git refuse la référence quatre fois : on renonce, sans verrou ni marqueur', () => {
    panne = (args) => (args.includes('update-ref') ? { code: 1 } : undefined)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(appels.filter((a) => a.includes('update-ref'))).toHaveLength(4)
    expect(existsSync(natif())).toBe(false)
    expect(readdirSync(verrous())).toEqual([])
  })

  it('git n’écrit pas l’objet, ou le marqueur ne s’écrit pas : on renonce', () => {
    panne = (args) => (args[0] === 'hash-object' ? { code: 1, stdout: shaBase } : undefined)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    panne = (args) => (args[0] === 'hash-object' ? { stdout: 'pas un sha' } : undefined)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    panne = () => undefined
    joue.refuse = 2
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    Object.assign(moteur, { persistCompensationIndexRecoveryMarker: () => false })
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(refs.has(VERROU)).toBe(false)
    expect(contenuDe(verrous()).filter((n) => n.endsWith('.owner'))).toEqual([])
  })

  it('le lien natif échoue : la référence est rendue ; elle ne se rend pas : l’abandon est noté', () => {
    Object.assign(moteur, {
      linkFileFn: () => {
        throw new Error('EPERM')
      }
    })
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(refs.has(VERROU)).toBe(false)
    expect(readdirSync(verrous())).toEqual([])
    panne = (args) => (args.includes('-d') ? { code: 1 } : undefined)
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(refs.has(VERROU)).toBe(true)
    expect(readdirSync(verrous())).toContainEqual(expect.stringMatching(/^abandoned-/u))
  })

  it('le fichier du mort ne s’efface pas : la référence reste à nous, notée abandonnée', () => {
    const texte = tenir(proprietaire())
    Object.assign(moteur, {
      removeIndexLockFn: () => {
        throw new Error('EPERM')
      }
    })
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(readFileSync(natif(), 'utf8')).toBe(texte)
    const abandon = readdirSync(verrous()).find((n) => n.startsWith('abandoned-'))!
    expect(JSON.parse(readFileSync(join(verrous(), abandon), 'utf8'))).toMatchObject({
      predecessorSerialized: texte
    })
    expect(refs.has(VERROU)).toBe(true)
  })

  it('l’état du verrou devenu illisible compte comme encore présent : l’abandon garde le mort', () => {
    const texte = tenir(proprietaire())
    Object.assign(moteur, {
      removeIndexLockFn: () => {
        unlinkSync(natif())
        mkdirSync(natif())
        throw new Error('EPERM')
      }
    })
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(refs.has(VERROU)).toBe(true)
    const abandon = readdirSync(verrous()).find((n) => n.startsWith('abandoned-'))!
    expect(readFileSync(join(verrous(), abandon), 'utf8')).toContain(JSON.stringify(texte))
  })

  it('le délai est passé pendant la prise, ou un verrou de git est arrivé : rien n’est pris', () => {
    panne = (args) => {
      if (args.includes('update-ref') && !args.includes('-d')) maintenant += DUREE
      return undefined
    }
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(existsSync(natif())).toBe(false)
    expect(refs.has(VERROU)).toBe(false)
    panne = (args) => {
      if (args.includes('update-ref') && !args.includes('-d')) writeFileSync(natif(), '')
      return undefined
    }
    expect(moteur.acquireCompensationIndexLock()).toBeUndefined()
    expect(readFileSync(natif(), 'utf8')).toBe('')
  })

  it('rendre un verrou remplacé n’efface pas celui de l’autre et note l’abandon', () => {
    const verrou = pris()
    writeFileSync(natif(), 'autre')
    moteur.releaseCompensationIndexLock(verrou)
    expect(readFileSync(natif(), 'utf8')).toBe('autre')
    expect(refs.has(VERROU)).toBe(true)
    expect(readdirSync(verrous())).toEqual([`abandoned-${verrou.token}.marker`])
  })

  it('rendre un verrou déjà parti libère sa référence ; si git refuse, l’abandon est noté', () => {
    const verrou = pris()
    unlinkSync(natif())
    panne = (args) => (args.includes('-d') ? { code: 1 } : undefined)
    moteur.releaseCompensationIndexLock(verrou)
    expect(readdirSync(verrous())).toEqual([`abandoned-${verrou.token}.marker`])
    panne = () => undefined
    moteur.releaseCompensationIndexLock(verrou)
    expect(refs.has(VERROU)).toBe(false)
    expect(readdirSync(verrous())).toEqual([])
  })

  it('la reprise libère un verrou mort, et ne prend rien quand il n’y a rien', () => {
    moteur.reconcileCompensationIndexLock()
    expect(existsSync(verrous())).toBe(false)
    tenir(proprietaire())
    moteur.reconcileCompensationIndexLock()
    expect(existsSync(natif())).toBe(false)
    expect(refs.has(VERROU)).toBe(false)
    identites.set(7, 'sept|1')
    tenir(proprietaire(), false)
    expect(() => moteur.reconcileCompensationIndexLock()).not.toThrow()
    expect(refs.has(VERROU)).toBe(true)
  })
})

describe('areSafeCompensationPaths', () => {
  it('seuls des chemins relatifs, simples et dans le dépôt passent', () => {
    expect(moteur.areSafeCompensationPaths(['a.txt', 'src/b.ts', '.cache/c'])).toBe(true)
    expect(moteur.areSafeCompensationPaths([])).toBe(true)
    expect(moteur.areSafeCompensationPaths('a.txt')).toBe(false)
    for (const faux of [
      3,
      '',
      '.',
      ':(glob)x',
      'a\0b',
      join(base, 'a'),
      '../a',
      'a/../b',
      'a//b',
      './a'
    ])
      expect(moteur.areSafeCompensationPaths(['a.txt', faux]), String(faux)).toBe(false)
  })
})

describe('le plan durable', () => {
  let plan: PublicationCompensationPlan
  beforeEach(() => {
    plan = planDuHook(hookPasse().dossier)
  })

  it('écrit, il se relit avec ses références ; réécrit, l’ancienne génération part', () => {
    expect(moteur.persistCompensationPlan(plan)).toBe(true)
    const premiere = plan.generation!
    expect(planSurDisque()).toEqual(plan)
    expect(refsDuPlan()).toEqual(
      ['index', 'resume-index', 'resume-worktree', 'worktree'].map(
        (n) => `refs/autowin/compensations/${AGENT}/${premiere}/${n}`
      )
    )
    Object.assign(plan, { nextIndexTree: shaBase, nextWorktreeTree: shaPublie })
    expect(moteur.persistCompensationPlan(plan)).toBe(true)
    expect(plan.generation).not.toBe(premiere)
    expect(refsDuPlan()).toHaveLength(6)
    expect(refsDuPlan().every((ref) => ref.includes(plan.generation!))).toBe(true)
    expect(moteur.compensationPlanRefsMatch(plan)).toBe(true)
    expect(moteur.readCompensationPlan(AGENT)).toEqual(plan)
    expect(moteur.clearCompensationPlan(plan)).toBe(true)
    expect(refsDuPlan()).toEqual([])
    expect(moteur.readCompensationPlan(AGENT)).toBeUndefined()
  })

  it('un arbre absent, une référence refusée ou un disque qui refuse : rien ne reste du nouveau plan', () => {
    const rien = (): void => {
      expect(contenuDe(racineComp()).filter((n) => n.includes('.json'))).toEqual([])
      expect(refsDuPlan()).toEqual([])
      expect(plan.generation).toBeUndefined()
    }
    expect(moteur.persistCompensationPlan({ ...plan, postHookIndexTree: 'f'.repeat(40) })).toBe(
      false
    )
    rien()
    panne = (args) => (args.includes('--stdin') ? { code: 1 } : undefined)
    expect(moteur.persistCompensationPlan(plan)).toBe(false)
    panne = () => undefined
    rien()
    Object.assign(moteur, {
      installCompensationRefs: () => {
        throw new Error('git parti')
      }
    })
    expect(moteur.persistCompensationPlan(plan)).toBe(false)
    rien()
  })

  it('les références posées à moitié se complètent ; une valeur étrangère ou aucune : refus', () => {
    const g = { ...plan, generation: 'g1' }
    const [premiere] = moteur.compensationRefEntries(g)
    refs.set(premiere!.ref, premiere!.sha)
    expect(moteur.installCompensationRefs(g)).toBe(true)
    expect(moteur.compensationPlanRefsMatch(g)).toBe(true)
    refs.set(premiere!.ref, shaBase)
    expect(moteur.installCompensationRefs(g)).toBe(false)
    expect(moteur.compensationPlanRefsMatch(g)).toBe(false)
    expect(moteur.installCompensationRefs(plan)).toBe(false)
  })

  it('sans génération, seules les références rangées sous une génération sont périmées', () => {
    refs.set(`refs/autowin/compensations/${AGENT}/index`, shaBase)
    refs.set(`refs/autowin/compensations/${AGENT}/vieux/index`, shaBase)
    moteur.cleanupObsoleteCompensationRefs(plan)
    expect(refsDuPlan()).toEqual([`refs/autowin/compensations/${AGENT}/index`])
    panne = (args) => (args[0] === 'for-each-ref' ? { code: 1 } : undefined)
    expect(() => moteur.cleanupObsoleteCompensationRefs(plan)).not.toThrow()
    expect(moteur.removeCompensationGeneration(plan)).toBe(false)
  })

  it('le ménage est fait à la relecture : restes de patchs et références d’avant', () => {
    moteur.persistCompensationPlan(plan)
    refs.set(`refs/autowin/compensations/${AGENT}/vieux/index`, shaBase)
    const patchs = join(racineComp(), 'patches', AGENT)
    mkdirSync(patchs, { recursive: true })
    writeFileSync(join(patchs, 'conditional-a.patch'), '')
    expect(moteur.readCompensationPlan(AGENT)).toEqual(plan)
    expect(refsDuPlan().filter((r) => r.includes('vieux'))).toEqual([])
    expect(existsSync(patchs)).toBe(false)
  })

  it('un plan resté en attente est promu s’il est du même travail ; sinon tout est « invalide »', () => {
    const attente = join(racineComp(), `${AGENT}.json.pending`)
    const enAttente = { ...plan, generation: 'g2', stage: 1 }
    mkdirSync(racineComp(), { recursive: true })
    writeFileSync(attente, JSON.stringify(enAttente))
    expect(moteur.readCompensationPlan(AGENT)).toEqual(enAttente)
    expect(existsSync(attente)).toBe(false)
    writeFileSync(attente, JSON.stringify({ ...enAttente, generation: 'g3', stage: 2 }))
    expect(moteur.readCompensationPlan(AGENT)).toMatchObject({ generation: 'g3', stage: 2 })
    for (const contenu of [
      '{',
      JSON.stringify({ ...enAttente, generation: 'g4', branchPublished: false }),
      JSON.stringify({ ...enAttente, generation: 'g4', resumeIndexTree: 'f'.repeat(40) })
    ]) {
      writeFileSync(attente, contenu)
      expect(moteur.readCompensationPlan(AGENT)).toBe('invalid')
      expect(existsSync(attente)).toBe(true)
    }
    writeFileSync(join(racineComp(), `${AGENT}.json`), '{')
    writeFileSync(attente, JSON.stringify({ ...enAttente, generation: 'g5' }))
    expect(moteur.readCompensationPlan(AGENT)).toBe('invalid')
  })

  it('chaque champ du fichier est vérifié', () => {
    const chemin = join(racineComp(), 'essai.json')
    mkdirSync(racineComp(), { recursive: true })
    const relire = (plus: object): unknown => {
      writeFileSync(chemin, JSON.stringify({ ...plan, ...plus }))
      return moteur.parseCompensationPlanFile(chemin, AGENT)
    }
    expect(moteur.parseCompensationPlanFile(chemin, AGENT)).toBeUndefined()
    expect(relire({})).toEqual(plan)
    expect(relire({ phase: undefined })).toMatchObject({ phase: 'pending' })
    expect(relire({ phase: 'compensated', stage: 4 })).toMatchObject({ phase: 'compensated' })
    expect(relire({ nextIndexTree: shaBase, nextWorktreeTree: shaBase })).toBeInstanceOf(Object)
    for (const faux of [
      { version: 1 },
      { agentId: 'autre' },
      { generation: '../x' },
      { phase: 'autre' },
      { stage: undefined },
      { stage: 5 },
      { baseSha: 'x' },
      { publicationSha: 'x' },
      { expectedBaseBranch: 3 },
      { expectedBaseBranch: 'a b' },
      { branchPublished: 'oui' },
      { agentFiles: ['../x'] },
      { indexedAgentPaths: ['../x'] },
      { worktreeAgentPaths: ['../x'] },
      { untrackedAgentPaths: ['../x'] },
      { untrackedAgentPaths: ['pas-de-l-agent.txt'] },
      { postHookIndexTree: 'x' },
      { postHookWorktreeTree: 'x' },
      { resumeIndexTree: 'x' },
      { resumeWorktreeTree: 'x' },
      { nextIndexTree: shaBase },
      { nextIndexTree: 'x', nextWorktreeTree: shaBase },
      { nextIndexTree: shaBase, nextWorktreeTree: 'x' }
    ])
      expect(relire(faux), JSON.stringify(faux)).toBe('invalid')
  })

  it('tiré des fichiers du hook, il est refusé sans arbre lisible ou avec un chemin qui n’est pas de l’agent', () => {
    const { dossier } = hookPasse()
    expect(planDuHook(dossier)).toMatchObject({
      stage: 0,
      phase: 'pending',
      branchPublished: true,
      indexedAgentPaths: ['a.txt'],
      worktreeAgentPaths: ['a.txt', 'neuf.txt'],
      untrackedAgentPaths: []
    })
    writeFileSync(join(dossier, 'post-hook-indexed-agent-paths'), 'autre.txt\0')
    expect(planDuHook(dossier)).toBeUndefined()
    unlinkSync(join(dossier, 'post-hook-indexed-agent-paths'))
    expect(planDuHook(dossier)).toMatchObject({ indexedAgentPaths: [] })
    unlinkSync(join(dossier, 'post-hook-worktree-tree'))
    expect(planDuHook(dossier)).toBeUndefined()
  })
})

describe('la photo et la transformation des arbres', () => {
  it('l’index et le dossier se photographient à part ; un fichier effacé et suivi compte, un inconnu non', () => {
    poser('a.txt', 'changé')
    unlinkSync(join(base, 'neuf.txt'))
    const photo = moteur.snapshotCompensationWorkspace([...FICHIERS, 'jamais-vu.txt'])!
    expect(arbres.get(photo.indexTree)).toMatchObject({ 'a.txt': 'agent', 'neuf.txt': 'agent' })
    expect(arbres.get(photo.worktreeTree)).toEqual({
      'a.txt': 'changé',
      'autre.txt': 'à l’utilisateur'
    })
    expect(lireIndex()).toHaveProperty('neuf.txt')
    expect(contenuDe(racineComp())).toEqual([])
  })

  it('aucun fichier à photographier : les deux arbres sont le même', () => {
    const photo = moteur.snapshotCompensationWorkspace(['jamais-vu.txt'])!
    expect(photo.worktreeTree).toBe(photo.indexTree)
    expect(appels.filter((a) => a.startsWith('add'))).toEqual([])
  })

  it('git en panne ou qui rend n’importe quoi : aucune photo, aucun arbre, et rien ne traîne', () => {
    for (const faute of [{ code: 1 }, { stdout: 'pas un arbre' }]) {
      panne = (args) => (args[0] === 'write-tree' ? faute : undefined)
      expect(moteur.snapshotCompensationWorkspace(FICHIERS)).toBeUndefined()
      expect(moteur.transformCompensationTree(shaPublie, shaBase, FICHIERS)).toBeUndefined()
      expect(contenuDe(racineComp())).toEqual([])
    }
  })

  it('transformer ne change que les fichiers nommés', () => {
    const arbre = moteur.transformCompensationTree(shaPublie, shaBase, ['neuf.txt'])!
    expect(arbres.get(arbre)).toEqual({ 'a.txt': 'agent', 'autre.txt': 'à l’utilisateur' })
    expect(contenuDe(racineComp())).toEqual([])
  })
})

describe('applyCompensationTreePatch', () => {
  const vers = (canal: 'index' | 'worktree', attendu = shaPublie): boolean =>
    moteur.applyCompensationTreePatch(AGENT, attendu, shaPublie, shaBase, FICHIERS, canal)
  const propre = (): void => {
    expect(existsSync(join(racineComp(), 'patches', AGENT))).toBe(false)
    expect(existsSync(`${index()}.lock`)).toBe(false)
    expect(refs.has(VERROU)).toBe(false)
  }

  it('l’index seul, puis le dossier seul, et rien ne traîne', () => {
    expect(vers('index')).toBe(true)
    expect(lireIndex()).toEqual({ 'a.txt': 'avant', 'autre.txt': 'à l’utilisateur' })
    expect(lu('a.txt')).toBe('agent')
    propre()
    expect(vers('worktree', shaBase)).toBe(true)
    expect(lu('a.txt')).toBe('avant')
    expect(lu('neuf.txt')).toBeUndefined()
    propre()
  })

  it('un fichier changé depuis, un index inattendu, un verrou tenu ou perdu : rien n’est écrit', () => {
    poser('a.txt', 'retouché')
    expect(vers('worktree')).toBe(false)
    expect(lu('a.txt')).toBe('retouché')
    propre()
    poser('a.txt', 'agent')
    expect(vers('worktree', shaBase)).toBe(false)
    expect(lu('a.txt')).toBe('agent')
    propre()
    writeFileSync(`${index()}.lock`, '')
    expect(vers('worktree')).toBe(false)
    expect(lu('a.txt')).toBe('agent')
    unlinkSync(`${index()}.lock`)
    const gardes = vi.fn(() => false)
    Object.assign(moteur, { ownsCompensationIndexLock: gardes })
    expect(vers('worktree')).toBe(false)
    expect(gardes).toHaveBeenCalledWith(expect.anything(), DELAI_GIT)
    expect(lu('a.txt')).toBe('agent')
    propre()
  })

  it('git en panne au calcul du patch : refus propre ; rien à changer : réussi sans rien faire', () => {
    panne = (args) => (args[0] === 'diff' ? { code: 1 } : undefined)
    expect(vers('index')).toBe(false)
    propre()
    panne = () => undefined
    expect(
      moteur.applyCompensationTreePatch(AGENT, shaBase, shaBase, shaBase, FICHIERS, 'index')
    ).toBe(true)
    expect(
      moteur.applyCompensationTreePatch(AGENT, shaBase, shaPublie, shaBase, ['autre.txt'], 'index')
    ).toBe(true)
    expect(appels.filter((a) => a.startsWith('apply'))).toEqual([])
    propre()
  })
})

describe('compensatePostHookChange — d’un bout à l’autre', () => {
  it('la publication est défaite, ce que le hook a produit reste, et plus rien n’attend', () => {
    const { dossier, indexTree } = hookPasse()
    expect(compenser(dossier)).toEqual({ ok: true, files: ['état lu'] })
    expect(refs.get(`refs/heads/${BRANCHE}`)).toBe(shaBase)
    expect(lireIndex()).toEqual({ 'a.txt': 'hook', 'autre.txt': 'à l’utilisateur' })
    expect(arbres.get(indexTree)).toHaveProperty('neuf.txt')
    expect([lu('a.txt'), lu('neuf.txt'), lu('autre.txt')]).toEqual([
      'hook',
      'hook',
      'à l’utilisateur'
    ])
    expect(existsSync(join(dossier, 'compensation-complete'))).toBe(true)
    expect(refsDuPlan()).toEqual([])
    expect(contenuDe(racineComp()).filter((n) => n.includes('.json'))).toEqual([])
    expect(moteur.acknowledgePublication).toHaveBeenCalledWith(AGENT, shaPublie)
  })

  it('le hook n’a changé que l’index : les étapes sans fichier sont passées', () => {
    const { dossier } = hookPasse()
    poser('a.txt', 'agent')
    poser('neuf.txt', 'agent')
    writeFileSync(
      join(dossier, 'post-hook-worktree-tree'),
      enregistrer({ ...lireIndex(), 'a.txt': 'agent' })
    )
    writeFileSync(join(dossier, 'post-hook-worktree-agent-paths'), '')
    expect(compenser(dossier).ok).toBe(true)
    expect([lu('a.txt'), lu('neuf.txt')]).toEqual(['avant', undefined])
    expect(lireIndex()['a.txt']).toBe('hook')
  })

  it('une branche encore à sa base n’est pas bougée ; ailleurs ou introuvable : rien n’est restauré', () => {
    const { dossier } = hookPasse()
    refs.set(`refs/heads/${BRANCHE}`, 'e'.repeat(40))
    expect(compenser(dossier)).toMatchObject({
      ok: false,
      detail: expect.stringContaining('avancé ailleurs')
    })
    refs.delete(`refs/heads/${BRANCHE}`)
    expect(compenser(dossier).detail).toContain('introuvable')
    refs.set(`refs/heads/${BRANCHE}`, shaPublie)
    expect(compenser(dossier, false).detail).toContain('avancé ailleurs')
    expect(lu('a.txt')).toBe('hook')
    refs.set(`refs/heads/${BRANCHE}`, shaBase)
    expect(compenser(dossier, false).ok).toBe(true)
    expect(refs.get(`refs/heads/${BRANCHE}`)).toBe(shaBase)
  })

  it('chaque arrêt en route dit lequel, et ne marque pas la compensation comme finie', () => {
    const { dossier } = hookPasse()
    const arret = (): string => {
      const issue = compenser(dossier)
      expect(issue.ok).toBe(false)
      expect(existsSync(join(dossier, 'compensation-complete'))).toBe(false)
      refs.set(`refs/heads/${BRANCHE}`, shaPublie)
      return issue.detail!
    }
    panne = (args) =>
      args.includes('update-ref') && args.includes(`refs/heads/${BRANCHE}`)
        ? { code: 1 }
        : undefined
    expect(arret()).toContain('sans course après le hook')
    panne = (args) => (args[0] === 'read-tree' ? { code: 1 } : undefined)
    expect(arret()).toContain('n’a pas pu être calculée')
    panne = (args) => (args[0] === 'apply' ? { code: 1 } : undefined)
    expect(arret()).toContain('L’index antérieur')
    panne = (args) => (args[0] === 'apply' ? { code: 0 } : undefined)
    expect(arret()).toContain('ne correspond pas à sa cible')
    panne = (args) => (args[0] === 'write-tree' ? { code: 1 } : undefined)
    expect(arret()).toContain('a changé après le hook')
    panne = (args) => (args.includes('--stdin') ? { code: 1 } : undefined)
    expect(arret()).toContain('enregistré avant la restauration')
    panne = () => undefined
    poser('a.txt', 'retouché')
    expect(arret()).toContain('a changé après le hook')
    poser('a.txt', 'hook')
    writeFileSync(join(dossier, 'post-hook-index-tree'), '')
    expect(arret()).toContain('snapshots du hook sont invalides')
    expect(lu('a.txt')).toBe('hook')
  })

  it('l’écriture du plan qui casse à chaque pas arrête tout, avec sa cause', () => {
    const causes: string[] = []
    const ecrire = moteur.persistCompensationPlan
    for (let casse = 2; casse < 40; casse++) {
      supprimerArbre(racineComp())
      for (const ref of refsDuPlan()) refs.delete(ref)
      refs.set(`refs/heads/${BRANCHE}`, shaPublie)
      poserIndex({ 'a.txt': 'agent', 'neuf.txt': 'agent', 'autre.txt': 'à l’utilisateur' })
      const { dossier } = hookPasse()
      writeFileSync(join(dossier, 'post-hook-indexed-agent-paths'), '')
      let n = 0
      Object.assign(moteur, {
        persistCompensationPlan: (p: PublicationCompensationPlan) =>
          ++n === casse ? false : ecrire.call(moteur, p)
      })
      const issue = compenser(dossier)
      if (issue.ok) break
      expect(n, issue.detail).toBe(casse)
      causes.push(issue.detail!)
    }
    expect(
      causes.map((c) => c.match(/ancrée|appliquée|L’avancement|L’état compensé/u)?.[0])
    ).toEqual([
      'ancrée',
      'appliquée',
      'L’avancement',
      'ancrée',
      'appliquée',
      'ancrée',
      'appliquée',
      'L’état compensé'
    ])
  })

  it('le dossier change pendant une étape : l’arrêt arrive avant l’écriture', () => {
    const { dossier } = hookPasse()
    let photos = 0
    panne = (args) => {
      if (args[0] === 'ls-files' || args[0] === 'write-tree') photos++
      if (args[0] === 'read-tree') poser('a.txt', 'retouché')
      return undefined
    }
    expect(compenser(dossier).detail).toContain('juste avant la restauration')
    expect(photos).toBeGreaterThan(0)
    expect(lu('a.txt')).toBe('retouché')
  })

  it('la publication ne se libère pas, la marque ou le plan ne s’effacent pas : dit, jamais réussi', () => {
    const rejouer = (): ReturnType<typeof compenser> => {
      supprimerArbre(racineComp())
      for (const ref of refsDuPlan()) refs.delete(ref)
      refs.set(`refs/heads/${BRANCHE}`, shaPublie)
      poserIndex({ 'a.txt': 'agent', 'neuf.txt': 'agent', 'autre.txt': 'à l’utilisateur' })
      return compenser(hookPasse().dossier)
    }
    Object.assign(moteur, { acknowledgePublication: () => false })
    expect(rejouer()).toMatchObject({ ok: false, detail: expect.stringContaining('sans course') })
    Object.assign(moteur, {
      acknowledgePublication: () => true,
      clearCompensationPlan: () => false
    })
    expect(rejouer()).toMatchObject({ ok: false, detail: expect.stringContaining('acquittement') })
    unlinkSync(join(racine, 'integration', '.autowin-publish-hooks', 'compensation-complete'))
    mkdirSync(join(racine, 'integration', '.autowin-publish-hooks', 'compensation-complete'))
    expect(rejouer()).toMatchObject({
      ok: false,
      detail: expect.stringContaining('marquée durablement')
    })
  })
})

describe('resumePendingCompensation', () => {
  const reprendre = (branche = BRANCHE): ReturnType<typeof moteur.resumePendingCompensation> =>
    moteur.resumePendingCompensation(AGENT, branche)
  let plan: PublicationCompensationPlan
  let dossier: string
  beforeEach(() => {
    dossier = hookPasse().dossier
    plan = planDuHook(dossier)
  })
  const bloque = (detail: string): unknown =>
    expect.objectContaining({
      outcome: 'blocked',
      reason: 'merge-failed',
      preserveAgentFiles: true,
      detail: expect.stringContaining(detail)
    })

  it('rien en attente : rien à dire ; un plan illisible, d’une autre branche ou d’une autre publication : bloqué', () => {
    expect(reprendre()).toBeUndefined()
    moteur.persistCompensationPlan(plan)
    expect(reprendre('autre')).toEqual(bloque('contexte Git'))
    Object.assign(moteur, { isExpectedBaseBranch: () => false })
    expect(reprendre()).toEqual(bloque('contexte Git'))
    Object.assign(moteur, { isExpectedBaseBranch: () => true })
    refs.set(`refs/autowin/publications/${AGENT}`, shaBase)
    expect(reprendre()).toEqual(bloque('ancre de publication'))
    writeFileSync(join(racineComp(), `${AGENT}.json`), '{')
    expect(reprendre()).toEqual(bloque('invalide'))
    expect(lu('a.txt')).toBe('hook')
  })

  it('les ancres ou un arbre manquent : bloqué sans rien toucher', () => {
    moteur.persistCompensationPlan(plan)
    const [ancre] = refsDuPlan()
    refs.delete(ancre!)
    expect(reprendre()).toEqual(bloque('incohérentes'))
    arbres.delete(plan.postHookWorktreeTree)
    expect(reprendre()).toEqual(bloque('indisponible'))
    expect(lu('a.txt')).toBe('hook')
  })

  it('coupée avant de commencer, elle va au bout ; le plan part', () => {
    refs.set(`refs/autowin/publications/${AGENT}`, shaPublie)
    moteur.persistCompensationPlan(plan)
    expect(reprendre()).toMatchObject({
      reason: 'base-in-progress',
      detail: expect.stringContaining('a été reprise')
    })
    expect(refs.get(`refs/heads/${BRANCHE}`)).toBe(shaBase)
    expect(lireIndex()['a.txt']).toBe('hook')
    expect(reprendre()).toBeUndefined()
  })

  const coupeeApres = (geste: string): void => {
    const vrai = moteur.applyCompensationTreePatch
    Object.assign(moteur, {
      applyCompensationTreePatch: (...args: Parameters<typeof vrai>) => {
        if (geste === 'écrit') vrai.apply(moteur, args)
        throw new Error('application fermée')
      }
    })
    expect(() => compenser(dossier)).toThrow('application fermée')
    Object.assign(moteur, { applyCompensationTreePatch: vrai })
  }

  it.each(['écrit', 'avant'])(
    'coupée %s la mutation d’une étape, elle reprend où elle était',
    (quand) => {
      coupeeApres(quand)
      expect(planSurDisque()).toMatchObject({ stage: 0, nextIndexTree: expect.any(String) })
      expect(reprendre()).toMatchObject({ reason: 'base-in-progress' })
      expect(lireIndex()).toEqual({ 'a.txt': 'hook', 'autre.txt': 'à l’utilisateur' })
      expect([lu('a.txt'), lu('neuf.txt')]).toEqual(['hook', 'hook'])
    }
  )

  it('coupée, puis le dossier a changé : plus aucune écriture', () => {
    coupeeApres('avant')
    poser('a.txt', 'retouché')
    expect(reprendre()).toEqual(bloque('pendant une étape'))
    expect(lu('a.txt')).toBe('retouché')
  })

  it('l’étape déjà faite ne s’enregistre pas : bloqué, avec cette cause', () => {
    coupeeApres('écrit')
    Object.assign(moteur, { persistCompensationPlan: () => false })
    expect(reprendre()).toEqual(bloque('étape compensée n’a pas pu être acquittée'))
  })

  it('déjà compensée : seulement acquittée, sans refaire les étapes', () => {
    refs.set(`refs/heads/${BRANCHE}`, shaBase)
    Object.assign(plan, { phase: 'compensated', stage: 4 })
    moteur.persistCompensationPlan(plan)
    const avant = appels.length
    Object.assign(moteur, { acknowledgePublication: () => false })
    expect(reprendre()).toEqual(bloque('sans course'))
    Object.assign(moteur, { acknowledgePublication: () => true })
    const effacer = moteur.clearCompensationPlan
    Object.assign(moteur, { clearCompensationPlan: () => false })
    expect(reprendre()).toEqual(bloque('acquitté'))
    expect(moteur.applyCompensationPlan(plan, true)).toEqual({ ok: true, files: ['état lu'] })
    expect(moteur.applyCompensationPlan(plan).ok).toBe(false)
    Object.assign(moteur, { clearCompensationPlan: effacer })
    expect(reprendre()).toMatchObject({
      reason: 'base-in-progress',
      detail: expect.stringContaining('acquittée après reprise')
    })
    expect(appels.slice(avant).filter((a) => a.startsWith('apply'))).toEqual([])
    expect(existsSync(join(racineComp(), `${AGENT}.json`))).toBe(false)
  })

  it('reprise pas à pas : une étape sans effacement demandé rend un plan non acquitté', () => {
    moteur.persistCompensationPlan(plan)
    Object.assign(moteur, { clearCompensationPlan: () => false })
    expect(reprendre()).toEqual(bloque('acquitté'))
    expect(planSurDisque()).toMatchObject({ phase: 'compensated', stage: 4 })
  })
})

describe('promoteCompensationResidue', () => {
  const integration = (): string => join(racine, 'integration')
  const intention = (dossier: string, plus: object = {}): void =>
    writeFileSync(
      join(dossier, 'compensation-intent.json'),
      JSON.stringify({
        version: 1,
        agentId: AGENT,
        baseSha: shaBase,
        publicationSha: shaPublie,
        expectedBaseBranch: BRANCHE,
        agentFiles: FICHIERS,
        ...plus
      })
    )
  const promouvoir = (): { ok: boolean; detail?: string } =>
    moteur.promoteCompensationResidue(integration())

  it('sans changement du hook, ou compensation finie : la copie peut partir', () => {
    expect(promouvoir()).toEqual({ ok: true })
    const { dossier } = hookPasse()
    writeFileSync(join(dossier, 'compensation-complete'), '')
    expect(promouvoir()).toEqual({ ok: true })
    expect(existsSync(join(racineComp(), `${AGENT}.json`))).toBe(false)
  })

  it('les photos du hook deviennent un plan durable ; une seconde fois, le plan suffit', () => {
    const { dossier } = hookPasse()
    intention(dossier)
    expect(promouvoir()).toEqual({ ok: true })
    expect(planSurDisque()).toMatchObject({ branchPublished: true, stage: 0 })
    expect(promouvoir()).toEqual({ ok: true })
    refs.delete(refsDuPlan()[0]!)
    expect(promouvoir().detail).toContain('incohérent')
    writeFileSync(join(racineComp(), `${AGENT}.json`), '{')
    expect(promouvoir().detail).toContain('Plan de compensation invalide')
  })

  it('la branche encore à sa base se promeut comme non publiée ; ailleurs ou absente : copie conservée', () => {
    const { dossier } = hookPasse()
    intention(dossier)
    refs.set(`refs/heads/${BRANCHE}`, 'e'.repeat(40))
    expect(promouvoir()).toMatchObject({ ok: false, detail: expect.stringContaining('divergé') })
    refs.delete(`refs/heads/${BRANCHE}`)
    expect(promouvoir()).toMatchObject({ ok: false, detail: expect.stringContaining('divergé') })
    refs.set(`refs/heads/${BRANCHE}`, shaBase)
    expect(promouvoir()).toEqual({ ok: true })
    expect(planSurDisque()).toMatchObject({ branchPublished: false })
  })

  it('une intention absente, illisible ou fausse, des photos invalides : copie conservée', () => {
    const { dossier } = hookPasse()
    expect(promouvoir().detail).toContain('absente')
    writeFileSync(join(dossier, 'compensation-intent.json'), '{')
    expect(promouvoir().detail).toContain('illisible')
    for (const faux of [
      { version: 2 },
      { agentId: 3 },
      { agentId: '../x' },
      { baseSha: 'x' },
      { publicationSha: 'x' },
      { expectedBaseBranch: 3 },
      { expectedBaseBranch: 'a b' },
      { agentFiles: ['../x'] }
    ]) {
      intention(dossier, faux)
      expect(promouvoir().detail, JSON.stringify(faux)).toContain(
        'Intention de compensation invalide'
      )
    }
    intention(dossier)
    writeFileSync(join(dossier, 'post-hook-index-tree'), '')
    expect(promouvoir().detail).toContain('promus durablement')
    expect(relative(racine, integration())).toBe('integration')
  })
})
