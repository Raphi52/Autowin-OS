import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { TraceLedger } from './ledger'

/*
 * COMPTEUR DES APPELS DISQUE, armé seulement pendant une mesure (modèle :
 * src/main/store/historique-cli-copie.test.ts). Un appel synchrone est noté par son nom ; tout appel,
 * synchrone ou non, compte aussi dans le tour de boucle où il part (`depuisLeTour`, remis à zéro à
 * chaque tour `setImmediate`). `lire` relit le disque SANS être compté : le test attend la ligne par
 * lui, et ne dépend donc d'aucune fonction du module mesuré. `retardMs` simule un disque qui cale.
 */
const disque = vi.hoisted(() => ({
  actif: false,
  synchrones: [] as string[],
  asynchrones: 0,
  depuisLeTour: 0,
  maxParTour: 0,
  retardMs: 0,
  lire: undefined as unknown as (chemin: string, encodage: 'utf8') => string
}))
function noterAppel(nom: string | undefined): void {
  if (!disque.actif) return
  if (nom) disque.synchrones.push(nom)
  else disque.asynchrones += 1
  disque.depuisLeTour += 1
  disque.maxParTour = Math.max(disque.maxParTour, disque.depuisLeTour)
}
vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  disque.lire = reel.readFileSync as typeof disque.lire
  const comptees = Object.fromEntries(
    (
      [
        'appendFileSync',
        'writeFileSync',
        'existsSync',
        'mkdirSync',
        'openSync',
        'readSync',
        'fstatSync',
        'readdirSync',
        'readFileSync'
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
  return {
    ...reel,
    mkdir: (async (...args: Parameters<typeof reel.mkdir>) => {
      noterAppel(undefined)
      return reel.mkdir(...args)
    }) as typeof reel.mkdir,
    appendFile: async (...args: Parameters<typeof reel.appendFile>) => {
      noterAppel(undefined)
      if (disque.retardMs > 0) await new Promise((fin) => setTimeout(fin, disque.retardMs))
      return reel.appendFile(...args)
    }
  }
})

/**
 * Lance `travail` en faisant tourner la boucle d'événements à côté (phase `setImmediate`), le compteur
 * armé. Rend le nombre de tours : zéro tour = le travail n'a jamais rendu la main.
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

const fichierDuJour = (racine: string): string =>
  join(racine, `trace-${new Date().toISOString().slice(0, 10)}.jsonl`)

/** Saut de ligne sans sequence d'echappement : cinq fois dans cette session un `\n` injecte a ete
 * transforme en vrai retour a la ligne, cassant la source. */
const SAUT = String.fromCharCode(10)

const dir = mkdtempSync(join(tmpdir(), 'aos-ledger-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('TraceLedger — traçage append-only des agents in-app', () => {
  it('append puis relit (du plus récent au plus ancien)', async () => {
    const l = new TraceLedger(dir)
    l.append({ source: 'bus', name: 'navigate', detail: '{"tab":"memory"}', ok: true })
    l.append({ source: 'bus', name: 'create_conversation', ok: true })
    l.append({ source: 'orchestrate', name: 'judge', detail: 'judge codex' })
    const r = l.recent(10)
    expect(r).toHaveLength(3)
    expect(r[0].name).toBe('judge') // le plus récent d'abord
    expect(r[2]).toMatchObject({ source: 'bus', name: 'navigate', ok: true })
    // Posées sur le disque : une AUTRE instance (le test suivant) les relit.
    await l.attendreEcritures()
    expect(l.recent(10).map((e) => e.name)).toEqual(r.map((e) => e.name))
  })

  it('cap n respecté', () => {
    const l = new TraceLedger(dir)
    expect(l.recent(2)).toHaveLength(2)
  })

  it('dossier vide/absent → liste vide, append ne jette jamais', () => {
    const l = new TraceLedger(join(dir, 'sub-nexiste-pas'))
    expect(l.recent()).toEqual([])
    expect(() => l.append({ source: 'pilot', name: 'x' })).not.toThrow()
    expect(l.recent()).toHaveLength(1) // relue avant même d'être posée
  })
})

/**
 * DEUX CANDIDATS DU SCOUT DE L'APP (2026-08-19, scores 86 et 65), confirmés par son juge
 * (« ledger entier dans ledger.ts:59 », « erreurs de ledger silencieuses dans ledger.ts:27-39 »)
 * puis vérifiés dans le code.
 *
 * 86 — `recent(n)` lisait le fichier ENTIER pour n'en garder que les n dernières lignes. Sur une
 *      journée chargée, le diagnostic devenait la chose la plus coûteuse de la session. La lecture
 *      part désormais de la FIN, avec un budget d'octets.
 *
 * 65 — tout échec était avalé : dossier absent, disque plein, permission refusée, ligne corrompue.
 *      Le système de traces pouvait être totalement mort sans que rien ne le dise — et un ledger
 *      muet se lit comme un ledger vide, c'est-à-dire comme « rien ne s'est passé ». Les échecs sont
 *      maintenant COMPTÉS et lisibles, sans jamais casser l'action tracée.
 */
describe('TraceLedger — bornes et santé, candidats du scout interne', () => {
  it('86 — relit la QUEUE, pas le fichier entier', () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-queue-'))
    try {
      const l = new TraceLedger(local)
      // Fichier ecrit d'un bloc : 4000 `append` successifs prennent ~50 s (une ecriture sync par
      // appel) et ce test mesure la RELECTURE, pas le debit d'ecriture.
      const jour = new Date().toISOString().slice(0, 10)
      const lignes = Array.from({ length: 4000 }, (_, i) =>
        JSON.stringify({
          ts: new Date(1_787_000_000_000 + i).toISOString(),
          source: 'bus',
          name: `evt-${i}`,
          ok: true
        })
      )
      mkdirSync(local, { recursive: true })
      writeFileSync(join(local, `trace-${jour}.jsonl`), lignes.join(SAUT) + SAUT, 'utf8')
      const r = l.recent(5)
      expect(r.map((e) => e.name)).toEqual([
        'evt-3999',
        'evt-3998',
        'evt-3997',
        'evt-3996',
        'evt-3995'
      ])
      const sante = l.sante()
      expect(sante.octetsLus).toBeGreaterThan(0)
      // Le fichier pèse plus de 200 Ko ; une relecture de 5 événements ne doit pas tout charger.
      expect(sante.octetsLus).toBeLessThan(60_000)
    } finally {
      rmSync(local, { recursive: true, force: true })
    }
  })

  it('86 — une ligne coupée par le début de la fenêtre n’est pas rendue à moitié', () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-coupe-'))
    try {
      const l = new TraceLedger(local)
      const jour = new Date().toISOString().slice(0, 10)
      const lignes = Array.from({ length: 500 }, (_, i) =>
        JSON.stringify({
          ts: new Date(1_787_000_000_000 + i).toISOString(),
          source: 'bus',
          name: `e${i}`,
          detail: 'x'.repeat(120),
          ok: true
        })
      )
      mkdirSync(local, { recursive: true })
      writeFileSync(join(local, `trace-${jour}.jsonl`), lignes.join(SAUT) + SAUT, 'utf8')
      const r = l.recent(3)
      expect(r).toHaveLength(3)
      expect(r.every((e) => typeof e.name === 'string' && e.name.startsWith('e'))).toBe(true)
      expect(l.sante().lignesCorrompues).toBe(0)
    } finally {
      rmSync(local, { recursive: true, force: true })
    }
  })

  it('65 — un échec d’écriture est compté et nommé, sans jeter', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'aos-ledger-ko-'))
    try {
      // Le « dossier » du ledger est en réalité un FICHIER : `mkdir` échouera.
      const occupe = join(parent, 'occupe')
      writeFileSync(occupe, 'pas un dossier', 'utf8')
      const l = new TraceLedger(join(occupe, 'trace'))
      expect(() => l.append({ source: 'bus', name: 'navigate', ok: true })).not.toThrow()
      await l.attendreEcritures()
      const sante = l.sante()
      // UN échec par événement que le disque refuse, comme quand l'écriture était bloquante.
      expect(sante.ecrituresEchouees).toBe(1)
      expect(sante.derniereErreur).toBeTruthy()
      expect(sante.enBonneSante).toBe(false)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  it('65 — une ligne corrompue est comptée, les autres restent lues', () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-corrompu-'))
    try {
      const l = new TraceLedger(local)
      l.append({ source: 'bus', name: 'avant', ok: true })
      const jour = new Date().toISOString().slice(0, 10)
      appendFileSync(join(local, `trace-${jour}.jsonl`), '{ceci n est pas du json}\n', 'utf8')
      l.append({ source: 'bus', name: 'apres', ok: true })
      expect(l.recent(10).map((e) => e.name)).toEqual(['apres', 'avant'])
      expect(l.sante().lignesCorrompues).toBe(1)
      expect(l.sante().enBonneSante).toBe(false)
    } finally {
      rmSync(local, { recursive: true, force: true })
    }
  })

  it('CONTRE-EXEMPLE — en marche normale, la santé est vierge', () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-ok-'))
    try {
      const l = new TraceLedger(local)
      l.append({ source: 'pilot', name: 'x', ok: true })
      expect(l.recent(10)).toHaveLength(1)
      expect(l.sante()).toMatchObject({
        ecrituresEchouees: 0,
        lecturesEchouees: 0,
        lignesCorrompues: 0,
        enBonneSante: true
      })
    } finally {
      rmSync(local, { recursive: true, force: true })
    }
  })
})

/**
 * GEL MESURÉ (`gels.jsonl`, 27/11 12:40) : un `appendFileSync` de ce journal a figé la fenêtre 3,4 s,
 * appelé par `bus.trace` (src/main/index.ts) — une ligne pour CHAQUE commande du bus.
 */
describe('TraceLedger — écrire sans tenir le fil principal', () => {
  // Entrée qui ferait échouer une fausse correction : UN `append` sur un dossier déjà là. L'ancien
  // code le pose par `existsSync` + `appendFileSync` dans le tour de boucle de l'appel ; une façade
  // (`queueMicrotask(() => appendFileSync(…))`) aussi : l'un et l'autre laissent un nom synchrone.
  it('append ne fait AUCUN appel disque bloquant, et la ligne arrive sur le disque', async () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-horsfil-'))
    try {
      const l = new TraceLedger(local)
      const { tours } = await sousLaBoucle(async () => {
        l.append({ source: 'bus', name: 'navigate', ok: true })
        await attendreQue(() => {
          try {
            return disque.lire(fichierDuJour(local), 'utf8').includes('"navigate"')
          } catch {
            return false // pas encore créé
          }
        })
      })
      expect(disque.synchrones).toEqual([])
      expect(disque.asynchrones).toBeGreaterThan(0)
      expect(tours).toBeGreaterThan(0)
      expect(disque.maxParTour).toBeLessThanOrEqual(2)
    } finally {
      rmSync(local, { recursive: true, force: true })
    }
  })

  it('garde l’ORDRE des lignes quand les événements arrivent pendant une écriture lente', async () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-ordre-'))
    disque.retardMs = 20
    try {
      const l = new TraceLedger(local)
      for (let i = 0; i < 30; i += 1) {
        l.append({ source: 'bus', name: `e${i}`, ok: true })
        if (i % 7 === 0) await new Promise((fin) => setTimeout(fin, 5))
      }
      // Relu AVANT d'être posé : les lignes en route font partie du journal.
      expect(l.recent(30).map((e) => e.name)).toEqual(
        Array.from({ length: 30 }, (_, i) => `e${29 - i}`)
      )
      await l.attendreEcritures()
      const noms = disque
        .lire(fichierDuJour(local), 'utf8')
        .split(SAUT)
        .filter((ligne) => ligne.trim())
        .map((ligne) => (JSON.parse(ligne) as { name: string }).name)
      expect(noms).toEqual(Array.from({ length: 30 }, (_, i) => `e${i}`))
      expect(l.sante().ecrituresEchouees).toBe(0)
    } finally {
      disque.retardMs = 0
      rmSync(local, { recursive: true, force: true })
    }
  })

  it('chaque événement refusé par le disque compte un échec, même écrit par lot', async () => {
    const parent = mkdtempSync(join(tmpdir(), 'aos-ledger-ko-lot-'))
    try {
      const occupe = join(parent, 'occupe')
      writeFileSync(occupe, 'pas un dossier', 'utf8')
      const l = new TraceLedger(join(occupe, 'trace'))
      for (let i = 0; i < 3; i += 1) l.append({ source: 'bus', name: `e${i}` })
      await l.attendreEcritures()
      expect(l.sante().ecrituresEchouees).toBe(3)
    } finally {
      rmSync(parent, { recursive: true, force: true })
    }
  })

  // Jumeau accepté, même borne de l'autre côté : à l'ARRÊT de l'app, ce qui attend part en bloquant.
  it('flushSync (arrêt de l’app) pose en bloquant ce qui n’est pas encore sur le disque', async () => {
    const local = mkdtempSync(join(tmpdir(), 'aos-ledger-arret-'))
    disque.retardMs = 300
    try {
      const l = new TraceLedger(local)
      l.append({ source: 'bus', name: 'derniere', ok: true })
      Object.assign(disque, { synchrones: [] })
      disque.actif = true
      l.flushSync()
      disque.actif = false
      expect(disque.synchrones).toContain('appendFileSync')
      expect(disque.lire(fichierDuJour(local), 'utf8')).toContain('"derniere"')
      await l.attendreEcritures()
    } finally {
      disque.actif = false
      disque.retardMs = 0
      rmSync(local, { recursive: true, force: true })
    }
  })
})
