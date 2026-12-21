import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AppCommandBus } from '../commands/commands'
import {
  copieCouvreLeDossier,
  gestesDeVerification,
  synchroniserBureauDeVerification,
  VERIFY_SANS_ISOLATION
} from './verification-isolee'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * UN VERDICT RENDU DANS UN DOSSIER PARTAGÉ NE PROUVE RIEN.
 *
 * DÉFAUT MESURÉ le 2026-09-02 : pendant un lot de tests, un autre agent a réécrit
 * `src/main/runs/conv-runs.ts` à 14:23:44 puis l'a remis à l'identique. La suite a échoué au
 * chargement sur un fichier sain — un faux rouge. La même fenêtre rend un faux VERT possible.
 *
 * Ce contrat verrouille les deux moitiés de la correction : `verify` tourne dans une COPIE, et
 * cette copie porte l'état COURANT (y compris ce qui n'est pas committé), sinon elle répondrait à
 * une question que personne ne pose.
 */

const aNettoyer: string[] = []
afterEach(() => {
  for (const chemin of aNettoyer.splice(0)) supprimerArbre(chemin)
})

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, { cwd, stdio: 'ignore', windowsHide: true })
}

/** Espace de travail RÉEL (dépôt git) : c'est git qui nomme les fichiers non committés. */
function espaceDeTravail(): string {
  const racine = mkdtempSync(join(tmpdir(), 'aos-verify-ws-'))
  aNettoyer.push(racine)
  writeFileSync(join(racine, 'package.json'), JSON.stringify({ scripts: { 'test:unit': 'x' } }))
  mkdirSync(join(racine, 'src'), { recursive: true })
  writeFileSync(join(racine, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(racine, 'src', 'parti.ts'), 'export const parti = true\n')
  git(racine, 'init')
  git(racine, 'add', '.')
  git(racine, '-c', 'user.email=t@t.t', '-c', 'user.name=t', 'commit', '-m', 'base', '--no-verify')
  return racine
}

/** La copie telle qu'un `git worktree add` la rend : le COMMIT, sans le travail en cours. */
function copieSurLeCommit(source: string): string {
  const copie = mkdtempSync(join(tmpdir(), 'aos-verify-copie-'))
  aNettoyer.push(copie)
  writeFileSync(join(copie, 'package.json'), readFileSync(join(source, 'package.json')))
  mkdirSync(join(copie, 'src'), { recursive: true })
  writeFileSync(join(copie, 'src', 'a.ts'), 'export const a = 1\n')
  writeFileSync(join(copie, 'src', 'parti.ts'), 'export const parti = true\n')
  return copie
}

function busSur(
  workspace: string,
  copie: string | undefined,
  projectPath?: string
): { bus: AppCommandBus; dossiers: string[] } {
  const dossiers: string[] = []
  const os = {
    executionWorkspace: workspace,
    conversations: { get: () => ({ id: 'conv-1', messages: [], projectPath }), list: () => [] },
    ...(copie
      ? { worktrees: { begin: () => copie, travauxNonPublies: () => [] } }
      : { worktrees: undefined })
  }
  const bus = new AppCommandBus(os as never, () => {})
  // On intercepte le lancement : ce test juge OÙ la suite tourne, pas ce qu'elle rend.
  ;(bus as unknown as { spawnVerify: unknown }).spawnVerify = async (
    _argv: string[],
    cwd: string
  ) => {
    dossiers.push(cwd)
    return { allowed: true, output: 'ok', exitCode: 0, command: 'npm run test:unit', ok: true }
  }
  return { bus, dossiers }
}

describe('verify — la suite tourne dans une copie isolée, à l’état courant', () => {
  it('la commande part dans la COPIE, jamais dans le dossier partagé', async () => {
    const workspace = espaceDeTravail()
    const copie = copieSurLeCommit(workspace)
    const { bus, dossiers } = busSur(workspace, copie)

    await bus.exec('verify', {}, 'conv-1')

    expect(dossiers).toEqual([copie])
    expect(dossiers).not.toContain(workspace)
  })

  it('la copie porte le travail NON COMMITTÉ : modifié, ajouté, supprimé', async () => {
    const workspace = espaceDeTravail()
    const copie = copieSurLeCommit(workspace)
    // L'état courant : un fichier modifié, un fichier tout neuf dans un dossier neuf, un supprimé.
    writeFileSync(join(workspace, 'src', 'a.ts'), 'export const a = 2 // en cours\n')
    mkdirSync(join(workspace, 'src', 'neuf'), { recursive: true })
    writeFileSync(join(workspace, 'src', 'neuf', 'b.ts'), 'export const b = 3\n')
    rmSync(join(workspace, 'src', 'parti.ts'))
    const { bus } = busSur(workspace, copie)

    await bus.exec('verify', {}, 'conv-1')

    expect(readFileSync(join(copie, 'src', 'a.ts'), 'utf8')).toBe(
      'export const a = 2 // en cours\n'
    )
    expect(readFileSync(join(copie, 'src', 'neuf', 'b.ts'), 'utf8')).toBe('export const b = 3\n')
    expect(existsSync(join(copie, 'src', 'parti.ts'))).toBe(false)
    // Le dossier partagé n'est PAS touché : le flux va workspace → copie, jamais l'inverse.
    expect(existsSync(join(workspace, 'src', 'parti.ts'))).toBe(false)
    expect(readFileSync(join(workspace, 'src', 'a.ts'), 'utf8')).toBe(
      'export const a = 2 // en cours\n'
    )
  })

  /*
   * FAUX ROUGE MESURÉ le 2026-10-17. La copie de vérification naît sur `origin/main`, alors
   * que la branche locale avait 13 commits pas encore poussés. Seuls les fichiers NON COMMITÉS y
   * étaient reportés : la copie recevait le `src/main/index.ts` modifié, mais gardait les VIEUX
   * `commands.ts` et `relance-auto-moteur.ts`, commités localement. `verify type:typecheck` rendait
   * le code 2 (`mettreEnFile` absent), alors que `npm run typecheck` rendait 0 dans le vrai dépôt.
   * L'état courant, c'est le commit LOCAL plus le travail en cours : pas le commit de la copie.
   */
  it('la copie porte aussi ce qui est COMMITÉ localement après son propre commit', async () => {
    const workspace = espaceDeTravail()
    const parent = mkdtempSync(join(tmpdir(), 'aos-verify-wt-'))
    aNettoyer.push(parent)
    const copie = join(parent, 'copie')
    // Une VRAIE copie git, née sur le commit d'avant, comme celle de `verify`.
    git(workspace, 'worktree', 'add', '--detach', copie, 'HEAD')
    writeFileSync(join(workspace, 'src', 'a.ts'), 'export const a = 2 // commité localement\n')
    writeFileSync(join(workspace, 'src', 'engage.ts'), 'export const engage = 1\n')
    rmSync(join(workspace, 'src', 'parti.ts'))
    git(workspace, 'add', '-A')
    git(
      workspace,
      '-c',
      'user.email=t@t.t',
      '-c',
      'user.name=t',
      'commit',
      '-m',
      'local',
      '--no-verify'
    )
    const { bus } = busSur(workspace, copie)

    await bus.exec('verify', {}, 'conv-1')

    expect(readFileSync(join(copie, 'src', 'a.ts'), 'utf8')).toBe(
      'export const a = 2 // commité localement\n'
    )
    expect(readFileSync(join(copie, 'src', 'engage.ts'), 'utf8')).toBe('export const engage = 1\n')
    expect(existsSync(join(copie, 'src', 'parti.ts'))).toBe(false)
  })

  /*
   * FAUX ROUGE MESURÉ le 2026-10-31. La copie vit d'une vérification à l'autre, et seuls
   * les chemins que git nomme dans le dépôt y sont reportés. Un autre fil a réécrit des tests, un
   * `verify` les a recopiés, puis ce fil les a rétablis : git ne les nommait plus, et la copie les a
   * gardés. Résultat, `verify` rendait 6 erreurs de typage et un test rouge sur un fichier supprimé
   * et un autre déjà rétabli, alors que `npm run typecheck:web` rendait 0 dans le vrai dépôt.
   */
  it('la copie oublie ce qui a été rétabli ou supprimé depuis la vérification d’avant', async () => {
    const workspace = espaceDeTravail()
    const parent = mkdtempSync(join(tmpdir(), 'aos-verify-wt-'))
    aNettoyer.push(parent)
    const copie = join(parent, 'copie')
    git(workspace, 'worktree', 'add', '--detach', copie, 'HEAD')
    writeFileSync(join(workspace, 'src', 'a.ts'), 'export const a = 2 // essai\n')
    writeFileSync(join(workspace, 'src', 'essai.test.ts'), 'export {}\n')
    const { bus } = busSur(workspace, copie)
    await bus.exec('verify', {}, 'conv-1')
    expect(existsSync(join(copie, 'src', 'essai.test.ts'))).toBe(true)

    // Tout est remis en place : git ne nomme plus aucun chemin dans le dépôt.
    writeFileSync(join(workspace, 'src', 'a.ts'), 'export const a = 1\n')
    rmSync(join(workspace, 'src', 'essai.test.ts'))
    await bus.exec('verify', {}, 'conv-1')

    expect(readFileSync(join(copie, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1\n')
    expect(existsSync(join(copie, 'src', 'essai.test.ts'))).toBe(false)
  })

  it('sans isolation possible, le verdict le DIT au lieu de passer pour un verdict propre', async () => {
    const workspace = espaceDeTravail()
    const { bus, dossiers } = busSur(workspace, undefined)

    // `exec` enveloppe le résultat : le verdict vit dans `data`.
    const brut = (await bus.exec('verify', {}, 'conv-1')) as { data?: { output?: string } }

    expect(dossiers).toEqual([workspace])
    expect(brut.data?.output ?? '').toContain(VERIFY_SANS_ISOLATION)
  })

  /**
   * GEL MESURÉ le 2026-10-31 : 11,5 s sans interface au premier `verify` du fil. La copie naît sur
   * `origin/main`, `main` local avait 88 commits de retard : 243 fichiers à comparer, chacun relu
   * des deux côtés par un `readFileSync` du processus principal (357 lectures à 30 ms sur D:).
   * L'écart grandit avec les commits distants : le gel aussi.
   */
  it('reporter beaucoup de fichiers laisse le processus principal tourner', async () => {
    const workspace = espaceDeTravail()
    const copie = copieSurLeCommit(workspace)
    const chemins = Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`)
    for (const chemin of chemins) writeFileSync(join(workspace, chemin), `export const c = 1\n`)

    let tours = 0
    let actif = true
    const compter = (): void => {
      if (!actif) return
      tours += 1
      setImmediate(compter)
    }
    setImmediate(compter)
    const rapport = await synchroniserBureauDeVerification(workspace, copie, chemins)
    actif = false

    expect(rapport.copies).toHaveLength(chemins.length)
    expect(tours).toBeGreaterThan(0)
  })

  it('deux verify simultanés sur la même copie ne recopient pas les mêmes fichiers', async () => {
    const workspace = espaceDeTravail()
    const copie = copieSurLeCommit(workspace)
    const chemins = Array.from({ length: 20 }, (_, i) => `src/g${i}.ts`)
    for (const chemin of chemins) writeFileSync(join(workspace, chemin), `export const g = 1\n`)

    const [premier, second] = await Promise.all([
      synchroniserBureauDeVerification(workspace, copie, chemins),
      synchroniserBureauDeVerification(workspace, copie, chemins)
    ])

    expect(premier.copies).toHaveLength(chemins.length)
    expect(second.copies).toEqual([])
  })

  /*
   * DÉFAUT MESURÉ le 2026-10-30 (conv-150, fil rangé sur Clautilde) : `verify` a joué la suite
   * d'AUTOWIN dans `agent__command-verify-conv-150`, avec les fichiers de Clautilde déposés dedans.
   * Rouge sur un `.glb` d'Autowin, sans rapport avec le travail à prouver. Les copies sortent du
   * dépôt ouvert au démarrage (`os.ts`, `baseRepo`), pas de celui du fil.
   */
  it('un fil rangé sur un AUTRE dépôt est vérifié chez lui, jamais dans une copie de l’app', async () => {
    const depotDeLApp = espaceDeTravail()
    const copieDeLApp = copieSurLeCommit(depotDeLApp)
    const depotDuFil = espaceDeTravail()
    writeFileSync(join(depotDuFil, 'src', 'a.ts'), 'export const a = 2 // travail du fil\n')
    const { bus, dossiers } = busSur(depotDeLApp, copieDeLApp, depotDuFil)

    const brut = (await bus.exec('verify', {}, 'conv-1')) as { data?: { output?: string } }

    expect(dossiers).toEqual([depotDuFil])
    expect(brut.data?.output ?? '').toContain(VERIFY_SANS_ISOLATION)
    expect(readFileSync(join(copieDeLApp, 'src', 'a.ts'), 'utf8')).toBe('export const a = 1\n')
  })

  it('une copie couvre son dépôt et ses sous-dossiers, pas un dépôt voisin', () => {
    const depot = join(tmpdir(), 'autowin-os')
    expect(copieCouvreLeDossier(depot, depot)).toBe(true)
    expect(copieCouvreLeDossier(depot, join(depot, '.autowin-data', 'worktrees', 'run-1'))).toBe(
      true
    )
    expect(copieCouvreLeDossier(depot, join(tmpdir(), 'autowin-os-2'))).toBe(false)
    expect(copieCouvreLeDossier(depot, join(tmpdir(), 'clautilde'))).toBe(false)
    // `os` partiel des tests : sans dépôt connu, rien ne permet de dire que la copie est fausse.
    expect(copieCouvreLeDossier(undefined, depot)).toBe(true)
  })

  it('un secret ou un dossier protégé ne part jamais dans la copie', async () => {
    const gestes = await gestesDeVerification(
      ['.env', 'node_modules/x.js', '../dehors.ts', 'src/a.ts'],
      'C:/ws',
      'C:/copie',
      // Seul l'espace de travail porte le fichier : la copie ne l'a pas encore.
      (chemin) => {
        const pose = chemin.split(String.fromCharCode(92)).join('/')
        return pose.endsWith('ws/src/a.ts') ? Uint8Array.from([1]) : undefined
      }
    )

    expect(gestes.filter((g) => g.action === 'copier').map((g) => g.relatif)).toEqual(['src/a.ts'])
    expect(gestes.filter((g) => g.action === 'ignorer').length).toBe(3)
  })
})
