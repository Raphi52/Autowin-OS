import { describe, expect, it } from 'vitest'
import {
  creeDepotOuLien,
  estSurveille,
  fautes,
  fautesDuDepot,
  fichiersDuDepot,
  lignesFautives,
  messageDeRefus
} from './suppressions-recursives.mjs'

/**
 * Aucun `rmSync` récursif là où il casse : sous l'Electron de l'app, il s'arrête en EPERM sur un fichier en
 * lecture seule (git en crée partout) et vide la cible d'une jonction, donc parfois le vrai `node_modules`.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : ajouter `rmSync(dossier, { recursive: true })` à un fichier de
 * `src/main`, ou à un test qui crée un dépôt git.
 */

const PRODUIT = 'src/main/neuf.ts'
const TEST = 'src/main/neuf.test.ts'
const IMPORT = "import { rmSync, rmdirSync } from 'node:fs'\n"
const DEPOT = "execFileSync('git', ['init', '-b', 'main'], { cwd })\n"
const MENAGE = 'rmSync(dossier, { recursive: true, force: true })\n'
const lire = (textes) => (chemin) => textes[chemin]

describe('ce qui compte comme une suppression récursive', () => {
  it.each([
    ['rmSync(dossier, { recursive: true })'],
    ['rmSync(dossier, { recursive: true, force: true, maxRetries: 5 })'],
    ['rmdirSync(dossier, { recursive: true })'],
    ['rmSync(dossier, options)'],
    ["import * as fs from 'node:fs'\nfs.rmSync(dossier, { recursive: true })"],
    ["import { rmSync as effacer } from 'node:fs'\neffacer(dossier, { recursive: true })"]
  ])('voit %s', (code) => {
    expect(lignesFautives(`${IMPORT}${code}\n`, PRODUIT)).toHaveLength(1)
  })

  it.each([
    ['rmSync(fichier)'],
    ['rmSync(fichier, { force: true })'],
    ['rmSync(fichier, { recursive: false })'],
    ['rmdirSync(dossierVide)'],
    ['// ancien ménage : rmSync(dossier, { recursive: true })'],
    ["const texte = 'rmSync(dossier, { recursive: true })'"],
    ["import { rm } from 'node:fs/promises'\nawait rm(dossier, { recursive: true, force: true })"],
    ['supprimerArbre(dossier)']
  ])('laisse %s', (code) => {
    expect(lignesFautives(`${IMPORT}${code}\n`, PRODUIT)).toEqual([])
  })
})

describe('un test est visé quand il crée un dépôt git ou un lien', () => {
  it.each([
    [DEPOT],
    ["git(depot, 'worktree', 'add', copie)\n"],
    ["execSync('git init')\n"],
    ["symlinkSync(cible, lien, 'junction')\n"]
  ])('voit %s', (code) => {
    expect(creeDepotOuLien(code, TEST)).toBe(true)
  })

  it.each([
    ["const evenement = { type: 'system', subtype: 'init' }\n"],
    ["chercher({ query: 'worktree' })\n"],
    ['mkdirSync(dossier)\n']
  ])('laisse %s', (code) => {
    expect(creeDepotOuLien(code, TEST)).toBe(false)
  })

  it('refuse le ménage récursif du test qui crée un dépôt, pas celui du test qui n’en crée pas', () => {
    const avecDepot = lire({ [TEST]: IMPORT + DEPOT + MENAGE })
    const sansDepot = lire({ [TEST]: IMPORT + MENAGE })
    expect(fautes([TEST], avecDepot)).toHaveLength(1)
    expect(fautes([TEST], sansDepot)).toEqual([])
  })

  it('voit le dépôt créé par une aide que le test importe', () => {
    const aide = 'src/main/neuf.test-helpers.ts'
    const textes = {
      [aide]: `export const creer = (cwd) => ${DEPOT}`,
      [TEST]: `import { creer } from './neuf.test-helpers'\n${IMPORT}creer(dossier)\n${MENAGE}`
    }
    expect(fautes([aide, TEST], lire(textes)).map((faute) => faute.chemin)).toEqual([TEST])
  })
})

describe('le processus principal est visé sans condition', () => {
  it('refuse un ménage récursif, accepte la suppression sûre', () => {
    expect(fautes([PRODUIT], lire({ [PRODUIT]: IMPORT + MENAGE }))).toHaveLength(1)
    expect(fautes([PRODUIT], lire({ [PRODUIT]: 'supprimerArbre(dossier)\n' }))).toEqual([])
  })

  it('ne regarde ni la documentation ni les données', () => {
    expect(estSurveille(PRODUIT)).toBe(true)
    expect(estSurveille(TEST)).toBe(true)
    expect(estSurveille('AGENTS.md')).toBe(false)
  })
})

describe('le dépôt', () => {
  it('le contrôle lit bien les fichiers du dépôt', () => {
    // Sans ce cas, une liste de fichiers vide rendrait le suivant vert sans rien contrôler.
    expect(fichiersDuDepot().filter(estSurveille).length).toBeGreaterThanOrEqual(1000)
  })

  it('ne contient aucune suppression récursive dangereuse', () => {
    const trouvees = fautesDuDepot()
    expect(trouvees, messageDeRefus(trouvees)).toEqual([])
  })

  it('le refus nomme le fichier et la fonction à employer', () => {
    const texte = messageDeRefus(fautes([PRODUIT], lire({ [PRODUIT]: IMPORT + MENAGE })))
    expect(texte).toContain(PRODUIT)
    expect(texte).toContain('supprimerArbre')
  })
})
