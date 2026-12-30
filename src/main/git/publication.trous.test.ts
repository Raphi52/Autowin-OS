import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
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

afterEach(() => vi.restoreAllMocks())

const lancer = promisify(execFile)
const vraiGit: GitRunner = async (args, cwd, options) =>
  (await lancer('git', args, { cwd, env: { ...process.env, ...options?.env } })).stdout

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
