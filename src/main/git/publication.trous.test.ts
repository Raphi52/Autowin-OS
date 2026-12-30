import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { publierTourDeChat } from '../chat/chat-turn-publication'
import { controlesReussis } from '../chat/controles-de-publication.test-helpers'
import type { AppCommandBus } from '../commands/commands'
import { verifierAvantPublication } from '../commands/verification-avant-publication'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { cleanupAgentWorktree } from '../store/worktree-manager-copies'
import {
  defaultProcessIdentity,
  empreinteConnue,
  oublierEmpreintesProcessus,
  prechargerEmpreintesProcessus
} from '../store/worktree-manager-empreintes'

import { readGitDiff } from './git-read-main'
import { refDeBaseDuFil } from './photo-du-code'
import type { GitRunner } from '../runs/run-autoclose'

vi.mock('../gel/execution-hors-fil', async (original) => {
  const reel = await original<typeof import('../gel/execution-hors-fil')>()
  return { ...reel, execFileHorsFil: vi.fn(reel.execFileHorsFil) }
})

/**
 * Des défauts introduits exprès dans la publication et la fusion, que les autres tests ne voyaient pas
 * (`scripts/defauts-injectes.mjs`, tirage-3). Chaque cas couvre la fonction entière, pas la seule ligne.
 */

/** De vrais dépôts git : sous charge, les 5 s par défaut de vitest ne suffisent pas. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
  vi.restoreAllMocks()
  oublierEmpreintesProcessus()
})

const lancer = promisify(execFile)
const vraiGit: GitRunner = async (args, cwd, options) =>
  (await lancer('git', args, { cwd, env: { ...process.env, ...options?.env } })).stdout

describe('empreinte d’un processus — un numéro disparu ne garde jamais son ancienne empreinte', () => {
  const PID = 424_242
  /** `undefined` : le processus vit ; sinon le code que le système rend. */
  const systeme = (code?: string): void => {
    vi.spyOn(process, 'kill').mockImplementation(() => {
      if (code) throw Object.assign(new Error(code), { code })
      return true
    })
  }
  const memoriser = (): void => {
    systeme()
    prechargerEmpreintesProcessus([PID], () => new Map([[PID, 'ancienne']]))
    expect(empreinteConnue(PID)).toBe('ancienne')
  }
  const relue = (): string | null | undefined => {
    systeme()
    return defaultProcessIdentity(PID, () => 'nouvelle')
  }

  it.each([
    ['empreinteConnue', () => empreinteConnue(PID)],
    ['defaultProcessIdentity', () => defaultProcessIdentity(PID, () => 'jamais lue')]
  ])('%s : absent = undefined, interdit = null, et la mémoire est purgée', (_nom, lire) => {
    memoriser()
    systeme('ESRCH')
    expect(lire()).toBeUndefined()
    expect(relue()).toBe('nouvelle')
    oublierEmpreintesProcessus()
    memoriser()
    systeme('EPERM')
    expect(lire()).toBeNull()
    expect(relue()).toBe('nouvelle')
  })

  it('le préchargement purge un absent sans le sonder, et sonde un processus interdit', () => {
    memoriser()
    systeme('ESRCH')
    const sonde = vi.fn(() => new Map<number, string | null>())
    prechargerEmpreintesProcessus([PID, 0, -1, 1.5], sonde)
    expect(sonde).not.toHaveBeenCalled()
    expect(relue()).toBe('nouvelle')
    oublierEmpreintesProcessus()
    systeme('EPERM')
    prechargerEmpreintesProcessus([PID, PID], sonde)
    expect(sonde).toHaveBeenCalledExactlyOnceWith([PID])
  })
})

describe('le diff d’un fichier — une panne de git ne se lit jamais « aucun changement »', () => {
  const git = vi.mocked(execFileHorsFil)
  const rend = (stdout: string): void => void git.mockResolvedValueOnce({ stdout, stderr: '' })
  const echoue = (stdout: string): void =>
    void git.mockRejectedValueOnce(Object.assign(new Error('git a échoué'), { stdout, code: 1 }))
  const lire = (): ReturnType<typeof readGitDiff> => readGitDiff('D:/depot', 'a.txt')

  it('rend le diff, celui d’un fichier non suivi, et le diff écrit malgré un code d’erreur', async () => {
    rend('diff suivi')
    expect(await lire()).toEqual({ available: true, diff: 'diff suivi' })
    rend(' \n')
    echoue('diff neuf')
    expect(await lire()).toEqual({ available: true, diff: 'diff neuf' })
    echoue('diff partiel')
    expect(await lire()).toEqual({ available: true, diff: 'diff partiel' })
  })

  it('sans rien d’écrit, rend l’erreur de git', async () => {
    echoue(' \n')
    expect(await lire()).toEqual({ available: false, error: 'git a échoué' })
    git.mockRejectedValueOnce('git absent')
    expect(await lire()).toEqual({ available: false, error: 'git absent' })
  })
})

describe('retirer la copie d’un agent — un travail qui avance pendant le retrait n’est jamais perdu', () => {
  const ATTENDU = 'a'.repeat(40)
  const AVANCE = 'b'.repeat(40)
  const BRANCHE = 'autowin/recovery/agent-1'
  const REOUVERTE = `-c core.longpaths=true worktree add <copie> ${BRANCHE}`
  type Moteur = ThisParameterType<typeof cleanupAgentWorktree>

  /** Le moteur de copies, réduit à ce que le retrait lui demande ; chaque geste git est noté. */
  function retirer(surcharge: Record<string, unknown> = {}): {
    resultat: ReturnType<typeof cleanupAgentWorktree>
    gestes: string[]
    copie: string
    supprimee: ReturnType<typeof vi.fn>
  } {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-retrait-'))
    dossiers.push(racine)
    const copie = join(racine, 'agent-1')
    mkdirSync(copie)
    const gestes: string[] = []
    const supprimee = vi.fn(() => ({ deleted: true, advanced: false, files: [] }))
    const moteur = {
      worktreeRoot: racine,
      baseRepo: racine,
      tryGitFn: (_dossier: string, args: string[]) => {
        gestes.push(args.join(' ').replaceAll(copie, '<copie>'))
        return { code: 0, stdout: '', stderr: '' }
      },
      headAdvance: () => ({ advanced: false, files: [] }),
      unpublishedFiles: () => [],
      cleanupWorktree: (chemin: string) => {
        supprimerArbre(chemin)
        return { ok: true }
      },
      git: () => ATTENDU,
      apporteQuelqueChose: () => false,
      deleteRecoveryRefIfExpected: supprimee,
      ...surcharge
    } as unknown as Moteur
    const resultat = cleanupAgentWorktree.call(moteur, 'agent-1', copie, ATTENDU)
    return { resultat, gestes, copie, supprimee }
  }

  it('rien n’a bougé : la copie part, sa branche de secours aussi', () => {
    const { resultat, gestes, copie, supprimee } = retirer()
    expect(resultat).toEqual({ ok: true, advanced: false, files: [] })
    expect(existsSync(copie)).toBe(false)
    expect(gestes).not.toContain(REOUVERTE)
    expect(supprimee).toHaveBeenCalledExactlyOnceWith(BRANCHE, ATTENDU)
  })

  it('la branche a avancé pendant le retrait : la copie est rouverte et les fichiers sont nommés', () => {
    const { resultat, gestes, supprimee } = retirer({
      git: (_dossier: string, args: string[]) =>
        args[0] === 'rev-parse' ? AVANCE : 'a.txt\0b.txt\0'
    })
    expect(resultat).toEqual({ ok: false, advanced: true, files: ['a.txt', 'b.txt'] })
    expect(gestes.at(-1)).toBe(REOUVERTE)
    expect(supprimee).not.toHaveBeenCalled()
  })

  it('la branche avance au moment de la supprimer : même issue', () => {
    const { resultat, gestes } = retirer({
      deleteRecoveryRefIfExpected: () => ({ deleted: false, advanced: true, files: ['c.txt'] })
    })
    expect(resultat).toEqual({ ok: false, advanced: true, files: ['c.txt'] })
    expect(gestes.at(-1)).toBe(REOUVERTE)
  })

  it('un commit que rien d’autre ne porte garde sa branche de secours', () => {
    const { resultat, supprimee } = retirer({ apporteQuelqueChose: () => true })
    expect(resultat).toEqual({ ok: true, advanced: false, files: [] })
    expect(supprimee).not.toHaveBeenCalled()
  })

  it('du travail apparu avant ou pendant la mise à l’écart : la copie reste à sa place', () => {
    const avant = retirer({ headAdvance: () => ({ advanced: true, files: ['a.txt'] }) })
    expect(avant.resultat).toEqual({ ok: false, advanced: true, files: ['a.txt'] })
    expect(existsSync(avant.copie)).toBe(true)

    let lectures = 0
    const pendant = retirer({
      headAdvance: () =>
        ++lectures > 1 ? { advanced: true, files: ['a.txt'] } : { advanced: false, files: [] },
      unpublishedFiles: () => ['a.txt', 'neuf.txt']
    })
    expect(pendant.resultat).toEqual({ ok: false, advanced: true, files: ['a.txt', 'neuf.txt'] })
    expect(existsSync(pendant.copie)).toBe(true)
    expect(pendant.gestes.at(-1)).toBe('worktree repair <copie>')
  })

  it.each([
    ['la branche de secours ne se pose pas', 'switch'],
    ['le lien de la copie écartée ne se répare pas', 'repair']
  ])('%s : la copie reste à sa place', (_cas, refuse) => {
    const { resultat, copie } = retirer({
      tryGitFn: (_dossier: string, args: string[]) => ({
        code: args.includes(refuse) ? 1 : 0,
        stdout: '',
        stderr: ''
      })
    })
    expect(resultat).toEqual({ ok: false, advanced: false, files: [] })
    expect(existsSync(copie)).toBe(true)
  })

  it('un retrait raté remet la copie à sa place et nomme ce qu’elle porte', () => {
    let lectures = 0
    const { resultat, copie } = retirer({
      cleanupWorktree: () => ({ ok: false, detail: 'tenue' }),
      ownershipIssue: () => undefined,
      unpublishedFiles: () => (++lectures === 1 ? [] : ['neuf.txt'])
    })
    expect(resultat).toEqual({ ok: false, advanced: false, files: ['neuf.txt'] })
    expect(existsSync(copie)).toBe(true)
  })
})

describe('un tour dont git tombe en panne rend un échec, jamais une exception ni un silence', () => {
  const enPanneSur =
    (commande: string, erreur: unknown): GitRunner =>
    async (args, cwd, options) => {
      if (args[0] === commande) throw erreur
      return vraiGit(args, cwd, options)
    }

  /** Un dépôt et la copie détachée du fil, qui porte un fichier modifié : aucun essai n'y écrit. */
  let racine: string
  let repo: string
  let copie: string
  beforeAll(async () => {
    racine = mkdtempSync(join(tmpdir(), 'autowin-trous-panne-'))
    repo = join(racine, 'depot')
    copie = join(racine, 'copie')
    mkdirSync(repo)
    writeFileSync(join(repo, 'a.txt'), 'base\n')
    await vraiGit(['init', '-q', '-b', 'travail'], repo)
    await vraiGit(['config', 'user.email', 't@t.t'], repo)
    await vraiGit(['config', 'user.name', 'T'], repo)
    await vraiGit(['add', '-A'], repo)
    await vraiGit(['commit', '-qm', 'base'], repo)
    await vraiGit(['worktree', 'add', '-q', '--detach', copie, 'HEAD'], repo)
    await vraiGit(['update-ref', refDeBaseDuFil('conv-1')!, 'HEAD'], repo)
    writeFileSync(join(copie, 'a.txt'), 'du fil\n')
    writeFileSync(join(repo, 'a.txt'), 'du dossier partagé\n')
  })
  afterAll(() => supprimerArbre(racine))

  it.each([
    ['une erreur', new Error('index illisible'), 'index illisible'],
    ['autre chose qu’une erreur', 'coupé net', 'coupé net']
  ])('par la porte de la copie : %s', async (_cas, erreur, attendu) => {
    const ouvrir = vi.fn()
    const rapport = await publierTourDeChat({
      ...controlesReussis,
      conversationId: 'conv-1',
      turnId: 'tour-1',
      request: 'corrige',
      traces: [],
      debut: { repo: copie, dirty: [], startedAt: 1 },
      runGit: enPanneSur('write-tree', erreur),
      porte: { depot: repo, publication: { ouvrir, fermer: vi.fn() } }
    })
    expect(rapport?.project).toEqual({ status: 'failed', error: attendu })
    expect(ouvrir).not.toHaveBeenCalled()
  })

  it.each([
    ['une erreur', new Error('index illisible'), 'index illisible'],
    ['autre chose qu’une erreur', 'coupé net', 'coupé net']
  ])('dans le dossier partagé : %s', async (_cas, erreur, attendu) => {
    const rapport = await publierTourDeChat({
      ...controlesReussis,
      conversationId: 'conv-1',
      turnId: 'tour-1',
      request: 'corrige',
      traces: [
        {
          timestamp: new Date(5_000).toISOString(),
          conversationId: 'conv-1',
          turnId: 'tour-1',
          workspaceRoot: repo,
          source: 'chat_tool',
          paths: ['a.txt']
        }
      ],
      debut: { repo, dirty: [], startedAt: 1 },
      runGit: enPanneSur('status', erreur)
    })
    expect(rapport?.project).toEqual({ status: 'failed', error: attendu })
  })
})

describe('un lanceur de tests mort avant son rapport : la raison dit ce qu’il a laissé', () => {
  let repo: string
  beforeAll(async () => {
    repo = mkdtempSync(join(tmpdir(), 'autowin-trous-lanceur-'))
    mkdirSync(join(repo, 'src'))
    writeFileSync(join(repo, 'package.json'), '{"scripts":{"test":"vitest run"}}')
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1\n')
    writeFileSync(join(repo, 'src', 'a.test.ts'), "import './a'\n")
    await vraiGit(['init', '-q'], repo)
    await vraiGit(['add', '-A'], repo)
  })
  afterAll(() => supprimerArbre(repo))

  it.each([
    ['rien', '', 'aucune sortie'],
    ['des lignes vides', ' \r\n\n', 'aucune sortie'],
    ['une ligne d’erreur, même suivie d’autres', 'départ\nError: boum\nfin', 'Error: boum'],
    ['une mémoire épuisée', 'départ\nJS heap out of memory\nfin', 'JS heap out of memory'],
    ['aucune erreur : sa dernière ligne', 'départ\n  fin  \n', 'fin'],
    ['une ligne trop longue, coupée à 200', 'x'.repeat(300), 'x'.repeat(200)]
  ])('%s', async (_cas, output, attendu) => {
    const mesurerAvecRapport = async (): Promise<unknown> => ({
      allowed: true,
      ok: false,
      exitCode: 1,
      command: 'vitest',
      output,
      parPortee: true
    })
    const verdict = await verifierAvantPublication(
      { mesurerAvecRapport } as unknown as AppCommandBus,
      repo,
      ['src/a.ts']
    )
    expect(verdict).toEqual({
      statut: 'non-verifie',
      raison: `vitest : code 1, aucun rapport de tests (${attendu})`
    })
  })
})
