import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { arbreDeLaCopie } from '../orchestration/garder-un-essai'
import { defaultGitRunner, type GitRunner } from '../runs/run-autoclose'
import {
  ligneDeMiseAJour,
  mettreLaCopieDuFilAJour,
  recalerLaBaseSurLaCopie
} from './copie-du-fil-a-jour'
import { ouvrirLaCopieDeTache } from '../copies/copie-de-tache'
import { avancerLaBaseDuFil, lireLaBaseDuFil } from './photo-du-code'

/**
 * La copie d'un fil suit main au début de chaque tour, et ne perd jamais rien.
 * Entrées qui doivent faire échouer une version fausse :
 *  - un fichier ajouté, un modifié et un retiré par un autre fil dans main : la copie doit les avoir
 *    tous les trois, retrait compris ;
 *  - un fichier que le fil a créé (non suivi dans la copie) et déjà fait entrer dans main : il doit
 *    devenir suivi, sans rien laisser « modifié » ;
 *  - une copie qui porte un travail pas encore entré dans main : elle ne doit pas bouger d'un octet ;
 *  - après la mise à jour, le passage suivant de la porte ne doit publier QUE le travail du fil.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

const run = promisify(execFile)
const git = async (cwd: string, ...args: string[]): Promise<string> =>
  (await run('git', args, { cwd })).stdout.trim()
const lire = (chemin: string): string => readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n')

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})

/** Un dépôt sur main et la copie du fil `conv-1`, ouverte et pourvue de sa base. */
async function depotEtCopie(): Promise<{ repo: string; copie: string }> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-copie-a-jour-'))
  dossiers.push(racine)
  const repo = join(racine, 'depot')
  mkdirSync(repo)
  await git(repo, 'init', '-b', 'main')
  await git(repo, 'config', 'user.name', 'Test')
  await git(repo, 'config', 'user.email', 'test@example.invalid')
  writeFileSync(join(repo, 'a.txt'), 'a d’origine\n')
  writeFileSync(join(repo, 'c.txt'), 'c, bientôt retiré\n')
  writeFileSync(join(repo, '.gitignore'), 'ignore/\n')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-m', 'base')
  const ouverte = await ouvrirLaCopieDeTache({
    dossierDeDonnees: racine,
    depot: repo,
    tache: 'conv-1',
    sansDistant: true
  })
  if (!ouverte.ok) throw new Error(ouverte.raison)
  return { repo, copie: ouverte.chemin }
}

/** Un autre fil publie dans main : un ajout, une modification, un retrait. */
async function unAutreFilPublie(repo: string): Promise<void> {
  writeFileSync(join(repo, 'a.txt'), 'a modifié par un autre fil\n')
  writeFileSync(join(repo, 'b.txt'), 'b ajouté par un autre fil\n')
  await git(repo, 'rm', '-q', 'c.txt')
  await git(repo, 'add', '-A')
  await git(repo, 'commit', '-m', 'autre fil')
}

/** La porte, réduite à ce qui compte ici : main reçoit l'écart du fil, la base avance au passage. */
async function passerLaPorte(repo: string, copie: string): Promise<void> {
  const gitRunner = await defaultGitRunner()
  const base = (await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })) as string
  const arbre = await arbreDeLaCopie(copie, gitRunner)
  const passage = await git(copie, 'commit-tree', arbre, '-p', base, '-m', 'passage')
  await git(repo, 'merge', '-q', '--no-edit', passage)
  const avancee = await avancerLaBaseDuFil({
    dossier: copie,
    conversationId: 'conv-1',
    depuis: base,
    vers: passage
  })
  expect(avancee.ok).toBe(true)
}

describe('mettreLaCopieDuFilAJour — la copie suit main sans rien perdre', () => {
  it('apporte l’ajout, la modification et le retrait d’un autre fil, puis la base suit main', async () => {
    const { repo, copie } = await depotEtCopie()
    await unAutreFilPublie(repo)
    const main = await git(repo, 'rev-parse', 'HEAD')

    const issue = await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({ fait: 'mise-a-jour', fichiers: 3, main, base: main })
    expect(lire(join(copie, 'a.txt'))).toBe('a modifié par un autre fil\n')
    expect(lire(join(copie, 'b.txt'))).toBe('b ajouté par un autre fil\n')
    expect(existsSync(join(copie, 'c.txt'))).toBe(false)
    expect(await git(copie, 'rev-parse', 'HEAD')).toBe(main)
    expect(await git(copie, 'status', '--porcelain')).toBe('')
    expect(ligneDeMiseAJour(issue)).toBe(
      '🔄 Copie du fil mise à jour avec main : 3 fichiers venus des autres fils.'
    )
  })

  it('un fichier créé par le fil et déjà entré dans main devient suivi, sans rien laisser modifié', async () => {
    const { repo, copie } = await depotEtCopie()
    writeFileSync(join(copie, 'du-fil.txt'), 'écrit par le fil\n')
    mkdirSync(join(copie, 'ignore'))
    writeFileSync(join(copie, 'ignore', 'cache.txt'), 'ignoré, reste là\n')
    await passerLaPorte(repo, copie)
    await unAutreFilPublie(repo)

    const issue = await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue.fait).toBe('mise-a-jour')
    expect(lire(join(copie, 'du-fil.txt'))).toBe('écrit par le fil\n')
    expect(lire(join(copie, 'b.txt'))).toBe('b ajouté par un autre fil\n')
    expect(lire(join(copie, 'ignore', 'cache.txt'))).toBe('ignoré, reste là\n')
    expect(await git(copie, 'status', '--porcelain')).toBe('')
  })

  it('après la mise à jour, la porte suivante ne voit QUE le travail du fil', async () => {
    const { repo, copie } = await depotEtCopie()
    await unAutreFilPublie(repo)
    await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-1', depot: repo })
    writeFileSync(join(copie, 'a.txt'), 'a repris par le fil\n')

    const base = (await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })) as string
    const arbre = await arbreDeLaCopie(copie, await defaultGitRunner())

    expect(await git(copie, 'diff', '--name-only', base, arbre)).toBe('a.txt')
  })

  it('une copie qui porte du travail pas encore entré dans main ne bouge pas', async () => {
    const { repo, copie } = await depotEtCopie()
    const head = await git(copie, 'rev-parse', 'HEAD')
    const base = await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })
    writeFileSync(join(copie, 'a.txt'), 'travail du fil, pas publié\n')
    await unAutreFilPublie(repo)

    const issue = await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({
      fait: 'laissee',
      raison: 'elle porte du travail qui n’est pas encore entré dans main'
    })
    expect(lire(join(copie, 'a.txt'))).toBe('travail du fil, pas publié\n')
    expect(existsSync(join(copie, 'b.txt'))).toBe(false)
    expect(existsSync(join(copie, 'c.txt'))).toBe(true)
    expect(await git(copie, 'rev-parse', 'HEAD')).toBe(head)
    expect(await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })).toBe(base)
    expect(ligneDeMiseAJour(issue)).toBe(
      '⚠️ Copie du fil pas mise à jour avec main : elle porte du travail qui n’est pas encore entré dans main.'
    )
  })

  it('main n’a pas bougé : rien à faire, rien à dire', async () => {
    const { repo, copie } = await depotEtCopie()
    const issue = await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-1', depot: repo })
    expect(issue).toEqual({ fait: 'deja-a-jour' })
    expect(ligneDeMiseAJour(issue)).toBeNull()
  })

  it('sans base, la copie reste telle quelle et la raison est rendue', async () => {
    const { repo, copie } = await depotEtCopie()
    const issue = await mettreLaCopieDuFilAJour({ copie, conversationId: 'conv-2', depot: repo })
    expect(issue).toEqual({ fait: 'laissee', raison: 'la copie n’a pas de base' })
  })
})

describe('recalerLaBaseSurLaCopie — la base suit la copie posée sur main, jamais plus loin', () => {
  it('l’agent a commité dans sa copie posée sur main : la base s’arrête au commit de main', async () => {
    const { repo, copie } = await depotEtCopie()
    const avant = await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })
    await unAutreFilPublie(repo)
    const main = await git(repo, 'rev-parse', 'HEAD')
    await git(copie, 'checkout', '-q', '--detach', main)
    writeFileSync(join(copie, 'd.txt'), 'travail commité par l’agent\n')
    await git(copie, 'add', 'd.txt')
    await git(copie, 'commit', '-qm', 'travail du fil')

    const issue = await recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({ fait: 'recalee', depuis: avant, vers: main })
    // Le commit de l'agent reste hors de la base : la porte le publiera.
    const base = (await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })) as string
    expect(await git(copie, 'diff', '--name-only', base, 'HEAD')).toBe('d.txt')
  })

  it('tête restée au point de départ : rien ne bouge', async () => {
    const { repo, copie } = await depotEtCopie()
    const avant = await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })
    writeFileSync(join(copie, 'a.txt'), 'travail du fil\n')
    await unAutreFilPublie(repo)

    const issue = await recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({ fait: 'inchangee' })
    expect(await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })).toBe(avant)
  })
})

/*
 * Mesuré le 2026-12-03 : la copie d'un fil s'ouvre sur une PHOTO du dossier partagé, posée juste
 * au-dessus de main avec le travail non commité des autres fils (32 fichiers ce jour-là). Après un
 * refus, l'agent pose sa tête sur ce commit de main, comme on le lui demande. Le dernier commit de
 * main commun à la tête et à la base est alors le même : la base ne suivait pas, la porte publiait le
 * « retrait » des 32 fichiers étrangers et refusait une seconde fois (« modifié et non commité »).
 */
describe('recalerLaBaseSurLaCopie — base posée sur une photo du dossier partagé', () => {
  /** La copie s'ouvre pendant qu'un autre fil a laissé `c.txt` modifié et non commité. */
  async function copieOuverteSurUnePhoto(): Promise<{
    repo: string
    copie: string
    photo: string
    main: string
  }> {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-copie-photo-'))
    dossiers.push(racine)
    const repo = join(racine, 'depot')
    mkdirSync(repo)
    await git(repo, 'init', '-b', 'main')
    await git(repo, 'config', 'user.name', 'Test')
    await git(repo, 'config', 'user.email', 'test@example.invalid')
    writeFileSync(join(repo, 'a.txt'), 'a d’origine\n')
    writeFileSync(join(repo, 'c.txt'), 'c d’origine\n')
    await git(repo, 'add', '-A')
    await git(repo, 'commit', '-m', 'base')
    writeFileSync(join(repo, 'c.txt'), 'c modifié par un autre fil, non commité\n')
    const ouverte = await ouvrirLaCopieDeTache({
      dossierDeDonnees: racine,
      depot: repo,
      tache: 'conv-1',
      sansDistant: true
    })
    if (!ouverte.ok) throw new Error(ouverte.raison)
    const photo = (await lireLaBaseDuFil({ dossier: ouverte.chemin, conversationId: 'conv-1' }))!
    return { repo, copie: ouverte.chemin, photo, main: await git(repo, 'rev-parse', 'HEAD') }
  }

  it('l’agent pose sa tête sur main sous la photo : la base suit, la porte ne voit que son travail', async () => {
    const { repo, copie, photo, main } = await copieOuverteSurUnePhoto()
    expect(photo).not.toBe(main)
    await git(copie, 'checkout', '-q', '-f', '--detach', main)
    writeFileSync(join(copie, 'a.txt'), 'travail du fil\n')

    const issue = await recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({ fait: 'recalee', depuis: photo, vers: main })
    const base = (await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })) as string
    const arbre = await arbreDeLaCopie(copie, await defaultGitRunner())
    expect(await git(copie, 'diff', '--name-only', base, arbre)).toBe('a.txt')
  })

  it('tête restée sur la photo : rien ne bouge', async () => {
    const { repo, copie, photo } = await copieOuverteSurUnePhoto()
    writeFileSync(join(copie, 'a.txt'), 'travail du fil\n')

    const issue = await recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue).toEqual({ fait: 'inchangee' })
    expect(await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })).toBe(photo)
  })

  it('tête sur main mais le fichier de l’autre fil gardé tel que sur la photo : la base reste', async () => {
    const { repo, copie, photo, main } = await copieOuverteSurUnePhoto()
    await git(copie, 'checkout', '-q', '-f', '--detach', main)
    writeFileSync(join(copie, 'c.txt'), 'c modifié par un autre fil, non commité\n')

    const issue = await recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })

    expect(issue.fait).toBe('laissee')
    expect(issue.fait === 'laissee' && issue.raison).toMatch(/c\.txt/)
    expect(await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })).toBe(photo)
  })
})

/** Aucun de ces deux gestes ne lève : une panne de git avalée ferait croire la copie à jour. */
describe('git tombe en route : la copie reste, et la cause est rendue', () => {
  const tombeSur = async (commande: string): Promise<GitRunner> => {
    const vrai = await defaultGitRunner()
    return async (args, dossier, options) => {
      if (args[0] === commande)
        throw Object.assign(new Error(`${commande} en panne`), { code: 128 })
      return vrai(args, dossier, options)
    }
  }

  it('au début du tour : ni la copie ni sa base ne bougent', async () => {
    const { repo, copie } = await depotEtCopie()
    const entree = { copie, conversationId: 'conv-1', depot: repo }
    const etat = async (): Promise<unknown[]> => [
      await git(copie, 'status', '--porcelain'),
      await git(copie, 'rev-parse', 'HEAD'),
      await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })
    ]
    const avant = await etat()
    await unAutreFilPublie(repo)
    for (const commande of ['diff', 'write-tree', 'read-tree']) {
      const issue = await mettreLaCopieDuFilAJour({ ...entree, runGit: await tombeSur(commande) })
      expect(issue).toEqual({ fait: 'laissee', raison: `git a refusé : ${commande} en panne` })
      expect(await etat()).toEqual(avant)
    }
    const absent = { ...entree, depot: join(repo, 'absent') }
    expect(await mettreLaCopieDuFilAJour(absent)).toMatchObject({ fait: 'laissee' })
  })

  it('après un refus de la porte : le point de départ ne suit pas, et c’est dit', async () => {
    const { repo, copie } = await depotEtCopie()
    const avant = await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })
    await unAutreFilPublie(repo)
    await git(copie, 'checkout', '-q', '--detach', await git(repo, 'rev-parse', 'HEAD'))
    for (const commande of ['merge-base', 'diff']) {
      const issue = await recalerLaBaseSurLaCopie({
        copie,
        conversationId: 'conv-1',
        depot: repo,
        runGit: await tombeSur(commande)
      })
      expect(issue).toEqual({
        fait: 'laissee',
        raison: `Le point de départ du fil n’a pas pu suivre la copie : ${commande} en panne`
      })
      expect(await lireLaBaseDuFil({ dossier: copie, conversationId: 'conv-1' })).toBe(avant)
    }
  })

  it('des fichiers restés à l’ancienne version sont nommés, cinq au plus', async () => {
    const { repo, copie } = await depotEtCopie()
    const recaler = (): ReturnType<typeof recalerLaBaseSurLaCopie> =>
      recalerLaBaseSurLaCopie({ copie, conversationId: 'conv-1', depot: repo })
    const publier = async (noms: string[]): Promise<void> => {
      for (const nom of noms) writeFileSync(join(repo, nom), `${nom}\n`)
      await git(repo, 'add', '-A')
      await git(repo, 'commit', '-qm', 'autre fil')
      await git(copie, 'update-ref', '--no-deref', 'HEAD', await git(repo, 'rev-parse', 'HEAD'))
    }
    await publier(['n1.txt'])
    expect(await recaler()).toMatchObject({
      raison: expect.stringMatching(
        /un fichier y est resté à l’ancienne version : n1\.txt\. Le point/
      )
    })
    await publier(['n2.txt', 'n3.txt', 'n4.txt', 'n5.txt'])
    expect(await recaler()).toMatchObject({
      raison: expect.stringMatching(/5 fichiers y sont restés .*n4\.txt, n5\.txt\. Le point/)
    })
    await publier(['n6.txt'])
    expect(await recaler()).toMatchObject({
      raison: expect.stringMatching(/6 fichiers y sont restés .*n5\.txt…\. Le point/)
    })
  })
})

it('un seul fichier venu des autres fils se dit au singulier', () => {
  const ligne = (fichiers: number): string | null =>
    ligneDeMiseAJour({ fait: 'mise-a-jour', fichiers, main: 'm' })
  expect(ligne(1)).toContain(': 1 fichier venu des')
  expect(ligne(2)).toContain(': 2 fichiers venus des')
})
