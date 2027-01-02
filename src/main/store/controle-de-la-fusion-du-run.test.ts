import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { estUnPassageDePorte } from '../orchestration/garder-un-essai'
import {
  controlerLaFusionDuRun,
  controleurCommunDUnArbre,
  rappelDuControleDeFusion,
  type ControlerUnArbre,
  type VerdictDUnArbre
} from './controle-de-la-fusion-du-run'
import { cleDuProjet, entreesParProjet } from '../git/file-par-projet'
import {
  entrerLeTravailDeLaCopie,
  ouvrirLaCopieDeTache,
  type ControleDeFusion
} from '../copies/copie-de-tache'
import { AppCommandBus } from '../commands/commands'
import { arbresSuivis } from '../verify/verify-extinction'
import { verifyTimeoutOutcome } from '../commands/verify-command'
import {
  CAUSES_REESSAYABLES,
  DELAI_ENTRE_DEUX_REPECHAGES_MS,
  ESSAIS_AUTOMATIQUES_MAX
} from './repechage-automatique'
import { RunWorktreeCoordinator } from './run-worktree-coordinator'
import type { WorktreeManager } from './worktree-manager'
import {
  git,
  manager as vraiGestionnaire,
  nettoyerRacines,
  tempRepo
} from './worktree-manager.test-helpers'

afterEach(() => {
  entreesParProjet.brancherLeControle(undefined)
  nettoyerRacines()
})
// Suites git RÉELLES : même plafond que les autres suites `worktree-manager.*`.
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

/**
 * CE QUI ENTRE DANS LA BASE EST CE QUI A ÉTÉ CONTRÔLÉ. Un run vert l'était dans sa copie, partie
 * d'une base que d'autres runs ont fait avancer depuis ; sa fusion entrait dans `main` sans test.
 * Ces bancs montent une vraie base, la copie d'un run, puis un autre run qui entre APRÈS la copie.
 */

interface Banc {
  repo: string
  gestionnaire: WorktreeManager
  co: RunWorktreeCoordinator
  copie: string
  /** Les arbres que le contrôle a reçus, dans l'ordre. */
  controles: { base: string; arbre: string; fichiers: string[] }[]
}

/** Contenu sans les fins de ligne du poste : un `core.autocrlf=true` global écrit du CRLF au checkout. */
function lireLF(chemin: string): string {
  return readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n')
}

function commit(repo: string, fichier: string, contenu: string): string {
  writeFileSync(join(repo, fichier), contenu)
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', `ajoute ${fichier}`)
  return git(repo, 'rev-parse', 'HEAD')
}

/** Coordinateur RÉEL branché sur `controlerLaFusionDuRun`, la copie du run `run-a` écrite, la base avancée. */
function banc(verdict: (n: number, repo: string) => ReturnType<ControlerUnArbre>): Banc {
  const repo = tempRepo()
  const gestionnaire = vraiGestionnaire(repo)
  const controles: Banc['controles'] = []
  const co = new RunWorktreeCoordinator({
    manager: gestionnaire,
    nowFn: () => 1,
    controlerLaFusion: (runId, conflictStrategy) =>
      controlerLaFusionDuRun({
        repo,
        copie: gestionnaire.pathFor(runId),
        runId,
        conflictStrategy,
        controler: async (entree) => {
          controles.push({ base: entree.base, arbre: entree.arbre, fichiers: entree.fichiers })
          return verdict(controles.length, repo)
        }
      })
  })
  co.begin('run-a', 'Builder', true)
  const copie = gestionnaire.pathFor('run-a')
  writeFileSync(join(copie, 'run.txt'), 'travail du run\n')
  commit(repo, 'autre.txt', 'entré après la copie\n')
  return { repo, gestionnaire, co, copie, controles }
}

describe('fin de run : la fusion avec la base actuelle est contrôlée avant d’y entrer', () => {
  it('le contrôle voit la base avancée ET le travail du run, sans toucher à la copie', async () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const copie = gestionnaire.acquire('run-a')
    writeFileSync(join(copie, 'run.txt'), 'travail du run\n')
    commit(repo, 'autre.txt', 'entré après la copie\n')
    const vus: Record<string, string> = {}
    // La vraie chaîne : copie de la base, arbre fusionné posé, puis la vérification dans cette copie.
    const controler = controleurCommunDUnArbre({
      typer: async () => ({ lancee: true, exitCode: 0, sortie: '' }),
      verifier: async (racine, fichiers) => {
        vus.run = lireLF(join(racine, 'run.txt'))
        vus.autre = lireLF(join(racine, 'autre.txt'))
        vus.fichiers = fichiers.join(',')
        return { statut: 'vert', commande: 'banc', testsJoues: 1 }
      }
    })

    const issue = await controlerLaFusionDuRun({ repo, copie, runId: 'run-a', controler })

    expect(issue).toMatchObject({ etat: 'vert' })
    expect(vus).toEqual({
      run: 'travail du run\n',
      autre: 'entré après la copie\n',
      fichiers: 'run.txt'
    })
    // La photo passe par un index à part : la copie garde son fichier libre, non préparé.
    expect(git(copie, 'status', '--porcelain')).toBe('?? run.txt')
  })

  /**
   * Partie d'un index neuf, la photo relisait tous les fichiers de la copie : plus de 280 s sur un disque
   * chargé, contre 10 s, donc coupée à 120 s à chaque essai. `skip-worktree` ne vit que dans l'index de la
   * copie : le fichier ainsi marqué dit lequel des deux a servi.
   */
  it('la photo repart de l’index de la copie, qui évite de relire tous ses fichiers', async () => {
    const repo = tempRepo()
    commit(repo, 'marque.txt', 'version de la base\n')
    const copie = vraiGestionnaire(repo).acquire('run-a')
    git(copie, 'update-index', '--skip-worktree', 'marque.txt')
    writeFileSync(join(copie, 'marque.txt'), 'réglage laissé hors du travail\n')
    writeFileSync(join(copie, 'run.txt'), 'travail du run\n')
    const vus: string[][] = []

    const issue = await controlerLaFusionDuRun({
      repo,
      copie,
      runId: 'run-a',
      controler: async ({ fichiers }) => {
        vus.push(fichiers)
        return { statut: 'vert' }
      }
    })

    expect(issue).toMatchObject({ etat: 'vert' })
    expect(vus).toEqual([['run.txt']])
  })

  it('rouge : la base ne bouge pas, la copie reste, et la cause n’est PAS relancée', async () => {
    const b = banc(async () => ({ statut: 'rouge', detail: 'tests rouges (banc) : x.test.ts' }))
    const main = git(b.repo, 'rev-parse', 'main')

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'blocked', reason: 'fusion-rouge', files: ['run.txt'] })
    expect(issue && 'detail' in issue ? issue.detail : '').toContain('x.test.ts')
    expect(git(b.repo, 'rev-parse', 'main')).toBe(main)
    expect(lireLF(join(b.copie, 'run.txt'))).toBe('travail du run\n')
    expect(CAUSES_REESSAYABLES.has('fusion-rouge')).toBe(false)
  })

  it('vert : l’arbre qui entre dans main est exactement l’arbre contrôlé', async () => {
    const b = banc(async () => ({ statut: 'vert' }))

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'merged' })
    expect(b.controles).toHaveLength(1)
    expect(git(b.repo, 'rev-parse', 'main^{tree}')).toBe(b.controles[0].arbre)
    expect(lireLF(join(b.repo, 'run.txt'))).toBe('travail du run\n')
    expect(lireLF(join(b.repo, 'autre.txt'))).toBe('entré après la copie\n')
  })

  it('fichier visé modifié sans commit dans la base : refus nommé, sans lancer aucun contrôle', async () => {
    const b = banc(async () => ({ statut: 'vert' }))
    const main = git(b.repo, 'rev-parse', 'main')
    writeFileSync(join(b.repo, 'run.txt'), 'travail en cours d’un autre fil\n')

    const refus = await b.co.endAsync('run-a')

    expect(refus).toMatchObject({ outcome: 'blocked', reason: 'base-dirty', files: ['run.txt'] })
    // Le travail reste joignable, et la base n'a pas bougé.
    expect(refus).toHaveProperty('stagedRef')
    expect(b.controles).toEqual([])
    expect(git(b.repo, 'rev-parse', 'main')).toBe(main)
  })

  it('la base avance pendant le contrôle : recontrôlée, et c’est le second arbre qui entre', async () => {
    const b = banc(async (n, repo) => {
      if (n === 1) commit(repo, 'pendant.txt', 'entré pendant le contrôle\n')
      return { statut: 'vert' }
    })

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'merged' })
    expect(b.controles).toHaveLength(2)
    expect(b.controles[1].arbre).not.toBe(b.controles[0].arbre)
    expect(git(b.repo, 'rev-parse', 'main^{tree}')).toBe(b.controles[1].arbre)
  })

  /*
   * Une documentation que personne ne teste ne change le verdict d'aucun test : la recevoir pendant un contrôle
   * le faisait pourtant repartir de zéro.
   */
  it.each<[string, number, Record<string, string>, string?]>([
    ['un .md que personne ne teste', 1, { 'notes.md': '# notes\n' }],
    ['un .md cité par un test de main', 2, { 'notes.md': '# notes\n' }, 'main'],
    ['un .md cité par un test que le run apporte', 2, { 'notes.md': '# notes\n' }, 'run'],
    ['une image', 2, { 'image.png': 'png\n' }],
    ['un .md et du code', 2, { 'notes.md': '# notes\n', 'x.ts': 'export {}\n' }]
  ])('main reçoit pendant le contrôle %s : %i contrôle(s)', async (_nom, attendus, recus, test) => {
    const b = banc(async (n, repo) => {
      if (n === 1)
        for (const [fichier, contenu] of Object.entries(recus)) commit(repo, fichier, contenu)
      return { statut: 'vert' }
    })
    const lecteur = "it('lit', () => readFileSync('notes.md'))\n"
    if (test === 'main') commit(b.repo, 'lecteur.test.ts', lecteur)
    if (test === 'run') writeFileSync(join(b.copie, 'lecteur.test.ts'), lecteur)

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'merged' })
    expect(b.controles).toHaveLength(attendus)
    expect(existsSync(join(b.repo, 'run.txt'))).toBe(true)
    for (const fichier of Object.keys(recus)) expect(existsSync(join(b.repo, fichier))).toBe(true)
  })

  it('deux runs et un fil de chat attendent : un seul contrôle, trois entrées et trois commits', async () => {
    const b = banc(async () => ({ statut: 'vert' }))
    const controlesDuGroupe: string[][] = []
    entreesParProjet.brancherLeControle({
      controler: async ({ fichiers }) => {
        controlesDuGroupe.push(fichiers)
        return { statut: 'vert' }
      },
      journal: join(b.copie, '..', 'entrees-groupees')
    })
    b.co.begin('run-b', 'Builder', true)
    writeFileSync(join(b.gestionnaire.pathFor('run-b'), 'run-b.txt'), 'travail du second\n')
    const duChat = {
      dossierDeDonnees: join(b.copie, '..', 'donnees'),
      depot: b.repo,
      tache: 'conv-1',
      sansDistant: true as const
    }
    const copieDuChat = await ouvrirLaCopieDeTache(duChat)
    if (!copieDuChat.ok) throw new Error(copieDuChat.raison)
    writeFileSync(join(copieDuChat.chemin, 'chat.txt'), 'travail du chat\n')
    const controleDuChat = vi.fn<ControleDeFusion>(async () => undefined)
    const avant = git(b.repo, 'rev-parse', 'HEAD')

    let liberer = (): void => {}
    const occupe = entreesParProjet.passer(
      [cleDuProjet(b.repo)],
      () => new Promise<void>((suite) => (liberer = suite))
    )
    const arrivees = vi.spyOn(entreesParProjet, 'entrer')
    const issues = Promise.all([
      b.co.endAsync('run-a'),
      b.co.endAsync('run-b'),
      entrerLeTravailDeLaCopie({ ...duChat, controler: controleDuChat })
    ])
    await attendreQue(() => arrivees.mock.calls.length === 3)
    arrivees.mockRestore()
    liberer()
    await occupe

    expect(await issues).toMatchObject([
      { outcome: 'merged' },
      { outcome: 'merged' },
      { ok: true, etat: 'entree', fichiers: ['chat.txt'] }
    ])
    expect(controlesDuGroupe).toEqual([['chat.txt', 'run-b.txt', 'run.txt']])
    // Aucun contrôle propre : celui du chat n'est appelé que pour ses refus, tests acquis.
    expect(b.controles).toHaveLength(0)
    expect(controleDuChat.mock.calls.map((appel) => appel[3])).toEqual([true])
    expect(git(b.repo, 'rev-list', '--first-parent', '--count', `${avant}..HEAD`)).toBe('3')
    for (const fichier of ['run.txt', 'run-b.txt', 'chat.txt'])
      expect(existsSync(join(b.repo, fichier))).toBe(true)
  })

  it('deux runs finissent ensemble : le second attend l’entrée du premier, un seul contrôle chacun', async () => {
    const b = banc(async () => {
      // Le temps que l'autre run arrive : sans file, les deux contrôles partent de la même base.
      await new Promise((suite) => setTimeout(suite, 1_500))
      return { statut: 'vert' }
    })
    b.co.begin('run-b', 'Builder', true)
    writeFileSync(join(b.gestionnaire.pathFor('run-b'), 'run-b.txt'), 'travail du second\n')

    const issues = await Promise.all([b.co.endAsync('run-a'), b.co.endAsync('run-b')])

    expect(issues.map((i) => i?.outcome)).toEqual(['merged', 'merged'])
    expect(b.controles).toHaveLength(2)
    expect(existsSync(join(b.repo, 'run.txt'))).toBe(true)
    expect(existsSync(join(b.repo, 'run-b.txt'))).toBe(true)
  })

  it('un contrôle en échec libère le run suivant', async () => {
    const b = banc(async (n) =>
      n === 1 ? { statut: 'rouge', detail: 'tests rouges' } : { statut: 'vert' }
    )
    b.co.begin('run-b', 'Builder', true)
    writeFileSync(join(b.gestionnaire.pathFor('run-b'), 'run-b.txt'), 'travail du second\n')

    const issues = await Promise.all([b.co.endAsync('run-a'), b.co.endAsync('run-b')])

    expect(issues.map((i) => i?.outcome).sort()).toEqual(['blocked', 'merged'])
  })

  it('un run attend l’entrée d’un fil de chat déjà en cours dans le même projet', async () => {
    const b = banc(async () => ({ statut: 'vert' }))
    let liberer = (): void => {}
    const entreeDuChat = entreesParProjet.passer(
      [cleDuProjet(b.repo)],
      () => new Promise<void>((suite) => (liberer = suite))
    )
    const fin = b.co.endAsync('run-a')
    await new Promise((suite) => setTimeout(suite, 1_500))
    expect(b.controles).toHaveLength(0)

    commit(b.repo, 'chat.txt', 'entré par le chat\n')
    liberer()
    await entreeDuChat

    expect(await fin).toMatchObject({ outcome: 'merged' })
    expect(b.controles).toHaveLength(1)
  })

  it('la base avance à chaque contrôle : rien n’entre sans contrôle, refus réessayable', async () => {
    const b = banc(async (n, repo) => {
      commit(repo, `pendant-${n}.txt`, 'encore\n')
      return { statut: 'vert' }
    })

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'blocked', reason: 'base-in-progress' })
    expect(existsSync(join(b.repo, 'run.txt'))).toBe(false)
    expect(git(b.repo, 'log', '--format=%s', '-1')).toBe('ajoute pendant-2.txt')
  })

  /*
   * Le fil pousse lui-même son travail, puis le dossier local le reçoit : le contrôle parti juste avant
   * continuait près d'une heure pour rien. Vrais programmes, qui ne finissent pas seuls avant la borne du test.
   */
  it.each<[string, boolean, Record<string, string>]>([
    ['la suite du projet', false, { test: 'node sans-fin.mjs' }],
    [
      'les tests ciblés d’un lot',
      true,
      { test: 'node -e "process.exit(0)"', 'test:cibles': 'node sans-fin.mjs' }
    ],
    ['les tests vitest concernés', false, { test: 'vitest run' }]
  ])(
    'le travail entre dans la base pendant %s : tout s’arrête, rien n’entre deux fois',
    async (_nom, lot, scripts) => {
      const repo = tempRepo()
      const temoin = join(repo, '..', `temoin-${Date.now()}.txt`)
      const gestionnaire = vraiGestionnaire(repo)
      writeFileSync(join(repo, '.gitignore'), 'node_modules\n')
      commit(repo, 'package.json', JSON.stringify({ name: 'b', private: true, scripts }))
      commit(repo, 'run.test.ts', "import './run'\n")
      commit(
        repo,
        'sans-fin.mjs',
        `import { writeFileSync } from 'node:fs'
writeFileSync(${JSON.stringify(temoin)}, String(process.pid))
setTimeout(() => process.exit(1), 600_000)
`
      )
      const bin = join(repo, 'node_modules', '.bin')
      mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'vitest.cmd'), '@node sans-fin.mjs\r\n')
      writeFileSync(join(bin, 'vitest'), '#!/bin/sh\nexec node sans-fin.mjs\n', { mode: 0o755 })

      const bus = new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)
      if (lot)
        bus.plansDeLots = {
          planDuFil: () => ({
            role: 'enfant',
            rang: 1,
            plan: { statut: 'en-cours', lots: [{ rang: 1, etat: 'en-cours' }] }
          })
        } as never
      const issues: unknown[] = []
      const co = new RunWorktreeCoordinator({
        manager: gestionnaire,
        nowFn: () => 1,
        controlerLaFusion: async (runId) => {
          const issue = await controlerLaFusionDuRun({
            repo,
            copie: gestionnaire.pathFor(runId),
            runId,
            fils: ['conv-1'],
            controler: controleurCommunDUnArbre({
              typer: async () => ({ lancee: true, exitCode: 0, sortie: '' }),
              verifier: (...recu) => bus.verifierAvantPublication(...recu)
            })
          })
          issues.push(issue)
          return issue
        }
      })
      co.begin('run-a', 'Builder', true)
      writeFileSync(join(gestionnaire.pathFor('run-a'), 'run.ts'), 'export {}\n')

      const fin = co.endAsync('run-a')
      await attendreQue(() => existsSync(temoin) && readFileSync(temoin, 'utf8') !== '')
      const pid = Number(readFileSync(temoin, 'utf8'))
      // Une première avance sans ce travail n'arrête rien ; la seconde l'apporte.
      commit(repo, 'autre.txt', 'un autre fil\n')
      const main = commit(repo, 'run.ts', 'export {}\n')

      expect((await fin)?.outcome).not.toBe('blocked')
      expect(issues).toEqual([{ etat: 'sans-controle' }])
      expect(git(repo, 'rev-parse', 'main^{tree}')).toBe(git(repo, 'rev-parse', `${main}^{tree}`))
      await attendreQue(() => {
        try {
          process.kill(pid, 0)
          return false
        } catch {
          return arbresSuivis().length === 0
        }
      })
    }
  )

  it.each<[string, VerdictDUnArbre, object]>([
    ['vert', { statut: 'vert' }, { etat: 'vert' }],
    ['rouge', { statut: 'rouge', detail: 'x' }, { etat: 'bloque', reason: 'fusion-rouge' }]
  ])(
    'la base avance sans ce travail : le contrôle va au bout, et son %s est gardé',
    async (_nom, verdict, attendu) => {
      const repo = tempRepo()
      const copie = vraiGestionnaire(repo).acquire('run-a')
      writeFileSync(join(copie, 'run.txt'), 'travail du run\n')
      const arrets: (boolean | undefined)[] = []

      const issue = await controlerLaFusionDuRun({
        repo,
        copie,
        runId: 'run-a',
        controler: async ({ arret }) => {
          if (arrets.length === 0) {
            commit(repo, 'autre.txt', 'un autre fil\n')
            // Le temps que la surveillance voie la base bouger et refasse la fusion.
            await new Promise((suite) => setTimeout(suite, 4_000))
          }
          arrets.push(arret?.aborted)
          return verdict
        }
      })

      expect(issue).toMatchObject(attendu)
      // Vert : la base a changé de code, donc un second contrôle, comme avant.
      expect(arrets).toEqual(verdict.statut === 'vert' ? [false, false] : [false])
    }
  )

  it('contrôle indisponible : la base ne bouge pas, et la reprise automatique relance', async () => {
    const b = banc(async () => ({
      statut: 'indisponible',
      detail: 'Tests non vérifiés : lanceur mort'
    }))
    const main = git(b.repo, 'rev-parse', 'main')

    const issue = await b.co.endAsync('run-a')

    expect(issue).toMatchObject({ outcome: 'blocked', reason: 'controle-indisponible' })
    expect(git(b.repo, 'rev-parse', 'main')).toBe(main)
    expect(CAUSES_REESSAYABLES.has('controle-indisponible')).toBe(true)
  })

  /*
   * SUITE COUPÉE PAR LE TEMPS, de la mesure à la base : le vrai choix des tests, la vraie file des entrées,
   * les vraies reprises. Seul le lanceur est remplacé, par ce qu'il rend au plafond.
   */
  const bancCoupe = (sorties: string[], horloge: { t: number }) => {
    const repo = tempRepo()
    writeFileSync(join(repo, 'package.json'), '{"name":"b","scripts":{"test":"vitest run"}}')
    commit(repo, 'run.test.ts', "import './run'\n")
    const bus = new AppCommandBus({ executionWorkspace: repo } as never, () => undefined)
    let mesures = 0
    vi.spyOn(bus, 'spawnVerify').mockImplementation(async (_argv, _cwd, label) => ({
      allowed: true,
      ...verifyTimeoutOutcome(label, 600_000, sorties[mesures++] ?? sorties.at(-1))
    }))
    const gestionnaire = vraiGestionnaire(repo)
    const co = new RunWorktreeCoordinator({
      manager: gestionnaire,
      nowFn: () => horloge.t,
      controlerLaFusion: (runId) =>
        controlerLaFusionDuRun({
          repo,
          copie: gestionnaire.pathFor(runId),
          runId,
          controler: controleurCommunDUnArbre({
            typer: async () => ({ lancee: true, exitCode: 0, sortie: '' }),
            verifier: (racine, fichiers) => bus.verifierAvantPublication(racine, fichiers)
          })
        })
    })
    co.arreterLeBalayageAutomatique()
    co.begin('run-a', 'Builder', true)
    writeFileSync(join(gestionnaire.pathFor('run-a'), 'run.ts'), 'export {}\n')
    const balayer = async (): Promise<string[]> => {
      horloge.t += DELAI_ENTRE_DEUX_REPECHAGES_MS
      return co.repecherLesTravauxEnAttente()
    }
    return { repo, co, balayer, mesures: () => mesures }
  }
  const vue = (co: RunWorktreeCoordinator) => co.activity().find((a) => a.agentId === 'run-a')

  it('coupée à chaque essai : la base ne bouge pas, les reprises s’arrêtent et le disent', async () => {
    const b = bancCoupe([' ✓ autre.test.ts (3 tests) 12ms'], { t: 1 })
    const main = git(b.repo, 'rev-parse', 'main')

    expect(await b.co.endAsync('run-a')).toMatchObject({
      outcome: 'blocked',
      reason: 'controle-indisponible',
      detail: expect.stringContaining('tests coupés par le temps, aucun test en échec')
    })
    for (let essai = 1; essai <= ESSAIS_AUTOMATIQUES_MAX; essai++) {
      expect(vue(b.co)?.plusDeReprise).toBeFalsy()
      expect(await b.balayer()).toEqual(['run-a'])
    }
    expect(vue(b.co)).toMatchObject({
      publication: 'blocked',
      attentionReason: 'controle-indisponible',
      plusDeReprise: true
    })
    expect(vue(b.co)?.detail).toMatch(
      /tests coupés par le temps, aucun test en échec.*3 reprises automatiques.*ne réessaie plus/s
    )
    expect(await b.balayer()).toEqual([])
    expect(b.mesures()).toBe(1 + ESSAIS_AUTOMATIQUES_MAX)
    expect(git(b.repo, 'rev-parse', 'main')).toBe(main)
  })

  it('coupée avec un test nommé en échec : rouge, aucune reprise, la base ne bouge pas', async () => {
    const b = bancCoupe([' ❯ run.test.ts (2 tests | 1 failed) 12ms'], { t: 1 })
    const main = git(b.repo, 'rev-parse', 'main')

    expect(await b.co.endAsync('run-a')).toMatchObject({
      outcome: 'blocked',
      reason: 'fusion-rouge',
      detail: expect.stringContaining('run.test.ts')
    })
    expect(vue(b.co)?.plusDeReprise).toBe(true)
    expect(await b.balayer()).toEqual([])
    expect(git(b.repo, 'rev-parse', 'main')).toBe(main)
  })

  it('fusion simulée en conflit : aucun contrôle lancé, finalize rend son conflit', async () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const copie = gestionnaire.acquire('run-a')
    writeFileSync(join(copie, 'a.txt'), 'ligne1\nligne2 du run\nligne3\n')
    commit(repo, 'a.txt', 'ligne1\nligne2 de la base\nligne3\n')
    const controler = vi.fn<ControlerUnArbre>()

    const issue = await controlerLaFusionDuRun({ repo, copie, runId: 'run-a', controler })

    expect(issue).toEqual({ etat: 'sans-controle' })
    expect(controler).not.toHaveBeenCalled()
    expect(gestionnaire.finalize('run-a')).toMatchObject({ outcome: 'conflict' })
  })

  it('arbitrage du Hub (-X theirs) : l’arbre contrôlé est l’arbre publié', async () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const copie = gestionnaire.acquire('run-a')
    writeFileSync(join(copie, 'a.txt'), 'ligne1\nligne2 du run\nligne3\n')
    commit(repo, 'a.txt', 'ligne1\nligne2 de la base\nligne3\n')

    const issue = await controlerLaFusionDuRun({
      repo,
      copie,
      runId: 'run-a',
      conflictStrategy: 'theirs',
      controler: async () => ({ statut: 'vert' })
    })

    expect(issue).toMatchObject({ etat: 'vert' })
    const arbre = issue.etat === 'vert' ? issue.arbre : ''
    const publie = gestionnaire.finalize('run-a', {
      conflictStrategy: 'theirs',
      arbreControle: arbre
    })
    expect(publie).toMatchObject({ outcome: 'merged' })
    expect(git(repo, 'rev-parse', 'main^{tree}')).toBe(arbre)
    expect(lireLF(join(repo, 'a.txt'))).toBe('ligne1\nligne2 du run\nligne3\n')
  })

  it('finalize refuse une fusion qui n’est pas l’arbre contrôlé, sans avancer main', () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const copie = gestionnaire.acquire('run-a')
    writeFileSync(join(copie, 'run.txt'), 'travail du run\n')
    const main = git(repo, 'rev-parse', 'main')

    const issue = gestionnaire.finalize('run-a', {
      arbreControle: git(repo, 'rev-parse', 'main^{tree}')
    })

    expect(issue).toMatchObject({ outcome: 'blocked', reason: 'base-in-progress' })
    expect(git(repo, 'rev-parse', 'main')).toBe(main)
  })

  it('copie disparue : la photo est prise sur sa branche de récupération', async () => {
    const repo = tempRepo()
    const base = git(repo, 'rev-parse', 'HEAD')
    commit(repo, 'recupere.txt', 'travail récupéré\n')
    const recupere = git(repo, 'rev-parse', 'HEAD')
    git(repo, 'branch', 'autowin/recovery/run-a', recupere)
    git(repo, 'reset', '-q', '--hard', base)
    commit(repo, 'autre.txt', 'entré après\n')
    const controles: string[][] = []

    const issue = await controlerLaFusionDuRun({
      repo,
      copie: join(repo, '..', 'copie-absente'),
      runId: 'run-a',
      controler: async ({ fichiers }) => {
        controles.push(fichiers)
        return { statut: 'vert' }
      }
    })

    expect(issue).toMatchObject({ etat: 'vert' })
    expect(controles).toEqual([['recupere.txt']])
  })

  it('le rappel de l’app ne recontrôle pas un passage de porte du chat, et contrôle un run ordinaire', async () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const controles: { fichiers: string[]; fils?: readonly string[] }[] = []
    const rappel = rappelDuControleDeFusion({
      repo,
      copieDuRun: (runId) => gestionnaire.pathFor(runId),
      filsDuRun: () => ['conv-1'],
      controleur:
        () =>
        async ({ fichiers, fils }) => {
          controles.push({ fichiers, fils })
          return { statut: 'vert' }
        }
    })
    // L'identité que la porte donne à sa copie de publication (`garderLeTravailDuFil`).
    const porte = 'porte-conv-1-x'
    expect(estUnPassageDePorte(porte)).toBe(true)
    // Deux copies qui portent chacune du travail : seule la décision sur l'identité les distingue.
    writeFileSync(join(gestionnaire.acquire(porte), 'porte.txt'), 'travail du fil\n')
    writeFileSync(join(gestionnaire.acquire('run-a'), 'run.txt'), 'travail du run\n')

    expect(await rappel(porte)).toEqual({ etat: 'sans-controle' })
    expect(controles).toEqual([])

    expect(await rappel('run-a')).toMatchObject({ etat: 'vert' })
    expect(controles).toEqual([{ fichiers: ['run.txt'], fils: ['conv-1'] }])
  })

  it('aucun test pour ce qui part, établi fichier par fichier : passe ; typage non vérifié : bloque', async () => {
    const repo = tempRepo()
    const gestionnaire = vraiGestionnaire(repo)
    const copie = gestionnaire.acquire('run-a')
    writeFileSync(join(copie, 'notes.md'), '# notes\n')
    const sansTest = controleurCommunDUnArbre({
      typer: async () => ({ lancee: true, exitCode: 0, sortie: '' }),
      verifier: async () => ({ statut: 'sans-objet', raison: 'aucun test', sansTest: ['notes.md'] })
    })
    expect(
      await controlerLaFusionDuRun({ repo, copie, runId: 'run-a', controler: sansTest })
    ).toMatchObject({ etat: 'vert' })

    // Un fichier TypeScript du processus principal : le typage DOIT répondre, sinon rien n'entre.
    mkdirSync(join(copie, 'src', 'main'), { recursive: true })
    writeFileSync(join(copie, 'src', 'main', 'x.ts'), 'export const x = 1\n')
    const typageMort = controleurCommunDUnArbre({
      typer: async () => ({ lancee: false, exitCode: null, sortie: '', raison: 'tsc absent' }),
      verifier: async () => ({ statut: 'vert', commande: 'banc', testsJoues: 1 })
    })
    expect(
      await controlerLaFusionDuRun({ repo, copie, runId: 'run-a', controler: typageMort })
    ).toMatchObject({ etat: 'bloque', reason: 'controle-indisponible' })
  })
})
