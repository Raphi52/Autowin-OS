import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { configureAutowinAppDataBase } from '../app/app-data'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import {
  loadAutoClose,
  loadGitApresFil,
  loadLastAutoCloseReport,
  saveAutoClose,
  saveGitApresFil,
  saveLastAutoCloseReport
} from './autoclose-store'
import { AutowinOS } from '../app/os'
import { noyauReel } from '../app/os-reel.test-helpers'

/*
 * COMPTEUR DES APPELS DISQUE, armé seulement pendant une mesure (modèle :
 * src/main/store/historique-cli-copie.test.ts). Un appel synchrone est noté par son nom ; tout appel,
 * synchrone ou non, compte aussi dans le tour de boucle où il part (`depuisLeTour`, remis à zéro à
 * chaque tour `setImmediate`). `lire` relit le disque SANS être compté.
 */
const disque = vi.hoisted(() => ({
  actif: false,
  synchrones: [] as string[],
  ecritures: 0,
  depuisLeTour: 0,
  maxParTour: 0,
  lire: undefined as unknown as (chemin: string, encodage: 'utf8') => string
}))
function noterAppel(nom: string | undefined): void {
  if (!disque.actif) return
  if (nom) disque.synchrones.push(nom)
  disque.depuisLeTour += 1
  disque.maxParTour = Math.max(disque.maxParTour, disque.depuisLeTour)
}
vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  disque.lire = reel.readFileSync as typeof disque.lire
  const comptees = Object.fromEntries(
    (
      [
        'writeFileSync',
        'appendFileSync',
        'mkdirSync',
        'existsSync',
        'renameSync',
        'rmSync',
        'readFileSync',
        'statSync'
      ] as const
    ).map((nom) => {
      const f = reel[nom] as (...a: unknown[]) => unknown
      return [nom, (...args: unknown[]) => (noterAppel(nom), f(...args))]
    })
  )
  return { ...reel, ...comptees }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs/promises')>()
  const compte =
    <A extends unknown[], R>(f: (...args: A) => Promise<R>, ecriture = false) =>
    async (...args: A): Promise<R> => {
      noterAppel(undefined)
      if (ecriture && disque.actif) disque.ecritures += 1
      return f(...args)
    }
  return {
    ...reel,
    mkdir: compte(reel.mkdir as (...a: unknown[]) => Promise<unknown>),
    writeFile: compte(reel.writeFile as (...a: unknown[]) => Promise<unknown>, true),
    rename: compte(reel.rename as (...a: unknown[]) => Promise<unknown>),
    rm: compte(reel.rm as (...a: unknown[]) => Promise<unknown>)
  }
})

/** Lance `travail` en faisant tourner la boucle à côté (phase `setImmediate`), le compteur armé. */
async function sousLaBoucle(travail: () => Promise<void>): Promise<{ tours: number }> {
  let tours = 0
  let actif = true
  const tourner = (): void => {
    if (!actif) return
    tours += 1
    disque.depuisLeTour = 0
    setImmediate(tourner)
  }
  Object.assign(disque, { synchrones: [], ecritures: 0, depuisLeTour: 0, maxParTour: 0 })
  disque.actif = true
  setImmediate(tourner)
  try {
    await travail()
  } finally {
    disque.actif = false
    actif = false
  }
  return { tours }
}

const dirs: string[] = []
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  for (const dir of dirs.splice(0)) supprimerArbre(dir)
})

function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), 'autowin-autoclose-store-'))
  dirs.push(dir)
  return join(dir, 'autoclose.json')
}

describe('persistance de « Publier les fils finis » (conv-1339)', () => {
  it('reste éteint tant que personne ne l’a allumé : il lance des tours payants', () => {
    expect(loadGitApresFil(tempFile())).toBe(false)
  })

  it('un fichier illisible retombe sur éteint, jamais sur « publie »', () => {
    const path = tempFile()
    writeFileSync(path, 'pas du json')
    expect(loadGitApresFil(path)).toBe(false)
  })

  it('survit à un redémarrage, et s’éteint comme il s’allume', () => {
    const path = tempFile()
    expect(saveGitApresFil(true, path)).toBe(true)
    expect(loadGitApresFil(path)).toBe(true)
    saveGitApresFil(false, path)
    expect(loadGitApresFil(path)).toBe(false)
  })
})

describe('persistance de l’interrupteur de clôture automatique', () => {
  it('survit à un redémarrage : ce qui est activé reste activé', () => {
    const path = tempFile()
    saveAutoClose(true, path)
    expect(loadAutoClose(path)).toBe(true)
  })

  it('une désactivation est persistée elle aussi', () => {
    const path = tempFile()
    saveAutoClose(true, path)
    saveAutoClose(false, path)
    expect(loadAutoClose(path)).toBe(false)
  })

  it('jamais réglé ⇒ OFF (une machine ne se met pas à publier toute seule)', () => {
    expect(loadAutoClose(tempFile())).toBe(false)
  })

  it('fichier corrompu ⇒ OFF, pas une exception ni une publication', () => {
    const path = tempFile()
    writeFileSync(path, '{ ceci n’est pas du json')
    expect(loadAutoClose(path)).toBe(false)
  })

  it('un fichier écrit avec un BOM reste lisible (Notepad, PowerShell)', () => {
    const path = tempFile()
    // Constaté en vrai : le réglage était bon, le BOM faisait échouer JSON.parse, et l'app
    // retombait silencieusement à OFF.
    writeFileSync(path, '﻿' + JSON.stringify({ enabled: true }), 'utf8')
    expect(loadAutoClose(path)).toBe(true)
  })

  it('un contenu inattendu ne vaut pas « activé »', () => {
    const path = tempFile()
    writeFileSync(path, JSON.stringify({ enabled: 'oui' }))
    expect(loadAutoClose(path)).toBe(false)
  })

  it('signale une écriture impossible au lieu de promettre une persistance', () => {
    const path = tempFile()
    mkdirSync(path)

    expect(saveAutoClose(true, path)).toBe(false)
    expect(loadAutoClose(path)).toBe(false)
  })

  it('conserve l’état mémoire précédent quand la persistance échoue', () => {
    const base = mkdtempSync(join(tmpdir(), 'autowin-autoclose-os-'))
    dirs.push(base)
    configureAutowinAppDataBase(base)
    mkdirSync(join(base, 'autowin-os', 'autoclose.json'), { recursive: true })
    const os = Object.create(AutowinOS.prototype) as {
      autoClose: boolean
      setAutoClose(enabled: boolean): void
      getAutoClose(): { enabled: boolean }
    }
    os.autoClose = false

    expect(() => os.setAutoClose(true)).toThrow(/persister/)
    expect(os.getAutoClose().enabled).toBe(false)
  })
})

/**
 * Vécu le 2026-10-01 : le commit automatique du tour 235b91bd n'a pas publié le correctif
 * du garde Python, et le POURQUOI a disparu au redémarrage de 12:54 — le rapport ne vivait qu'en
 * mémoire (`lastAutoClose`). Plus rien ne disait au panneau, ni au journal, ce qui avait bloqué.
 */
describe('persistance du dernier rapport de publication', () => {
  const rapport = {
    runId: 'conv-770 · tour 235b91bd',
    branch: 'auto/conv-770-235b91bd',
    project: {
      status: 'skipped',
      reason: 'tests-rouges',
      detail: '1 suite rouge, même rejouée seule'
    },
    at: '2026-10-01T09:52:59.000Z',
    source: 'chat',
    exclus: [
      {
        path: 'src/shared/garde-python-crlf.ts',
        motif: 'tests-rouges',
        testsEnEchec: ['x.test.ts']
      }
    ]
  } as const

  it('survit à un redémarrage : le rapport relu est celui qui a été écrit', async () => {
    const path = join(dirname(tempFile()), 'autoclose-last.json')
    expect(await saveLastAutoCloseReport(rapport as never, path)).toBe(true)
    expect(loadLastAutoCloseReport(path)).toEqual(rapport)
  })

  // Jumeau refusé : un disque qui ne porte pas le rapport le dit, au lieu de promettre sa survie.
  it('rend false quand le disque refuse le rapport', async () => {
    const path = join(tempFile(), 'autoclose-last.json') // sous un FICHIER absent : refusé
    writeFileSync(dirname(path), 'pas un dossier')
    expect(await saveLastAutoCloseReport(rapport as never, path)).toBe(false)
  })

  it('absent, corrompu ou de forme inattendue ⇒ aucun rapport (jamais un faux rapport)', () => {
    const path = join(dirname(tempFile()), 'autoclose-last.json')
    expect(loadLastAutoCloseReport(path)).toBeUndefined()
    writeFileSync(path, '{ pas du json')
    expect(loadLastAutoCloseReport(path)).toBeUndefined()
    writeFileSync(path, JSON.stringify({ runId: 'x', project: 'pushed' }))
    expect(loadLastAutoCloseReport(path)).toBeUndefined()
  })

  it('chaque rapport retenu par l’app est écrit sur disque, et relu au démarrage', async () => {
    const base = mkdtempSync(join(tmpdir(), 'autowin-autoclose-last-'))
    dirs.push(base)
    configureAutowinAppDataBase(base)
    const os = Object.create(AutowinOS.prototype) as { lastAutoClose: unknown }
    os.lastAutoClose = rapport
    await attendreFichier()
    expect(loadLastAutoCloseReport(join(base, 'autowin-os', 'autoclose-last.json'))).toEqual(
      rapport
    )
  })

  it('au démarrage, l’app repart du rapport de la session précédente ; sans lui, de rien', () => {
    const { os } = noyauReel({
      preparer: (donnees) =>
        writeFileSync(join(donnees, 'autoclose-last.json'), JSON.stringify(rapport))
    })
    expect(os.getAutoClose().last).toEqual(rapport)
    expect(noyauReel().os.getAutoClose().last).toBeUndefined()
  })
})

/**
 * GEL MESURÉ (`gels.jsonl`, 22/11 05:09) : le `writeFileSync` de ce rapport a figé la fenêtre 3,2 s
 * en 10 écritures d'affilée, appelé par le setter `lastAutoClose` (src/main/app/os.ts).
 */
describe('dernier rapport de publication — écrit sans tenir le fil principal', () => {
  const rapport = {
    runId: 'rapport-hors-fil · tour 1',
    branch: 'auto/rapport-hors-fil-1',
    project: { status: 'skipped', reason: 'tests-rouges' },
    at: '2026-11-28T12:00:00.000Z'
  } as const

  /*
   * GRAPHE NEUF. `tests/reinit-couts-session.ts` charge `ecriture-hors-fil.ts` AVANT les `vi.mock` de
   * ce fichier : ce module-là garde le vrai disque, et le compteur ne verrait pas ses appels (mesuré :
   * zéro écriture comptée pour un rapport bien posé). Comme `ecriture-hors-fil.test.ts`, on recharge
   * donc l'app et ses magasins après `vi.resetModules()`.
   */
  let frais: {
    os: typeof import('../app/os')
    appData: typeof import('../app/app-data')
    horsFil: typeof import('../gel/ecriture-hors-fil')
  }
  beforeAll(async () => {
    vi.resetModules()
    frais = {
      os: await import('../app/os'),
      appData: await import('../app/app-data'),
      horsFil: await import('../gel/ecriture-hors-fil')
    }
  }, 60_000)
  afterEach(() => frais.appData.configureAutowinAppDataBase(undefined))
  afterAll(() => vi.resetModules())

  function appli(): { lastAutoClose: unknown; chemin: string } {
    const base = mkdtempSync(join(tmpdir(), 'autowin-autoclose-horsfil-'))
    dirs.push(base)
    frais.appData.configureAutowinAppDataBase(base)
    const os = Object.create(frais.os.AutowinOS.prototype) as {
      lastAutoClose: unknown
      chemin: string
    }
    os.chemin = join(base, 'autowin-os', 'autoclose-last.json')
    return os
  }

  // Entrée qui ferait échouer une fausse correction : UN rapport retenu par l'app. L'ancien setter le
  // pose par `mkdirSync` + `writeFileSync` dans le tour de boucle de l'appel ; une façade
  // (`Promise.resolve().then(() => writeFileSync(…))`) aussi : l'une et l'autre laissent un nom synchrone.
  it('le setter de l’app ne fait AUCUN appel disque bloquant, et le rapport arrive sur le disque', async () => {
    const os = appli()
    const { tours } = await sousLaBoucle(async () => {
      os.lastAutoClose = rapport
      await attendreQue(() => {
        try {
          return disque.lire(os.chemin, 'utf8').includes('rapport-hors-fil · tour 1')
        } catch {
          return false // pas encore créé
        }
      })
    })
    expect(disque.synchrones).toEqual([])
    expect(disque.ecritures).toBeGreaterThan(0)
    expect(tours).toBeGreaterThan(0)
    expect(disque.maxParTour).toBeLessThanOrEqual(2)
  })

  it('une rafale de dix rapports ne pose que le dernier, sans dix écritures', async () => {
    const os = appli()
    await sousLaBoucle(async () => {
      for (let i = 0; i < 10; i += 1) os.lastAutoClose = { ...rapport, runId: `rafale ${i}` }
      await frais.horsFil.attendreFichier()
    })
    expect(disque.synchrones).toEqual([])
    expect(disque.ecritures).toBe(1)
    expect(loadLastAutoCloseReport(os.chemin)?.runId).toBe('rafale 9')
  })

  // Jumeau accepté : à l'ARRÊT de l'app (`viderFichiersEnAttente`, dans `before-quit`), le rapport
  // pas encore posé l'est en bloquant, avant la fin de la fermeture.
  it('l’arrêt de l’app pose en bloquant le rapport pas encore écrit', () => {
    const os = appli()
    os.lastAutoClose = rapport
    frais.horsFil.viderFichiersEnAttente()
    expect(loadLastAutoCloseReport(os.chemin)).toEqual(rapport)
  })
})
