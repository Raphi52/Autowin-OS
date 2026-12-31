import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { DETAIL_RUN_SUSPENDU, RunWorktreeCoordinator } from './run-worktree-coordinator'
import { WorktreeManager } from './worktree-manager'
import { git, nettoyerRacines, racineDe, roots, tempRepo } from './worktree-manager.test-helpers'
import { WorktreeRunStateStore } from './worktree-run-state'

// De vrais processus git : le budget par défaut (5 s) mesurerait la charge du poste, pas un blocage.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 })

/**
 * LE CYCLE D'UNE COPIE, DE BOUT EN BOUT, À CÔTÉ DU TRAVAIL D'UN AUTRE FIL.
 *
 * Chaque scénario joue sur un vrai dépôt temporaire, avec le vrai gestionnaire de copies et les vrais
 * manifestes. Le dossier partagé y porte toujours du travail non enregistré d'un AUTRE fil : un fichier
 * suivi modifié, un fichier indexé, un fichier jamais ajouté. Chaque scénario finit par la même
 * vérification : ces trois fichiers n'ont pas bougé d'un octet, et git les voit dans le même état.
 */

const DES_AUTRES = {
  'autre-fil-suivi.txt': 'départ\nphrase en cours chez un autre fil\n',
  'autre-fil-indexe.txt': 'indexé par un autre fil\n',
  'autre-fil-nouveau.txt': 'brouillon d’un autre fil\n'
}
const ETAT_DES_AUTRES = [
  ' M autre-fil-suivi.txt',
  '?? autre-fil-nouveau.txt',
  'A  autre-fil-indexe.txt'
]

interface Scene {
  repo: string
  copies: WorktreeManager
  manifestes: WorktreeRunStateStore
  /** Un coordinateur neuf sur les mêmes copies et les mêmes manifestes : l'application redémarrée. */
  demarrer: () => RunWorktreeCoordinator
  lireBase: (fichier: string) => string
  /** Rien de ce que l'autre fil a laissé dans le dossier partagé n'a changé. */
  verifierLesAutres: () => void
}

const ouverts: RunWorktreeCoordinator[] = []

function scene(): Scene {
  const repo = tempRepo()
  // git rend sinon des fins de ligne Windows à la fusion, et la comparaison exacte n'aurait plus de sens.
  git(repo, 'config', 'core.autocrlf', 'false')
  writeFileSync(join(repo, 'autre-fil-suivi.txt'), 'départ\n')
  writeFileSync(join(repo, 'b.txt'), 'b1\nb2\nb3\n')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'fichiers de départ')
  for (const [fichier, contenu] of Object.entries(DES_AUTRES))
    writeFileSync(join(repo, fichier), contenu)
  git(repo, 'add', 'autre-fil-indexe.txt')

  // Comme en production (os.ts) : le gestionnaire et les manifestes partagent la même racine de copies.
  const worktreeRoot = mkdtempSync(join(tmpdir(), 'autowin-travail-des-autres-'))
  roots.push(worktreeRoot)
  const racineCopiesDeTaches = racineDe(worktreeRoot)
  const copies = new WorktreeManager({ baseRepo: repo, worktreeRoot, racineCopiesDeTaches })
  const manifestes = new WorktreeRunStateStore(worktreeRoot, 'depot-de-test', {
    racineCopiesDeTaches
  })
  return {
    repo,
    copies,
    manifestes,
    demarrer: () => {
      const coordinateur = new RunWorktreeCoordinator({
        manager: copies,
        stateStore: manifestes,
        pointsDeRepriseVivants: () => new Set<string>(),
        racinePointsDeReprise: worktreeRoot
      })
      ouverts.push(coordinateur)
      return coordinateur
    },
    lireBase: (fichier) => readFileSync(join(repo, fichier), 'utf8'),
    verifierLesAutres: () => {
      for (const [fichier, contenu] of Object.entries(DES_AUTRES))
        expect(readFileSync(join(repo, fichier), 'utf8')).toBe(contenu)
      // Sans `git()`, qui rogne l'espace de tête de la première ligne.
      const etat = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: repo,
        encoding: 'utf8'
      })
      expect(
        etat
          .split(/\r?\n/)
          .filter((ligne) => ligne.includes('autre-fil'))
          .sort()
      ).toEqual(ETAT_DES_AUTRES)
      const publies = git(repo, 'log', '--format=', '--name-only', 'main').split(/\r?\n/)
      expect(publies).not.toContain('autre-fil-indexe.txt')
      expect(publies).not.toContain('autre-fil-nouveau.txt')
    }
  }
}

const activite = (
  co: RunWorktreeCoordinator,
  runId: string
): ReturnType<RunWorktreeCoordinator['activity']>[number] | undefined =>
  co.activity().find((entree) => entree.agentId === runId)

afterEach(async () => {
  for (const coordinateur of ouverts.splice(0)) coordinateur.arreterLeBalayageAutomatique()
  // Les manifestes s'écrivent hors du fil principal : un renommage en cours recréerait le dossier.
  expect(await attendreFichier()).toBe(true)
  nettoyerRacines()
})

describe('le cycle d’une copie laisse intact le travail non enregistré des autres fils', () => {
  it('copies concurrentes : deux travaux distincts entrent, aucune copie ne reste', async () => {
    const s = scene()
    const co = s.demarrer()
    const [copieA, copieB] = await Promise.all([
      co.beginAsync('run-a', 'Builder', true),
      co.beginAsync('run-b', 'Builder', true)
    ])
    expect(copieA).not.toBe(copieB)
    // La copie part du dernier enregistrement : le brouillon d'un autre fil n'y entre jamais.
    expect(existsSync(join(copieA!, 'autre-fil-nouveau.txt'))).toBe(false)
    expect(readFileSync(join(copieA!, 'autre-fil-suivi.txt'), 'utf8')).toBe('départ\n')
    writeFileSync(join(copieA!, 'a.txt'), 'travail de A\n')
    writeFileSync(join(copieB!, 'b.txt'), 'travail de B\n')

    const issues = await Promise.all([co.endAsync('run-a'), co.endAsync('run-b')])

    expect(issues.map((issue) => issue?.outcome)).toEqual(['merged', 'merged'])
    expect(s.lireBase('a.txt')).toBe('travail de A\n')
    expect(s.lireBase('b.txt')).toBe('travail de B\n')
    expect([copieA, copieB].map((copie) => existsSync(copie!))).toEqual([false, false])
    expect(s.manifestes.get('run-a')).toMatchObject({ verdict: 'green', publication: 'complete' })
    s.verifierLesAutres()
  })

  it('copies concurrentes sur le même fichier : le second travail est mis à l’abri, puis arbitré', async () => {
    const s = scene()
    const co = s.demarrer()
    const copieA = (await co.beginAsync('run-a', 'Builder', true))!
    const copieB = (await co.beginAsync('run-b', 'Builder', true))!
    writeFileSync(join(copieA, 'a.txt'), 'version de A\n')
    writeFileSync(join(copieB, 'a.txt'), 'version de B\n')

    expect(await co.endAsync('run-a')).toMatchObject({ outcome: 'merged' })
    expect(await co.endAsync('run-b')).toMatchObject({ outcome: 'conflict', files: ['a.txt'] })

    // Le conflit n'écrit rien chez l'utilisateur, et le travail refusé garde une adresse durable.
    expect(s.lireBase('a.txt')).toBe('version de A\n')
    expect(git(s.repo, 'show', 'autowin/recovery/run-b:a.txt')).toBe('version de B')
    expect(activite(co, 'run-b')).toMatchObject({ state: 'conflict', publication: 'blocked' })
    s.verifierLesAutres()

    expect(await co.resolveConflictAsync('run-b', 'agent')).toMatchObject({
      resolved: true,
      outcome: 'merged'
    })
    expect(s.lireBase('a.txt')).toBe('version de B\n')
    s.verifierLesAutres()
  })

  it('refus : le fichier visé est en cours chez un autre fil, le travail reste puis repart', async () => {
    const s = scene()
    const co = s.demarrer()
    const copie = (await co.beginAsync('run-refuse', 'Builder', true))!
    writeFileSync(join(copie, 'a.txt'), 'travail du run\n')
    // Un autre fil commence à éditer CE fichier pendant le run.
    writeFileSync(join(s.repo, 'a.txt'), 'édition en cours chez un autre fil\n')
    const tete = git(s.repo, 'rev-parse', 'main')

    expect(await co.endAsync('run-refuse')).toMatchObject({
      outcome: 'blocked',
      reason: 'base-dirty'
    })

    expect(git(s.repo, 'rev-parse', 'main')).toBe(tete)
    expect(s.lireBase('a.txt')).toBe('édition en cours chez un autre fil\n')
    expect(readFileSync(join(copie, 'a.txt'), 'utf8')).toBe('travail du run\n')
    expect(activite(co, 'run-refuse')).toMatchObject({
      state: 'blocked',
      attentionReason: 'base-dirty',
      publication: 'blocked'
    })
    s.verifierLesAutres()

    // L'autre fil range son édition : le même travail, jamais réécrit, entre alors.
    git(s.repo, 'checkout', '--', 'a.txt')
    await co.retryRunAsync('run-refuse')
    expect(s.lireBase('a.txt')).toBe('travail du run\n')
    expect(activite(co, 'run-refuse')).toMatchObject({ state: 'merged', publication: 'complete' })
    s.verifierLesAutres()
  })

  it.each([
    ['refusé', { merge: false }, undefined, 'red', 'not-requested'],
    ['retenu vert', { merge: false, retainGreen: true }, 'tournoi', 'green', 'held'],
    ['suspendu', { merge: false, suspendu: true }, DETAIL_RUN_SUSPENDU, 'red', 'not-requested']
  ])(
    'run %s : rien n’entre, la copie garde son travail',
    async (_nom, options, detail, verdict, publication) => {
      const s = scene()
      const co = s.demarrer()
      const copie = (await co.beginAsync('run-garde', 'Builder', true))!
      writeFileSync(join(copie, 'a.txt'), 'travail gardé\n')
      const tete = git(s.repo, 'rev-parse', 'main')

      expect(await co.endAsync('run-garde', options)).toBeUndefined()

      expect(git(s.repo, 'rev-parse', 'main')).toBe(tete)
      expect(s.lireBase('a.txt')).toBe('ligne1\nligne2\nligne3\n')
      expect(readFileSync(join(copie, 'a.txt'), 'utf8')).toBe('travail gardé\n')
      const manifeste = s.manifestes.get('run-garde')
      expect(manifeste).toMatchObject({ verdict, publication })
      if (detail) expect(manifeste?.detail).toContain(detail)
      else expect(manifeste?.detail).toBeUndefined()
      s.verifierLesAutres()
    }
  )

  it('reprise : après un arrêt de l’application, le run retrouve SA copie et publie', async () => {
    const s = scene()
    const avant = s.demarrer()
    const copie = (await avant.beginAsync('run-coupe', 'Builder', true, { task: 'Finir a' }))!
    writeFileSync(join(copie, 'a.txt'), 'travail à moitié fait\n')

    const apres = s.demarrer()
    expect(activite(apres, 'run-coupe')).toMatchObject({ state: 'interrupted', recovered: true })
    expect(apres.interruptedWorktrees().map((run) => run.runId)).toEqual(['run-coupe'])
    const reprise = await apres.beginAsync('run-coupe', 'Builder', true, { resumeExisting: true })

    expect(reprise).toBe(copie)
    expect(readFileSync(join(copie, 'a.txt'), 'utf8')).toBe('travail à moitié fait\n')
    writeFileSync(join(copie, 'b.txt'), 'travail terminé\n')
    expect(await apres.endAsync('run-coupe')).toMatchObject({ outcome: 'merged' })
    expect(s.lireBase('a.txt')).toBe('travail à moitié fait\n')
    expect(s.lireBase('b.txt')).toBe('travail terminé\n')
    s.verifierLesAutres()
  })

  it('incident pendant la publication : le redémarrage la finit, une seule fois', async () => {
    const s = scene()
    const avant = s.demarrer()
    const copie = (await avant.beginAsync('run-vert', 'Builder', true))!
    writeFileSync(join(copie, 'a.txt'), 'travail vert\n')
    const manifeste = s.manifestes.get('run-vert')!
    // L'application meurt juste après avoir noté « vert, à publier ».
    s.manifestes.save({ ...manifeste, verdict: 'green', publication: 'pending' })

    const apres = s.demarrer()

    await attendreQue(() => {
      const vue = activite(apres, 'run-vert')
      return vue?.state === 'merged' && vue.publication === 'complete'
    })
    expect(s.lireBase('a.txt')).toBe('travail vert\n')
    expect(existsSync(copie)).toBe(false)
    const commits = git(s.repo, 'rev-list', '--count', 'main')
    s.demarrer()
    expect(git(s.repo, 'rev-list', '--count', 'main')).toBe(commits)
    s.verifierLesAutres()
  })

  it('disparition : la reprise est refusée sans rien recréer, et la copie voisine reste', async () => {
    const s = scene()
    const co = s.demarrer()
    const copie = (await co.beginAsync('run-perdu', 'Builder', true))!
    const voisine = (await co.beginAsync('run-voisin', 'Builder', true))!
    writeFileSync(join(copie, 'a.txt'), 'travail du disparu\n')
    writeFileSync(join(voisine, 'b.txt'), 'travail du voisin\n')
    await co.endAsync('run-perdu', { merge: false })
    supprimerArbre(copie)

    const reprendre = (coordinateur: RunWorktreeCoordinator): Promise<string | undefined> =>
      coordinateur.beginAsync('run-perdu', 'Builder', true, { resumeExisting: true })
    await expect(reprendre(co)).rejects.toThrow(/^Reprise du worktree refusée/)
    expect(s.manifestes.get('run-perdu')).toMatchObject({ verdict: 'red' })

    // Au redémarrage, la fiche ne désigne plus rien que l'historique n'ait déjà : elle se referme.
    const apres = s.demarrer()
    expect(activite(apres, 'run-perdu')).toBeUndefined()
    expect(s.manifestes.get('run-perdu')).toBeUndefined()
    await expect(reprendre(apres)).rejects.toThrow('copie durable absente ou incomplète')

    expect(existsSync(copie)).toBe(false)
    expect(activite(apres, 'run-voisin')).toMatchObject({ state: 'interrupted' })
    expect(readFileSync(join(voisine, 'b.txt'), 'utf8')).toBe('travail du voisin\n')
    s.verifierLesAutres()
  })

  it('disparition après un refus : le travail revient de sa branche de secours, puis entre', async () => {
    const s = scene()
    const co = s.demarrer()
    const copie = (await co.beginAsync('run-secours', 'Builder', true))!
    writeFileSync(join(copie, 'a.txt'), 'travail sauvé\n')
    writeFileSync(join(s.repo, 'a.txt'), 'édition en cours chez un autre fil\n')
    expect(await co.endAsync('run-secours')).toMatchObject({ outcome: 'blocked' })
    // Le ménage range la copie ; le refus a déjà posé son travail à une adresse durable.
    expect(s.copies.preserverEtLiberer('run-secours').outcome).not.toBe('refuse')
    expect(existsSync(copie)).toBe(false)
    git(s.repo, 'checkout', '--', 'a.txt')

    await co.retryRunAsync('run-secours')

    expect(s.lireBase('a.txt')).toBe('travail sauvé\n')
    expect(activite(co, 'run-secours')).toMatchObject({ state: 'merged' })
    s.verifierLesAutres()
  })

  it('démarrage refusé : un dossier étranger à la place de la copie n’est ni écrasé ni vidé', async () => {
    const s = scene()
    const co = s.demarrer()
    const place = s.copies.describe('run-occupe').worktreePath
    mkdirSync(place, { recursive: true })
    writeFileSync(join(place, 'a-moi.txt'), 'fichier d’un autre outil\n')

    await expect(co.beginAsync('run-occupe', 'Builder', true)).rejects.toThrow()

    expect(readFileSync(join(place, 'a-moi.txt'), 'utf8')).toBe('fichier d’un autre outil\n')
    expect(activite(co, 'run-occupe')).toMatchObject({ state: 'blocked' })
    s.verifierLesAutres()
  })
})
