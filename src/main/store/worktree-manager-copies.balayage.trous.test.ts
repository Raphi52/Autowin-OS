import '../fichiers/disque-en-memoire.test-helpers'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Le balayage des copies de travail, sans vrai git : ce qui supprime, ce qui garde, et ce que chaque refus
 * laisse derrière lui. Une copie qui porte du travail ne part jamais sans que ce travail soit mis à l'abri.
 */

const joue = vi.hoisted(() => ({
  historiques: [] as string[],
  delier: { fait: 'delie' } as { fait: string; raison?: string },
  lienMort: false,
  preuve: undefined as unknown,
  refuseLiberation: false
}))
// Le disque en mémoire ne sait ni écrire en place ni raccourcir un fichier ouvert : même effet, par le contenu.
vi.mock('node:fs/promises', async (importer) => {
  const vrai = await importer<typeof import('node:fs/promises')>()
  const fs = await import('node:fs')
  const changer = (chemin: string, faire: (avant: Buffer) => Buffer): void => {
    if (fs.existsSync(chemin)) fs.writeFileSync(chemin, faire(fs.readFileSync(chemin)))
  }
  return {
    ...vrai,
    open: async (chemin: string, mode: string) => {
      const poignee = await vrai.open(chemin, mode)
      return {
        write: async (octets: Buffer, _debut: number, taille: number, place: number) =>
          changer(chemin, (avant) =>
            Buffer.concat([avant.subarray(0, place), octets, avant.subarray(place + taille)])
          ),
        truncate: async (taille: number) => changer(chemin, (avant) => avant.subarray(0, taille)),
        close: () => poignee.close()
      }
    }
  }
})
vi.mock('./historique-cli-copie', () => ({
  copiesVivantes: () => ['voisine'],
  supprimerHistoriqueCli: (chemin: string) => void joue.historiques.push(chemin)
}))
vi.mock('./dependances-copie-agent', async (importer) => ({
  ...(await importer<typeof import('./dependances-copie-agent')>()),
  delierLesDependances: () => joue.delier
}))
vi.mock('./preuve-de-copie-coupee', () => ({
  lienGitMort: () => joue.lienMort,
  prouverLaCopieCoupee: async () => {
    if (joue.preuve instanceof Error) throw joue.preuve
    return typeof joue.preuve === 'function' ? (joue.preuve as () => unknown)() : joue.preuve
  }
}))

import { supprimerArbre } from '../fichiers/fs-supprimer'
import { WorktreeManager } from './worktree-manager'
import {
  ABANDONED_AGENT_MIN_AGE_MS as LARGE,
  DETAIL_POINT_DE_REPRISE_VIVANT,
  RESIDU_SANS_ENJEU_MIN_AGE_MS as COURT,
  SPAWN_INTENT_MAX_AGE_MS
} from './worktree-manager-outils'

type Sortie = { code: number; stdout: string; stderr: string }
type Reponse = string | number | ((args: string[], dossier: string) => string | number)
const SHA = 'a'.repeat(40)
const SHA2 = 'b'.repeat(40)
const MAINTENANT = 2_000_000_000_000

let racine: string
let depot: string
let copies: string
let uniques: string
let moteur: WorktreeManager
let git: Record<string, Reponse>
let appels: string[]
let nonPublies: Map<string, string[]>
let etrangeres: Map<string, string>
let identites: Map<number, string | null | undefined>

const chemins = (dossier: string): string[] => (existsSync(dossier) ? readdirSync(dossier) : [])
const jouerGit = (args: string[], dossier: string): Sortie => {
  const ligne = args.join(' ')
  appels.push(ligne)
  const cle = Object.keys(git).find((debut) => ligne.startsWith(debut))
  const brut = cle === undefined ? '' : git[cle]!
  const rendu = typeof brut === 'function' ? brut(args, dossier) : brut
  return typeof rendu === 'number'
    ? { code: rendu, stdout: '', stderr: `git a refusé ${args[0]}` }
    : { code: 0, stdout: rendu, stderr: '' }
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'balayage-trous-'))
  depot = join(racine, 'depot')
  copies = join(racine, 'worktrees')
  uniques = join(racine, 'copies-de-taches')
  for (const dossier of [join(depot, '.git'), copies, uniques])
    mkdirSync(dossier, { recursive: true })
  git = {}
  appels = []
  nonPublies = new Map()
  etrangeres = new Map()
  identites = new Map()
  Object.assign(joue, {
    historiques: [],
    delier: { fait: 'delie' },
    lienMort: false,
    preuve: undefined
  })
  moteur = Object.assign(Object.create(WorktreeManager.prototype) as object, {
    baseRepo: depot,
    worktreeRoot: copies,
    racineCopiesDeTaches: uniques,
    copiesProtegees: new Set<string>(),
    echecsDeBalayage: new Map(),
    now: () => MAINTENANT,
    pathFor: (id: string) => join(copies, `agent__${id}`),
    tryGitFn: (dossier: string, args: string[]) => jouerGit(args, dossier),
    tryGitAsyncFn: async (dossier: string, args: string[]) => jouerGit(args, dossier),
    git: (dossier: string, args: string[]) => {
      const sortie = jouerGit(args, dossier)
      if (sortie.code !== 0) throw new Error(sortie.stderr)
      return sortie.stdout.trim()
    },
    gitCommonDir: () => join(depot, '.git'),
    gitCommonDirDeLaBaseAsync: async () => join(depot, '.git'),
    ownershipIssue: (chemin: string) => etrangeres.get(chemin),
    ownershipIssueAsync: async (chemin: string) => etrangeres.get(chemin),
    unpublishedFiles: (chemin: string) => nonPublies.get(chemin) ?? [],
    removeDirFn: (chemin: string) => rmSync(chemin, { recursive: true }),
    removeDirAsyncFn: async (chemin: string) => rmSync(chemin, { recursive: true }),
    processIdentity: (pid: number) => identites.get(pid),
    prechargerEmpreintes: () => undefined,
    promoteCompensationResidue: () => ({ ok: true }),
    cleanupWorktree: vi.fn((chemin: string) => {
      rmSync(chemin, { recursive: true, force: true })
      moteur.oublierSuppressionCommencee(chemin)
      return { ok: true }
    }),
    cleanupWorktreeAsync: vi.fn(async (chemin: string) => {
      rmSync(chemin, { recursive: true, force: true })
      moteur.oublierSuppressionCommencee(chemin)
      return { ok: true }
    }),
    mettreAlAbriSiDivergente: vi.fn(),
    ancrerAvantSuppression: vi.fn(),
    refManquanteDeHead: () => undefined,
    shaDuReflog: () => undefined
  }) as unknown as WorktreeManager
})
afterEach(() => {
  vi.restoreAllMocks()
  supprimerArbre(racine)
})

const poserCopie = (id: string, age = LARGE, sousUnique = false): string => {
  const chemin = sousUnique ? join(uniques, id) : join(copies, `agent__${id}`)
  mkdirSync(chemin, { recursive: true })
  writeFileSync(
    join(chemin, '.git'),
    `gitdir: ${join(depot, '.git', 'worktrees', id).replaceAll('\\', '/')}\n`
  )
  const quand = new Date(MAINTENANT - age)
  utimesSync(chemin, quand, quand)
  return chemin
}
const referencee = { 'rev-parse HEAD': `${SHA}\n`, 'for-each-ref --contains': 'refs/heads/main\n' }
const blocages = (): Array<{ path: string; echecs: number; detail: string }> =>
  moteur.blocagesDeBalayage()
const passeOutre = (plus: object): void => void Object.assign(moteur, plus)
/** Les deux formes du même balayage doivent rendre le même verdict. */
const FORMES = [
  ['d’un trait', async () => moteur.sweepAbandonedAgentCopies()],
  ['en rendant la main', () => moteur.sweepAbandonedAgentCopiesAsync()]
] as const

describe('la liste des copies', () => {
  it('lit les deux racines et les branches de secours, sans doublon ni copie d’un autre dépôt', () => {
    poserCopie('run-b')
    poserCopie('run-a')
    mkdirSync(join(copies, 'integration__x__1'))
    writeFileSync(join(copies, 'agent__fichier'), '')
    const etrangere = poserCopie('run-519626cfbebe-9', LARGE, true)
    poserCopie('run-519626cfbebe-1', LARGE, true)
    writeFileSync(join(etrangere, '.git'), 'gitdir: /ailleurs/.git/worktrees/x\n')
    git = { 'for-each-ref': 'run-a\nseule-la-branche\nnom douteux\n' }
    expect(moteur.listAgentIds()).toEqual([
      'run-519626cfbebe-1',
      'run-a',
      'run-b',
      'seule-la-branche'
    ])
    expect(
      moteur
        .copiesCandidates()
        .map(({ agentId }) => agentId)
        .sort()
    ).toEqual(['fichier', 'run-519626cfbebe-1', 'run-519626cfbebe-9', 'run-a', 'run-b'])
    rmSync(copies, { recursive: true })
    rmSync(uniques, { recursive: true })
    expect(moteur.copiesCandidates()).toEqual([])
    expect(moteur.listAgentIds()).toEqual(['run-a', 'seule-la-branche'])
  })
})

describe.each(FORMES)('balayer %s', (_forme, balayer) => {
  it('une copie sans enjeu part dès l’âge court, pas une milliseconde avant ; la voisine reste', async () => {
    git = referencee
    const vieille = poserCopie('vieille', COURT)
    const jeune = poserCopie('jeune', COURT - 1)
    expect(await balayer()).toEqual(['vieille'])
    expect(existsSync(vieille)).toBe(false)
    expect(existsSync(jeune)).toBe(true)
    expect(blocages()).toEqual([])
    expect(chemins(copies)).toEqual(expect.arrayContaining(['agent__jeune']))
  })

  it('protégée par un point de reprise, tenue par un programme, d’un autre dépôt ou simple fichier : intacte', async () => {
    git = referencee
    const protegee = poserCopie('protegee')
    passeOutre({ copiesProtegees: new Set(['protegee']) })
    const tenue = poserCopie('tenue')
    moteur.markProcess('tenue', process.pid, true)
    const etrangere = poserCopie('etrangere')
    etrangeres.set(etrangere, 'autre dépôt')
    const fichier = join(copies, 'agent__fichier')
    writeFileSync(fichier, '')
    utimesSync(fichier, 0, 0)
    expect(await balayer()).toEqual([])
    for (const chemin of [protegee, tenue, etrangere, fichier])
      expect(existsSync(chemin)).toBe(true)
  })

  it('du travail non publié : gardé sous 24 h, puis mis à l’abri avant le retrait', async () => {
    const jeune = poserCopie('jeune', LARGE - 1)
    const vieille = poserCopie('vieille', LARGE)
    nonPublies.set(jeune, ['a.ts']).set(vieille, ['a.ts'])
    git = { ...referencee, commit: () => (nonPublies.delete(vieille), '') }
    expect(await balayer()).toEqual(['vieille'])
    expect(existsSync(jeune)).toBe(true)
    expect(existsSync(vieille)).toBe(false)
    expect(appels).toContain('switch -C autowin/recovery/vieille')
    expect(appels).toContain('add -A')
    expect(moteur.mettreAlAbriSiDivergente).toHaveBeenCalledWith('autowin/recovery/vieille', SHA)
  })

  it('la mise à l’abri échoue à un pas ou à l’autre : la copie reste et le blocage dit lequel', async () => {
    const copie = poserCopie('seule')
    nonPublies.set(copie, ['a.ts'])
    for (const [geste, cause] of [
      ['switch', 'branche de récupération'],
      ['add', 'indexé'],
      ['commit', 'préservé']
    ]) {
      git = { [geste!]: 1, ...referencee }
      expect(await balayer()).toEqual([])
      expect(existsSync(copie)).toBe(true)
      expect(blocages().at(-1)!.detail).toContain(cause)
    }
    expect(blocages()).toEqual([expect.objectContaining({ path: resolve(copie), echecs: 3 })])
  })

  it('le miroir de vérification part sans que son contenu soit mis à l’abri', async () => {
    const copie = poserCopie('command-verify-1')
    nonPublies.set(copie, ['a.ts'])
    git = referencee
    expect(await balayer()).toEqual(['command-verify-1'])
    expect(appels.filter((a) => /^(switch|add|commit)/u.test(a))).toEqual([])
  })

  it('un commit que rien ne porte est rattaché, après 24 h seulement ; git refuse : la copie reste', async () => {
    const jeune = poserCopie('jeune', LARGE - 1)
    const vieille = poserCopie('vieille', LARGE)
    git = { 'rev-parse HEAD': SHA, 'for-each-ref --contains': '', branch: 1 }
    expect(await balayer()).toEqual([])
    expect(existsSync(vieille)).toBe(true)
    git = { 'rev-parse HEAD': SHA, 'for-each-ref --contains': '' }
    appels = []
    expect(await balayer()).toEqual(['vieille'])
    expect(appels).toContain(`branch --force autowin/recovery/vieille ${SHA}`)
    expect(appels.filter((a) => a.includes('recovery/jeune'))).toEqual([])
    expect(existsSync(jeune)).toBe(true)
  })

  it('git ne dit pas où en est la copie : on n’y touche pas', async () => {
    const copie = poserCopie('seule')
    for (const reponse of [
      { ...referencee, 'rev-parse HEAD': 1 },
      { ...referencee, 'rev-parse HEAD': 'HEAD' },
      { ...referencee, 'for-each-ref --contains': 1 }
    ]) {
      git = reponse
      expect(await balayer()).toEqual([])
      expect(existsSync(copie)).toBe(true)
    }
  })

  it('le retrait doux échoue : forcé si git la connaît, par le disque sinon ; tout échoue : dit et compté', async () => {
    git = referencee
    const copie = poserCopie('seule')
    const forces: boolean[] = []
    const refuser = (chemin: string, force: boolean): { ok: boolean } => {
      forces.push(force)
      if (force) rmSync(chemin, { recursive: true })
      return { ok: force }
    }
    passeOutre({
      cleanupWorktree: refuser,
      cleanupWorktreeAsync: async (c: string, f: boolean) => refuser(c, f)
    })
    git = { ...referencee, 'worktree list': `worktree ${copie}\n` }
    expect(await balayer()).toEqual(['seule'])
    expect(forces).toEqual([false, true])

    forces.length = 0
    poserCopie('seule')
    git = { ...referencee, 'worktree list': `worktree ${depot}\n` }
    expect(await balayer()).toEqual(['seule'])
    expect(forces).toEqual([false])
    expect(appels).toContain('worktree prune')
    expect(joue.historiques).toEqual([copie])
    expect(readdirSync(copies).some((nom) => nom.endsWith('.jsonl'))).toBe(true)

    poserCopie('seule')
    const tenir = (): never => {
      throw new Error('EBUSY : fichier tenu')
    }
    passeOutre({ removeDirFn: tenir, removeDirAsyncFn: async () => tenir() })
    expect(await balayer()).toEqual([])
    expect(await balayer()).toEqual([])
    expect(blocages()).toEqual([
      { path: resolve(copie), echecs: 2, detail: 'EBUSY : fichier tenu' }
    ])
    passeOutre({ removeDirFn: () => undefined, removeDirAsyncFn: async () => undefined })
    await balayer()
    expect(blocages()[0]!.detail).toBe('le dossier de la copie survit au balayage')
    expect(moteur.reconcileResidues({ balayer: false }).blocked).toEqual([
      {
        path: resolve(copie),
        detail: 'Balayage impossible (3 echec(s)) : le dossier de la copie survit au balayage'
      }
    ])
    passeOutre({
      removeDirFn: (c: string) => rmSync(c, { recursive: true }),
      removeDirAsyncFn: async (c: string) => rmSync(c, { recursive: true })
    })
    expect(await balayer()).toEqual(['seule'])
    expect(blocages()).toEqual([])
  })

  it('la note de retrait ne s’écrit pas : rien ne part', async () => {
    git = referencee
    const copie = poserCopie('seule')
    writeFileSync(join(copies, '.a-supprimer'), 'un fichier à la place du dossier')
    expect(await balayer()).toEqual([])
    expect(existsSync(copie)).toBe(true)
    expect(blocages()[0]!.detail).toContain('la note de retrait n’a pas pu être écrite')
  })

  it('le retrait par le disque sans trace écrite compte comme fait, mais se dit', async () => {
    git = { ...referencee, 'worktree list': '' }
    poserCopie('seule')
    passeOutre({
      cleanupWorktree: () => ({ ok: false }),
      cleanupWorktreeAsync: async () => ({ ok: false })
    })
    const temoin = poserCopie('temoin', 0)
    await balayer()
    const journal = readdirSync(copies).find((nom) => nom.endsWith('.jsonl'))!
    rmSync(join(copies, journal))
    mkdirSync(join(copies, journal))
    utimesSync(temoin, new Date(MAINTENANT - LARGE), new Date(MAINTENANT - LARGE))
    expect(await balayer()).toEqual(['temoin'])
    expect(blocages()[0]!.detail).toContain('trace du retrait non écrite')
  })

  describe('un retrait coupé', () => {
    /** Une copie dont le retrait a commencé, puis s'est arrêté : la fiche reste, le lien git est parti. */
    const couper = (id = 'coupee'): string => {
      const copie = poserCopie(id, 0)
      expect(moteur.noterSuppressionCommencee(copie)).toBe(true)
      rmSync(join(copie, '.git'))
      return copie
    }
    const fiches = (): string[] => chemins(join(copies, '.a-supprimer'))

    it('est fini : dossier, historique, fiche et trace', async () => {
      const copie = couper()
      expect(fiches()).toEqual(['coupee.json'])
      expect(await balayer()).toEqual(['coupee'])
      expect(existsSync(copie)).toBe(false)
      expect(existsSync(join(copies, '.a-supprimer'))).toBe(false)
      expect(appels).toContain('worktree prune')
      expect(joue.historiques).toEqual([copie])
      expect(readdirSync(copies).some((nom) => nom.endsWith('.jsonl'))).toBe(true)
    })

    it('dossier déjà parti : la fiche part, sans autre trace', async () => {
      rmSync(couper(), { recursive: true })
      couper('autre')
      expect((await balayer()).sort()).toEqual(['autre', 'coupee'])
      expect(fiches()).toEqual([])
    })

    it('protégée, tenue, ou encore liée : elle attend, avec sa fiche', async () => {
      const protegee = couper('protegee')
      passeOutre({ copiesProtegees: new Set(['protegee']) })
      const tenue = couper('tenue')
      moteur.markProcess('tenue', process.pid, true)
      const liee = couper('liee')
      writeFileSync(join(liee, '.git'), 'gitdir: x')
      expect(await balayer()).toEqual([])
      for (const copie of [protegee, tenue, liee]) expect(existsSync(copie)).toBe(true)
      expect(fiches()).toHaveLength(3)
    })

    it('un dossier recréé au même nom n’est pas touché, et la fiche est oubliée', async () => {
      const copie = couper()
      const fiche = join(copies, '.a-supprimer', 'coupee.json')
      writeFileSync(fiche, JSON.stringify({ agentId: 'coupee', naissance: 1 }))
      expect(await balayer()).toEqual([])
      expect(existsSync(copie)).toBe(true)
      expect(fiches()).toEqual([])
      mkdirSync(dirname(fiche), { recursive: true })
      writeFileSync(fiche, JSON.stringify({ agentId: 'coupee', naissance: 0 }))
      expect(await balayer()).toEqual(['coupee'])
    })

    it('une fiche illisible, mal nommée ou incomplète ne supprime rien et reste', async () => {
      const copie = couper()
      const ecrire = (nom: string, contenu: string): void =>
        writeFileSync(join(copies, '.a-supprimer', nom), contenu)
      ecrire('coupee.json', '{')
      ecrire('autre.json', JSON.stringify({ agentId: 'coupee', naissance: 0 }))
      ecrire('sans.json', JSON.stringify({ agentId: 'sans' }))
      ecrire('..json', JSON.stringify({ agentId: '.', naissance: 0 }))
      ecrire('note.txt', JSON.stringify({ agentId: 'coupee', naissance: 0 }))
      expect(await balayer()).toEqual([])
      expect(existsSync(copie)).toBe(true)
      expect(fiches()).toHaveLength(5)
    })

    it('les dépendances ne se délient pas, ou le dossier résiste : rien n’est annoncé, la fiche reste', async () => {
      const copie = couper()
      joue.delier = { fait: 'echec', raison: 'jonction tenue' }
      expect(await balayer()).toEqual([])
      expect(existsSync(copie)).toBe(true)
      expect(blocages().at(-1)!.detail).toBe('jonction tenue')
      joue.delier = { fait: 'delie' }
      passeOutre({ removeDirFn: () => undefined, removeDirAsyncFn: async () => undefined })
      expect(await balayer()).toEqual([])
      expect(blocages().at(-1)!.detail).toBe('le dossier survit à la reprise')
      expect(fiches()).toEqual(['coupee.json'])
      passeOutre({
        removeDirFn: (c: string) => rmSync(c, { recursive: true }),
        removeDirAsyncFn: async (c: string) => rmSync(c, { recursive: true })
      })
      expect(await balayer()).toEqual(['coupee'])
      expect(blocages()).toEqual([])
    })

    it('fini sans que sa trace s’écrive : fait, et dit', async () => {
      couper('premiere')
      await balayer()
      const journal = readdirSync(copies).find((nom) => nom.endsWith('.jsonl'))!
      rmSync(join(copies, journal))
      mkdirSync(join(copies, journal))
      couper()
      expect(await balayer()).toEqual(['coupee'])
      expect(blocages()[0]!.detail).toContain('trace du retrait non écrite')
      expect(fiches()).toEqual([])
    })
  })
})

describe('un retrait coupé dont le lien git est mort', () => {
  let copie: string
  beforeEach(() => {
    copie = poserCopie('morte', 0)
    moteur.noterSuppressionCommencee(copie)
    joue.lienMort = true
  })
  const reprendre = (): Promise<string[]> => moteur.reprendreSuppressionsCommenceesAsync()

  it('la forme d’un trait la laisse à l’autre ; tout son contenu est dans le dépôt : elle part', async () => {
    joue.preuve = { manquants: [] }
    expect(moteur.reprendreSuppressionsCommencees()).toEqual([])
    expect(existsSync(copie)).toBe(true)
    expect(await reprendre()).toEqual(['morte'])
    expect(existsSync(copie)).toBe(false)
  })

  it('des fichiers manquent au dépôt, ou la preuve échoue : elle reste, et la raison nomme lesquels', async () => {
    const dire = async (preuve: unknown): Promise<string> => {
      joue.preuve = preuve
      expect(await reprendre()).toEqual([])
      expect(existsSync(copie)).toBe(true)
      return blocages().at(-1)!.detail
    }
    expect(await dire({ manquants: ['a', 'b', 'c'] })).toBe(
      '3 fichier(s) absent(s) du dépôt : a, b, c'
    )
    expect(await dire({ manquants: ['a', 'b', 'c', 'd'] })).toBe(
      '4 fichier(s) absent(s) du dépôt : a, b, c…'
    )
    expect(await dire(new Error('illisible'))).toContain('comparé au dépôt : illisible')
    passeOutre({ gitCommonDirDeLaBaseAsync: async () => undefined })
    expect(await dire({ manquants: [] })).toContain('ne désigne pas ce dépôt')
    passeOutre({ gitCommonDirDeLaBaseAsync: async () => join(racine, 'autre', '.git') })
    expect(await dire({ manquants: [] })).toContain('ne désigne pas ce dépôt')
  })

  it('un agent l’a reprise pendant la preuve : elle reste', async () => {
    joue.preuve = () => {
      moteur.markProcess('morte', process.pid, true)
      return { manquants: [] }
    }
    expect(await reprendre()).toEqual([])
    expect(existsSync(copie)).toBe(true)
  })
})

describe('noter et oublier un retrait', () => {
  it('un dossier qui n’est pas une copie d’agent, ou absent, n’a pas de fiche', () => {
    const autre = join(racine, 'autre')
    mkdirSync(autre)
    expect(moteur.noterSuppressionCommencee(autre)).toBe(true)
    expect(moteur.noterSuppressionCommencee(join(copies, 'agent__absente'))).toBe(true)
    expect(existsSync(join(copies, '.a-supprimer'))).toBe(false)
  })

  it('la fiche d’une copie de la racine unique compte aussi ; elle ne s’oublie que le dossier parti', () => {
    const copie = poserCopie('run-519626cfbebe-1', 0, true)
    expect(moteur.noterSuppressionCommencee(copie)).toBe(true)
    const fiche = join(copies, '.a-supprimer', 'run-519626cfbebe-1.json')
    expect(JSON.parse(readFileSync(fiche, 'utf8'))).toEqual({
      agentId: 'run-519626cfbebe-1',
      naissance: statSync(copie).birthtimeMs
    })
    moteur.oublierSuppressionCommencee(copie)
    expect(existsSync(fiche)).toBe(true)
    rmSync(copie, { recursive: true })
    moteur.oublierSuppressionCommencee(join(racine, 'run-519626cfbebe-1'))
    expect(existsSync(fiche)).toBe(true)
    moteur.oublierSuppressionCommencee(copie)
    expect(existsSync(fiche)).toBe(false)
  })
})

describe('retirer par le disque', () => {
  it('un point de reprise vivant garde la copie, sauf motif contraire ; un échec rend sa cause', async () => {
    const copie = poserCopie('gardee')
    passeOutre({ copiesProtegees: new Set(['gardee']) })
    expect(moteur.tenterRetraitDisque(copie)).toBe(DETAIL_POINT_DE_REPRISE_VIVANT)
    expect(await moteur.tenterRetraitDisqueAsync(copie)).toBe(DETAIL_POINT_DE_REPRISE_VIVANT)
    expect(existsSync(copie)).toBe(true)
    expect(moteur.tenterRetraitDisque(copie, 'voulu')).toBe('')
    expect(existsSync(copie)).toBe(false)
    poserCopie('gardee')
    expect(await moteur.tenterRetraitDisqueAsync(copie, 'voulu')).toBe('')
    expect(existsSync(copie)).toBe(false)
    const jeter = (): never => {
      throw 'tenu'
    }
    passeOutre({ removeDirFn: jeter, removeDirAsyncFn: async () => jeter() })
    expect(moteur.tenterRetraitDisque(join(copies, 'x'))).toBe('tenu')
    expect(await moteur.tenterRetraitDisqueAsync(join(copies, 'x'))).toBe('tenu')
  })

  it('git ne liste plus ses copies : dans le doute, elle est dite connue', () => {
    git = { 'worktree list': 1 }
    expect(moteur.estWorktreeEnregistree('x')).toBe(true)
    git = { 'worktree list': `HEAD ${join(copies, 'x')}\nworktree ${join(copies, 'Y')}\n` }
    expect(moteur.estWorktreeEnregistree(join(copies, 'x'))).toBe(false)
    expect(moteur.estWorktreeEnregistree(join(copies, 'y'))).toBe(true)
  })
})

describe('un commit est-il déjà porté par une référence ?', () => {
  it('un par un ou tous ensemble ; git muet ou un nom douteux : on ne sait pas', () => {
    git = { 'rev-list': `${SHA2.toUpperCase()}\n` }
    expect(moteur.commitsDejaReferences([SHA, SHA2, 'HEAD', SHA])).toEqual(
      new Map<string, boolean | undefined>([
        ['HEAD', undefined],
        [SHA, true],
        [SHA2, false]
      ])
    )
    expect(appels).toEqual([
      `rev-list --single-worktree --no-walk ${SHA} ${SHA2} --not --glob=refs/*`
    ])
    git = { 'rev-list': 1 }
    expect(moteur.commitsDejaReferences([SHA])).toEqual(new Map([[SHA, undefined]]))
    appels = []
    expect(moteur.commitsDejaReferences(['HEAD'])).toEqual(new Map([['HEAD', undefined]]))
    expect(moteur.commitDejaReference('HEAD')).toBeUndefined()
    expect(appels).toEqual([])
  })

  it('un client en fond répond à la place', async () => {
    git = { 'rev-list': '' }
    expect(await moteur.commitsDejaReferencesAsync([SHA])).toEqual(new Map([[SHA, true]]))
    const run = vi.fn(async () => new Map())
    passeOutre({ operationClient: { run } })
    await moteur.commitsDejaReferencesAsync([SHA])
    expect(run).toHaveBeenCalledWith({ operation: 'commitsDejaReferences', shas: [SHA] })
  })
})

describe('mettre à l’abri puis libérer', () => {
  it('absente, tenue ou étrangère : le refus dit pourquoi, dans les deux formes', async () => {
    const les2 = async (): Promise<unknown[]> => [
      moteur.preserverEtLiberer('x'),
      await moteur.preserverEtLibererAsync('x')
    ]
    expect(await les2()).toEqual([{ outcome: 'absente' }, { outcome: 'absente' }])
    const copie = poserCopie('x')
    etrangeres.set(copie, 'autre dépôt')
    const etrangere = { outcome: 'refuse', detail: 'autre dépôt' }
    expect(await les2()).toEqual([etrangere, etrangere])
    etrangeres.clear()
    moteur.markProcess('x', process.pid, true)
    for (const issue of await les2())
      expect(issue).toMatchObject({
        outcome: 'refuse',
        detail: expect.stringContaining('processus')
      })
    expect(existsSync(copie)).toBe(true)
  })

  it('un identifiant douteux est refusé, et un refus sans cause se dit quand même', async () => {
    await expect(moteur.preserverEtLibererAsync('../x')).rejects.toThrow(/agentId/u)
    const copie = poserCopie('x')
    nonPublies.set(copie, ['a.ts'])
    git = referencee
    passeOutre({ preserverEtLiberer: () => ({ outcome: 'refuse' }) })
    expect(moteur.sweepAbandonedAgentCopies()).toEqual([])
    expect(blocages()[0]!.detail).toBe('la préservation de la copie a été refusée')
  })

  it('sans travail en cours, son commit est ancré puis la copie part ; elle résiste : refusé', async () => {
    const copie = poserCopie('x')
    expect(moteur.preserverEtLiberer('x')).toEqual({ outcome: 'libere' })
    expect(moteur.ancrerAvantSuppression).toHaveBeenCalledWith('x', copie)
    poserCopie('x')
    expect(await moteur.preserverEtLibererAsync('x')).toEqual({ outcome: 'libere' })
    poserCopie('x')
    passeOutre({ balayerLeChemin: () => false, balayerLeCheminAsync: async () => false })
    const refus = { outcome: 'refuse', detail: 'la copie n’a pas pu être supprimée' }
    expect(moteur.preserverEtLiberer('x')).toEqual(refus)
    expect(await moteur.preserverEtLibererAsync('x')).toEqual(refus)
  })

  it('reprise pendant l’attente de l’appartenance : on n’y touche plus', async () => {
    const copie = poserCopie('x')
    passeOutre({
      ownershipIssueAsync: async () => void moteur.markProcess('x', process.pid, true)
    })
    expect(await moteur.preserverEtLibererAsync('x')).toMatchObject({ outcome: 'refuse' })
    expect(existsSync(copie)).toBe(true)
    git = referencee
    expect(await moteur.sweepAbandonedAgentCopiesAsync()).toEqual([])
    moteur.markProcess('x', process.pid, false)
    expect(await moteur.sweepAbandonedAgentCopiesAsync()).toEqual([])
    expect(existsSync(copie)).toBe(true)
  })

  it('un client en fond reçoit la copie et les copies protégées', async () => {
    const run = vi.fn(async () => ({ outcome: 'libere' }))
    passeOutre({ operationClient: { run } })
    passeOutre({ copiesProtegees: new Set(['p']) })
    await moteur.preserverEtLibererAsync('x')
    expect(run).toHaveBeenCalledWith({
      operation: 'preserverEtLiberer',
      agentId: 'x',
      copiesProtegees: ['p']
    })
  })
})

describe('les baux', () => {
  const baux = (id = 'x'): string => join(copies, '.leases', id)

  it('posé puis rendu : le dossier vide part, celui d’un autre programme reste', () => {
    identites.set(process.pid, 'moi|1')
    moteur.markProcess('x', process.pid, true)
    expect(JSON.parse(readFileSync(join(baux(), String(process.pid)), 'utf8'))).toMatchObject({
      identity: 'moi|1',
      recordedAt: expect.any(Number)
    })
    expect(moteur.hasActiveProcesses('x')).toBe(true)
    writeFileSync(join(baux(), 'spawn-pending-t'), String(MAINTENANT))
    moteur.markProcess('x', process.pid, false)
    expect(readdirSync(baux())).toEqual(['spawn-pending-t'])
    moteur.markSpawnIntent('x', 't', false)
    moteur.markProcess('x', process.pid, false)
    expect(existsSync(baux())).toBe(false)
    expect(moteur.hasActiveProcesses('x')).toBe(false)
    expect(() => moteur.markProcess('x', process.pid, false)).not.toThrow()
  })

  it('un numéro de programme ou un identifiant douteux est refusé', () => {
    for (const pid of [0, -1, 1.5]) {
      expect(() => moteur.markProcess('x', pid, true)).toThrow('pid invalide')
      expect(() => moteur.confirmSpawn('x', 't', pid)).toThrow('pid invalide')
    }
    expect(() => moteur.markProcess('../x', 1, true)).toThrow()
    expect(() => moteur.markSpawnIntent('../x', 't', true)).toThrow()
    expect(() => moteur.markSpawnIntent('x', '../t', true)).toThrow(/token/u)
    expect(() => moteur.preserverEtLiberer('../x')).toThrow(/agentId/u)
    expect(() => moteur.confirmSpawn('../x', 't', 1)).toThrow(/agentId/u)
    expect(() => moteur.confirmSpawn('x', '../t', 1)).toThrow(/token/u)
    expect(() => moteur.hasActiveProcesses('../x')).toThrow()
  })

  it('l’intention de lancer tient la copie deux minutes, puis s’efface ; du futur ou illisible aussi', () => {
    const intention = (contenu: string): boolean => {
      mkdirSync(baux(), { recursive: true })
      writeFileSync(join(baux(), 'spawn-pending-t'), contenu)
      return moteur.hasActiveProcesses('x')
    }
    moteur.markSpawnIntent('x', 't', true)
    expect(readFileSync(join(baux(), 'spawn-pending-t'), 'utf8')).toBe(String(MAINTENANT))
    expect(moteur.hasActiveProcesses('x')).toBe(true)
    expect(intention(String(MAINTENANT - SPAWN_INTENT_MAX_AGE_MS + 1))).toBe(true)
    for (const perime of [
      String(MAINTENANT - SPAWN_INTENT_MAX_AGE_MS),
      String(MAINTENANT + 1),
      'pas un nombre'
    ]) {
      expect(intention(perime), perime).toBe(false)
      expect(existsSync(baux())).toBe(false)
    }
  })

  it('le bail d’un programme mort, ou d’un autre programme au même numéro, s’efface ; un accès refusé garde', () => {
    const poser = (contenu: object | string): void => {
      mkdirSync(baux(), { recursive: true })
      writeFileSync(
        join(baux(), '4242'),
        typeof contenu === 'string' ? contenu : JSON.stringify(contenu)
      )
    }
    const code = (valeur?: string): void =>
      void vi.spyOn(process, 'kill').mockImplementation(() => {
        if (valeur) throw Object.assign(new Error(valeur), { code: valeur })
        return true
      })
    code()
    identites.set(4242, 'autre|1')
    poser({ identity: 'moi|1' })
    expect(moteur.hasActiveProcesses('x')).toBe(false)
    expect(existsSync(baux())).toBe(false)
    for (const contenu of [{ identity: 'autre|2' }, { identity: null }, '{', '1234']) {
      poser(contenu)
      expect(moteur.hasActiveProcesses('x'), JSON.stringify(contenu)).toBe(true)
    }
    code('EPERM')
    expect(moteur.hasActiveProcesses('x')).toBe(true)
    code('ESRCH')
    expect(moteur.hasActiveProcesses('x')).toBe(false)
    expect(existsSync(baux())).toBe(false)
  })

  it('le lancement confirmé : l’intention devient le bail du programme, complété en fond', async () => {
    identites.set(process.pid, 'moi|1')
    moteur.markSpawnIntent('x', 't', true)
    moteur.confirmSpawn('x', 't', process.pid)
    expect(readdirSync(baux())).toEqual([String(process.pid)])
    expect(moteur.hasActiveProcesses('x')).toBe(true)
    await moteur.attendreBauxEnCours()
    expect(JSON.parse(readFileSync(join(baux(), String(process.pid)), 'utf8'))).toEqual({
      identity: 'moi|1',
      recordedAt: expect.any(Number)
    })
    writeFileSync(join(baux(), 'spawn-pending-u'), 'x'.repeat(500))
    moteur.confirmSpawn('x', 'u', 7)
    await moteur.attendreBauxEnCours()
    expect(JSON.parse(readFileSync(join(baux(), '7'), 'utf8'))).toMatchObject({ identity: null })
  })

  it('rendu pendant qu’il se complète : il ne renaît pas et ne laisse rien', async () => {
    const plaintes = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    moteur.markSpawnIntent('x', 't', true)
    moteur.confirmSpawn('x', 't', 4242)
    moteur.markProcess('x', 4242, false)
    expect(existsSync(baux())).toBe(false)
    await moteur.attendreBauxEnCours()
    expect(readdirSync(join(copies, '.leases'))).toEqual([])
    expect(plaintes).not.toHaveBeenCalled()
  })

  it('ce qui n’est pas un bail est retiré sans tenir la copie', () => {
    mkdirSync(join(baux(), '12', 'dedans'), { recursive: true })
    writeFileSync(join(baux(), 'note.txt'), '')
    writeFileSync(join(baux(), '0'), '')
    expect(moteur.hasActiveProcesses('x')).toBe(false)
    expect(existsSync(baux())).toBe(false)
  })
})

describe('les fichiers ignorés à retenir', () => {
  const copie = (): string => join(racine, 'copie')
  const retenus = (...noms: string[]): string[] => {
    git = { 'ls-files': (args) => (args.includes('--ignored') ? `${noms.join('\0')}\0` : '') }
    return moteur.preservedIgnoredFiles(copie())
  }
  const ecrire = (racineDe: string, nom: string, texte: string): void => {
    mkdirSync(racineDe, { recursive: true })
    writeFileSync(join(racineDe, nom), texte)
  }

  it('dossiers, caches et copies conformes de la base partent ; un fichier changé ou absent de la base retient', () => {
    ecrire(copie(), 'pareil.env', 'x')
    ecrire(depot, 'pareil.env', 'x')
    ecrire(copie(), 'change.env', 'x')
    ecrire(depot, 'change.env', 'y')
    ecrire(copie(), 'seul.env', 'x')
    expect(
      retenus(
        'dist/',
        'a/.eslintcache',
        'x.tsbuildinfo',
        'P_1_wpftmp.csproj',
        'pareil.env',
        'change.env',
        'seul.env'
      )
    ).toEqual(['change.env', 'seul.env'])
  })

  it('au-delà d’un méga-octet la comparaison ne se fait pas, à un méga-octet elle se fait', () => {
    const MO = 1024 * 1024
    for (const [nom, taille] of [
      ['pile.bin', MO],
      ['trop.bin', MO + 1]
    ] as const)
      for (const ou of [copie(), depot]) ecrire(ou, nom, 'x'.repeat(taille))
    expect(retenus('pile.bin', 'trop.bin')).toEqual(['trop.bin'])
  })

  it('dans la base elle-même, tout fichier nommé retient', () => {
    ecrire(depot, 'a.env', 'x')
    git = { 'ls-files': (args) => (args.includes('--ignored') ? 'a.env\0' : '') }
    expect(moteur.preservedIgnoredFiles(depot)).toEqual(['a.env'])
  })
})

describe('la base distante d’un lancement', () => {
  const distant = (plus: Record<string, Reponse> = {}): Record<string, Reponse> => ({
    'remote get-url origin': 'https://exemple.invalid/d.git\n',
    ...plus,
    fetch: '',
    'symbolic-ref': 'origin/master\n',
    'rev-parse --verify': SHA
  })

  it('part de la branche que le distant désigne ; à défaut main, puis master', () => {
    git = distant()
    expect(moteur.canonicalRemoteBase()).toEqual({ ref: 'origin/master', sha: SHA })
    git = distant({ 'symbolic-ref': 1 })
    git['symbolic-ref'] = 1
    expect(moteur.canonicalRemoteBase()).toEqual({ ref: 'origin/main', sha: SHA })
    git['rev-parse --verify'] = (args) => (args.at(-1)!.includes('main') ? 1 : SHA2)
    expect(moteur.canonicalRemoteBase()).toEqual({ ref: 'origin/master', sha: SHA2 })
    git['symbolic-ref'] = 'origin/autre'
    git['rev-parse --verify'] = SHA
    expect(moteur.canonicalRemoteBase()).toEqual({ ref: 'origin/main', sha: SHA })
  })

  it('hors ligne, la base connue sert et le repli dit pourquoi ; aucune base : refus qui dit la cause', () => {
    git = { ...distant(), fetch: 1 }
    expect(moteur.canonicalRemoteBase()).toEqual({
      ref: 'origin/master',
      sha: SHA,
      repli: expect.stringContaining('git a refusé fetch')
    })
    git['rev-parse --verify'] = 1
    expect(() => moteur.canonicalRemoteBase()).toThrow(/injoignable.*git a refusé fetch/u)
    git['fetch'] = ''
    expect(() => moteur.canonicalRemoteBase()).toThrow('introuvable après fetch')
    git['rev-parse --verify'] = 'pas un sha'
    expect(() => moteur.canonicalRemoteBase()).toThrow('introuvable après fetch')
  })

  it('sans distant : rien, ou un refus quand il est exigé et qu’un autre distant existe', () => {
    git = { 'remote get-url origin': 1, remote: 'autre\n' }
    expect(moteur.canonicalRemoteBase()).toBeUndefined()
    passeOutre({ requireCanonicalRemote: true })
    expect(() => moteur.canonicalRemoteBase()).toThrow('origin est absent')
    git = { 'remote get-url origin': '\n', remote: '' }
    expect(moteur.canonicalRemoteBase()).toBeUndefined()
    git = { 'remote get-url origin': 1, remote: 1 }
    expect(() => moteur.canonicalRemoteBase()).toThrow('illisible')
    expect(appels.filter((a) => a.startsWith('fetch'))).toEqual([])
  })
})

describe('les petites questions posées à git', () => {
  it('une opération en cours : fichiers en conflit, ou marque sur le disque', () => {
    passeOutre({
      cheminsDuDossierGit: (_d: string, noms: string[]) => noms.map((n) => join(depot, '.git', n))
    })
    expect(moteur.operationInProgress()).toBeUndefined()
    writeFileSync(join(depot, '.git', 'MERGE_HEAD'), '')
    expect(moteur.operationInProgress()).toEqual([])
    git = { diff: 'a.ts\0' }
    expect(moteur.operationInProgress()).toEqual(['a.ts'])
    rmSync(join(depot, '.git', 'MERGE_HEAD'))
    expect(moteur.operationInProgress()).toEqual(['a.ts'])
  })

  it('les fichiers sales qui gênent, la tête qui avance, la branche attendue, le dossier des hooks', () => {
    git = { status: ' M a.ts\0?? b.ts\0', 'rev-parse HEAD': SHA, diff: 'c.ts\0' }
    expect(moteur.blockingDirtyFiles(['b.ts', 'z.ts'])).toEqual(['b.ts'])
    expect(moteur.workingTreeFiles(depot)).toEqual(['a.ts', 'b.ts'])
    expect(moteur.headAdvance(depot, SHA)).toEqual({ advanced: false, files: [] })
    expect(moteur.headAdvance(depot, SHA2)).toEqual({ advanced: true, files: ['c.ts'] })
    git = { 'symbolic-ref': 'main\n', 'rev-parse --abbrev-ref': 'main' }
    expect(moteur.isExpectedBaseBranch('main')).toBe(true)
    expect(moteur.isExpectedBaseBranch('autre')).toBe(false)
    expect(moteur.currentBaseBranch()).toBe('main')
    git = { 'symbolic-ref': () => 1 }
    expect(moteur.isExpectedBaseBranch('')).toBe(false)
    git = { config: 'hooks-a-moi\n' }
    expect(moteur.activeHooksDir()).toBe(resolve(depot, 'hooks-a-moi'))
    git = { config: 1, 'rev-parse --git-path': '.git/hooks' }
    expect(moteur.activeHooksDir()).toBe(resolve(depot, '.git/hooks'))
    git = { config: join(racine, 'absolu') }
    expect(moteur.activeHooksDir()).toBe(join(racine, 'absolu'))
  })
})

describe('rouvrir une copie depuis sa branche de secours', () => {
  const rouvrir = (): boolean => moteur.restoreRecoveryWorktree('x', 'autowin/recovery/x')

  it('la recrée si elle manque, et la vérifie : bon dépôt, bon commit', () => {
    git = { 'rev-parse': SHA }
    expect(rouvrir()).toBe(true)
    expect(appels[0]).toContain('worktree add')
    git = { '-c core.longpaths=true worktree add': 1, 'rev-parse': SHA }
    expect(rouvrir()).toBe(false)
    const copie = poserCopie('x')
    appels = []
    expect(rouvrir()).toBe(true)
    expect(appels.some((a) => a.includes('worktree add'))).toBe(false)
    git = { 'rev-parse --verify': SHA, 'rev-parse HEAD': SHA2 }
    expect(rouvrir()).toBe(false)
    git = { 'rev-parse --verify': 1, 'rev-parse HEAD': 1 }
    expect(rouvrir()).toBe(false)
    git = { 'rev-parse': SHA }
    etrangeres.set(copie, 'autre dépôt')
    expect(rouvrir()).toBe(false)
  })

  it('le reste publié dit si son bureau est rouvert ou à refaire', () => {
    const dire = (rouvert: boolean): unknown => {
      passeOutre({ restoreRecoveryWorktree: () => rouvert })
      return moteur.recoveredPublishedResidue('x', 'b', SHA, SHA2, ['a.ts'])
    }
    expect(dire(true)).toMatchObject({ outcome: 'published-residue', files: ['a.ts'] })
    expect(dire(true)).not.toHaveProperty('worktreeAvailable')
    expect(dire(false)).toMatchObject({ outcome: 'cleanup-pending', worktreeAvailable: false })
  })
})

describe('reconcileResidues — les restes d’un arrêt au milieu', () => {
  const reconcilier = (): ReturnType<WorktreeManager['reconcileResidues']> =>
    moteur.reconcileResidues({ balayer: false })
  const dossier = (...noms: string[]): string => {
    const chemin = join(copies, ...noms)
    mkdirSync(chemin, { recursive: true })
    return chemin
  }

  it('aucune racine : rien à dire ; la forme en fond rend aussi ce qu’elle a balayé', async () => {
    git = referencee
    poserCopie('vieille')
    expect(await moteur.reconcileResiduesAsync()).toMatchObject({ swept: ['vieille'] })
    expect(await moteur.reconcileResiduesAsync()).not.toHaveProperty('swept')
    poserCopie('vieille')
    expect(moteur.reconcileResidues()).toMatchObject({ swept: ['vieille'] })
    expect(moteur.reconcileResidues()).not.toHaveProperty('swept')
    rmSync(copies, { recursive: true })
    expect(reconcilier()).toEqual({ cleaned: 0, recovered: [], blocked: [] })
  })

  it('une copie d’intégration part, sauf étrangère, à compenser ou tenue ; chaque refus est nommé', () => {
    const noms = ['a', 'b', 'c', 'd'].map((x) => dossier(`integration__${x}__1`))
    dossier('integration-sans-forme')
    writeFileSync(join(copies, 'integration__f__1'), '')
    etrangeres.set(noms[1]!, 'autre dépôt')
    passeOutre({
      promoteCompensationResidue: (c: string) => ({ ok: c !== noms[2] }),
      cleanupWorktree: (c: string) => ({ ok: c !== noms[3] })
    })
    expect(reconcilier()).toEqual({
      cleaned: 1,
      recovered: [],
      blocked: [
        { path: noms[1], detail: 'autre dépôt' },
        { path: noms[2], detail: 'La compensation du hook n’a pas pu être rendue durable.' },
        { path: noms[3], detail: 'La copie d’intégration orpheline n’a pas pu être nettoyée.' }
      ]
    })
  })

  it('un blocage déjà nommé n’est pas dit deux fois', () => {
    const chemin = dossier('integration__b__1')
    etrangeres.set(chemin, 'autre dépôt')
    moteur.noterEchecDeBalayage(chemin, 'tenu')
    expect(reconcilier().blocked).toEqual([{ path: chemin, detail: 'autre dépôt' }])
  })

  it('une quarantaine redevient le bureau ; nom inconnu, place prise ou étrangère : conservée', () => {
    writeFileSync(join(dossier('.quarantine'), 'fichier'), '')
    dossier('.quarantine', 'x__1')
    const inconnu = dossier('.quarantine', 'sans forme')
    const prise = dossier('.quarantine', 'y__1')
    poserCopie('y', 0)
    const etrangere = dossier('.quarantine', 'z__1')
    etrangeres.set(etrangere, 'autre dépôt')
    const issue = reconcilier()
    expect(issue.recovered).toEqual(['x'])
    expect(existsSync(join(copies, 'agent__x'))).toBe(true)
    expect(issue.blocked).toEqual([
      { path: inconnu, detail: 'Nom de quarantaine non reconnu : copie conservée.' },
      { path: prise, detail: 'Le bureau y existe déjà : quarantaine conservée.' },
      { path: etrangere, detail: 'autre dépôt' }
    ])
    expect(existsSync(prise) && existsSync(etrangere)).toBe(true)
  })

  it('git ne répare pas le bureau remis en place : il retourne en quarantaine, nommé', () => {
    const mise = dossier('.quarantine', 'x__1')
    git = { 'worktree repair': (args) => (args.at(-1) === mise ? '' : 1) }
    expect(reconcilier()).toMatchObject({
      recovered: [],
      blocked: [{ path: mise, detail: expect.stringContaining('git a refusé worktree') }]
    })
    expect(existsSync(mise)).toBe(true)
    expect(existsSync(join(copies, 'agent__x'))).toBe(false)
    expect(appels.filter((a) => a.endsWith('x__1'))).toHaveLength(2)
  })

  it('la branche du bureau a disparu : il ne part que si son commit est dans la base', () => {
    const mise = dossier('.quarantine', 'x__1')
    const conserve = { path: mise, detail: expect.stringContaining('n’est pas prouvé publié') }
    passeOutre({ refManquanteDeHead: () => 'autowin/recovery/x', shaDuReflog: () => undefined })
    expect(reconcilier().blocked).toEqual([conserve])
    passeOutre({ shaDuReflog: () => SHA })
    git = { 'merge-base': 1 }
    expect(reconcilier().blocked).toEqual([conserve])
    expect(existsSync(mise)).toBe(true)
    git = {}
    const nettoyer = moteur.cleanupWorktree
    passeOutre({ cleanupWorktree: () => ({ ok: false }) })
    expect(reconcilier()).toMatchObject({
      cleaned: 0,
      blocked: [{ path: mise, detail: expect.stringContaining('Bureau publié') }]
    })
    passeOutre({ cleanupWorktree: nettoyer })
    expect(reconcilier()).toEqual({ cleaned: 1, recovered: [], blocked: [] })
    expect(existsSync(mise)).toBe(false)
  })
})
