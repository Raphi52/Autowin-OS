import { execFile } from 'node:child_process'
import { cpSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { GitRunner } from '../runs/run-autoclose'
import { lireLesCommitsDuLot, type CommitsDuLot } from './commits-du-lot'
import { controlerRetourDuLot } from './controle-lot-direct'

// De vrais appels à git, sur un poste où d'autres suites tournent : même délai que chat-turn-publication.test.ts.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const run = promisify(execFile)
const git: GitRunner = async (args, cwd) => (await run('git', args, { cwd })).stdout
const MOI = 'conv-3209'

let racine: string
let depot: string
let modele: string
let n = 0

async function creerDepot(dossier: string): Promise<string> {
  await run('git', ['init', '--bare', '-b', 'main', `${dossier}.git`])
  await run('git', ['clone', '-q', `${dossier}.git`, dossier])
  for (const [cle, valeur] of [
    ['user.name', 'Test'],
    ['user.email', 'test@exemple.fr'],
    ['core.autocrlf', 'false']
  ])
    await git(['config', cle!, valeur!], dossier)
  return dossier
}
const commiter = async (dossier: string, fichier: string, message: string): Promise<string> => {
  writeFileSync(join(dossier, fichier), `${message}\n`)
  await git(['add', fichier], dossier)
  await git(['commit', '-q', '-m', message], dossier)
  return (await git(['rev-parse', 'HEAD'], dossier)).trim()
}
const lire = (commandes: string[] = []): Promise<CommitsDuLot> =>
  lireLesCommitsDuLot({
    conversationId: MOI,
    depuis: Date.now() - 60_000,
    depot,
    commandes: commandes.map((texte) => ({ texte, dossier: depot })),
    runGit: git
  })

/** Un dépôt et son distant, copiés du modèle : une création par test coûtait dix appels à git. */
async function copier(nom: string): Promise<string> {
  const dossier = join(racine, `${nom}-${n}`)
  cpSync(modele, dossier, { recursive: true })
  cpSync(`${modele}.git`, `${dossier}.git`, { recursive: true })
  await git(['remote', 'set-url', 'origin', `${dossier}.git`], dossier)
  return dossier
}

beforeAll(async () => {
  racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'commits-du-lot-')))
  modele = await creerDepot(join(racine, 'modele'))
  await run('git', ['commit', '-q', '--allow-empty', '-m', 'base', '--date', '2020-01-01'], {
    cwd: modele,
    env: { ...process.env, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z' }
  })
  await git(['push', '-q', 'origin', 'main'], modele)
})
afterAll(() => supprimerArbre(racine))
beforeEach(async () => {
  n++
  depot = await copier('depot')
})

describe('les commits du tour, lus par git', () => {
  it('publié : rendu avec ses fichiers', async () => {
    const sha = await commiter(depot, 'a.ts', `fix: a (conv-3199, ${MOI})`)
    await git(['push', '-q', 'origin', 'main'], depot)
    expect(await lire()).toEqual({
      publies: [sha],
      nonPublies: [],
      fichiers: ['a.ts'],
      controlables: true
    })
  })

  it('commité sans être publié : nommé', async () => {
    const sha = await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    const lu = await lire()
    expect(lu.publies).toEqual([])
    expect(lu.nonPublies.join()).toContain(sha.slice(0, 8))
  })

  it('poussé seulement sur une branche à côté : pas publié', async () => {
    await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    await git(['push', '-q', 'origin', 'HEAD:refs/heads/a-cote'], depot)
    expect((await lire()).nonPublies).toHaveLength(1)
  })

  it('rejeu du 25/12/2026 : resté sur main local, rejoué au-dessus du distant et poussé = publié', async () => {
    const local = await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    const copie = join(racine, `rejeu-${n}`)
    await git(['worktree', 'add', '-q', '--detach', copie, 'origin/main'], depot)
    await commiter(copie, 'voisin.ts', 'feat: voisin (conv-1)')
    await git(['cherry-pick', local], copie)
    await git(['push', '-q', 'origin', 'HEAD:main'], copie)
    await git(['worktree', 'remove', '--force', copie], depot)
    const lu = await lire()
    expect(lu.nonPublies).toEqual([])
    expect(lu.publies).toHaveLength(1)
    expect(lu.fichiers).toEqual(['a.ts'])
  })

  it('un commit laissé dans une copie de travail détachée n’est pas publié', async () => {
    const copie = join(racine, `copie-${n}`)
    await git(['worktree', 'add', '-q', '--detach', copie, 'origin/main'], depot)
    await commiter(copie, 'a.ts', `fix: a (${MOI})`)
    expect((await lire()).nonPublies).toHaveLength(1)
  })

  it('le commit local d’un autre fil ne compte pas, même si ce tour a commité', async () => {
    await commiter(depot, 'b.ts', 'fix: b (conv-32090)')
    expect(await lire(['Bash · git commit -m x'])).toMatchObject({ publies: [], nonPublies: [] })
  })

  it('un commit sans nom de fil, local, est signalé si ce tour a commité, et lui seul', async () => {
    await commiter(depot, 'b.ts', 'fix: b')
    expect((await lire()).nonPublies).toEqual([])
    expect((await lire(['Bash · git commit -m "fix: b"'])).nonPublies).toHaveLength(1)
  })

  it('un second dépôt visité par une commande git est lu aussi, et ses fichiers restent au chef', async () => {
    const voisin = await copier('voisin')
    await commiter(voisin, 'c.ts', `docs: c (${MOI})`)
    const visite = [`Bash · cd "${voisin}" && git commit -m c`]
    expect((await lire(visite)).nonPublies).toHaveLength(1)
    await git(['push', '-q', 'origin', 'main'], voisin)
    expect(await lire(visite)).toMatchObject({ nonPublies: [], controlables: false })
  })

  it('un fichier publié qui diffère dans le dossier partagé ne peut pas y être contrôlé', async () => {
    await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    await git(['push', '-q', 'origin', 'main'], depot)
    writeFileSync(join(depot, 'a.ts'), 'le brouillon d’un autre fil\n')
    expect((await lire()).controlables).toBe(false)
  })

  it('une fusion sans contenu propre ne retient rien', async () => {
    const local = await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    const copie = join(racine, `fusion-${n}`)
    await git(['worktree', 'add', '-q', '--detach', copie, 'origin/main'], depot)
    await commiter(copie, 'voisin.ts', 'feat: voisin (conv-1)')
    await git(['cherry-pick', local], copie)
    await git(['push', '-q', 'origin', 'HEAD:main'], copie)
    await git(['worktree', 'remove', '--force', copie], depot)
    await git(['merge', '-q', '--no-edit', 'origin/main'], depot)
    expect((await lire(['Bash · git commit && git merge origin/main'])).nonPublies).toEqual([])
  })
})

describe('le verdict rendu au plan, sur les vrais commits', () => {
  const retour = { ok: true, turnId: 'tour', cancelled: false }
  const vert = { statut: 'vert' as const, testsJoues: 3, commande: 'vitest run' }
  const muet = { statut: 'non-verifie' as const, raison: 'aucun test' }

  it('déjà publié par l’agent : ses fichiers sont contrôlés, et le lot est prouvé par ces tests seuls', async () => {
    await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    await git(['push', '-q', 'origin', 'main'], depot)
    const verifier = vi.fn(async () => vert)
    const r = await controlerRetourDuLot(retour, Promise.resolve(undefined), verifier, lire)
    expect(verifier).toHaveBeenCalledExactlyOnceWith(['a.ts'])
    expect(r).toMatchObject({ orchestrationReussie: true })

    const sans = await controlerRetourDuLot(
      retour,
      Promise.resolve(undefined),
      async () => muet,
      lire
    )
    expect(sans.echecOrchestration).toBeUndefined()
    expect(sans.orchestrationReussie).toBe(false)
  })

  it('commité sans être publié : échec, sans lancer de test', async () => {
    await commiter(depot, 'a.ts', `fix: a (${MOI})`)
    const verifier = vi.fn(async () => vert)
    const r = await controlerRetourDuLot(retour, Promise.resolve(undefined), verifier, lire)
    expect(r.echecOrchestration).toMatch(/pas publié/)
    expect(r.orchestrationReussie).toBe(false)
    expect(verifier).not.toHaveBeenCalled()
  })
})
