import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ATTENTE_MAX_MS,
  FILE_DU_TYPAGE,
  attenteDansLaSortie,
  attenteDeLaCommande,
  combienDevant,
  lireLaFile,
  prendreUnePlace
} from './places-de-tests.mjs'

const MODULE = pathToFileURL(resolve(import.meta.dirname, 'places-de-tests.mjs')).href

let racine
let dossier
let tuyau
const enfants = []

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'places-de-tests-'))
  dossier = join(racine, 'places')
  // Jamais les vraies places du poste : ce test tourne lui-même sous l'une d'elles.
  tuyau = `\\\\.\\pipe\\essai-places-${process.pid}-${Math.random().toString(36).slice(2)}-`
})
afterEach(() => {
  for (const enfant of enfants.splice(0)) enfant.kill('SIGKILL')
  rmSync(racine, { recursive: true, force: true })
})

const demander = (plus = {}) =>
  prendreUnePlace({ env: {}, dossier, tuyau, dire: () => {}, ...plus })

/** Un vrai processus qui prend une place, écrit `drapeau`, puis la garde jusqu'à sa mort. */
function processusQuiTient(drapeau) {
  const source = `
    import { writeFileSync } from 'node:fs'
    import { prendreUnePlace } from ${JSON.stringify(MODULE)}
    await prendreUnePlace(${JSON.stringify({ env: {}, dossier, tuyau })})
    writeFileSync(${JSON.stringify(drapeau)}, 'prise')
    setInterval(() => {}, 1000)`
  const fichier = `${drapeau}.mjs`
  writeFileSync(fichier, source)
  const enfant = spawn(process.execPath, [fichier], { stdio: 'ignore', windowsHide: true })
  enfants.push(enfant)
  return enfant
}

async function attendre(condition, delaiMs = 60_000) {
  const fin = Date.now() + delaiMs
  while (!condition()) {
    if (Date.now() > fin) throw new Error('condition jamais remplie')
    await new Promise((r) => setTimeout(r, 50))
  }
}

describe('ordre d’arrivée', () => {
  const fiche = (id, place) => ({ id, place })

  it('compte ceux qui attendent depuis plus longtemps, pas ceux qui tournent déjà', () => {
    const file = [fiche('a', 1), fiche('b'), fiche('c'), fiche('d')]
    expect(combienDevant('b', file)).toBe(0)
    expect(combienDevant('c', file)).toBe(1)
    expect(combienDevant('d', file)).toBe(2)
  })

  it('une fiche perdue n’empêche pas de partir', () => {
    expect(combienDevant('absente', [fiche('a')])).toBe(0)
  })
})

describe('sorties de l’attente', () => {
  it('compte l’attente en cours et les attentes finies d’une même commande', () => {
    const enCours = "[places de tests] en attente d'une place depuis 1 min [60000 ms]"
    const finie = "[places de tests] départ après 1 min 5 s d'attente [65000 ms]"
    expect(attenteDansLaSortie('✓ a.test.ts')).toBe(0)
    expect(attenteDansLaSortie(enCours)).toBe(90_000)
    expect(attenteDansLaSortie(`${enCours}\n${finie}\n✓ a.test.ts`)).toBe(65_000)
    expect(attenteDansLaSortie(`${finie}\n${finie}`)).toBe(130_000)
  })
})

describe.runIf(process.platform === 'win32')('places réelles', { timeout: 90_000 }, () => {
  it('la file d’une seule place (typage) fait passer un lancement à la fois, sans prendre celles des tests', async () => {
    expect(FILE_DU_TYPAGE.places).toBe(1)
    const tests = [await demander(), await demander()]
    const typage = { dossier: join(dossier, 'typage'), tuyau: `${tuyau}typage-`, places: 1 }
    const premier = await demander(typage)
    expect(premier.place).toBe(1)
    let parti = false
    const second = demander(typage).then((place) => {
      parti = true
      return place
    })
    await new Promise((r) => setTimeout(r, 1_200))
    expect(parti).toBe(false)
    await premier.liberer()
    expect((await second).place).toBe(1)
    for (const prise of [...tests, await second]) await prise.liberer()
  })

  it('deux lancements passent, le troisième attend, le dit, et part dès qu’une place se libère', async () => {
    const prises = [await demander(), await demander()]
    expect(prises.map((p) => p.place).sort()).toEqual([1, 2])

    const dits = []
    let partie = false
    const troisieme = demander({ dire: (t) => dits.push(t) }).then((p) => ((partie = true), p))
    await attendre(() => dits.length > 0)
    expect(dits[0]).toContain("en attente d'une place")
    expect(partie).toBe(false)

    const rendue = prises[0].place
    await prises[0].liberer()
    const derniere = await troisieme
    expect(derniere.place).toBe(rendue)
    expect(attenteDansLaSortie(dits.join('\n'))).toBe(Math.round(derniere.attenteMs))
    for (const p of [prises[1], derniere]) await p.liberer()
    expect(lireLaFile(dossier)).toEqual([])
  })

  it('un autre processus tué de force rend sa place', async () => {
    const drapeau = join(racine, 'pris')
    const enfant = processusQuiTient(drapeau)
    await attendre(() => existsSync(drapeau))

    const env = { AUTOWIN_PLACES_DE_TESTS: '1' }
    const suivante = demander({ env })
    await attendre(() => lireLaFile(dossier).some((f) => !f.place))
    enfant.kill('SIGKILL')
    const prise = await suivante
    expect(prise.place).toBe(1)
    await prise.liberer()
  })

  it('huit processus à la fois : jamais plus de deux en place', async () => {
    const drapeaux = Array.from({ length: 8 }, (_, i) => join(racine, `p${i}`))
    const lances = drapeaux.map((d) => ({ d, enfant: processusQuiTient(d) }))
    const restants = new Set(lances)
    let finis = 0
    while (restants.size) {
      await attendre(() => [...restants].some(({ d }) => existsSync(d)))
      await new Promise((r) => setTimeout(r, 700)) // laisse à un intrus le temps de se montrer
      const enPlace = [...restants].filter(({ d }) => existsSync(d))
      expect(enPlace.length).toBeLessThanOrEqual(2)
      for (const lance of enPlace) {
        lance.enfant.kill('SIGKILL')
        restants.delete(lance)
        finis++
      }
    }
    expect(finis).toBe(8)
  })

  it('part sans place après l’attente maximale, et le dit', async () => {
    const env = { AUTOWIN_PLACES_DE_TESTS: '1' }
    const seule = await demander({ env: { ...env } })
    const dits = []
    const pressee = await demander({
      env: { ...env },
      attenteMaxMs: 300,
      dire: (t) => dits.push(t)
    })
    expect(pressee.place).toBeUndefined()
    expect(dits.at(-1)).toContain('sans place')
    await pressee.liberer()
    await seule.liberer()
  })

  it('un lancement né d’un test qui tient déjà une place n’attend pas la sienne', async () => {
    const env = { AUTOWIN_PLACES_DE_TESTS: '1' }
    const parent = await demander({ env })
    const enfant = await demander({ env })
    expect(enfant.place).toBeUndefined()
    await parent.liberer()
    const suivant = await demander({ env })
    expect(suivant.place).toBe(1)
    await suivant.liberer()
  })

  it('0 éteint la file', async () => {
    await demander({ env: { AUTOWIN_PLACES_DE_TESTS: '0' } })
    expect(existsSync(dossier)).toBe(false)
  })
})

describe('fiches', () => {
  const poser = (nom, contenu) => {
    mkdirSync(dossier, { recursive: true })
    writeFileSync(join(dossier, nom), JSON.stringify(contenu))
  }
  const maintenant = 10_000_000_000

  it('retire celle d’un processus mort et l’attente oubliée, garde les vivantes', () => {
    poser('mort.json', { pid: 2 ** 30, depuis: maintenant })
    poser('oubliee.json', { pid: process.pid, depuis: maintenant - ATTENTE_MAX_MS - 120_000 })
    poser('vive.json', { pid: process.pid, depuis: maintenant })
    expect(lireLaFile(dossier, maintenant).map((f) => f.id)).toEqual(['vive.json'])
    expect(existsSync(join(dossier, 'mort.json'))).toBe(false)
  })

  it('dit à la commande son rang, et rien à celle qui n’attend pas', () => {
    const vive = { pid: process.pid, cibles: ['src/main/store'] }
    poser('1.json', { ...vive, depuis: maintenant - 90_000, fil: 'conv-1' })
    poser('2.json', { ...vive, depuis: maintenant - 60_000, fil: 'conv-2' })
    poser('3.json', { ...vive, depuis: maintenant - 50_000, fil: 'conv-3', place: 2 })
    poser('4.json', { ...vive, depuis: maintenant - 40_000, fil: 'conv-4', cibles: [] })
    const lire = (fil, commande) => attenteDeLaCommande(fil, commande, dossier, maintenant)
    const commande = 'npx vitest run src/main/store'
    expect(lire('conv-2', commande)).toBe(
      "en attente d'une place de test depuis 1 min (2 sur 3 dans la file)"
    )
    expect(lire('conv-3', commande)).toBeNull()
    expect(lire(undefined, commande)).toBeNull()
    // Un petit test du même fil tourne pendant que le gros attend : la ligne ne se trompe pas de commande.
    expect(lire('conv-2', 'npx vitest run src/a.test.ts')).toBeNull()
    expect(lire('conv-4', 'npm run test:unit')).toContain('3 sur 3')
    expect(lire('conv-4', 'npx vitest run src/a.test.ts')).toBeNull()
  })
})

describe('branchement', () => {
  const lire = (chemin) => readFileSync(resolve(import.meta.dirname, '..', chemin), 'utf8')

  it('la configuration des tests passe par la file', () => {
    expect(lire('vitest.config.ts')).toContain("'./tests/place-de-tests.ts'")
  })
})
