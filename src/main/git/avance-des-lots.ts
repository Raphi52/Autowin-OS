import { execFileHorsFil } from '../gel/execution-hors-fil'
import { arbreDeLaCopie } from '../orchestration/garder-un-essai'
import type { ControleDesGroupes, EntreeAnonyme } from './entree-groupee'

/**
 * UN LOT PART AVANT L'ENTRÉE DE SON PRÉREQUIS.
 *
 * Un travail fini attend parfois des heures son tour dans la file des entrées, et les lots qui le suivent
 * attendaient avec lui. Dès qu'il est posé sur la branche du moment et que ses tests ciblés sont verts, un
 * commit tenu hors de la branche porte leur réunion : le lot suivant en part.
 *
 * DEUX RÈGLES le rendent sans risque pour la branche :
 *  - l'entrée du lot parti en avance attend celle de son prérequis (`attendre`) ;
 *  - seul SON travail entre, calculé depuis ce commit : si le prérequis change entre-temps, la fusion à trois
 *    voies réajuste, et un vrai conflit suit la réparation habituelle.
 */
const SUJET_D_AVANCE = 'Avance du travail de '
/** Ce commit tient-il le travail d'un prérequis pas encore entré quand il a été fait ? */
export const estUnSujetDAvance = (sujet: string | undefined): boolean =>
  sujet?.startsWith(SUJET_D_AVANCE) ?? false

/** Ce que les plans de lots savent des avances (`CoordinateurDesPlans`). */
export interface PlansEnAvance {
  /** Un lot n'attend-il plus que le travail de ce fil pour partir ? */
  avanceAttendue: (fil: string) => boolean
  avancePrete: (fil: string, commit: string) => void
  /** Le commit d'où part ce fil, tant que son prérequis n'est pas entré. */
  departEnAvance: (fil: string) => string | undefined
}

const AUTEUR = {
  GIT_AUTHOR_NAME: 'Autowin',
  GIT_AUTHOR_EMAIL: 'autowin@localhost',
  GIT_COMMITTER_NAME: 'Autowin',
  GIT_COMMITTER_EMAIL: 'autowin@localhost'
}

const git = async (
  args: string[],
  cwd: string,
  options?: { env?: NodeJS.ProcessEnv }
): Promise<string> =>
  (
    await execFileHorsFil('git', args, {
      cwd,
      windowsHide: true,
      timeout: 120_000,
      env: { ...process.env, ...AUTEUR, ...options?.env }
    })
  ).stdout.trim()

const commettre = (repo: string, arbre: string, parent: string, message: string): Promise<string> =>
  git(['-c', 'commit.gpgsign=false', 'commit-tree', arbre, '-p', parent, '-m', message], repo)

export class AvancesDesLots {
  private plans: PlansEnAvance | undefined
  private reveils: (() => void)[] = []

  brancher(plans: PlansEnAvance | undefined): void {
    this.plans = plans
    this.relire()
  }

  /** Les plans ont changé : ceux qui attendaient leur prérequis regardent s'il est entré. */
  relire(): void {
    for (const reveil of this.reveils.splice(0)) reveil()
  }

  retenu(fil: string | undefined): boolean {
    return this.depart(fil) !== undefined
  }

  depart(fil: string | undefined): string | undefined {
    return fil ? this.plans?.departEnAvance(fil) : undefined
  }

  /** Rend la main quand le prérequis de ce fil est entré ; tout de suite s'il n'est pas parti en avance. */
  async attendre(fil: string | undefined): Promise<void> {
    while (this.retenu(fil)) await new Promise<void>((suite) => this.reveils.push(suite))
  }

  /**
   * Un travail arrivé derrière d'autres dans la file : s'il retient un lot, ses tests ciblés se jouent sans
   * attendre son tour. Jamais rouge ici : son vrai contrôle, à son tour, dira ce qui ne va pas.
   */
  async preparer(
    { fil, repo, poser, arbreVert }: EntreeAnonyme,
    { controler }: ControleDesGroupes,
    attendEncore: () => boolean
  ): Promise<void> {
    if (!fil || !this.plans?.avanceAttendue(fil)) return
    try {
      const base = await git(['rev-parse', '--verify', 'HEAD^{commit}'], repo)
      const pose = await poser(base)
      if (!pose) return
      const fichiers = (
        await git(['diff-tree', '-r', '-z', '--name-only', '--no-renames', base, pose.arbre], repo)
      )
        .split('\0')
        .filter(Boolean)
      if (!fichiers.length || !attendEncore()) return
      if (pose.arbre !== arbreVert) {
        const verdict = await controler({ repo, base, arbre: pose.arbre, fichiers, fils: [fil] })
        if (verdict.statut !== 'vert' || !attendEncore()) return
      }
      // Changé pendant le contrôle : le vert ne vaut plus pour ce que le lot suivant recevrait.
      if ((await poser(base))?.empreinte !== pose.empreinte) return
      this.plans.avancePrete(
        fil,
        await commettre(repo, pose.arbre, base, `${SUJET_D_AVANCE}${fil}`)
      )
    } catch (erreur) {
      console.warn('[plans de lots] avance non préparée, le lot suivant attendra :', erreur)
    }
  }
}

export const avancesDesLots = new AvancesDesLots()

/** Le commit d'avance d'un fil et celui de la branche qu'il porte ; `undefined` : il part de la branche. */
export async function pointDeDepartEnAvance(
  fil: string | undefined,
  repo: string
): Promise<{ base: string; commit: string } | undefined> {
  const commit = avancesDesLots.depart(fil)
  if (!commit) return undefined
  // Le fil peut travailler dans un autre dépôt que celui de son plan : ce commit n'y existe pas.
  return git(['rev-parse', '--verify', `${commit}^1^{commit}`], repo).then(
    (base) => ({ base, commit }),
    () => undefined
  )
}

/**
 * LA COPIE D'UN RUN PARTI EN AVANCE, reposée sur la branche une fois le prérequis entré. Sans cela la fusion
 * de git partirait de l'ancien point commun, verrait le travail du prérequis des deux côtés, et se mettrait en
 * conflit dès que ce lot en a modifié une ligne. Rend la tête de la branche où la copie repose désormais ;
 * `undefined` : rien à reposer, ou conflit, et la copie n'a pas bougé.
 */
export async function reposerSurLaBranche(entree: {
  repo: string
  copie: string
  depart: string
}): Promise<string | undefined> {
  const { repo, copie, depart } = entree
  if (!estUnSujetDAvance(await git(['log', '-1', '--format=%s', depart], copie))) return undefined
  const tete = await git(['rev-parse', '--verify', 'HEAD^{commit}'], repo)
  const arbre = await arbreDeLaCopie(copie, git)
  const travail = await commettre(repo, arbre, depart, 'Travail du lot parti en avance')
  let fusion: string
  try {
    fusion = await git(
      ['merge-tree', '--write-tree', '--no-messages', `--merge-base=${depart}`, tete, travail],
      repo
    )
  } catch (erreur) {
    if ((erreur as { code?: unknown })?.code === 1) return undefined
    throw erreur
  }
  // Les fichiers d'abord, la tête ensuite : coupé entre les deux, le même calcul redonne le même résultat.
  await git(['add', '-A', '--', '.'], copie)
  await git(['read-tree', '-m', '-u', arbre, fusion], copie)
  await git(['update-ref', '--no-deref', 'HEAD', tete], copie)
  return tete
}
