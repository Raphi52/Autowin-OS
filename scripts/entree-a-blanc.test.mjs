import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../src/main/fichiers/fs-supprimer.ts'
import { entrerLeTravailDeLaCopie, ouvrirLaCopieDeTache } from '../src/main/copies/copie-de-tache.ts'
import { entreeABlanc } from './entree-a-blanc.mjs'

/**
 * L'entrée à blanc doit annoncer ce que la porte fera (src/main/copies/copie-de-tache.ts) sans rien écrire.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : partir du HEAD de la copie au lieu de la base du fil
 * (refs/autowin/base-de-fil/<fil>) — le cas « base en avance » annonce alors un conflit que la porte ne voit pas
 * (conv-2032, 20/11/2026 : 3 conflits annoncés à tort sur app.css, demo1.mjs, README.md).
 */

const dossiers = []
afterEach(() => {
  for (const d of dossiers.splice(0)) supprimerArbre(d)
})

const ENV = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...ENV } }).trim()
const ecrire = (dossier, fichier, texte) => writeFileSync(join(dossier, fichier), texte)

/** Un dépôt avec main, une copie de fil `conv-9001` (worktree) et sa base posée sur le commit de départ. */
function depotAvecCopie() {
  const racine = mkdtempSync(join(tmpdir(), 'entree-a-blanc-test-'))
  dossiers.push(racine)
  const depot = join(racine, 'depot')
  const copie = join(racine, 'conv-9001')
  execFileSync('git', ['init', '-q', '-b', 'main', depot])
  git(depot, 'config', 'core.autocrlf', 'false')
  ecrire(depot, 'a.txt', 'un\ndeux\ntrois\n')
  ecrire(depot, 'b.txt', 'b\n')
  git(depot, 'add', '-A')
  git(depot, 'commit', '-q', '-m', 'départ')
  git(depot, 'worktree', 'add', '-q', '--detach', copie, 'main')
  git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', 'HEAD')
  return { depot, copie }
}

const commiter = (depot, fichier, texte) => {
  ecrire(depot, fichier, texte)
  git(depot, 'commit', '-q', '-am', `main : ${fichier}`)
}

describe('entrée à blanc d’une copie de fil', () => {
  it('annonce une entrée sans conflit quand main a changé un autre fichier', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'UN\ndeux\ntrois\n')
    commiter(depot, 'b.txt', 'b modifié\n')
    const avant = git(depot, 'rev-parse', 'HEAD')
    const r = entreeABlanc({ copie, depot })
    expect(r).toMatchObject({ etat: 'entrera', fichiers: ['a.txt'] })
    // Rien n'est écrit : ni main, ni le dossier partagé, ni la copie.
    expect(git(depot, 'rev-parse', 'HEAD')).toBe(avant)
    expect(git(depot, 'status', '--porcelain')).toBe('')
    expect(readFileSync(join(copie, 'a.txt'), 'utf8')).toBe('UN\ndeux\ntrois\n')
    expect(git(copie, 'status', '--porcelain')).toBe('M a.txt')
  })

  it('nomme le fichier en conflit quand main et la copie changent la même ligne', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'COPIE\ndeux\ntrois\n')
    commiter(depot, 'a.txt', 'MAIN\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'conflit', enConflit: ['a.txt'] })
  })

  it('part de la base du fil, pas du HEAD de la copie (travail déjà entré puis retouché)', () => {
    const { depot, copie } = depotAvecCopie()
    // Tour 1 : la copie ajoute une ligne, la porte la fait entrer dans main et avance la base du fil.
    ecrire(copie, 'a.txt', 'un\ndeux\ntrois\nquatre\n')
    commiter(depot, 'a.txt', 'un\ndeux\ntrois\nquatre\n')
    const arbre = git(depot, 'rev-parse', 'HEAD^{tree}')
    const passage = git(depot, 'commit-tree', arbre, '-p', 'HEAD~1', '-m', 'passage')
    git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', passage)
    // Tour 2 : la copie (HEAD toujours au départ) retouche la ligne ajoutée ; main avance ailleurs.
    ecrire(copie, 'a.txt', 'un\ndeux\ntrois\nQUATRE\n')
    commiter(depot, 'b.txt', 'b du lot voisin\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'entrera', fichiers: ['a.txt'] })
  })

  it('bloque sur un fichier visé modifié autrement dans le dossier partagé, pas s’il porte déjà le résultat', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'UN\ndeux\ntrois\n')
    ecrire(depot, 'a.txt', 'autre chose\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'bloque', bloquants: ['a.txt'] })
    ecrire(depot, 'a.txt', 'UN\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'entrera' })
  })

  it('un brouillon laissé par le tour avant sa copie ne bloque que s’il a bougé, sur le disque ou dans l’index', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(depot, 'a.txt', 'brouillon\n')
    const note = JSON.stringify({ 'a.txt': git(depot, 'hash-object', 'a.txt') })
    const message = `Base de conv-9001\n\nBrouillons-du-dossier-partage: ${note}`
    const base = git(depot, 'commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', message)
    git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', base)
    // La copie s'ouvre sur la photo du dossier partagé, brouillon compris, puis le tour le termine.
    commiter(copie, 'a.txt', 'brouillon\n')
    ecrire(copie, 'a.txt', 'brouillon terminé\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'entrera', fichiers: ['a.txt'] })
    git(depot, 'add', 'a.txt')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'bloque', bloquants: ['a.txt'] })
    git(depot, 'reset', '-q')
    ecrire(depot, 'a.txt', 'brouillon repris par un autre fil\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'bloque', bloquants: ['a.txt'] })
  })

  it('suit la copie posée sur main, comme la porte : l’ancienne base n’annonce plus de conflit', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'COPIE\ndeux\ntrois\n')
    commiter(depot, 'a.txt', 'MAIN\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'conflit' })
    // La réparation : tête de la copie sur main, les deux apports réunis.
    git(copie, 'checkout', '-q', '-f', '--detach', 'main')
    ecrire(copie, 'a.txt', 'MAIN et COPIE\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'entrera', fichiers: ['a.txt'] })
  })

  it('une tête déplacée seule, sans les fichiers de main, garde l’ancienne base', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'COPIE\ndeux\ntrois\n')
    commiter(depot, 'b.txt', 'b de main\n')
    git(copie, 'reset', '-q', '--soft', 'main')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'entrera', fichiers: ['a.txt'] })
  })

  it('un conflit n’en cache pas un autre : les fichiers non commités sont nommés avec lui', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'COPIE\ndeux\ntrois\n')
    ecrire(copie, 'b.txt', 'b de la copie\n')
    commiter(depot, 'a.txt', 'MAIN\ndeux\ntrois\n')
    ecrire(depot, 'b.txt', 'b en cours\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({
      etat: 'conflit',
      enConflit: ['a.txt'],
      bloquants: ['b.txt']
    })
  })

  it('un écart avec les seuls brouillons de la photo bloque sans se dire conflit ; main changée, c’en est un', () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(copie, 'a.txt', 'BROUILLON\ndeux\ntrois\n')
    git(copie, 'commit', '-qam', "Autowin — photo du code au début d'un tour (fil)")
    git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', git(copie, 'rev-parse', 'HEAD'))
    ecrire(depot, 'a.txt', 'BROUILLON\ndeux\ntrois\n')
    ecrire(copie, 'a.txt', 'BROUILLON et COPIE\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({
      etat: 'bloque',
      bloquants: ['a.txt'],
      raison: expect.stringContaining('main n’a rien changé')
    })
    commiter(depot, 'a.txt', 'MAIN\ndeux\ntrois\n')
    ecrire(depot, 'a.txt', 'EN COURS\ndeux\ntrois\n')
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'conflit', enConflit: ['a.txt'] })
  })

  it('bloque sans base posée, et ne voit rien à entrer dans une copie identique à sa base', () => {
    const { depot, copie } = depotAvecCopie()
    expect(entreeABlanc({ copie, depot })).toMatchObject({ etat: 'rien-a-entrer' })
    expect(entreeABlanc({ copie, depot, fil: 'conv-0000' })).toMatchObject({ etat: 'bloque' })
  })
})

/**
 * « Code 0 » ne valait que pour la fusion : un travail annoncé comme prêt a été refusé juste après pour un test
 * rouge. `--tests` rejoue le contrôle de l'app, par son propre code, sur un dépôt qui déclare sa suite.
 */
describe('entrée à blanc avec --tests', () => {
  const SCRIPT = fileURLToPath(new URL('./entree-a-blanc.mjs', import.meta.url))
  const lancer = (...args) => {
    const r = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
    return { code: r.status, sortie: r.stdout + r.stderr }
  }
  const depotAvecSuite = () => {
    const { depot, copie } = depotAvecCopie()
    ecrire(depot, 'package.json', JSON.stringify({ scripts: { test: 'node suite.cjs' } }))
    ecrire(depot, 'suite.cjs', "process.exit(require('fs').readFileSync('a.txt', 'utf8').includes('ROUGE') ? 1 : 0)\n")
    git(depot, 'add', '-A')
    git(depot, 'commit', '-q', '-m', 'suite')
    git(copie, 'checkout', '-q', '--detach', 'main')
    git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', 'main')
    return { depot, copie }
  }

  it('une suite rouge refuse, là où la fusion seule disait oui', () => {
    const { depot, copie } = depotAvecSuite()
    ecrire(copie, 'a.txt', 'ROUGE\n')
    const sans = lancer(copie, '--depot', depot)
    expect(sans.code).toBe(0)
    expect(sans.sortie).toContain('tests NON joués')
    const avec = lancer('--tests', copie, '--depot', depot)
    expect(avec.sortie).toContain('CONTRÔLE REFUSÉ')
    expect(avec.code).toBe(4)
    // La copie propre du contrôle est refermée, et celle du fil n'a pas bougé.
    expect(git(depot, 'worktree', 'list').split('\n')).toHaveLength(2)
    expect(readFileSync(join(copie, 'a.txt'), 'utf8')).toBe('ROUGE\n')
  }, 120_000)

  it('nomme les suites vitest en échec, pas seulement leur nombre', () => {
    const { depot, copie } = depotAvecSuite()
    ecrire(depot, 'package.json', JSON.stringify({ scripts: { test: 'vitest run' } }))
    ecrire(depot, '.gitignore', 'node_modules\n')
    const suite = (attendu) => `import { expect, it } from 'vitest'\nit('compte', () => expect(1 + 1).toBe(${attendu}))\n`
    ecrire(depot, 'compte.test.mjs', suite(2))
    symlinkSync(join(fileURLToPath(new URL('..', import.meta.url)), 'node_modules'), join(depot, 'node_modules'), 'junction')
    git(depot, 'add', '-A')
    git(depot, 'commit', '-q', '-m', 'vitest')
    git(copie, 'checkout', '-q', '--detach', 'main')
    git(depot, 'update-ref', 'refs/autowin/base-de-fil/conv-9001', 'main')
    ecrire(copie, 'compte.test.mjs', suite(3))
    const avec = lancer(copie, '--tests', '--depot', depot)
    unlinkSync(join(depot, 'node_modules')) // la jonction d'abord : le ménage ne doit pas la suivre
    expect(avec.sortie).toMatch(/CONTRÔLE REFUSÉ : .* — compte\.test\.mjs/u)
    expect(avec.code).toBe(4)
  }, 180_000)

  it('une suite verte laisse entrer', () => {
    const { depot, copie } = depotAvecSuite()
    ecrire(copie, 'a.txt', 'vert\n')
    const avec = lancer(copie, '--tests', '--depot', depot)
    expect(avec.sortie).toContain('CONTRÔLE VERT')
    expect(avec.code).toBe(0)
  }, 120_000)

  // Une feuille générée refaite dans la copie est périmée dès que main change ses sources : verte seule, rouge réunie.
  it('juge la réunion avec main, pas la copie en retard : verte seule, rouge une fois réunie', () => {
    const { depot, copie } = depotAvecSuite()
    ecrire(copie, 'a.txt', 'vert\n')
    commiter(depot, 'suite.cjs', "process.exit(require('fs').readFileSync('a.txt', 'utf8').includes('vert') ? 1 : 0)\n")
    const avec = lancer(copie, '--tests', '--depot', depot)
    expect(avec.sortie).toContain('CONTRÔLE REFUSÉ')
    expect(avec.code).toBe(4)
    expect(git(depot, 'worktree', 'list').split('\n')).toHaveLength(2)
    expect(git(depot, 'status', '--porcelain')).toBe('')
  }, 120_000)
})

/**
 * La règle de la porte est recopiée dans le script : elle a changé seule une fois, et l'essai a annoncé des blocages
 * que l'app n'opposait pas. Ici la vraie porte ouvre la copie, l'essai se prononce, puis la porte tranche.
 */
describe('même verdict que la porte, sur un brouillon laissé avant l’ouverture de la copie', () => {
  it.each([
    ['intact', undefined, 'entrera'],
    ['repris par un autre fil', 'un\nAUTRE FIL\ntrois\n', 'bloque']
  ])('brouillon %s', async (_nom, retouche, attendu) => {
    const { depot } = depotAvecCopie()
    const fil = { dossierDeDonnees: join(depot, '..', 'donnees'), depot, tache: 'conv-9002', sansDistant: true }
    ecrire(depot, 'a.txt', 'un\nBROUILLON\ntrois\n')
    // Ce fil est le seul actif : tout ce qui a changé depuis le début de son tour est de lui.
    const attribuer = async (chemins) => ({ duFil: [...chemins], douteux: [] })
    const ouverture = await ouvrirLaCopieDeTache({
      ...fil,
      enPleinTour: { salesAuDebut: [], attribuer }
    })
    expect(ouverture).toMatchObject({ ok: true, repris: ['a.txt'] })
    ecrire(ouverture.chemin, 'a.txt', 'un\nFINAL\ntrois\n')
    if (retouche) ecrire(depot, 'a.txt', retouche)

    expect(entreeABlanc({ copie: ouverture.chemin, fil: fil.tache, depot }).etat).toBe(attendu)
    expect((await entrerLeTravailDeLaCopie(fil)).ok).toBe(attendu === 'entrera')
  }, 60_000)
})
