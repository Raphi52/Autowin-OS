import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConversationFileTrace } from '../activity/conversation-file-trace-spool'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { GitRunner } from '../runs/run-autoclose'
import { leTourLaisseDuTravail } from './chat-turn-publication'

/*
 * UN DOSSIER HORS DE TOUT DÉPÔT GIT (conv-254, 21/12/2026 : « arrête de me mettre envoi refusé »). Le fil
 * travaillait dans « Gestion Boucherie », un dossier sans `.git` ni au-dessus, mis en ligne par son propre
 * script. Après chaque tour, `git status` y échouait, la règle « dans le doute, il reste du travail » le
 * prenait pour un travail retenu, et le fil recevait « ⛔ Envoi refusé » pour un envoi qui ne pouvait pas
 * exister. Un fichier qu'aucun dépôt ne contient n'a rien à publier ; le doute (git muet DANS un dépôt)
 * répond toujours oui.
 */

vi.setConfig({ testTimeout: 30_000 })

const run = promisify(execFile)
const realGit: GitRunner = async (args, cwd) => (await run('git', args, { cwd })).stdout

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) supprimerArbre(d)
})

function dossierTemporaire(): string {
  const d = mkdtempSync(join(tmpdir(), 'aw-hors-depot-'))
  dirs.push(d)
  return d
}

function trace(workspaceRoot: string, paths: string[]): ConversationFileTrace {
  return {
    timestamp: new Date().toISOString(),
    conversationId: 'conv-test',
    turnId: 'tour-1',
    workspaceRoot,
    source: 'edit_file',
    paths
  }
}

const tour = { conversationId: 'conv-test', turnId: 'tour-1' }

describe('leTourLaisseDuTravail hors de tout dépôt git', () => {
  it('un fichier modifié dans un dossier sans dépôt ne laisse rien à publier, même quand git échoue', async () => {
    const projet = join(dossierTemporaire(), 'Gestion Boucherie')
    mkdirSync(join(projet, 'js'), { recursive: true })
    writeFileSync(join(projet, 'js', 'calc.js'), 'modifié\n')
    let appels = 0
    const gitQuiEchoue: GitRunner = async () => {
      appels += 1
      throw new Error('fatal: not a git repository (or any of the parent directories): .git')
    }
    const laisse = await leTourLaisseDuTravail({
      ...tour,
      traces: [trace(projet, ['js/calc.js'])],
      runGit: gitQuiEchoue
    })
    expect(laisse).toBe(false)
    expect(appels).toBe(0)
  })

  it('le même tour avec le vrai git : rien à publier', async () => {
    const projet = dossierTemporaire()
    writeFileSync(join(projet, 'README.md'), 'modifié\n')
    expect(
      await leTourLaisseDuTravail({
        ...tour,
        traces: [trace(projet, ['README.md'])],
        runGit: realGit
      })
    ).toBe(false)
  })

  it('un fichier non commité DANS un dépôt reste du travail à publier', async () => {
    const depot = dossierTemporaire()
    await run('git', ['init', '-b', 'main'], { cwd: depot })
    writeFileSync(join(depot, 'a.txt'), 'nouveau\n')
    expect(
      await leTourLaisseDuTravail({
        ...tour,
        traces: [trace(depot, ['a.txt'])],
        runGit: realGit
      })
    ).toBe(true)
  })

  it('dans un dépôt, un git muet garde la réponse prudente : oui', async () => {
    const depot = dossierTemporaire()
    mkdirSync(join(depot, '.git'))
    const gitMuet: GitRunner = async () => {
      throw new Error('git bloqué')
    }
    expect(
      await leTourLaisseDuTravail({
        ...tour,
        traces: [trace(depot, ['a.txt'])],
        runGit: gitMuet
      })
    ).toBe(true)
  })

  it('un tour qui touche un dossier sans dépôt ET un dépôt garde le travail du dépôt', async () => {
    const libre = dossierTemporaire()
    const depot = dossierTemporaire()
    await run('git', ['init', '-b', 'main'], { cwd: depot })
    writeFileSync(join(libre, 'x.txt'), 'libre\n')
    writeFileSync(join(depot, 'a.txt'), 'nouveau\n')
    expect(
      await leTourLaisseDuTravail({
        ...tour,
        repo: depot,
        traces: [trace(libre, ['x.txt']), trace(depot, ['a.txt'])],
        runGit: realGit
      })
    ).toBe(true)
  })
})
