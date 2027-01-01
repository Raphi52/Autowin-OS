import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationFileTrace } from '../activity/conversation-file-trace-spool'
import type { AutoCloseReport } from '../runs/run-autoclose'

/**
 * La publication d'un tour de chat, sans vrai git : qui est l'auteur de quoi, ce qui part, ce qui reste, et
 * ce que chaque refus dit. Les vrais dépôts sont dans les autres fichiers de test de `chat-turn-publication`.
 */

const joue = vi.hoisted(() => ({
  alias: new Map<string, string>(),
  autoClose: [] as { paths: string[]; message: string; branch: string }[],
  autoCloseJette: undefined as unknown,
  garder: undefined as unknown,
  garderEntrees: [] as { titre: (f: string[]) => string; controler: unknown }[],
  entrer: [] as unknown[],
  entrees: [] as Record<string, unknown>[],
  base: 'base0' as string | undefined,
  recalage: { fait: 'rien' } as unknown
}))
const rendre = async (valeur: unknown, entree: unknown): Promise<unknown> => {
  if (typeof valeur === 'function') return (valeur as (e: unknown) => unknown)(entree)
  if (valeur instanceof Error) throw valeur
  return valeur
}
vi.mock('node:fs/promises', async (importer) => {
  const vrai = await importer<typeof import('node:fs/promises')>()
  return {
    ...vrai,
    realpath: async (chemin: string) => {
      const reel = joue.alias.get(chemin)
      if (reel === undefined) throw new Error('chemin sans autre nom')
      return reel
    }
  }
})
vi.mock('../runs/run-autoclose', async (importer) => ({
  ...(await importer<typeof import('../runs/run-autoclose')>()),
  autoCloseRun: async (entree: { paths: string[]; message: string; branch: string }) => {
    joue.autoClose.push(entree)
    if (joue.autoCloseJette) throw joue.autoCloseJette
    return { status: 'pushed', mode: 'direct', files: entree.paths.length }
  }
}))
vi.mock('../orchestration/garder-un-essai', async (importer) => ({
  ...(await importer<typeof import('../orchestration/garder-un-essai')>()),
  arbreDeLaCopie: async () => 'arbreActuel',
  garderLeTravailDuFil: (entree: { titre: (f: string[]) => string; controler: unknown }) => {
    joue.garderEntrees.push(entree)
    return rendre(joue.garder, entree)
  }
}))
vi.mock('../copies/copie-de-tache', async (importer) => ({
  ...(await importer<typeof import('../copies/copie-de-tache')>()),
  entrerLeTravailDeLaCopie: (entree: Record<string, unknown>) => {
    joue.entrees.push(entree)
    return rendre(joue.entrer.shift(), entree)
  }
}))
vi.mock('../git/photo-du-code', async (importer) => ({
  ...(await importer<typeof import('../git/photo-du-code')>()),
  lireLaBaseDuFil: async () => joue.base
}))
vi.mock('../git/copie-du-fil-a-jour', () => ({
  recalerLaBaseSurLaCopie: async () => joue.recalage
}))

import { dossierDeCopieDeTache, racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  controleDeLaFusion,
  leTourLaisseDuTravail,
  partageLeDepot,
  photographierDebutDeTour,
  publierLaCopieQuitteeDuFil,
  publierTourDeChat,
  verifierCeQuiPart
} from './chat-turn-publication'
import { controlesReussis } from './controles-de-publication.test-helpers'

const DEBUT = 1_000_000
const PENDANT = new Date(DEBUT + 5_000).toISOString()
const FIL = 'conv-A'
const TOUR = 'tour-A-0001'

let racine: string
let repo: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'publication-trous-'))
  repo = join(racine, 'projet')
  mkdirSync(join(repo, '.git'), { recursive: true })
  joue.alias.clear()
  joue.autoClose = []
  joue.autoCloseJette = undefined
  joue.garder = undefined
  joue.garderEntrees = []
  joue.entrer = []
  joue.entrees = []
  joue.base = 'base0'
  joue.recalage = { fait: 'rien' }
})
afterEach(() => {
  vi.restoreAllMocks()
  supprimerArbre(racine)
})

/** Un git de théâtre : la première réponse dont le début correspond gagne ; un appel imprévu échoue. */
type Reponse = string | Error | ((args: string[], dossier: string) => string)
const faireGit = (
  reponses: Record<string, Reponse>
): { git: (args: string[], dossier: string) => Promise<string>; appels: string[] } => {
  const appels: string[] = []
  return {
    appels,
    git: async (args, dossier) => {
      const ligne = args.join(' ')
      appels.push(`${dossier} :: ${ligne}`)
      const cle = Object.keys(reponses).find((debut) => ligne.startsWith(debut))
      if (cle === undefined) throw new Error(`git imprévu : ${ligne}`)
      const reponse = reponses[cle]!
      if (reponse instanceof Error) throw reponse
      return typeof reponse === 'function' ? reponse(args, dossier) : reponse
    }
  }
}
const statut = (...chemins: string[]): string => chemins.map((c) => ` M ${c}\0`).join('')
const ecrire = (chemin: string, texte: string): void => {
  const absolu = join(repo, chemin)
  mkdirSync(dirname(absolu), { recursive: true })
  writeFileSync(absolu, texte)
}
/** Le diff d'un fichier suivi, avec ces lignes ajoutées. */
const diff = (chemin: string, ...lignes: string[]): string =>
  [
    `diff --git a/${chemin} b/${chemin}`,
    'index 1..2 100644',
    `--- a/${chemin}`,
    `+++ b/${chemin}`,
    '@@ -0,0 +1 @@',
    ...lignes.map((ligne) => `+${ligne}`),
    ''
  ].join('\n')

const trace = (plus: Partial<ConversationFileTrace> = {}): ConversationFileTrace => ({
  timestamp: PENDANT,
  conversationId: FIL,
  turnId: TOUR,
  workspaceRoot: repo,
  source: 'chat_tool',
  paths: ['a.ts'],
  ...plus
})
const lignesDe = (chemin: string, ...lignes: string[]): Partial<ConversationFileTrace> => ({
  paths: [chemin],
  pathLineFingerprints: { [chemin]: lignes.map(exactLineFingerprint) }
})

interface Essai {
  sales?: string[]
  diffs?: Record<string, string>
  traces: ConversationFileTrace[]
  dirty?: string[]
  autres?: string[]
  plus?: Partial<Parameters<typeof publierTourDeChat>[0]>
}
const publier = async (essai: Essai): Promise<AutoCloseReport | undefined> => {
  const { git } = faireGit({
    'status ': statut(...(essai.sales ?? ['a.ts'])),
    'diff --no-color': (args) => essai.diffs?.[args.at(-1)!] ?? '',
    'rev-parse HEAD': 'tete1\n'
  })
  return publierTourDeChat({
    ...controlesReussis,
    ouvrirCopie: async () => ({ chemin: repo, fermer: async () => undefined }) as never,
    conversationId: FIL,
    turnId: TOUR,
    request: 'corrige',
    debut: { repo, dirty: essai.dirty ?? [], startedAt: DEBUT },
    runGit: git,
    autresToursEnCours: essai.autres,
    traces: essai.traces,
    ...essai.plus
  })
}
const partis = (): string[] => joue.autoClose.flatMap((appel) => appel.paths)

describe('partageLeDepot', () => {
  it('le dépôt, son parent et un sous-dossier ordinaire le partagent ; une copie rangée dessous, non', () => {
    mkdirSync(join(repo, 'sous', 'dossier'), { recursive: true })
    mkdirSync(join(repo, 'copies', 'une', '.git'), { recursive: true })
    mkdirSync(join(repo, 'copies', 'une', 'src'), { recursive: true })
    expect(partageLeDepot(repo, repo)).toBe(true)
    expect(partageLeDepot(repo, racine)).toBe(true)
    expect(partageLeDepot(repo, join(repo, 'sous', 'dossier'))).toBe(true)
    expect(partageLeDepot(repo, join(repo, 'copies', 'une', 'src'))).toBe(false)
  })

  it('un dossier d’ailleurs ne le partage que s’il n’est dans aucun dépôt', () => {
    mkdirSync(join(racine, 'autre', '.git'), { recursive: true })
    mkdirSync(join(racine, 'autre', 'src'), { recursive: true })
    mkdirSync(join(racine, 'nu'), { recursive: true })
    expect(partageLeDepot(repo, join(racine, 'autre', 'src'))).toBe(false)
    expect(partageLeDepot(repo, join(racine, 'nu'))).toBe(true)
  })
})

describe('photographierDebutDeTour', () => {
  it('rend la racine du dépôt et ce qui était déjà modifié', async () => {
    const { git, appels } = faireGit({
      'rev-parse --show-toplevel': `${repo}\n`,
      'status ': statut('a.ts', 'b.ts')
    })
    expect(await photographierDebutDeTour(repo, git, 7)).toEqual({
      startedAt: 7,
      repo,
      dirty: ['a.ts', 'b.ts']
    })
    expect(appels).toHaveLength(2)
  })

  it('un dossier vide ne lance pas git', async () => {
    const { git, appels } = faireGit({ 'rev-parse': `${repo}\n`, 'status ': '' })
    expect(await photographierDebutDeTour('  ', git, 7)).toEqual({ startedAt: 7, dirty: [] })
    expect(appels).toEqual([])
  })

  it('hors dépôt, en panne ou trop lent : le tour part sans dépôt, donc sans rien publier', async () => {
    const vide = faireGit({ 'rev-parse': '\n', 'status ': statut('a.ts') })
    expect(await photographierDebutDeTour(repo, vide.git, 7)).toEqual({ startedAt: 7, dirty: [] })
    const panne = faireGit({ 'rev-parse': new Error('git en panne') })
    expect(await photographierDebutDeTour(repo, panne.git, 7)).toEqual({ startedAt: 7, dirty: [] })
    const muet = (): Promise<string> => new Promise(() => undefined)
    expect(await photographierDebutDeTour(repo, muet, 7, 1)).toEqual({ startedAt: 7, dirty: [] })
  })
})

describe('publierTourDeChat — la preuve par les lignes', () => {
  it('un fichier dont chaque ligne ajoutée est réclamée part, même modifié avant le tour et vu par un autre', async () => {
    ecrire('a.ts', 'un\ndeux\n')
    const rapport = await publier({
      dirty: ['a.ts'],
      diffs: { 'a.ts': diff('a.ts', 'un', 'deux', '   ') },
      traces: [
        trace(lignesDe('a.ts', 'un')),
        trace(lignesDe('a.ts', 'deux')),
        trace({ conversationId: 'conv-B' })
      ]
    })
    expect(rapport?.project).toMatchObject({ status: 'pushed' })
    expect(rapport?.exclus).toBeUndefined()
    expect(partis()).toEqual(['a.ts'])
  })

  it('une ligne non réclamée se compte dans le rapport ; les en-têtes du diff ne comptent pas', async () => {
    ecrire('a.ts', 'un\n')
    const rapport = await publier({
      dirty: ['a.ts'],
      diffs: { 'a.ts': diff('a.ts', 'un', 'deux', 'trois') + diff('a.ts', 'quatre') },
      traces: [trace(lignesDe('a.ts', 'un'))]
    })
    expect(rapport).toMatchObject({
      project: { status: 'skipped', reason: 'unattributed' },
      exclus: [{ path: 'a.ts', motif: 'modifie-avant-le-tour', lignesNonReclamees: 3 }]
    })
    expect(partis()).toEqual([])
  })

  it('un fichier non suivi se juge sur son contenu entier, jusqu’à la taille limite comprise', async () => {
    const MO2 = 2 * 1024 * 1024
    ecrire('pile.txt', 'x'.repeat(MO2))
    ecrire('trop.txt', 'x'.repeat(MO2 + 1))
    const rapport = await publier({
      sales: ['pile.txt', 'trop.txt', 'absent.txt'],
      dirty: ['pile.txt', 'trop.txt', 'absent.txt'],
      traces: [trace({ paths: ['pile.txt', 'trop.txt', 'absent.txt'] })]
    })
    expect(rapport?.exclus).toEqual([
      { path: 'pile.txt', motif: 'modifie-avant-le-tour', lignesNonReclamees: 1 },
      { path: 'trop.txt', motif: 'modifie-avant-le-tour' },
      { path: 'absent.txt', motif: 'modifie-avant-le-tour' }
    ])
  })
})

describe('publierTourDeChat — l’auteur', () => {
  it('un fichier propre au départ et que personne d’autre n’a touché part', async () => {
    ecrire('a.ts', 'x\n')
    await publier({ traces: [trace()] })
    expect(partis()).toEqual(['a.ts'])
    expect(joue.autoClose[0]!.message).toContain('(conv-A)')
  })

  it('rien n’est publié sans dépôt, sans trace du tour, ou quand tout est déjà commité', async () => {
    ecrire('a.ts', 'x\n')
    expect(
      await publier({ traces: [trace()], plus: { debut: { dirty: [], startedAt: DEBUT } } })
    ).toBeUndefined()
    expect(await publier({ traces: [trace({ turnId: 'tour-d-avant' })] })).toBeUndefined()
    expect(await publier({ traces: [trace({ source: 'subagent' as never })] })).toBeUndefined()
    expect(await publier({ traces: [trace({ workspaceRoot: '  ' })] })).toBeUndefined()
    expect(await publier({ traces: [trace({ paths: ['../dehors.ts'] })] })).toBeUndefined()
    expect(await publier({ sales: [], traces: [trace()] })).toBeUndefined()
    expect(joue.autoClose).toEqual([])
  })

  it('une reprise faite pour une autre copie ne publie rien ; celle de ce dossier se poursuit', async () => {
    ecrire('a.ts', 'x\n')
    const reprise = (copie: string): never =>
      ({ repo, copie, empreinte: 'e', controle: 'tests' }) as never
    expect(
      await publier({ traces: [trace()], plus: { reprise: reprise(join(racine, 'autre')) } })
    ).toBeUndefined()
    expect(await publier({ traces: [trace()], plus: { reprise: reprise(repo) } })).toMatchObject({
      project: { reason: 'publication-interdite' }
    })
  })

  it('le dossier du fil et le dépôt sont le même sous deux noms : ses fichiers sont reconnus', async () => {
    ecrire('a.ts', 'x\n')
    const court = join(racine, 'PROJET~1')
    joue.alias.set(court, repo)
    await publier({ traces: [trace({ workspaceRoot: court })] })
    expect(partis()).toEqual(['a.ts'])
  })

  it('un fichier touché par d’autres fils reste, et le rapport les nomme tous dans l’ordre', async () => {
    ecrire('a.ts', 'x\n')
    const rapport = await publier({
      traces: [
        trace(),
        trace({ conversationId: 'conv-C' }),
        trace({ conversationId: 'conv-B', timestamp: new Date(DEBUT).toISOString() }),
        trace({ conversationId: 'conv-D', timestamp: new Date(DEBUT - 1).toISOString() })
      ]
    })
    expect(rapport?.exclus).toMatchObject([
      { path: 'a.ts', motif: 'touche-par-un-autre-fil', fils: ['conv-B', 'conv-C'] }
    ])
  })

  it('nommé par une commande du tour, il part même vu par un autre ; pas si l’autre l’a écrit', async () => {
    ecrire('a.ts', 'x\n')
    const nomme = trace({ nommeParCommande: true })
    await publier({ traces: [nomme, trace({ conversationId: 'conv-B' })] })
    expect(partis()).toEqual(['a.ts'])
    const rapport = await publier({
      traces: [nomme, trace({ conversationId: 'conv-B', nommeParCommande: true })]
    })
    expect(rapport?.exclus).toMatchObject([
      { path: 'a.ts', motif: 'touche-par-un-autre-fil', fils: ['conv-B'] }
    ])
    expect(partis()).toEqual(['a.ts'])
  })

  it('un autre tour en cours dans le même dépôt retient ce qui n’est pas prouvé ; ailleurs, non', async () => {
    ecrire('a.ts', 'x\n')
    const rapport = await publier({ traces: [trace()], autres: [repo] })
    expect(rapport?.exclus).toMatchObject([{ path: 'a.ts', motif: 'autre-fil-en-cours' }])
    mkdirSync(join(racine, 'autre', '.git'), { recursive: true })
    await publier({ traces: [trace()], autres: [join(racine, 'autre'), '  '] })
    expect(partis()).toEqual(['a.ts'])
  })
})

describe('publierTourDeChat — un fichier seulement vu changer', () => {
  const vu = (avant: string | null, apres: string, plus = {}): ConversationFileTrace =>
    trace({
      pathBaseFingerprints: { 'a.ts': avant },
      pathFingerprints: { 'a.ts': apres },
      ...plus
    } as Partial<ConversationFileTrace>)
  const ecritPar = (fil: string, avant: string | null, apres: string): ConversationFileTrace =>
    vu(avant, apres, { conversationId: fil, nommeParCommande: true })
  beforeEach(() => ecrire('a.ts', 'x\n'))

  it('expliqué de bout en bout par ses auteurs, il n’est ni publié ni laissé en attente', async () => {
    expect(
      await publier({
        traces: [
          vu(null, 'e3'),
          ecritPar('conv-B', null, 'e1'),
          ecritPar('conv-B', 'e1', 'e2'),
          ecritPar('conv-C', 'e2', 'e3')
        ]
      })
    ).toBeUndefined()
  })

  it('une boucle dans les passages n’empêche pas de conclure', async () => {
    const rapport = await publier({
      traces: [vu('e1', 'e9'), ecritPar('conv-B', 'e1', 'e2'), ecritPar('conv-B', 'e2', 'e1')]
    })
    expect(rapport?.exclus).toMatchObject([{ motif: 'touche-par-un-autre-fil' }])
  })

  it('un seul passage inexpliqué, un témoin qui n’a rien écrit, ou une empreinte absente le laissent en attente', async () => {
    const enAttente = [{ path: 'a.ts', motif: 'touche-par-un-autre-fil' }]
    const deux = await publier({
      traces: [vu('e1', 'e2'), vu('e2', 'e3'), ecritPar('conv-B', 'e1', 'e2')]
    })
    expect(deux?.exclus).toMatchObject(enAttente)
    const temoin = await publier({
      traces: [
        vu('e1', 'e2'),
        vu('e1', 'e2', { conversationId: 'conv-C' }),
        ecritPar('conv-B', 'e5', 'e6')
      ]
    })
    expect(temoin?.exclus).toMatchObject(enAttente)
    const sansEmpreinte = await publier({
      traces: [trace(), ecritPar('conv-B', 'e1', 'e2')]
    })
    expect(sansEmpreinte?.exclus).toMatchObject(enAttente)
  })

  it('l’auteur encore en cours est lu dans ses gestes : seuls les fichiers seulement vus sont demandés', async () => {
    ecrire('b.ts', 'x\n')
    ecrire('c.ts', 'x\n')
    const demandes: string[][] = []
    await publier({
      sales: ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
      traces: [
        trace({ paths: ['a.ts', 'c.ts'] }),
        trace({ paths: ['b.ts'], nommeParCommande: true }),
        trace({ paths: ['c.ts'], turnId: 'tour-d-avant' })
      ],
      plus: {
        ecritsParUnAutreFil: async (_depot, chemins) => {
          demandes.push([...chemins])
          return ['a.ts']
        }
      }
    })
    expect(demandes).toEqual([['a.ts']])
    expect(partis()).toEqual(['b.ts', 'c.ts'])
  })

  it('aucun fichier seulement vu : les gestes ne sont pas relus', async () => {
    const relire = vi.fn(async () => [])
    await publier({
      traces: [trace({ nommeParCommande: true })],
      plus: { ecritsParUnAutreFil: relire }
    })
    expect(relire).not.toHaveBeenCalled()
    expect(partis()).toEqual(['a.ts'])
  })
})

describe('publierTourDeChat — un fichier publié n’importe rien de resté dehors', () => {
  it('l’import direct resté hors du commit retient le fichier, et de proche en proche ceux qui l’importent', async () => {
    ecrire('src/a.ts', "import { b } from './b.js'\n")
    ecrire('src/b.ts', "import x from './donnees'\nimport d from './dossier'\n")
    ecrire('src/donnees.json', '{}')
    ecrire('src/dossier/index.ts', '')
    ecrire('src/seul.ts', "import 'node:fs'\nimport './propre'\n")
    ecrire('src/propre.ts', '')
    const rapport = await publier({
      sales: ['src/a.ts', 'src/b.ts', 'src/seul.ts', 'src/donnees.json', 'src/dossier/index.ts'],
      traces: [trace({ paths: ['src/a.ts', 'src/b.ts', 'src/seul.ts'] })]
    })
    expect(rapport?.exclus).toEqual([
      {
        path: 'src/b.ts',
        motif: 'import-hors-commit',
        importsHorsCommit: ['src/donnees.json', 'src/dossier/index.ts']
      },
      { path: 'src/a.ts', motif: 'import-hors-commit', importsHorsCommit: ['src/b.ts'] }
    ])
    expect(partis()).toEqual(['src/seul.ts'])
  })

  it('par un intermédiaire propre, seul le travail du fil resté en attente retient', async () => {
    ecrire('vue.test.ts', "import './banc'\nimport './banc2'\n")
    ecrire('banc.ts', "import './vue'\nimport './banc2'\nimport './d-un-autre'\n")
    ecrire('banc2.ts', "import './banc'\nimport './vue'\n")
    ecrire('vue.ts', '')
    ecrire('d-un-autre.ts', '')
    const rapport = await publier({
      sales: ['vue.test.ts', 'vue.ts', 'd-un-autre.ts'],
      dirty: ['vue.ts'],
      traces: [
        trace({ paths: ['vue.test.ts', 'vue.ts'] }),
        trace({ conversationId: 'conv-B', paths: ['d-un-autre.ts'] })
      ]
    })
    expect(rapport?.exclus).toEqual([
      { path: 'vue.ts', motif: 'modifie-avant-le-tour' },
      { path: 'vue.test.ts', motif: 'import-hors-commit', importsHorsCommit: ['vue.ts'] }
    ])
  })
})

describe('publierTourDeChat — le contrôle et l’envoi', () => {
  beforeEach(() => ecrire('a.ts', 'x\n'))

  it('git en panne à la lecture, ou l’envoi qui jette : un échec qui dit la cause', async () => {
    const { git } = faireGit({ 'status ': new Error('verrou pris') })
    expect(await publier({ traces: [trace()], plus: { runGit: git } })).toMatchObject({
      project: { status: 'failed', error: 'verrou pris' }
    })
    joue.autoCloseJette = 'réseau coupé'
    expect(await publier({ traces: [trace()] })).toMatchObject({
      project: { status: 'failed', error: 'réseau coupé' }
    })
  })

  it('la tête a avancé pendant le contrôle : rejugé une fois ; elle avance encore : refusé', async () => {
    let tete = 0
    const suite = (tetes: string[]) =>
      faireGit({ 'status ': statut('a.ts'), diff: '', 'rev-parse HEAD': () => tetes[tete++]! }).git
    const verifier = vi.fn(controlesReussis.verifierAvantPublication)
    const plus = (tetes: string[]): never =>
      ({ runGit: suite(tetes), verifierAvantPublication: verifier }) as never
    expect(await publier({ traces: [trace()], plus: plus(['t1', 't2', 't2']) })).toMatchObject({
      project: { status: 'pushed' }
    })
    expect(verifier).toHaveBeenCalledTimes(2)
    tete = 0
    joue.autoClose = []
    expect(await publier({ traces: [trace()], plus: plus(['t1', 't2', 't3']) })).toMatchObject({
      project: {
        reason: 'publication-interdite',
        detail: 'le contenu ou la base a changé depuis le contrôle'
      }
    })
    expect(joue.autoClose).toEqual([])
  })

  it('un rouge des tests, du typage, ou un outil indisponible : rien ne part et la cause est dite', async () => {
    const attendre = vi.fn()
    const tests = await publier({
      traces: [trace()],
      plus: {
        attendre,
        verifierAvantPublication: async () =>
          ({ statut: 'echec', commande: 'v', testsEnEchec: ['t1'], detail: '1 rouge' }) as never
      }
    })
    expect(tests).toMatchObject({
      project: {
        status: 'skipped',
        reason: 'tests-rouges',
        detail: '1 rouge',
        obstacles: { testsEnEchec: ['t1'] }
      },
      exclus: [{ path: 'a.ts', motif: 'tests-rouges', testsEnEchec: ['t1'] }]
    })
    expect(attendre).not.toHaveBeenCalled()
    const typage = await publier({
      traces: [trace()],
      plus: {
        typerAvantPublication: async () =>
          ({ statut: 'echec', commande: 'tsc', erreurs: ['e1', 'e2'] }) as never
      }
    })
    expect(typage).toMatchObject({
      project: { reason: 'typage-rouge', detail: '2 erreurs de typage nouvelles (tsc)' },
      exclus: [{ motif: 'typage-rouge', erreursDeTypage: ['e1', 'e2'] }]
    })
    const absent = await publier({
      traces: [trace()],
      plus: {
        attendre,
        verifierAvantPublication: async () => ({ statut: 'non-verifie', raison: 'muet' }) as never
      }
    })
    expect(absent?.project).toMatchObject({ reason: 'controle-indisponible' })
    expect(attendre).toHaveBeenCalledTimes(1)
    expect(attendre.mock.calls[0]![0]).toMatchObject({ repo, controle: 'tests' })
    expect(joue.autoClose).toEqual([])
  })
})

describe('leTourLaisseDuTravail', () => {
  const copieAvec = (): string => {
    const copie = join(racine, 'copie')
    mkdirSync(copie, { recursive: true })
    return copie
  }
  const question = (
    reponses: Record<string, Reponse>,
    plus: Partial<Parameters<typeof leTourLaisseDuTravail>[0]> = {}
  ): Promise<boolean> =>
    leTourLaisseDuTravail({
      conversationId: FIL,
      turnId: TOUR,
      traces: [],
      runGit: faireGit(reponses).git,
      ...plus
    })

  it('un fichier du tour non commité, oui ; commité, d’un autre tour ou sans trace, non', async () => {
    const sale = { 'status ': statut('a.ts') }
    expect(await question(sale, { repo, traces: [trace()] })).toBe(true)
    expect(await question(sale, { traces: [trace()] })).toBe(true)
    expect(await question({ 'status ': statut('b.ts') }, { repo, traces: [trace()] })).toBe(false)
    expect(await question(sale, { repo, traces: [trace({ turnId: 'autre' })] })).toBe(false)
    const toutLeFil = { repo, turnId: undefined, traces: [trace({ turnId: 'autre' })] }
    expect(await question(sale, toutLeFil)).toBe(true)
    expect(await question({ 'status ': statut('b.ts') }, toutLeFil)).toBe(false)
    expect(await question(sale, { repo })).toBe(false)
  })

  it('git muet : dans le doute, oui ; un fichier hors de tout dépôt : non', async () => {
    const panne = { 'status ': new Error('panne') }
    expect(await question(panne, { repo, traces: [trace()] })).toBe(true)
    const nu = join(racine, 'nu')
    mkdirSync(nu)
    expect(await question(panne, { traces: [trace({ workspaceRoot: nu })] })).toBe(false)
  })

  it('la copie retient ce que ni main ni son distant ne portent à l’identique', async () => {
    const copie = copieAvec()
    const base = { 'diff --name-only --no-renames -z base0 arbreActuel': 'a.ts\0b.ts\0' }
    expect(await question(base, { copie })).toBe(true)
    const main = {
      ...base,
      'rev-parse --verify -q HEAD': 'm1\n',
      'diff --name-only --no-renames -z m1 arbreActuel': 'b.ts\0c.ts\0'
    }
    const amont = (reste: string): Record<string, Reponse> => ({
      ...main,
      'rev-parse --verify -q @{upstream}': 'u1\n',
      'diff --name-only --no-renames -z u1 arbreActuel': reste
    })
    expect(await question(main, { copie, depot: repo })).toBe(true)
    expect(await question(amont('b.ts\0'), { copie, depot: repo })).toBe(true)
    expect(await question(amont('a.ts\0'), { copie, depot: repo })).toBe(false)
    joue.base = undefined
    expect(await question(amont(''), { copie, depot: repo })).toBe(true)
  })

  it('une copie sans écart, ou absente du disque, ne retient rien', async () => {
    const vide = { 'diff --name-only --no-renames -z base0 arbreActuel': '' }
    expect(await question(vide, { copie: copieAvec() })).toBe(false)
    expect(await question(vide, { copie: copieAvec(), depot: repo })).toBe(false)
    expect(await question({}, { copie: join(racine, 'partie') })).toBe(false)
  })
})

describe('verifierCeQuiPart', () => {
  it('ouvre la copie, y pose les fichiers, la vérifie et la referme', async () => {
    const gestes: string[] = []
    const vert = { statut: 'vert', commande: 'v', testsJoues: 1 } as const
    const issue = await verifierCeQuiPart(
      repo,
      ['a.ts'],
      async (dossier) => {
        gestes.push(`vérifier ${dossier}`)
        return vert as never
      },
      async () =>
        ({ chemin: 'copie-propre', fermer: async () => void gestes.push('fermer') }) as never,
      (_repo, copie) => void gestes.push(`poser ${copie}`)
    )
    expect(issue).toBe(vert)
    expect(gestes).toEqual(['poser copie-propre', 'vérifier copie-propre', 'fermer'])
  })

  it('copie impossible ou fichiers non posés : non vérifié, avec la cause, jamais un vert', async () => {
    const verifier = vi.fn()
    expect(
      await verifierCeQuiPart(repo, ['a.ts'], verifier, async () => {
        throw new Error('disque plein')
      })
    ).toEqual({
      statut: 'non-verifie',
      copieIndisponible: true,
      raison: 'copie propre du dernier commit impossible : disque plein'
    })
    const fermer = vi.fn(async () => undefined)
    expect(
      await verifierCeQuiPart(
        repo,
        ['a.ts'],
        verifier,
        async () => ({ chemin: 'c', fermer }) as never,
        () => {
          throw new Error('refusé')
        }
      )
    ).toEqual({
      statut: 'non-verifie',
      raison: 'fichiers du tour non posés sur la copie propre : refusé'
    })
    expect(verifier).not.toHaveBeenCalled()
    expect(fermer).toHaveBeenCalledTimes(1)
  })
})

/** Le contrôle d'une fusion ouvre une copie du dépôt et y pose l'arbre fusionné. */
const copieTemporaire = (gestes: string[] = []): never =>
  (async () => ({
    chemin: 'temporaire',
    fermer: async () => void gestes.push('fermer')
  })) as never

describe('controleDeLaFusion', () => {
  const tour = { ...controlesReussis, conversationId: FIL, turnId: TOUR }

  it('pose l’arbre fusionné dans la copie jugée ; un vert ne bloque rien', async () => {
    const gestes: string[] = []
    const { git, appels } = faireGit({ 'read-tree': '' })
    const controle = controleDeLaFusion(
      { ...tour, ouvrirCopie: copieTemporaire(gestes) },
      'copie',
      repo,
      git
    )
    expect(await controle.controler('arbre1', ['a.ts'], 'source1', false)).toBeUndefined()
    expect(controle.blocage).toBeUndefined()
    expect(appels).toEqual(['temporaire :: read-tree -m -u HEAD arbre1'])
    expect(gestes).toEqual(['fermer'])
  })

  it('l’arbre ne se pose pas : la copie est refermée et le travail n’est pas dit vérifié', async () => {
    const gestes: string[] = []
    const { git } = faireGit({ 'read-tree': new Error('arbre illisible') })
    const controle = controleDeLaFusion(
      { ...tour, ouvrirCopie: copieTemporaire(gestes) },
      'copie',
      repo,
      git
    )
    expect(await controle.controler('arbre1', ['a.ts'], 'source1', false)).toContain(
      'arbre illisible'
    )
    expect(controle.blocage?.project).toMatchObject({ reason: 'controle-indisponible' })
    expect(gestes).toEqual(['fermer'])
  })

  it('un refus arrivé pendant le contrôle l’emporte ; un travail déjà vert n’est pas rejoué', async () => {
    let refus: string | undefined
    const verifier = vi.fn(async () => {
      refus = 'le fil interdit'
      return controlesReussis.verifierAvantPublication()
    })
    const { git } = faireGit({ 'read-tree': '' })
    const controle = controleDeLaFusion(
      {
        ...tour,
        verifierAvantPublication: verifier,
        ouvrirCopie: copieTemporaire(),
        refusDePublication: () => refus
      },
      'copie',
      repo,
      git
    )
    expect(await controle.controler('arbre1', ['a.ts'], 'source1', false)).toBe('le fil interdit')
    expect(controle.blocage?.project).toMatchObject({ reason: 'publication-interdite' })
    refus = undefined
    expect(await controle.controler('arbre2', ['a.ts'], 'source1', true)).toBeUndefined()
    expect(verifier).toHaveBeenCalledTimes(1)
  })

  it('une reprise dont le contenu a changé, ou d’un autre dépôt, est refusée ; la même passe', async () => {
    const { git } = faireGit({ 'read-tree': '' })
    const avec = (depot: string, source: string): Promise<string | undefined> =>
      Promise.resolve(
        controleDeLaFusion(
          {
            ...tour,
            ouvrirCopie: copieTemporaire(),
            reprise: {
              repo: depot,
              empreinte: JSON.stringify(['copie', source]),
              controle: 'tests'
            } as never
          },
          'copie',
          repo,
          git
        ).controler('arbre1', ['a.ts'], 'source1', false)
      )
    const change = 'le contenu ou la base a changé depuis le contrôle'
    expect(await avec(repo, 'source1')).toBeUndefined()
    expect(await avec(repo, 'source0')).toBe(change)
    expect(await avec('ailleurs', 'source1')).toBe(change)
  })
})

describe('la porte d’une copie détachée', () => {
  let copie: string
  const publication = { ouvrir: vi.fn(), fermer: vi.fn() } as never
  const detachee = (tete = 'HEAD'): Record<string, Reponse> => ({
    'rev-parse --path-format=absolute --git-dir': () =>
      `${join(repo, '.git', 'worktrees', 'c')}\n${join(repo, '.git')}\n${tete}\n`,
    'rev-parse --path-format=absolute --git-common-dir': `${join(repo, '.git')}\n`,
    'diff --name-only --no-renames -z base0 arbreActuel': 'a.ts\0b.ts\0',
    'read-tree': ''
  })
  beforeEach(() => {
    copie = join(racine, 'copie')
    mkdirSync(copie)
  })
  const passer = (
    plus: Partial<Parameters<typeof publierTourDeChat>[0]> = {},
    reponses: Record<string, Reponse> = {}
  ): Promise<AutoCloseReport | undefined> =>
    publierTourDeChat({
      ...controlesReussis,
      ouvrirCopie: copieTemporaire(),
      conversationId: FIL,
      turnId: TOUR,
      request: 'corrige',
      traces: [],
      debut: { repo: copie, dirty: [], startedAt: DEBUT },
      runGit: faireGit({ ...detachee(), ...reponses }).git,
      porte: { depot: repo, publication },
      ...plus
    })

  it('le travail gardé entre : le rapport compte les fichiers et dit ce que la porte ajoute', async () => {
    joue.garder = {
      ok: true,
      etat: 'publie',
      fichiers: ['a.ts'],
      avertissement: 'noms non contrôlés',
      base: { ok: false, raison: 'base restée' }
    }
    expect((await passer())?.project).toEqual({
      status: 'committed',
      files: 1,
      chemins: ['a.ts'],
      detail: 'noms non contrôlés base restée'
    })
    expect(joue.garderEntrees[0]!.titre(['a.ts'])).toContain('(conv-A)')
    joue.garder = { ok: true, etat: 'publie', fichiers: ['a.ts'], base: { ok: true } }
    expect((await passer())?.project).toEqual({ status: 'committed', files: 1, chemins: ['a.ts'] })
  })

  it('git qui tombe en panne pendant la porte : un échec qui dit la cause', async () => {
    joue.garder = new Error('écriture de l’arbre impossible')
    expect((await passer())?.project).toEqual({
      status: 'failed',
      error: 'écriture de l’arbre impossible'
    })
  })

  it('rien à garder ne dit rien ; un refus et une attente se disent', async () => {
    joue.garder = { ok: false, motif: 'rien-a-garder', raison: 'rien' }
    expect(await passer()).toBeUndefined()
    joue.garder = { ok: false, motif: 'conflit', raison: 'mêmes lignes' }
    expect((await passer())?.project).toEqual({
      status: 'skipped',
      reason: 'porte-refusee',
      detail: 'mêmes lignes'
    })
    joue.garder = { ok: true, etat: 'en-attente', detail: 'file occupée', fichiers: [] }
    expect((await passer())?.project).toEqual({
      status: 'skipped',
      reason: 'porte-en-attente',
      detail: 'file occupée'
    })
  })

  it('le refus du contrôle passe devant celui de la porte', async () => {
    joue.garder = async (entree: { controler: (...a: unknown[]) => Promise<unknown> }) => {
      await entree.controler('arbre1', ['a.ts'], 'source1', false)
      return { ok: false, motif: 'refus', raison: 'contrôle' }
    }
    const rapport = await passer({
      verifierAvantPublication: async () =>
        ({ statut: 'echec', commande: 'v', testsEnEchec: ['t'], detail: 'rouge' }) as never
    })
    expect(rapport?.project).toMatchObject({ reason: 'tests-rouges' })
  })

  it('la base restée en place se dit devant un refus de la porte, jamais devant un succès', async () => {
    joue.recalage = { fait: 'laissee', raison: 'base laissée.' }
    joue.garder = { ok: false, motif: 'conflit', raison: 'mêmes lignes' }
    expect((await passer())?.project).toMatchObject({ detail: 'base laissée. mêmes lignes' })
    joue.garder = { ok: true, etat: 'publie', fichiers: ['a.ts'] }
    expect((await passer())?.project).not.toHaveProperty('detail')
  })

  it('une copie qui a sa branche, ou un git muet, garde la publication ordinaire', async () => {
    joue.garder = new Error('la porte ne devait pas être passée')
    const surBranche = faireGit({ 'status ': '', ...detachee('main') }).git
    expect(await passer({ runGit: surBranche })).toBeUndefined()
    const muet = faireGit({ 'rev-parse': new Error('muet') }).git
    expect(await passer({ runGit: muet })).toBeUndefined()
    expect(joue.garderEntrees).toEqual([])
  })

  describe('dans la racine unique', () => {
    let donnees: string
    let unique: string
    beforeEach(() => {
      donnees = join(racine, 'donnees')
      unique = dossierDeCopieDeTache(racineDesCopiesDeTaches(donnees), FIL)!
      mkdirSync(unique, { recursive: true })
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    })
    const parLaPrimitive = (
      plus: Partial<Parameters<typeof publierTourDeChat>[0]> = {},
      reponses: Record<string, Reponse> = {}
    ): Promise<AutoCloseReport | undefined> =>
      passer(
        {
          debut: { repo: unique, dirty: [], startedAt: DEBUT },
          porte: { depot: repo, publication, dossierDeDonnees: donnees },
          ...plus
        },
        reponses
      )

    it('le travail entre par la primitive, avec son titre et sa ligne de porte', async () => {
      joue.entrer = [
        { ok: true, etat: 'entree', fichiers: ['a.ts', 'b.ts'], avertissement: 'à lire' }
      ]
      expect((await parLaPrimitive())?.project).toEqual({
        status: 'committed',
        files: 2,
        chemins: ['a.ts', 'b.ts'],
        detail: 'à lire'
      })
      expect(joue.garderEntrees).toEqual([])
      expect(joue.entrees[0]).toMatchObject({ depot: repo, tache: FIL, sansDistant: true })
      expect(joue.entrees[0]!['messageDuCommit']).toContain('(conv-A)')
    })

    it('une copie rangée ailleurs garde le chemin d’avant', async () => {
      joue.garder = { ok: true, etat: 'publie', fichiers: ['a.ts'] }
      await passer({ porte: { depot: repo, publication, dossierDeDonnees: donnees } })
      expect(joue.garderEntrees).toHaveLength(1)
      expect(joue.entrees).toEqual([])
    })

    it('rien d’écrit ou rien à entrer : aucun rapport ; une panne se dit', async () => {
      const vide = { 'diff --name-only --no-renames -z base0 arbreActuel': '' }
      expect(await parLaPrimitive({}, vide)).toBeUndefined()
      expect(joue.entrees).toEqual([])
      joue.entrer = [{ ok: true, etat: 'rien-a-entrer' }, new Error('verrou')]
      expect(await parLaPrimitive()).toBeUndefined()
      expect((await parLaPrimitive())?.project).toEqual({ status: 'failed', error: 'verrou' })
    })

    it('chaque refus dit sa cause, et nomme les fichiers à régler', async () => {
      const refus = async (entree: Record<string, unknown>): Promise<unknown> => {
        joue.entrer = [{ ok: false, raison: 'raison de la primitive', ...entree }]
        return (await parLaPrimitive())?.project
      }
      expect(
        await refus({ motif: 'conflit', fichiers: ['a.ts'], nonCommites: ['b.ts'] })
      ).toMatchObject({
        reason: 'porte-refusee',
        detail: expect.stringMatching(/mêmes lignes que main.*: a\.ts\..*refusera encore.*b\.ts/su),
        obstacles: { conflits: ['a.ts'], nonCommites: ['b.ts'] }
      })
      expect(await refus({ motif: 'conflit' })).toMatchObject({
        detail: expect.stringContaining('fichiers non nommés'),
        obstacles: { conflits: [], nonCommites: [] }
      })
      expect(await refus({ motif: 'base-absente' })).toEqual({
        status: 'skipped',
        reason: 'porte-refusee',
        detail: expect.stringContaining('La base de ce fil n’existe plus')
      })
      expect(await refus({ motif: 'modifie-non-commite', fichiers: ['c.ts'] })).toMatchObject({
        detail: expect.stringMatching(/^raison de la primitive .+/u),
        obstacles: { nonCommites: ['c.ts'] }
      })
      expect(await refus({ motif: 'autre' })).toEqual({
        status: 'skipped',
        reason: 'porte-refusee',
        detail: 'raison de la primitive'
      })
    })

    it('la copie a changé : laissée au tour suivant s’il y en a un, sinon refusée', async () => {
      const changee = { ok: false, motif: 'copie-changee', raison: 'changée' }
      joue.entrer = [changee, changee, { ...changee, motif: 'autre' }]
      const suivant = (await parLaPrimitive({ tourPlusRecent: () => true }))?.project
      expect(suivant).toMatchObject({ status: 'skipped' })
      expect(suivant).not.toMatchObject({ reason: 'porte-refusee' })
      expect((await parLaPrimitive({ tourPlusRecent: () => false }))?.project).toMatchObject({
        reason: 'porte-refusee'
      })
      expect((await parLaPrimitive({ tourPlusRecent: () => true }))?.project).toMatchObject({
        reason: 'porte-refusee'
      })
    })

    describe('la demande finie d’avant, quand le tour est rouge', () => {
      const rouge = async (entree: {
        controler: (...a: unknown[]) => Promise<unknown>
      }): Promise<unknown> => {
        await entree.controler('arbre1', ['a.ts'], 'source1', false)
        return { ok: false, motif: 'refus', raison: 'contrôle' }
      }
      const enEchec = {
        demandeFinie: 'fini1',
        verifierAvantPublication: async () =>
          ({ statut: 'echec', commande: 'v', testsEnEchec: ['t'], detail: 'rouge' }) as never
      }
      const oublis: string[] = []
      const memoire = (arbre = 'arbreFini', siens = 'a.ts\0'): Record<string, Reponse> => ({
        'log -1 --format=%P%n%T%n%B fini1': `baseFinie\n${arbre}\nfeat(zone): première demande (conv-A)\n\ncorps\n`,
        [`diff --name-only --no-renames -z baseFinie ${arbre}`]: siens,
        'update-ref -d': (args) => {
          oublis.push(args.join(' '))
          return ''
        }
      })
      beforeEach(() => void (oublis.length = 0))

      it('entre seule, avec son titre, et n’est plus notée ; le rapport reste le refus du tour', async () => {
        joue.entrer = [rouge, { ok: true, etat: 'entree', fichiers: ['a.ts'] }]
        const rapport = await parLaPrimitive(enEchec, memoire())
        expect(rapport).toMatchObject({
          project: { reason: 'tests-rouges' },
          demandeEntree: { titre: 'feat(zone): première demande (conv-A)', fichiers: ['a.ts'] }
        })
        expect(joue.entrees[1]).toMatchObject({
          travail: { arbre: 'arbreFini', base: 'baseFinie' }
        })
        expect(oublis).toEqual([expect.stringMatching(/fini1$/u)])
      })

      it('refusée sans être rouge, elle reste notée ; rouge à son tour, elle est oubliée', async () => {
        joue.entrer = [rouge, { ok: false, motif: 'conflit', raison: 'mêmes lignes' }]
        expect(await parLaPrimitive(enEchec, memoire())).not.toHaveProperty('demandeEntree')
        expect(oublis).toEqual([])
        joue.entrer = [rouge, rouge]
        expect(await parLaPrimitive(enEchec, memoire())).not.toHaveProperty('demandeEntree')
        expect(oublis).toHaveLength(1)
      })

      it('la même que l’état actuel, ou qui porte un fichier que la suite a défait : pas rejouée', async () => {
        for (const reponses of [
          memoire('arbreActuel'),
          memoire('arbreFini', 'a.ts\0defait.ts\0')
        ]) {
          joue.entrer = [rouge]
          joue.entrees = []
          expect((await parLaPrimitive(enEchec, reponses))?.project).toMatchObject({
            reason: 'tests-rouges'
          })
          expect(joue.entrees).toHaveLength(1)
        }
        expect(oublis).toEqual([])
      })

      it('un commit sans parent donne une base vide, pas une base inventée', async () => {
        joue.entrer = [rouge, { ok: true, etat: 'entree', fichiers: ['a.ts'] }]
        const lus: string[] = []
        await parLaPrimitive(enEchec, {
          'log -1': '',
          'diff --name-only --no-renames -z  ': (args) => {
            lus.push(args.slice(4).join('|'))
            return ''
          }
        })
        expect(lus).toEqual(['|'])
      })
    })
  })

  describe('publierLaCopieQuitteeDuFil', () => {
    const quittee = (
      plus: Partial<Parameters<typeof publierLaCopieQuitteeDuFil>[0]> = {}
    ): Promise<AutoCloseReport | undefined> =>
      publierLaCopieQuitteeDuFil({
        ...controlesReussis,
        conversationId: FIL,
        turnId: TOUR,
        request: 'corrige',
        debut: { repo, dirty: [], startedAt: DEBUT },
        copie,
        runGit: faireGit(detachee()).git,
        porte: { depot: repo, publication },
        ...plus
      })
    beforeEach(() => {
      joue.garder = { ok: true, etat: 'publie', fichiers: ['a.ts'] }
    })

    it('le travail resté dans la copie quittée passe la porte', async () => {
      expect((await quittee())?.project).toMatchObject({ status: 'committed', files: 1 })
      expect((await quittee({ debut: { dirty: [], startedAt: DEBUT } }))?.project).toMatchObject({
        status: 'committed'
      })
    })

    it('ne passe pas deux fois une copie où le tour travaillait, même sous un autre nom', async () => {
      const court = join(racine, 'COPIE~1')
      joue.alias.set(court, copie)
      expect(await quittee({ debut: { repo: court, dirty: [], startedAt: DEBUT } })).toBeUndefined()
      expect(joue.garderEntrees).toEqual([])
    })

    it('copie absente, partie, reprise d’une autre, ou qui a sa branche : rien', async () => {
      expect(await quittee({ copie: undefined })).toBeUndefined()
      expect(await quittee({ copie: join(racine, 'partie') })).toBeUndefined()
      expect(await quittee({ reprise: { copie: 'autre' } as never })).toBeUndefined()
      expect(await quittee({ runGit: faireGit(detachee('main')).git })).toBeUndefined()
      expect(joue.garderEntrees).toEqual([])
    })

    it('une interdiction locale la ferme et le dit ; un « sans push » seul ne la ferme pas', async () => {
      expect((await quittee({ refusLocal: () => 'interdit' }))?.project).toMatchObject({
        reason: 'publication-interdite',
        detail: 'interdit'
      })
      expect(
        (await quittee({ refusLocal: () => undefined, refusDePublication: () => 'sans push' }))
          ?.project
      ).toMatchObject({ status: 'committed' })
    })
  })
})
