import { rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { GitRunner } from './git-update'

/**
 * Mise à jour par-dessus des fichiers modifiés que les commits entrants touchent AUSSI.
 *
 * POURQUOI : `/maj` refusait dès qu'un fichier modifié localement était aussi touché par la mise à
 * jour, même quand les deux changements ne se croisaient pas. Chaque refus finissait en fil de
 * réparation qui jouait à la main la procédure de `skills/maj/SKILL.md` (mettre de côté sur une branche
 * `sauvegarde/`, avancer, fusionner fichier par fichier). On la joue ici, sans agent, quand elle est
 * sans conflit ; sinon le refus d'avant reste.
 *
 * Ordre de sûreté, dont rien ne se retire :
 *   1. tout se CALCULE d'abord, sans rien écrire (fusion à trois versions par `merge-file --object-id`,
 *      zéro conflit exigé) : un refus laisse le dépôt octet pour octet comme il était ;
 *   2. le travail local est copié sur une branche `sauvegarde/…`, relue blob par blob ;
 *   3. alors seulement, les fichiers en commun reprennent leur version de HEAD, git avance sur la
 *      référence FIGÉE par son SHA, puis chaque fichier reçoit sa fusion, empreinte vérifiée.
 *   Une étape qui échoue après la première écriture remet la version locale et le dit.
 *
 * Le contenu ne passe jamais par Node : git lit le disque (`hash-object`) et l'écrit (`checkout-index`)
 * avec ses propres filtres, donc les fins de ligne (`core.autocrlf`) restent celles du poste.
 * Jamais de `stash` (il a déjà perdu du travail) ni de `checkout`/`reset` de l'arbre entier.
 */

export type IssueFusionLocale =
  /** HEAD a avancé et chaque fichier porte la fusion des deux côtés. */
  | { etat: 'appliquee'; fichiers: string[]; sauvegarde: string; nonReecrits: string[] }
  /** Rien n'a été écrit dans le dossier de travail ni dans l'index. */
  | { etat: 'refusee'; raison: string }
  /** Une écriture a eu lieu puis a échoué : `message` dit ce qui a été remis, et où est la copie. */
  | { etat: 'echouee'; message: string }

interface Entree {
  mode: string
  blob: string
}

interface FichierEnCommun {
  chemin: string
  /** Version de HEAD ; absente quand le fichier est ajouté des deux côtés. */
  tete?: Entree
  /** Version qu'aura HEAD après la mise à jour. */
  cible: Entree
  /** Version préparée pour un commit (l'index) ; absente pour un fichier non suivi. */
  index?: Entree
  /** Contenu du disque, lu à travers les filtres de git. */
  disque: string
  fusionDisque: string
  fusionIndex: string
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/
const MODES_FUSIONNABLES = new Set(['100644', '100755'])

/** `status --porcelain -z` : `XY chemin\0`, et pour un renommage ou une copie, l'ancien nom ensuite. */
export function lireStatutZ(sortie: string): Map<string, string> {
  const etats = new Map<string, string>()
  const morceaux = sortie.split('\0')
  for (let i = 0; i < morceaux.length; i++) {
    const morceau = morceaux[i]
    if (morceau.length < 4) continue
    const xy = morceau.slice(0, 2)
    etats.set(morceau.slice(3), xy)
    if (xy[0] === 'R' || xy[0] === 'C') {
      // L'ancien nom disparaît du dossier : un fichier que la mise à jour touche n'est pas fusionnable.
      const ancien = morceaux[++i]
      if (ancien) etats.set(ancien, xy)
    }
  }
  return etats
}

interface Changement {
  avant: Entree
  apres: Entree
  statut: string
}

/** `diff-tree -r -z` brut : `:<mode> <mode> <blob> <blob> <statut>\0<chemin>\0`. */
export function lireDiffTreeZ(sortie: string): Map<string, Changement> {
  const changements = new Map<string, Changement>()
  const morceaux = sortie.split('\0')
  for (let i = 0; i + 1 < morceaux.length; i += 2) {
    const entete = /^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])/.exec(morceaux[i].trim())
    if (!entete) continue
    changements.set(morceaux[i + 1], {
      avant: { mode: entete[1], blob: entete[3] },
      apres: { mode: entete[2], blob: entete[4] },
      statut: entete[5]
    })
  }
  return changements
}

/** `ls-files -s -z` et `ls-tree -r -z` : `<mode> [type ]<blob>[ étape]\t<chemin>\0`. */
function lireEntreesZ(sortie: string): Map<string, Entree & { etape: string }> {
  const entrees = new Map<string, Entree & { etape: string }>()
  for (const morceau of sortie.split('\0')) {
    const ligne = /^(\d{6}) (?:blob |tree |commit )?([0-9a-f]+)(?: (\d))?\t(.+)$/s.exec(morceau)
    if (ligne) entrees.set(ligne[4], { mode: ligne[1], blob: ligne[2], etape: ligne[3] ?? '0' })
  }
  return entrees
}

const cacheinfo = (mode: string, blob: string, chemin: string): string[] => [
  '--cacheinfo',
  `${mode},${blob},${chemin}`
]

/** Nom de la branche de secours : celui que donne `skills/maj/SKILL.md`, à la seconde près. */
export function nomDeSauvegarde(maintenant: Date): string {
  const deux = (n: number): string => String(n).padStart(2, '0')
  const date = `${maintenant.getFullYear()}-${deux(maintenant.getMonth() + 1)}-${deux(maintenant.getDate())}`
  const heure = `${deux(maintenant.getHours())}${deux(maintenant.getMinutes())}${deux(maintenant.getSeconds())}`
  return `refs/heads/sauvegarde/maj-${date}-${heure}`
}

/**
 * Fusionne le travail local touché par la mise à jour, puis avance HEAD sur `reference`.
 * `strategy` = celle de `applyUpdate` : `fast-forward` n'avance que si HEAD est un ancêtre de la
 * référence ; `merge` crée le commit de fusion quand les deux histoires ont divergé.
 */
export async function fusionnerLeTravailLocal(
  run: GitRunner,
  cwd: string,
  reference: string,
  strategy: 'fast-forward' | 'merge',
  maintenant: Date = new Date()
): Promise<IssueFusionLocale> {
  const git = async (args: string[]): Promise<string> => (await run(args, cwd)).stdout
  const refus = (raison: string): IssueFusionLocale => ({ etat: 'refusee', raison })
  const empreintes = async (chemins: string[], ecrire: boolean): Promise<string[]> =>
    chemins.length
      ? (await git(['hash-object', ...(ecrire ? ['-w'] : []), '--', ...chemins]))
          .split(/\r?\n/)
          .map((ligne) => ligne.trim())
          .filter(Boolean)
      : []
  const lireIndex = async (chemins: string[]): Promise<Map<string, Entree & { etape: string }>> =>
    lireEntreesZ(await git(['--literal-pathspecs', 'ls-files', '-s', '-z', '--', ...chemins]))

  // ── 1. CALCUL, sans rien écrire ailleurs que dans la base d'objets ──────────────────────────────
  let head: string
  let cible: string
  let avance: 'ff' | 'merge'
  const fichiers: FichierEnCommun[] = []
  try {
    head = (await git(['rev-parse', '--verify', 'HEAD^{commit}'])).trim()
    // La référence est FIGÉE ici : un `fetch` d'un autre fil pendant l'opération ne doit pas faire
    // avancer HEAD au-delà de ce qui a été fusionné.
    cible = (await git(['rev-parse', '--verify', `${reference}^{commit}`])).trim()
    if (!SHA.test(head) || !SHA.test(cible))
      return refus('la tête locale ou la référence est illisible')
    const base = (await git(['merge-base', head, cible])).trim()
    let arbre: string
    if (base === head) {
      avance = 'ff'
      arbre = (await git(['rev-parse', '--verify', `${cible}^{tree}`])).trim()
    } else if (strategy === 'merge') {
      avance = 'merge'
      try {
        arbre = (await git(['merge-tree', '--write-tree', '--no-messages', head, cible]))
          .split(/\r?\n/)[0]
          .trim()
      } catch {
        return refus(`tes commits locaux et ${reference} se contredisent sur au moins un fichier`)
      }
    } else {
      return refus(
        `ta branche porte des commits que ${reference} n'a pas : l'avance simple est impossible`
      )
    }
    if (!SHA.test(arbre)) return refus("l'arbre de la mise à jour est illisible")

    const changements = lireDiffTreeZ(
      await git(['diff-tree', '-r', '-z', '--no-renames', head, arbre])
    )
    const etats = lireStatutZ(await git(['status', '--porcelain', '-z']))
    const communs = [...etats.keys()].filter((chemin) => changements.has(chemin)).sort()

    // Une fusion qui crée un commit exige un index sans autre préparation : git la refuserait APRÈS
    // nos premières écritures.
    if (avance === 'merge') {
      const prepares = [...etats].filter(
        ([chemin, xy]) => !communs.includes(chemin) && !' ?!'.includes(xy[0])
      )
      if (prepares.length) {
        return refus(
          `une fusion exige qu'aucun autre fichier ne soit préparé pour un commit, or ${prepares
            .map(([chemin]) => chemin)
            .join(', ')} l'est`
        )
      }
    }

    const index = await lireIndex(communs)
    const disque = await empreintes(communs, true)
    if (disque.length !== communs.length)
      return refus('le contenu des fichiers locaux est illisible')

    const impossibles: string[] = []
    for (const [i, chemin] of communs.entries()) {
      const xy = etats.get(chemin) ?? ''
      const changement = changements.get(chemin)!
      const entreeIndex = index.get(chemin)
      const sansFusion = (pourquoi: string): void => {
        impossibles.push(`${chemin} (${pourquoi})`)
      }
      if (changement.statut === 'D') {
        sansFusion('supprimé par la mise à jour')
        continue
      }
      if (!MODES_FUSIONNABLES.has(changement.apres.mode)) {
        sansFusion('lien ou sous-module')
        continue
      }
      if (entreeIndex && (entreeIndex.etape !== '0' || !MODES_FUSIONNABLES.has(entreeIndex.mode))) {
        sansFusion("état de l'index non fusionnable")
        continue
      }
      if (changement.statut === 'A') {
        // Ajouté des deux côtés : sans version commune, deux contenus différents sont un conflit.
        const ajoutLocal = xy === '??' || (xy[0] === 'A' && ' M'.includes(xy[1]))
        if (!ajoutLocal) {
          sansFusion(`état local « ${xy.trim()} »`)
          continue
        }
        const identiques =
          disque[i] === changement.apres.blob &&
          (!entreeIndex || entreeIndex.blob === changement.apres.blob)
        if (!identiques) {
          sansFusion('ajouté des deux côtés avec un contenu différent')
          continue
        }
        fichiers.push({
          chemin,
          cible: changement.apres,
          index: entreeIndex,
          disque: disque[i],
          fusionDisque: changement.apres.blob,
          fusionIndex: changement.apres.blob
        })
        continue
      }
      if (changement.statut !== 'M' || !MODES_FUSIONNABLES.has(changement.avant.mode)) {
        sansFusion('type de changement non fusionnable')
        continue
      }
      if (!' M'.includes(xy[0]) || !' M'.includes(xy[1]) || !entreeIndex) {
        sansFusion(`état local « ${xy.trim()} »`)
        continue
      }
      const fusion = await fusionnerTroisVersions(
        git,
        disque[i],
        changement.avant.blob,
        changement.apres.blob
      )
      const fusionIndex =
        entreeIndex.blob === disque[i]
          ? fusion
          : await fusionnerTroisVersions(
              git,
              entreeIndex.blob,
              changement.avant.blob,
              changement.apres.blob
            )
      if (!SHA.test(fusion) || !SHA.test(fusionIndex)) {
        const echec = SHA.test(fusion) ? fusionIndex : fusion
        sansFusion(
          echec === 'binaire' ? 'fichier binaire' : 'les deux côtés changent les mêmes lignes'
        )
        continue
      }
      fichiers.push({
        chemin,
        tete: changement.avant,
        cible: changement.apres,
        index: entreeIndex,
        disque: disque[i],
        fusionDisque: fusion,
        fusionIndex
      })
    }
    if (impossibles.length) return refus(`fusion impossible pour ${impossibles.join(', ')}`)
  } catch (erreur) {
    return refus(`lecture du dépôt impossible (${messageDe(erreur)})`)
  }

  // ── 2. COPIE DE SECOURS, relue avant toute écriture ────────────────────────────────────────────
  let sauvegarde = ''
  if (fichiers.length) {
    try {
      sauvegarde = await poserLaSauvegarde(run, cwd, head, fichiers, maintenant)
    } catch (erreur) {
      return refus(`copie de secours impossible (${messageDe(erreur)})`)
    }
  }
  const nomCourt = sauvegarde.replace(/^refs\/heads\//, '')
  const chemins = fichiers.map((f) => f.chemin)

  // Un autre fil a pu écrire pendant le calcul : on ne remplace que ce qui a été copié.
  try {
    const disqueMaintenant = await empreintes(chemins, false)
    const indexMaintenant = await lireIndex(chemins)
    const headMaintenant = (await git(['rev-parse', '--verify', 'HEAD'])).trim()
    const bouges = fichiers.filter(
      (f, i) =>
        disqueMaintenant[i] !== f.disque || indexMaintenant.get(f.chemin)?.blob !== f.index?.blob
    )
    if (headMaintenant !== head || bouges.length) {
      const quoi = headMaintenant !== head ? 'HEAD' : bouges.map((f) => f.chemin).join(', ')
      return refus(`${quoi} a changé pendant la préparation (copie d'avant dans ${nomCourt})`)
    }
  } catch (erreur) {
    return refus(`relecture avant écriture impossible (${messageDe(erreur)})`)
  }

  // ── 3. ÉCRITURE : version de HEAD, avance, puis fusions ────────────────────────────────────────
  const echec = async (etape: string, erreur: unknown): Promise<IssueFusionLocale> => {
    const headActuel = (await git(['rev-parse', 'HEAD']).catch(() => '')).trim()
    const headAvance = headActuel !== head
    const remise = await remettreLeTravailLocal(run, cwd, fichiers, headAvance)
    const raison = messageDe(erreur)
    if (remise) {
      return {
        etat: 'echouee',
        message: `La mise à jour a échoué (${etape}), et la remise en place de ton travail aussi (${remise}). Rien n'est perdu : chaque fichier est dans la branche ${nomCourt} (git show ${nomCourt}:<chemin>). « Faire réparer » finit le travail. Raison : ${raison}`
      }
    }
    const tete = headAvance
      ? "HEAD a avancé, et ces fichiers montrent ta version d'avant la mise à jour"
      : "HEAD n'a pas bougé"
    return {
      etat: 'echouee',
      message: `La mise à jour a échoué (${etape}). Ton travail est INTACT : ${chemins.join(', ')} ont été remis tels quels (${tete}), et une copie reste dans la branche ${nomCourt}. Raison : ${raison}`
    }
  }

  const suivis = fichiers.filter((f) => f.tete)
  try {
    if (suivis.length) {
      await git([
        'update-index',
        ...suivis.flatMap((f) => cacheinfo(f.tete!.mode, f.tete!.blob, f.chemin))
      ])
      await git(['checkout-index', '-f', '-u', '--', ...suivis.map((f) => f.chemin)])
    }
    for (const f of fichiers.filter((f) => !f.tete)) {
      if (f.index) await git(['update-index', '--force-remove', '--', f.chemin])
      rmSync(join(cwd, f.chemin), { force: true })
    }
    const remis = await empreintes(
      suivis.map((f) => f.chemin),
      false
    )
    const differents = suivis.filter((f, i) => remis[i] !== f.tete!.blob).map((f) => f.chemin)
    if (differents.length) throw new Error(`version de HEAD non relue sur ${differents.join(', ')}`)
  } catch (erreur) {
    return echec('remise des fichiers sur HEAD', erreur)
  }

  try {
    if (avance === 'ff') await git(['merge', '--ff-only', cible])
    else
      await git(['merge', '--no-edit', '-m', `Merge remote-tracking branch '${reference}'`, cible])
  } catch (erreur) {
    if (avance === 'merge') await git(['merge', '--abort']).catch(() => undefined)
    return echec('avance de git', erreur)
  }

  const nonReecrits: string[] = []
  try {
    const arbre = lireEntreesZ(
      await git(['--literal-pathspecs', 'ls-tree', '-r', '-z', 'HEAD', '--', ...chemins])
    )
    const ecartes = fichiers.filter((f) => arbre.get(f.chemin)?.blob !== f.cible.blob)
    if (ecartes.length) {
      throw new Error(
        `HEAD ne porte pas la version attendue de ${ecartes.map((f) => f.chemin).join(', ')}`
      )
    }
    // Ce que git vient d'écrire ; si un autre fil a réécrit un fichier entre-temps, on ne l'écrase pas.
    const ecrits = await empreintes(chemins, false)
    const aEcrire = fichiers.filter((f, i) => {
      const pret = ecrits[i] === f.cible.blob
      if (!pret) nonReecrits.push(f.chemin)
      return pret
    })
    if (aEcrire.length) {
      await git([
        'update-index',
        ...aEcrire.flatMap((f) => cacheinfo(f.cible.mode, f.fusionDisque, f.chemin))
      ])
      await git(['checkout-index', '-f', '-u', '--', ...aEcrire.map((f) => f.chemin)])
      const indexAPart = aEcrire.filter((f) => f.fusionIndex !== f.fusionDisque)
      if (indexAPart.length) {
        await git([
          'update-index',
          ...indexAPart.flatMap((f) => cacheinfo(f.cible.mode, f.fusionIndex, f.chemin))
        ])
      }
      const relus = await empreintes(
        aEcrire.map((f) => f.chemin),
        false
      )
      const indexRelu = await lireIndex(aEcrire.map((f) => f.chemin))
      const faux = aEcrire.filter(
        (f, i) => relus[i] !== f.fusionDisque || indexRelu.get(f.chemin)?.blob !== f.fusionIndex
      )
      if (faux.length) {
        throw new Error(`fusion non relue sur ${faux.map((f) => f.chemin).join(', ')}`)
      }
    }
  } catch (erreur) {
    return echec('écriture des fusions', erreur)
  }
  return { etat: 'appliquee', fichiers: chemins, sauvegarde: nomCourt, nonReecrits }
}

/** Blob fusionné, ou la raison de l'échec. `merge-file` rend le nombre de conflits, 255 si binaire. */
async function fusionnerTroisVersions(
  git: (args: string[]) => Promise<string>,
  local: string,
  base: string,
  autre: string
): Promise<string> {
  if (local === base || local === autre) return autre
  try {
    // L'ORDRE compte : <local> <base> <autre>. La base en premier rend 0 conflit et perd le
    // changement local sans un mot (mesuré sur git 2.51).
    const blob = (await git(['merge-file', '--object-id', local, base, autre])).trim()
    return SHA.test(blob) ? blob : 'conflit'
  } catch (erreur) {
    return (erreur as { code?: unknown })?.code === 255 ? 'binaire' : 'conflit'
  }
}

/**
 * Copie des versions locales sur `refs/heads/sauvegarde/…` par un index à part (le vrai index et le
 * dossier ne bougent pas) : un premier commit pour ce qui est préparé, un second pour le disque.
 * Une branche existante n'est jamais remplacée (`update-ref <ref> <sha> ""`).
 */
async function poserLaSauvegarde(
  run: GitRunner,
  cwd: string,
  head: string,
  fichiers: FichierEnCommun[],
  maintenant: Date
): Promise<string> {
  const git = async (args: string[], env?: NodeJS.ProcessEnv): Promise<string> =>
    (await run(args, cwd, env ? { env } : undefined)).stdout.trim()
  const indexAPart = resolve(
    cwd,
    await git(['rev-parse', '--git-path', `index-sauvegarde-maj-${process.pid}`])
  )
  const env = { GIT_INDEX_FILE: indexAPart }
  const prepares = fichiers.filter((f) => f.index && f.index.blob !== f.tete?.blob)
  let commit: string
  let parentDuDisque = head
  try {
    await git(['read-tree', head], env)
    if (prepares.length) {
      await git(
        [
          'update-index',
          '--add',
          ...prepares.flatMap((f) => cacheinfo(f.index!.mode, f.index!.blob, f.chemin))
        ],
        env
      )
      const arbre = await git(['write-tree'], env)
      parentDuDisque = await git([
        'commit-tree',
        arbre,
        '-p',
        head,
        '-m',
        'sauvegarde avant mise à jour : version préparée pour un commit'
      ])
    }
    await git(
      [
        'update-index',
        '--add',
        ...fichiers.flatMap((f) => cacheinfo(f.index?.mode ?? f.cible.mode, f.disque, f.chemin))
      ],
      env
    )
    const arbre = await git(['write-tree'], env)
    commit = await git([
      'commit-tree',
      arbre,
      '-p',
      parentDuDisque,
      '-m',
      'sauvegarde avant mise à jour : version du dossier de travail'
    ])
  } finally {
    rmSync(indexAPart, { force: true })
    rmSync(`${indexAPart}.lock`, { force: true })
  }

  const base = nomDeSauvegarde(maintenant)
  let reference = ''
  for (let essai = 1; essai <= 9 && !reference; essai++) {
    const nom = essai === 1 ? base : `${base}-${essai}`
    try {
      await git(['update-ref', nom, commit, ''])
      reference = nom
    } catch {
      /* nom déjà pris : le suivant */
    }
  }
  if (!reference) throw new Error(`aucun nom libre à partir de ${base}`)

  // La copie est le seul filet si l'écriture échoue : chaque blob est relu avant d'aller plus loin.
  const chemins = fichiers.map((f) => f.chemin)
  const lireCommit = async (commitLu: string): Promise<Map<string, Entree>> =>
    lireEntreesZ(
      await git(['--literal-pathspecs', 'ls-tree', '-r', '-z', commitLu, '--', ...chemins])
    )
  const relus = await lireCommit(reference)
  const relusPrepares = prepares.length ? await lireCommit(parentDuDisque) : new Map()
  for (const f of fichiers) {
    if (relus.get(f.chemin)?.blob !== f.disque) throw new Error(`${f.chemin} absent de la copie`)
  }
  for (const f of prepares) {
    if (relusPrepares.get(f.chemin)?.blob !== f.index!.blob) {
      throw new Error(`version préparée de ${f.chemin} absente de la copie`)
    }
  }
  return reference
}

/**
 * Remet la version locale de chaque fichier sur le disque. HEAD inchangé : l'index retrouve aussi sa
 * version d'avant, donc le dépôt est exactement celui du départ. HEAD avancé : l'index suit HEAD, et
 * le fichier montre la version locale comme une modification. Rend la raison d'un échec, sinon `''`.
 */
async function remettreLeTravailLocal(
  run: GitRunner,
  cwd: string,
  fichiers: FichierEnCommun[],
  headAvance: boolean
): Promise<string> {
  const git = async (args: string[]): Promise<string> => (await run(args, cwd)).stdout
  if (!fichiers.length) return ''
  try {
    await git([
      'update-index',
      '--add',
      ...fichiers.flatMap((f) => cacheinfo(f.index?.mode ?? f.cible.mode, f.disque, f.chemin))
    ])
    await git(['checkout-index', '-f', '-u', '--', ...fichiers.map((f) => f.chemin)])
    for (const f of fichiers) {
      const voulu = headAvance ? f.cible : f.index
      if (!voulu) await git(['update-index', '--force-remove', '--', f.chemin])
      else if (voulu.blob !== f.disque) {
        await git(['update-index', ...cacheinfo(voulu.mode, voulu.blob, f.chemin)])
      }
    }
    const relus = (await git(['hash-object', '--', ...fichiers.map((f) => f.chemin)]))
      .split(/\r?\n/)
      .map((ligne) => ligne.trim())
      .filter(Boolean)
    const faux = fichiers.filter((f, i) => relus[i] !== f.disque).map((f) => f.chemin)
    return faux.length ? `${faux.join(', ')} non relu(s)` : ''
  } catch (erreur) {
    return messageDe(erreur)
  }
}

function messageDe(erreur: unknown): string {
  return erreur instanceof Error ? erreur.message : String(erreur)
}
