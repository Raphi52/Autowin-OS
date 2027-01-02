import { randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { parsePorcelainPaths } from '../runs/run-autoclose'
import type { ControlerUnArbre, VerdictDUnArbre } from '../store/controle-de-la-fusion-du-run'
import { seuleDocumentationNonTestee } from '../verify/documentation-non-testee'

/**
 * FAIRE ENTRER ENSEMBLE LES TRAVAUX QUI ATTENDENT LEUR TOUR DANS UN MÊME PROJET.
 *
 * Un contrôle dure des minutes, une entrée quelques secondes : n travaux contrôlés un par un attendaient n
 * contrôles. Ici ils sont posés l'un sur l'autre sans rien écrire dans la branche, leur réunion est contrôlée
 * une fois, puis chacun entre par sa propre porte, avec son propre commit.
 *
 * LA RÈGLE : ce que la branche reçoit est l'arbre contrôlé. Chaque travail n'entre que si la branche porte
 * ensuite exactement l'arbre prévu ; au premier écart, les suivants repassent seuls, avec leur propre contrôle.
 * Un travail que cette fonction ne nomme pas dans `faits` n'est pas entré : l'appelant le fait passer seul.
 *
 * SI L'APP SE FERME ENTRE DEUX ENTRÉES, la branche garde un début de groupe que personne n'a contrôlé. Le
 * groupe est donc noté sur le disque avant sa première entrée, et effacé après la dernière : une note qui
 * survit est relue au démarrage suivant (`controlerUnGroupeCoupe`).
 */

export interface ControleDesGroupes {
  controler: ControlerUnArbre
  /** Le dossier où un groupe se note le temps de ses entrées. */
  journal: string
}

/** Un travail posé, à blanc, sur une tête de branche. */
export interface TravailPose {
  /** L'arbre qu'aura la branche une fois ce travail entré. */
  arbre: string
  /** Le commit que son entrée rattachera à l'historique, s'il y en a un (la fusion d'un run). */
  parent?: string
  /** Le contenu du travail : s'il change pendant le contrôle, le vert du groupe ne vaut plus. */
  empreinte: string
}

export interface EntreeEnGroupe<T> {
  repo: string
  /** Le fil dont vient ce travail : le contrôle s'en sert pour choisir les tests à jouer. */
  fil?: string
  /** `undefined` : conflit, rien à entrer ou travail illisible ; il passera seul, et le dira lui-même. */
  poser: (tete: string) => Promise<TravailPose | undefined>
  /** Entre si la fusion réelle donne `arbre`. `undefined` : pas entré, à refaire seul. */
  entrer: (arbre: string) => Promise<T | undefined>
  /** Porte un avertissement dans le compte rendu d'un travail entré. */
  avertir: (resultat: T, avertissement: string) => T
  /** Un arbre déjà contrôlé au vert, avant la file : l'avance d'un lot s'en sert sans le rejouer. */
  arbreVert?: string
}

export type IssueEnGroupe = { resultat: unknown } | { erreur: unknown }

/** Effacé dans la file : chaque travail retrouve son type par sa propre promesse (`EntreesDuProjet`). */
export type EntreeAnonyme = EntreeEnGroupe<unknown>

/** Un travail du groupe et l'arbre qu'a la branche une fois lui entré. */
interface MembreNote {
  arbre: string
  fil?: string
}

/** Un groupe en train d'entrer. */
interface GroupeNote {
  repo: string
  base: string
  membres: MembreNote[]
}

interface Membre {
  entree: EntreeAnonyme
  pose: TravailPose
}

const AUTEUR = {
  GIT_AUTHOR_NAME: 'Autowin',
  GIT_AUTHOR_EMAIL: 'autowin@localhost',
  GIT_COMMITTER_NAME: 'Autowin',
  GIT_COMMITTER_EMAIL: 'autowin@localhost'
}

async function git(repo: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileHorsFil('git', args, {
    cwd: repo,
    windowsHide: true,
    timeout: 120_000,
    env: { ...process.env, ...AUTEUR }
  })
  return stdout
}

const tete = async (repo: string): Promise<string> =>
  (await git(repo, 'rev-parse', '--verify', 'HEAD^{commit}')).trim()

const arbreDe = async (repo: string, commit: string): Promise<string> =>
  (await git(repo, 'rev-parse', `${commit}^{tree}`)).trim()

const ecart = async (repo: string, avant: string, apres: string): Promise<string[]> =>
  (await git(repo, 'diff-tree', '-r', '-z', '--name-only', '--no-renames', avant, apres))
    .split('\0')
    .filter(Boolean)

/**
 * Pose les travaux l'un sur l'autre depuis `base`. Reste dehors celui qui ne se pose pas, et celui dont un
 * fichier est modifié et non commité dans le dossier partagé : son entrée serait refusée au milieu du groupe.
 */
async function reunir(
  repo: string,
  base: string,
  entrees: readonly EntreeAnonyme[]
): Promise<Membre[]> {
  const nonCommites = new Set(
    parsePorcelainPaths(await git(repo, 'status', '--porcelain=v1', '-z', '--untracked-files=all'))
  )
  const membres: Membre[] = []
  let sommet = base
  let arbreDuSommet = await arbreDe(repo, base)
  for (const entree of entrees) {
    const pose = await entree.poser(sommet).catch(() => undefined)
    if (!pose || pose.arbre === arbreDuSommet) continue
    if ((await ecart(repo, arbreDuSommet, pose.arbre)).some((f) => nonCommites.has(f))) continue
    sommet = (
      await git(
        repo,
        '-c',
        'commit.gpgsign=false',
        'commit-tree',
        pose.arbre,
        '-p',
        sommet,
        ...(pose.parent ? ['-p', pose.parent] : []),
        '-m',
        'réunion des travaux en attente'
      )
    ).trim()
    arbreDuSommet = pose.arbre
    membres.push({ entree, pose })
  }
  return membres
}

async function juger(
  controler: ControlerUnArbre,
  repo: string,
  base: string,
  arbre: string,
  entrees: readonly { fil?: string }[]
): Promise<VerdictDUnArbre> {
  // Un travail sans fil connu : les fils des autres ne diraient pas tout ce qui entre.
  const fils = entrees.flatMap(({ fil }) => (fil ? [fil] : []))
  try {
    return await controler({
      repo,
      base,
      arbre,
      fichiers: await ecart(repo, base, arbre),
      ...(fils.length === entrees.length ? { fils } : {})
    })
  } catch (erreur) {
    return { statut: 'indisponible', detail: String(erreur) }
  }
}

/**
 * Les membres tels qu'ils entreront MAINTENANT, ou `undefined` si le vert obtenu sur `controles` ne les couvre
 * plus : un travail changé ou retiré pendant le contrôle, ou une branche qui a reçu autre chose que de la
 * documentation non testée.
 */
async function encoreCouverts(
  repo: string,
  base: string,
  controles: readonly Membre[]
): Promise<{ base: string; membres: Membre[] } | undefined> {
  const actuelle = await tete(repo)
  const membres = await reunir(
    repo,
    actuelle,
    controles.map((m) => m.entree)
  )
  const memes =
    membres.length === controles.length &&
    membres.every((m, i) => m.pose.empreinte === controles[i].pose.empreinte)
  if (!memes) return undefined
  if (actuelle === base) return { base, membres }
  const arbre = membres[membres.length - 1].pose.arbre
  return (await seuleDocumentationNonTestee({ repo, depuis: base, vers: actuelle, arbre }))
    ? { base: actuelle, membres }
    : undefined
}

/**
 * Remplit `faits` à mesure des entrées : une panne au milieu ne fait pas oublier celles qui ont eu lieu.
 * `entrees` : tous du même dépôt, dans leur ordre d'arrivée.
 */
export async function faireEntrerEnsemble(
  entrees: readonly EntreeAnonyme[],
  { controler, journal }: ControleDesGroupes,
  faits: Map<EntreeAnonyme, IssueEnGroupe>
): Promise<void> {
  const { repo } = entrees[0]
  const base = await tete(repo)
  const reunis = await reunir(repo, base, entrees)
  if (reunis.length < 2) return
  const verdict = await juger(
    controler,
    repo,
    base,
    reunis[reunis.length - 1].pose.arbre,
    reunis.map((m) => m.entree)
  )
  // Rouge ou indisponible : le contrôle de chacun, seul, dira qui est en cause.
  if (verdict.statut !== 'vert') return
  const prets = await encoreCouverts(repo, base, reunis)
  if (!prets) return

  // Sans cette note, rien n'entre en groupe : elle est la seule trace d'une fermeture au milieu.
  const note = await noterLeGroupe(journal, {
    repo,
    base: prets.base,
    membres: prets.membres.map(({ entree: { fil }, pose: { arbre } }) => ({ arbre, fil }))
  })
  const entres: Membre[] = []
  for (const membre of prets.membres) {
    const { entree, pose } = membre
    try {
      const resultat = await entree.entrer(pose.arbre)
      if (resultat !== undefined) faits.set(entree, { resultat })
    } catch (erreur) {
      faits.set(entree, { erreur })
    }
    // La branche fait foi, pas le compte rendu : au premier écart, la suite n'est plus ce qui a été contrôlé.
    if ((await arbreDe(repo, 'HEAD').catch(() => '')) !== pose.arbre) break
    entres.push(membre)
  }
  if (entres.length > 0 && entres.length < prets.membres.length) {
    const avertissement = await avertissementDUnDebutDeGroupe(
      controler,
      repo,
      prets.base,
      entres.map(({ entree: { fil }, pose: { arbre } }) => ({ arbre, fil })),
      'Entré avec un groupe dont un travail a été refusé ; la branche sans lui est'
    )
    for (const { entree } of avertissement ? entres : []) {
      const issue = faits.get(entree)
      if (issue && 'resultat' in issue)
        faits.set(entree, { resultat: entree.avertir(issue.resultat, avertissement!) })
    }
  }
  await rm(note, { force: true })
}

/**
 * Un groupe arrêté en route laisse la branche avec ses premiers travaux SANS les suivants : cet état-là n'a
 * pas été contrôlé. Il l'est ici, et ce qui n'est pas vert rend l'avertissement à porter à chacun.
 */
async function avertissementDUnDebutDeGroupe(
  controler: ControlerUnArbre,
  repo: string,
  base: string,
  entres: readonly MembreNote[],
  constat: string
): Promise<string | undefined> {
  const arbre = await arbreDe(repo, 'HEAD').catch(() => '')
  // La branche a reçu autre chose depuis : les fils du groupe ne diraient pas tout ce qui est contrôlé.
  const seuls = arbre === entres[entres.length - 1].arbre
  const verdict = await juger(controler, repo, base, arbre, seuls ? entres : [{}])
  if (verdict.statut === 'vert') return undefined
  const avertissement = `${constat} ${
    verdict.statut === 'rouge' ? 'rouge' : 'non contrôlée'
  } : ${verdict.detail}`
  console.warn(`[publication] ${avertissement}`)
  return avertissement
}

async function noterLeGroupe(journal: string, groupe: GroupeNote): Promise<string> {
  await mkdir(journal, { recursive: true })
  const fichier = join(journal, `${randomUUID()}.json`)
  await writeFile(fichier, JSON.stringify(groupe), 'utf8')
  return fichier
}

/** `undefined` : effacée depuis, ou à moitié écrite, donc avant la première entrée du groupe. */
async function lireUneNote(fichier: string): Promise<GroupeNote | undefined> {
  try {
    return JSON.parse(await readFile(fichier, 'utf8')) as GroupeNote
  } catch (erreur) {
    if (erreur instanceof SyntaxError || (erreur as NodeJS.ErrnoException).code === 'ENOENT')
      return undefined
    throw erreur
  }
}

/** Les groupes notés et non effacés, avec le dépôt dont chacun doit reprendre la file. */
export async function lireLesGroupesNotes(
  journal: string
): Promise<{ fichier: string; repo: string }[]> {
  const noms = await readdir(journal).catch((erreur: NodeJS.ErrnoException) => {
    if (erreur.code === 'ENOENT') return []
    throw erreur
  })
  const lus = await Promise.all(
    noms.map(async (nom) => {
      const fichier = join(journal, nom)
      const note = await lireUneNote(fichier)
      if (note) return [{ fichier, repo: note.repo }]
      await rm(fichier, { force: true })
      return []
    })
  )
  return lus.flat()
}

/**
 * Un groupe que la fermeture de l'app a peut-être coupé. Entré en entier, ou pas du tout, il ne laisse rien à
 * contrôler. La note n'est effacée qu'après le verdict : fermée encore pendant ce contrôle, l'app le reprendra.
 */
export async function controlerUnGroupeCoupe(
  fichier: string,
  controler: ControlerUnArbre,
  annoncer: (fil: string, texte: string) => void
): Promise<void> {
  // Relue à son tour dans la file : un groupe de cette session a pu finir entre-temps.
  const note = await lireUneNote(fichier)
  if (!note) return
  const { repo, base, membres } = note
  let entres = membres
  try {
    const passes = await git(repo, 'log', '--first-parent', '--format=%T', `${base}..HEAD`)
    const arbres = new Set(passes.split(/\r?\n/))
    entres = membres.slice(0, membres.map(({ arbre }) => arbres.has(arbre)).lastIndexOf(true) + 1)
    if (entres.length === membres.length) entres = []
  } catch {
    // Dépôt illisible : impossible de dire qui est entré, donc le contrôle le dira indisponible à tous.
  }
  if (entres.length) {
    const avertissement = await avertissementDUnDebutDeGroupe(
      controler,
      repo,
      base,
      entres,
      'Entré avec un groupe que la fermeture de l’app a coupé ; la branche sans les travaux restants est'
    )
    const fils = new Set(entres.flatMap(({ fil }) => (avertissement && fil ? [fil] : [])))
    for (const fil of fils) annoncer(fil, `⚠️ ${avertissement}`)
  }
  await rm(fichier, { force: true })
}
