import { writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { entrerLeTravailDeLaCopie, ouvrirLaCopieDeTache } from '../copies/copie-de-tache'
import { controlerLaFusionDuRun, type VerdictDUnArbre } from '../store/controle-de-la-fusion-du-run'
import { RunWorktreeCoordinator } from '../store/run-worktree-coordinator'
import { git, manager, nettoyerRacines, tempRepo } from '../store/worktree-manager.test-helpers'
import { avancesDesLots, pointDeDepartEnAvance, reposerSurLaBranche } from './avance-des-lots'
import { cleDuProjet, entreesParProjet } from './file-par-projet'

/* De vrais dépôts git : le budget par défaut ne suffit pas sur un poste chargé. */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

afterEach(() => {
  avancesDesLots.brancher(undefined)
  entreesParProjet.brancherLeControle(undefined)
  entreesParProjet.brancherLesLots(undefined)
  nettoyerRacines()
})

const LIGNES = ['un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit']
const texte = (...change: [number, string][]): string =>
  LIGNES.map((l, i) => change.find(([n]) => n === i)?.[1] ?? l).join('\n') + '\n'

/** Le lot 2 (`conv-b`) n'attend que le lot 1 (`conv-a`), dont l'entrée attend derrière un autre travail. */
function banc(verdict: VerdictDUnArbre = { statut: 'vert' }, avantLaFile?: () => void) {
  const repo = tempRepo()
  writeFileSync(join(repo, 'commun.txt'), texte())
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', 'départ')
  const plans = { avance: undefined as string | undefined, premierFait: false }
  avancesDesLots.brancher({
    avanceAttendue: (fil) => fil === 'conv-a' && !plans.avance,
    avancePrete: (_fil, commit) => {
      plans.avance = commit
    },
    departEnAvance: (fil) => (fil === 'conv-b' && !plans.premierFait ? plans.avance : undefined)
  })
  const controler = vi.fn(async () => verdict)
  entreesParProjet.brancherLeControle({ controler, journal: join(repo, '.git', 'groupes') })
  const copies = manager(repo)
  const co = new RunWorktreeCoordinator({
    manager: copies,
    nowFn: () => 1,
    controlerLaFusion: async (runId) =>
      avantLaFile
        ? controlerLaFusionDuRun({
            repo,
            copie: copies.pathFor(runId),
            runId,
            controler: async () => {
              avantLaFile()
              return { statut: 'vert' }
            }
          })
        : { etat: 'sans-controle' }
  })
  const ouvrir = async (run: string, fil: string): Promise<string> => {
    const copie = await co.beginAsync(run, 'Builder', true, { conversationId: fil, role: 'build' })
    if (!copie) throw new Error('copie absente')
    return copie
  }
  let liberer!: () => void
  const occupe = entreesParProjet.entrer(cleDuProjet(repo), {
    entrerSeul: () => new Promise<void>((suite) => (liberer = suite))
  })
  const libererLaFile = async (): Promise<void> => {
    await vi.waitFor(() => expect(liberer).toBeTypeOf('function'))
    liberer()
    await occupe
  }
  return { repo, plans, controler, co, ouvrir, libererLaFile }
}

describe('un lot part avant l’entrée de son prérequis', () => {
  it('le vert acquis avant la file sert d’avance, sans rejouer le contrôle', async () => {
    entreesParProjet.brancherLesLots({ estUnLot: () => true, enCours: () => true })
    const avantLaFile = vi.fn()
    const b = banc({ statut: 'vert' }, avantLaFile)
    const copieA = await b.ouvrir('run-a', 'conv-a')
    writeFileSync(join(copieA, 'commun.txt'), texte([1, 'DEUX par le lot 1']))
    const entreeA = b.co.endAsync('run-a')
    await vi.waitFor(() => expect(b.plans.avance).toBeDefined(), { timeout: 30_000 })
    expect(avantLaFile).toHaveBeenCalledTimes(1)
    await b.libererLaFile()
    await expect(entreeA).resolves.toMatchObject({ outcome: 'merged' })
    expect(avantLaFile).toHaveBeenCalledTimes(1)
    expect(b.controler).not.toHaveBeenCalled()
  })

  it('il reçoit le travail vérifié du premier, attend son entrée, puis n’apporte que le sien', async () => {
    const b = banc()
    const tete = git(b.repo, 'rev-parse', 'HEAD')
    const copieA = await b.ouvrir('run-a', 'conv-a')
    writeFileSync(join(copieA, 'commun.txt'), texte([1, 'DEUX par le lot 1']))
    const entreeA = b.co.endAsync('run-a')
    await vi.waitFor(() => expect(b.plans.avance).toBeDefined(), { timeout: 30_000 })
    expect(git(b.repo, 'rev-parse', 'HEAD')).toBe(tete)
    expect(b.controler).toHaveBeenCalledWith(
      expect.objectContaining({ fichiers: ['commun.txt'], fils: ['conv-a'] })
    )

    const copieB = await b.ouvrir('run-b', 'conv-b')
    await expect(readFile(join(copieB, 'commun.txt'), 'utf8')).resolves.toContain(
      'DEUX par le lot 1'
    )
    // Rien écrit encore : le travail du prérequis ne passe pas pour le sien.
    await expect(b.co.fichiersChangesDeLaCopie('run-b')).resolves.toEqual([])
    writeFileSync(
      join(copieB, 'commun.txt'),
      texte([1, 'DEUX par le lot 1, repris par le lot 2'], [6, 'SEPT par le lot 2'])
    )
    let entreeBFinie = false
    const entreeB = b.co.endAsync('run-b').finally(() => (entreeBFinie = true))

    await b.libererLaFile()
    await expect(entreeA).resolves.toMatchObject({ outcome: 'merged' })
    await new Promise((suite) => setTimeout(suite, 300))
    expect(entreeBFinie).toBe(false)

    b.plans.premierFait = true
    avancesDesLots.relire()
    await expect(entreeB).resolves.toMatchObject({ outcome: 'merged' })
    expect(git(b.repo, 'show', 'HEAD:commun.txt')).toBe(
      texte([1, 'DEUX par le lot 1, repris par le lot 2'], [6, 'SEPT par le lot 2']).trim()
    )
    expect(git(b.repo, 'log', '--format=%s')).not.toContain('Avance du travail de')
  })

  it('tests ciblés rouges : aucune avance, le suivant attend comme avant', async () => {
    const b = banc({ statut: 'rouge', detail: 'un test échoue' })
    const copie = await b.ouvrir('run-a', 'conv-a')
    writeFileSync(join(copie, 'commun.txt'), texte([1, 'cassé']))
    const entree = b.co.endAsync('run-a')
    await vi.waitFor(() => expect(b.controler).toHaveBeenCalled(), { timeout: 30_000 })
    await new Promise((suite) => setTimeout(suite, 300))
    expect(b.plans.avance).toBeUndefined()
    await expect(pointDeDepartEnAvance('conv-b', b.repo)).resolves.toBeUndefined()
    await b.libererLaFile()
    await entree
  })
})

describe('un lot mené dans la copie de son fil', () => {
  it('part de l’avance, et n’apporte que son travail même si le premier est entré autrement', async () => {
    const repo = tempRepo()
    git(repo, 'config', 'core.autocrlf', 'false')
    writeFileSync(join(repo, 'commun.txt'), texte())
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'départ')
    // L'avance est tenue hors de la branche, comme celle de l'app.
    writeFileSync(join(repo, 'commun.txt'), texte([1, 'premier jet']))
    git(repo, 'commit', '-qam', 'Avance du travail de conv-a')
    const depart = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'reset', '-q', '--hard', 'HEAD^')
    const tache = {
      dossierDeDonnees: join(repo, '.git', 'donnees'),
      depot: repo,
      tache: 'conv-b',
      sansDistant: true as const
    }
    const ouverte = await ouvrirLaCopieDeTache({ ...tache, depart })
    if (!ouverte.ok) throw new Error(ouverte.raison)
    const fichier = join(ouverte.chemin, 'commun.txt')
    await expect(readFile(fichier, 'utf8')).resolves.toBe(texte([1, 'premier jet']))
    writeFileSync(fichier, texte([1, 'premier jet'], [6, 'SEPT par le lot 2']))

    writeFileSync(join(repo, 'commun.txt'), texte([1, 'version corrigée']))
    git(repo, 'commit', '-qam', 'le lot 1, corrigé')
    await expect(entrerLeTravailDeLaCopie(tache)).resolves.toMatchObject({ ok: true })
    expect(git(repo, 'show', 'HEAD:commun.txt')).toBe(
      texte([1, 'version corrigée'], [6, 'SEPT par le lot 2']).trim()
    )
  })
})

describe('reposerSurLaBranche — le prérequis a changé avant d’entrer', () => {
  /** Une copie partie de l'avance, où le lot 2 a écrit `contenu`, et la branche où le lot 1 est entré autrement. */
  function copieEnAvance(contenu: string, entre: string) {
    const repo = tempRepo()
    git(repo, 'config', 'core.autocrlf', 'false')
    writeFileSync(join(repo, 'commun.txt'), texte())
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'départ')
    const copie = join(repo, '..', `${repo.split(/[\\/]/).at(-1)}-copies-de-taches`)
    git(repo, 'worktree', 'add', '-q', '--detach', copie)
    writeFileSync(join(copie, 'commun.txt'), texte([1, 'premier jet']))
    git(copie, 'commit', '-qam', 'Avance du travail de conv-a')
    const depart = git(copie, 'rev-parse', 'HEAD')
    writeFileSync(join(copie, 'commun.txt'), contenu)
    writeFileSync(join(copie, 'neuf.txt'), 'créé par le lot 2\n')
    writeFileSync(join(repo, 'commun.txt'), entre)
    git(repo, 'commit', '-qam', 'le lot 1, corrigé')
    return { repo, copie, depart }
  }

  it('sa copie prend la version entrée et garde le travail du lot, non commité', async () => {
    const c = copieEnAvance(
      texte([1, 'premier jet'], [6, 'SEPT par le lot 2']),
      texte([1, 'version corrigée'])
    )
    const tete = git(c.repo, 'rev-parse', 'HEAD')
    await expect(reposerSurLaBranche(c)).resolves.toBe(tete)
    expect(git(c.copie, 'rev-parse', 'HEAD')).toBe(tete)
    await expect(readFile(join(c.copie, 'commun.txt'), 'utf8')).resolves.toBe(
      texte([1, 'version corrigée'], [6, 'SEPT par le lot 2'])
    )
    expect(git(c.copie, 'diff', '--name-only', 'HEAD').split('\n').sort()).toEqual([
      'commun.txt',
      'neuf.txt'
    ])
    git(c.repo, 'worktree', 'remove', '--force', c.copie)
  })

  it('même ligne changée des deux côtés : la copie ne bouge pas', async () => {
    const sien = texte([1, 'premier jet, changé par le lot 2'])
    const c = copieEnAvance(sien, texte([1, 'version corrigée']))
    await expect(reposerSurLaBranche(c)).resolves.toBeUndefined()
    expect(git(c.copie, 'rev-parse', 'HEAD')).toBe(c.depart)
    await expect(readFile(join(c.copie, 'commun.txt'), 'utf8')).resolves.toBe(sien)
    git(c.repo, 'worktree', 'remove', '--force', c.copie)
  })
})
