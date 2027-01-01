import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { runtimeDuRelais } from '../runs/survivable-spawn'
import { arreterLesProcessus, couperCommande, type MoyensDeCoupure } from './couper-commande'
import { lireReglagesAttentes } from './reglages-attentes'
import { creerSondeComplete } from './sonde-processus'
import {
  jugerAttente,
  noterMesure,
  nouvelleAttente,
  type Attente,
  type Mesure,
  type MesureReussie
} from './verdict-attente'

const R = lireReglagesAttentes({})
const T0 = 1_800_000_000_000
const S = 1_000

const mesure = (a: number, suite: Partial<MesureReussie> = {}, creeA = T0): MesureReussie => ({
  a,
  processus: [{ pid: 42, creeA, nom: 'node.exe', processeurMs: 0, octetsLus: 0, octetsEcrits: 0 }],
  connexions: 0,
  reconnue: null,
  ...suite
})
const MAINTENANT = T0 + 125 * S

/** Une commande muette depuis 125 s, déjà jugée figée. */
function figee(creeA = T0): Attente {
  let attente = nouvelleAttente({ id: 'a', qui: 'commande', nom: 'x', pid: 42 }, T0)
  for (const s of [65, 95, 120]) {
    attente = { ...attente, vuA: T0 + s * S }
    attente = noterMesure(attente, mesure(T0 + s * S, {}, creeA), R)
  }
  expect(jugerAttente(attente, MAINTENANT, R).etat).toBe('fige')
  return attente
}

function essayer(
  derniere: Mesure | undefined,
  {
    attente = figee(),
    annulee = () => false,
    pidCli = 1,
    fil = 'conv-x' as string | undefined,
    ...suite
  }: Partial<MoyensDeCoupure> & {
    attente?: Attente
    annulee?: () => boolean
    pidCli?: number
    fil?: string
  } = {}
) {
  const arreter = vi.fn(async () => 2)
  const deposer = vi.fn()
  const coupure = couperCommande(
    { attente, pidCli, fil, annulee },
    {
      sonde: { sonderSiMuette: async () => derniere },
      trouverSortie: async () => undefined,
      arreter,
      deposer,
      horloge: () => MAINTENANT,
      reglages: R,
      ...suite
    }
  )
  return { coupure, arreter, deposer }
}

describe('le dernier contrôle avant l’arrêt', () => {
  it('toujours figée : l’arbre mesuré est arrêté, et l’agent saura pourquoi', async () => {
    const m = mesure(MAINTENANT)
    const { coupure, arreter, deposer } = essayer(m)
    expect(await coupure).toMatchObject({ faite: true, arretes: 2, prevenu: 'outil-suivant' })
    expect(arreter).toHaveBeenCalledWith(m.processus)
    expect(deposer).toHaveBeenCalledWith(
      'conv-x',
      expect.stringContaining('aucune activité depuis 2 min')
    )
  })

  const autre = { pid: 43, nom: 'git.exe', processeurMs: 0, octetsLus: 0, octetsEcrits: 0 }
  it.each<[string, Mesure | undefined, Parameters<typeof essayer>[1], string]>([
    ['aucune mesure', undefined, {}, 'mesure impossible'],
    ['sonde en échec', { a: MAINTENANT, echec: 'délai dépassé' }, {}, 'mesure impossible'],
    ['déjà finie', mesure(MAINTENANT, { processus: [] }), {}, 'plus figée'],
    [
      'elle vient de repartir',
      mesure(MAINTENANT, {
        processus: [...mesure(0).processus, { ...autre, creeA: T0 + 124 * S }]
      }),
      {},
      'plus figée'
    ],
    ['une connexion vient de s’ouvrir', mesure(MAINTENANT, { connexions: 1 }), {}, 'plus figée'],
    ['le CLI est dans l’arbre', mesure(MAINTENANT), { pidCli: 42 }, 'CLI'],
    [
      'l’utilisateur a tout arrêté, ou le résultat est arrivé',
      mesure(MAINTENANT),
      { annulee: () => true },
      'finie entre-temps'
    ],
    [
      'plus vieille que la commande',
      mesure(MAINTENANT, {}, T0 - 6 * S),
      { attente: figee(T0 - 6 * S) },
      'plus vieux'
    ]
  ])('%s : rien n’est arrêté', async (_cas, derniere, options, refus) => {
    const { coupure, arreter, deposer } = essayer(derniere, options)
    expect(await coupure).toEqual({ faite: false, refus: expect.stringContaining(refus) })
    expect(arreter).not.toHaveBeenCalled()
    expect(deposer).not.toHaveBeenCalled()
  })

  it('un shell ouvert d’avance par Claude n’empêche rien', async () => {
    const [programme] = mesure(0).processus
    const shell = { ...programme!, pid: 9, nom: 'bash.exe', creeA: T0 - 300 * S, relais: true }
    const m = (a: number) => mesure(a, { processus: [programme!, shell] })
    let attente = nouvelleAttente({ id: 'a', qui: 'commande', nom: 'x', pid: 9 }, T0)
    for (const s of [65, 95, 120])
      attente = noterMesure({ ...attente, vuA: T0 + s * S }, m(T0 + s * S), R)
    expect(await essayer(m(MAINTENANT), { attente }).coupure).toMatchObject({ faite: true })
  })

  it('née 4 s avant son annonce dans le flux : c’est bien elle', async () => {
    const creeA = T0 - 4 * S
    const { coupure } = essayer(mesure(MAINTENANT, {}, creeA), { attente: figee(creeA) })
    expect(await coupure).toMatchObject({ faite: true })
  })

  it('une étape de travail délégué, sans fil : arrêtée, et dit que l’agent n’a que le code', async () => {
    const { coupure, deposer } = essayer(mesure(MAINTENANT), { fil: '' })
    expect(await coupure).toMatchObject({ faite: true, prevenu: 'non' })
    expect(deposer).not.toHaveBeenCalled()
  })

  it('arrêt refusé par Windows : jamais annoncé comme fait', async () => {
    const { coupure, deposer } = essayer(mesure(MAINTENANT), { arreter: async () => 0 })
    expect(await coupure).toMatchObject({ faite: false })
    expect(deposer).not.toHaveBeenCalled()
  })

  it('une question laissée dans la sortie : la raison parle de la saisie', async () => {
    const dossier = await mkdtemp(join(tmpdir(), 'coupure-'))
    try {
      const sortie = join(dossier, 'x.output')
      await writeFile(sortie, 'debut\nContinuer ? [o/N] ')
      const { coupure, deposer } = essayer(mesure(MAINTENANT), {
        trouverSortie: async () => sortie
      })
      expect(await coupure).toMatchObject({ faite: true, prevenu: 'sortie' })
      expect(await readFile(sortie, 'utf8')).toMatch(
        /^debut\nContinuer \? \[o\/N\] \n\[Autowin\] Commande arrêtée par l’app : elle attend une saisie/u
      )
      expect(deposer).not.toHaveBeenCalled()
    } finally {
      await rm(dossier, { recursive: true, force: true })
    }
  })
})

const GIT_BASH = 'C:/Program Files/Git/bin/bash.exe'
const DORT = ['-e', 'setTimeout(() => {}, 9e4)']
/**
 * Un vrai `node.exe`. Quand l'app joue la suite, `process.execPath` est `electron.exe` : la sonde ne lit pas le
 * programme d'une application, répond « inconnu », et rien n'est coupé. C'est voulu, et ce n'est pas ce cas-ci.
 */
const NODE = runtimeDuRelais()
/** Vraiment bloqué : il lit une entrée ouverte où personne n'écrira. */
const BLOQUE = 'process.stdin.resume()'

describe.runIf(process.platform === 'win32')('vrais processus', () => {
  const lances: ChildProcess[] = []
  const lancer = (programme: string, args: string[]): ChildProcess => {
    const enfant = spawn(programme, args, {
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true
    })
    lances.push(enfant)
    return enfant
  }
  afterEach(() => {
    for (const enfant of lances.splice(0)) enfant.kill()
  })
  const vivant = (pid: number): boolean => {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  /** L'arbre réel d'un processus, tel que la sonde le voit. */
  async function arbreDe(pid: number, depuis: number): Promise<MesureReussie> {
    const attente = nouvelleAttente({ id: 'r', qui: 'commande', nom: 'x', pid }, depuis)
    const toutDeSuite = { ...R, silenceAvantSondeMs: 0 }
    const lue = await creerSondeComplete().sonderSiMuette(attente, Date.now, toutDeSuite)
    if (!lue || 'echec' in lue) throw new Error(`sonde : ${JSON.stringify(lue)}`)
    return lue
  }

  it('arrête l’arbre, pas le voisin ; un numéro repris par un autre est épargné', async () => {
    const depuis = Date.now()
    const voisin = lancer(process.execPath, DORT)
    const parent = lancer(process.execPath, [
      '-e',
      `require('child_process').spawn(process.execPath, ${JSON.stringify(DORT)}); setTimeout(() => {}, 9e4)`
    ])
    await new Promise((fini) => setTimeout(fini, 2_000))
    const { processus } = await arbreDe(parent.pid!, depuis)
    expect(processus.length).toBeGreaterThanOrEqual(2)
    expect(processus.map((p) => p.pid)).not.toContain(voisin.pid)

    // Mêmes numéros, mais nés à une autre heure : ce sont d'autres programmes.
    expect(await arreterLesProcessus(processus.map((p) => ({ ...p, creeA: p.creeA - 50 })))).toBe(0)
    expect(vivant(parent.pid!)).toBe(true)

    expect(await arreterLesProcessus(processus)).toBeGreaterThanOrEqual(2)
    await attendreQue(() => !processus.some((p) => vivant(p.pid)))
    expect(vivant(voisin.pid!)).toBe(true)
  }, 60_000)

  describe.runIf(existsSync(GIT_BASH))('la sortie partielle de Claude', () => {
    let dossier: string
    beforeAll(async () => {
      dossier = await mkdtemp(join(tmpdir(), 'coupure-'))
    })
    afterAll(() => rm(dossier, { recursive: true, force: true, maxRetries: 5 }))

    it('reçoit la raison, et la suite de la commande ne part pas', async () => {
      const taches = join(dossier, 'claude', 'x', 'tasks')
      await mkdir(taches, { recursive: true })
      const sortie = join(taches, 't.output')
      const posix = (chemin: string): string =>
        chemin.replaceAll('\\', '/').replace(/^([a-z]):/iu, (_, l: string) => `/${l.toLowerCase()}`)
      const depuis = Date.now()
      const shell = lancer(GIT_BASH, [
        '-c',
        `exec >>"${posix(sortie)}" 2>&1; echo debut; "${posix(NODE)}" -e '${BLOQUE}'; echo suite`
      ])
      await new Promise((fini) => setTimeout(fini, 3_000))
      const attente = nouvelleAttente(
        { id: 'r', qui: 'commande', nom: 'x', pid: shell.pid },
        depuis
      )
      const reglages = {
        ...R,
        commandeFigeeMs: 6_000,
        silenceAvantSondeMs: 1,
        fenetreMesureMs: 2_000
      }
      const mesuree = noterMesure(attente, await arbreDe(shell.pid!, depuis), reglages)
      await new Promise((fini) => setTimeout(fini, 6_500))
      const coupure = await couperCommande(
        { attente: mesuree, pidCli: 1, annulee: () => false },
        { reglages, sonde: creerSondeComplete() }
      )
      expect(coupure).toMatchObject({ faite: true, prevenu: 'sortie' })
      const lue = await readFile(sortie, 'utf8')
      expect(lue).toMatch(/^debut\n\n\[Autowin\] Commande arrêtée par l’app : aucune activité/u)
      expect(lue).not.toContain('suite')
    }, 60_000)
  })
})
