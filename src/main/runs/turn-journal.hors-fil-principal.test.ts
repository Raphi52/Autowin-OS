/**
 * UN DISQUE QUI CALE NE DOIT PAS GELER L'INTERFACE.
 *
 * Incident du 2026-09-09 (`gels.jsonl`, 15:38:48 → 15:39:14) : TROIS `appendFileSync` de journal de
 * tour ont bloqué 10 003, 10 007 et 10 004 ms d'affilée sur des fichiers de quelques Ko. Le volume
 * n'y était pour rien, le SSD non plus (420 ms au pire sur 675 relevés) : l'appel attendait au-dessus du disque.
 * Comme l'écriture vivait sur le fil qui dessine l'interface, l'app est restée figée ~26 s et
 * l'utilisateur a dû la fermer de force.
 *
 * Ce que ces tests exigent, et l'entrée qui les ferait échouer si la correction était défaite :
 *  (a) l'écriture COURANTE (lot plein, délai écoulé) ne passe JAMAIS par un appel bloquant — un
 *      retour à `appendFileSync` sur ce chemin rallume le gel et échoue ici ;
 *  (b) un disque LENT (10 s, la durée réellement mesurée) ne retarde pas d'un pouce l'émission des
 *      deltas : le fil principal rend la main tout de suite ;
 *  (c) la CLÔTURE d'un tour part elle aussi hors du fil (2026-11-28 : `gels.jsonl`, 25/11 20:03, son
 *      `appendFileSync` a figé la fenêtre 1,6 s, appelé par `appendTurnEvent` à la clôture). Elle
 *      reste relisible aussitôt — le tour n'est jamais « inachevé » pour l'inventaire —, et l'ARRÊT de
 *      l'app (`flushAllTurnJournals`) la pose en bloquant si elle est encore en route ;
 *  (d) pendant qu'une écriture est EN VOL, la relecture rend quand même le tour COMPLET : la
 *      durabilité perçue ne doit rien perdre au passage en asynchrone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * COMPTEUR DES APPELS DISQUE, actif seulement pendant une mesure (modèle :
 * src/main/store/historique-cli-copie.test.ts). Un appel synchrone est noté par son nom ; tout appel,
 * synchrone ou non, compte aussi dans le tour de boucle où il part (`depuisLeTour`, remis à zéro par
 * chaque tour `setImmediate`). Un « async » de façade dont le corps reste synchrone laisse son nom ici.
 */
const disque = vi.hoisted(() => ({
  actif: false,
  synchrones: [] as string[],
  asynchrones: 0,
  depuisLeTour: 0,
  maxParTour: 0
}))
function noterAppel(nom: string | undefined): void {
  if (!disque.actif) return
  if (nom) disque.synchrones.push(nom)
  else disque.asynchrones += 1
  disque.depuisLeTour += 1
  disque.maxParTour = Math.max(disque.maxParTour, disque.depuisLeTour)
}

vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs')>()
  const compte =
    <A extends unknown[], R>(nom: string, f: (...args: A) => R) =>
    (...args: A): R => {
      noterAppel(nom)
      return f(...args)
    }
  const comptees = Object.fromEntries(
    (
      [
        'existsSync',
        'mkdirSync',
        'readFileSync',
        'statSync',
        'openSync',
        'readSync',
        'writeFileSync'
      ] as const
    ).map((nom) => [nom, compte(nom, real[nom] as (...a: unknown[]) => unknown)])
  )
  return {
    ...real,
    ...comptees,
    default: real,
    appendFileSync: vi.fn(compte('appendFileSync', real.appendFileSync))
  }
})

/** Le disque est pilotable : `retard` simule le stall réellement observé. */
let retardMs = 0
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...real,
    default: real,
    mkdir: (async (...args: Parameters<typeof real.mkdir>) => {
      noterAppel(undefined)
      return real.mkdir(...args)
    }) as typeof real.mkdir,
    appendFile: vi.fn(async (...args: Parameters<typeof real.appendFile>) => {
      noterAppel(undefined)
      if (retardMs > 0) await new Promise((resolve) => setTimeout(resolve, retardMs))
      return real.appendFile(...args)
    })
  }
})

const fs = await import('node:fs')
const fsp = await import('node:fs/promises')
const {
  appendTurnEvent,
  readTurnJournal,
  attendreEcrituresJournal,
  isTurnFinished,
  flushAllTurnJournals,
  listUnfinishedTurns,
  turnJournalPath
} = await import('./turn-journal')

/**
 * Lance `travail` en faisant tourner la boucle d'événements à côté (phase `setImmediate`), le compteur
 * des appels disque armé. Rend le nombre de tours : zéro tour = le travail n'a jamais rendu la main.
 */
async function sousLaBoucle(travail: () => Promise<void>): Promise<{ tours: number }> {
  let tours = 0
  let actif = true
  const tourner = (): void => {
    if (!actif) return
    tours += 1
    disque.depuisLeTour = 0
    setImmediate(tourner)
  }
  Object.assign(disque, { synchrones: [], asynchrones: 0, depuisLeTour: 0, maxParTour: 0 })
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

const FLUSH_EVERY = 64

let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'turnjournal-horsfil-'))
  retardMs = 0
  vi.mocked(fs.appendFileSync).mockClear()
  vi.mocked(fsp.appendFile).mockClear()
})
afterEach(async () => {
  retardMs = 0
  await attendreEcrituresJournal()
  rmSync(root, { recursive: true, force: true })
})

describe('journal de tour — écriture hors du fil principal', () => {
  it("n'appelle AUCUNE écriture bloquante pour les deltas courants (lot plein)", async () => {
    for (let i = 0; i < FLUSH_EVERY; i++) {
      appendTurnEvent(root, 'conv-gel', 'tour-1', { kind: 'delta', text: `t${i}` })
    }

    // C'est l'assertion qui garde le correctif : au RETOUR de l'émission, RIEN n'a touché le disque
    // en bloquant. Le lot n'est même pas encore soumis — le fil principal a déjà rendu la main.
    expect(vi.mocked(fs.appendFileSync)).not.toHaveBeenCalled()

    await attendreEcrituresJournal()
    // Et le lot est bien parti par la voie asynchrone, en UNE écriture.
    expect(vi.mocked(fsp.appendFile)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(fs.appendFileSync)).not.toHaveBeenCalled()
    expect(readTurnJournal(root, 'conv-gel', 'tour-1')).toHaveLength(FLUSH_EVERY)
  })

  it('rend la main tout de suite même si le disque cale 10 s (la durée du gel réel)', async () => {
    retardMs = 10_000
    vi.useFakeTimers()
    try {
      const debut = performance.now()
      for (let i = 0; i < FLUSH_EVERY * 3; i++) {
        appendTurnEvent(root, 'conv-gel', 'tour-lent', { kind: 'delta', text: `t${i}` })
      }
      const bloquageMs = performance.now() - debut

      // L'incident bloquait ~10 s par écriture. Ici le fil principal ne doit pas attendre le disque.
      expect(bloquageMs).toBeLessThan(1_000)
      expect(vi.mocked(fs.appendFileSync)).not.toHaveBeenCalled()

      // Rien n'est perdu pour autant : le tour reste relisible ENTIER pendant que le disque cale.
      expect(readTurnJournal(root, 'conv-gel', 'tour-lent')).toHaveLength(FLUSH_EVERY * 3)
    } finally {
      vi.useRealTimers()
      retardMs = 0
    }
  })

  // Entrée qui ferait échouer une fausse correction : un tour dont le delta est déjà posé, puis `done`.
  // L'ancien code pose `done` par `appendFileSync` dans le tour de boucle de l'appel ; une façade
  // (`Promise.resolve().then(() => appendFileSync(…))`) aussi : l'un et l'autre laissent un nom synchrone.
  it('pose la CLÔTURE du tour sans aucun appel disque bloquant, en rendant la main à la boucle', async () => {
    appendTurnEvent(root, 'conv-gel', 'tour-2', { kind: 'delta', text: 'a' })
    await attendreEcrituresJournal() // les clôtures du disque prélues (le delta, lui, attend en tampon)

    const { tours } = await sousLaBoucle(async () => {
      appendTurnEvent(root, 'conv-gel', 'tour-2', { kind: 'done' })
      await attendreEcrituresJournal()
    })

    expect(disque.synchrones).toEqual([])
    expect(disque.asynchrones).toBeGreaterThan(0)
    expect(tours).toBeGreaterThan(0)
    expect(disque.maxParTour).toBeLessThanOrEqual(2)
    // Relu par le module (le disque seul, rien n'est plus en mémoire) : pas d'échappement à écrire.
    const surDisque = fs.readFileSync(turnJournalPath(root, 'conv-gel', 'tour-2'), 'utf8')
    expect(surDisque.indexOf('"kind":"delta"')).toBeGreaterThanOrEqual(0)
    expect(surDisque.indexOf('"kind":"done"')).toBeGreaterThan(surDisque.indexOf('"kind":"delta"'))
  })

  it("une clôture EN ROUTE est déjà là pour l'inventaire, et l'arrêt de l'app la pose en bloquant", () => {
    retardMs = 300
    appendTurnEvent(root, 'conv-gel', 'tour-4', { kind: 'delta', text: 'a' })
    appendTurnEvent(root, 'conv-gel', 'tour-4', { kind: 'done' })

    // Le disque cale : la clôture n'y est pas encore, mais le tour n'est jamais « inachevé ».
    expect(isTurnFinished(readTurnJournal(root, 'conv-gel', 'tour-4'))).toBe(true)
    expect(listUnfinishedTurns(root).map((tour) => tour.turnId)).not.toContain('tour-4')
    expect(vi.mocked(fs.appendFileSync)).not.toHaveBeenCalled()

    // Jumeau accepté : l'arrêt de l'app reste SYNCHRONE, la clôture est sur le disque au retour.
    flushAllTurnJournals()
    expect(vi.mocked(fs.appendFileSync)).toHaveBeenCalledTimes(1)
    expect(fs.readFileSync(turnJournalPath(root, 'conv-gel', 'tour-4'), 'utf8')).toContain(
      '"kind":"done"'
    )
    retardMs = 0
  })

  it('rend le tour COMPLET et DANS L’ORDRE pendant qu’une écriture est en vol', async () => {
    retardMs = 50
    for (let i = 0; i < FLUSH_EVERY + 5; i++) {
      appendTurnEvent(root, 'conv-gel', 'tour-3', { kind: 'delta', text: `t${i}` })
    }

    // Lot déjà soumis (en vol) + 5 encore en tampon : la relecture doit voir les deux, dans l'ordre.
    const pendantLeVol = readTurnJournal(root, 'conv-gel', 'tour-3')
    expect(pendantLeVol).toHaveLength(FLUSH_EVERY + 5)
    expect(pendantLeVol.map((e) => e.text)).toEqual(
      Array.from({ length: FLUSH_EVERY + 5 }, (_, i) => `t${i}`)
    )

    await attendreEcrituresJournal()
    appendTurnEvent(root, 'conv-gel', 'tour-3', { kind: 'done' })
    const apres = readTurnJournal(root, 'conv-gel', 'tour-3')
    expect(apres).toHaveLength(FLUSH_EVERY + 6)
    expect(apres.at(-1)?.kind).toBe('done')
  })
})
