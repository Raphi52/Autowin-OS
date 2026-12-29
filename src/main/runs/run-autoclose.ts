import { controleDeSeparation, texteReserve } from '../git/controle-de-separation'
import { rejouerFetchConcurrent } from '../git/fetch-concurrent'
import { distantDuPush, envDeLaCleDEnvoi } from '../git/cle-d-envoi'
import { titreDeCommitAuto } from '../git/titre-de-commit'
import type { TypageAvantPublication } from '../verify/typage-avant-publication'
import type { ObstaclesDeLEnvoi } from '../../shared/echec-publication'

/**
 * Clôture automatique d'un run VERT : commit du travail puis publication — directement sur la branche
 * courante en mode `direct`, sinon (ou en repli) sur une branche DÉDIÉE.
 *
 * Deux garde-fous structurels, non contournables depuis l'appelant :
 *  1. **La branche DÉDIÉE n'est jamais `main`/`master`** (`PROTECTED`). Sur ce dépôt, la règle est le
 *     push DIRECT sur `main` avec `ALLOW_MAIN_PUSH=1`, sans PR (2026-10-22) : c'est le mode
 *     `direct` qui le fait (`ACCORD_PUSH_DIRECT`, plus bas). La branche dédiée
 *     `HEAD:refs/heads/<branche auto>` et sa PR ne sont que le repli quand un dépôt refuse ce push.
 *  2. **On ne déplace jamais le HEAD local** — pas de `checkout -b` : l'utilisateur travaille peut-être
 *     dans ce dépôt. Le commit va sur la branche courante, la publication sur une branche distante.
 *  Ces règles valent pour TOUT dépôt, pas seulement celui d'Autowin (2026-11-21) : un tour dans un
 *  autre projet pousse vers son serveur comme ici. Seuls le crochet `ALLOW_MAIN_PUSH` et le contrôle des
 *  noms d'entreprise sont propres au dépôt d'Autowin, et ils s'éteignent seuls ailleurs.
 *
 * Le périmètre est explicite : les dépôts sont PARTAGÉS entre conversations, donc on ne commite QUE ce
 * qu'une preuve rattache au run — jamais `add -A`, ni « tout ce qui a changé pendant le run », qui
 * emporteraient le travail non relu d'autrui (voir `closeScoped`).
 */

/**
 * Exécute une commande git et rend sa sortie. Injectable → testable contre un vrai dépôt.
 * `env` s'ajoute à l'environnement du processus, pour CETTE commande seulement.
 */
export type GitRunner = (
  args: string[],
  cwd: string,
  options?: { env?: Record<string, string> }
) => Promise<string>

/**
 * L'interrupteur « Enchaînement auto » sur ON VAUT ACCORD de publier sur la branche courante
 * (2026-10-11, choix utilisateur : « Interrupteur ON = mon accord : publie directement sur
 * main, sans PR »). Le garde-fou agent du dépôt (`.githooks/pre-push`) refuse tout push de l'app sur
 * main et nomme lui-même son exception assumée : `ALLOW_MAIN_PUSH=1`. Sans elle, mesuré ce jour-là :
 * 26 branches auto/… poussées, 0 PR ouverte (`gh` absent), main distant figé depuis 02:22.
 * Un dépôt dont le hook ignore cette variable n'en est pas affecté ; un refus du DISTANT (branche
 * protégée côté serveur) reste un refus, et l'enchaînement retombe sur la branche dédiée.
 */
const ACCORD_PUSH_DIRECT = { ALLOW_MAIN_PUSH: '1' }

/** Relu au dernier moment : l'utilisateur peut retirer son accord pendant les opérations Git. */
type RefusDePublication = () => string | undefined

function retraitDePublication(refus?: RefusDePublication): AutoCloseResult | undefined {
  const detail = refus?.()
  if (detail) return { status: 'skipped', reason: 'publication-interdite', detail }
  return undefined
}

export interface AutoCloseInput {
  refusDePublication?: RefusDePublication
  repo: string
  /** Branche distante de publication (jamais main/master). */
  branch: string
  message: string
  /**
   * Chemins à committer. ABSENT = tout le dépôt (projet). FOURNI = strictement ces fichiers
   * (obligatoire sur un dépôt partagé comme le Brain).
   */
  paths?: string[]
  runGit: GitRunner
  /** Publier sur le distant. `false` ⇒ commit local seulement. */
  push?: boolean
  /** Enchaînement générique : voir `publishRunCommits`. */
  direct?: boolean
  openPr?: PrOpener
  retenir?: RetenirUnEnvoi
}

/**
 * Parmi les commits locaux encore absents du distant, sous le travail à publier : la raison qui les
 * empêche de partir, ou `undefined`. Le push direct enverrait toute la branche, donc aussi le commit
 * d'un fil « sans push ».
 */
export type RetenirUnEnvoi = (commits: readonly CommitLocal[]) => string | undefined

/**
 * Ouvre une demande de fusion `head` → `base`. Rend le lien/numéro, ou lève avec le motif.
 * Injectable → testable sans hébergeur.
 */
export type PrOpener = (input: {
  repo: string
  head: string
  base: string
  title: string
  runGit: GitRunner
}) => Promise<string>

export type AutoCloseResult =
  | {
      status: 'pushed'
      branch: string
      files: number
      /** `direct` : poussé sur la branche courante ; `pr` : branche dédiée + demande de fusion. */
      mode?: 'direct' | 'pr'
      /** Pourquoi le push direct a été refusé (règle du dépôt, retard sur le distant…). */
      directRefused?: string
      /**
       * Push direct de la branche refusé, puis le travail seul rejoué au-dessus du distant et poussé
       * (voir `rejouerSurLeDistant`). `brancheLocaleRattachee` : la branche locale contient le commit
       * publié ; faux = elle a bougé entre-temps, le prochain `/git` la rattache.
       */
      rejoue?: {
        distantAvant: string
        sha: string
        brancheLocaleRattachee: boolean
        /** Le contrôle des noms n'a pas pu lire le profil : le commit est passé avec une réserve. */
        controleNonFait?: true
        /** Le commit de rattachement a été refusé par le contrôle : la branche locale n'a pas bougé. */
        rattachementRefuse?: true
        /** Le contrôle du commit de rattachement n'a pas pu tourner : la branche locale n'a pas bougé. */
        rattachementSansControle?: true
      }
      /** Lien ou numéro de la PR ouverte. */
      pr?: string
      /** PR non ouverte : motif (CLI absente, hébergeur inconnu…). La branche reste poussée. */
      prError?: string
    }
  | {
      status: 'committed'
      files: number
      /** Fichiers effectivement réunis, pour tester un lot sur la base commune. */
      chemins?: readonly string[]
      /** Tour d'un fil en copie : ce que la porte dit de plus (sa base qui n'a pas pu avancer). */
      detail?: string
    }
  | {
      status: 'skipped'
      reason:
        | 'no-changes'
        | 'protected-branch'
        | 'secret-detected'
        | 'no-remote'
        | 'invalid-publication-range'
        /** Reprise legacy : aucune preuve durable ne permet d'attribuer le dirty Brain au run. */
        | 'recovery-baseline-missing'
        /** Brain réglé en simple dossier (aucun dépôt renseigné) : aucune commande git n'y est lancée. */
        | 'brain-sans-depot'
        /** L'historique à publier contient un commit qui n'appartient pas à ce run. */
        | 'concurrent-commits'
        /** Tour de chat : aucun de ses fichiers n'est prouvé à ce fil (voir chat-turn-publication). */
        | 'unattributed'
        | 'publication-interdite'
        | 'controle-indisponible'
        /** Tour de chat : les tests de ses fichiers, rejoués avant de pousser, ne sont pas verts. */
        | 'tests-rouges'
        /** Tour de chat : ce qui part ne se type pas (erreur nouvelle, voir typage-avant-publication). */
        | 'typage-rouge'
        /**
         * Tour d'un fil en copie : la porte vers main a refusé (conflit, base du fil absente…), rien
         * n'est entré dans main ni n'a été poussé ; `detail` dit pourquoi et nomme les fichiers.
         */
        | 'porte-refusee'
        /** Tour d'un fil en copie : la porte attend (fichier non commité dans le dossier partagé…). */
        | 'porte-en-attente'
        /**
         * Tour d'un fil en copie : un tour plus récent a changé la copie pendant les contrôles. Son envoi porte
         * tout ce que la copie contient, ce travail compris (`relais-entre-tours.ts`).
         */
        | 'tour-plus-recent'
        /**
         * Un élément réservé à l'entreprise (nom, terme, fichier privé) était dans un commit à créer : ce
         * commit n'a pas été fait, rien n'est parti. `detail` vaut « commit » pour un commit du rejeu (déjà
         * dans l'historique local, aucun fichier à corriger) ; pour le commit du travail lui-même, il nomme
         * les fichiers fautifs (`controleDeSeparation`), jamais le terme.
         */
        | 'separation-entreprise'
      detail?: string
      /** Ce qui bloque (fichiers, tests, erreurs de typage), pour le nommer à l'utilisateur. */
      obstacles?: ObstaclesDeLEnvoi
    }
  | { status: 'failed'; error: string }

const PROTECTED = /^(main|master|HEAD)$/i

/**
 * Motifs de secret bloquants avant publication. Volontairement grossier : c'est un DERNIER filet
 * (le contrat du Brain a son propre scan), pas un scanner de sécurité — un faux négatif reste possible.
 */
const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: 'clé privée', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'token GitHub', re: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { name: 'clé AWS', re: /\bAKIA[0-9A-Z]{16}\b/ },
  {
    name: 'clé API générique',
    re: /\b(?:api[_-]?key|secret|password|token)\s*[:=]\s*['"][^'"]{16,}['"]/i
  },
  { name: 'jeton Bearer', re: /\bBearer\s+[A-Za-z0-9._-]{24,}/ }
]

/** Premier secret détecté dans un texte, sinon undefined. Pur → testable. */
export function detectSecret(text: string): string | undefined {
  return SECRET_PATTERNS.find(({ re }) => re.test(text))?.name
}

/** Lignes réellement introduites par les commits d'une plage, hors en-têtes de patch. */
function addedPatchContent(patch: string): string {
  return patch
    .split(/\r?\n/)
    .filter((line) => line.startsWith('>'))
    .map((line) => line.slice(1))
    .join('\n')
}

/**
 * Enregistrements NUL de `git status --porcelain=v1 -z` → chemins exacts.
 *
 * NB : tous les appels passent `-uall`. Sans lui, git REPLIE un dossier non suivi en une seule
 * entrée (`?? inbox/`) : un fichier ajouté dans un dossier déjà non suivi devient alors invisible
 * au delta (rien n'est publié), et à l'inverse un `add -- inbox/` emporterait TOUT le dossier, y
 * compris le travail d'autrui. Constaté en vrai sur le Brain.
 */
export function parsePorcelainPaths(stdout: string): string[] {
  const records = stdout.split('\0')
  const paths: string[] = []
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    if (!record) continue
    const separator = record[2] === ' ' ? 2 : record[1] === ' ' ? 1 : -1
    if (separator < 0) continue
    const status = record.slice(0, separator)
    const path = record.slice(separator + 1)
    if (!path) continue
    paths.push(path)
    // En mode -z, Git écrit le NOUVEAU chemin dans l'enregistrement status, puis l'ANCIEN
    // chemin comme enregistrement NUL séparé. Il n'existe aucun séparateur textuel ` -> `.
    if (status.includes('R') || status.includes('C')) index += 1
  }
  return paths
}

/**
 * Commit (+ push sur branche dédiée) du travail d'un run vert. Ne throw jamais : toute défaillance
 * devient un `status: 'failed'` — une clôture ratée ne doit pas casser le run qui, lui, a réussi.
 */
export async function autoCloseRun(input: AutoCloseInput): Promise<AutoCloseResult> {
  const { repo, branch, message, paths, runGit } = input
  if (PROTECTED.test(branch.trim())) {
    return { status: 'skipped', reason: 'protected-branch', detail: branch }
  }
  let indexTree: string | undefined
  let committed = false
  try {
    const scope = paths?.length ? ['--', ...paths] : []
    const changed = parsePorcelainPaths(
      await runGit(['status', '--porcelain=v1', '-z', '-uall', ...scope], repo)
    )
    if (changed.length === 0) return { status: 'skipped', reason: 'no-changes' }
    const metadataSecret = detectSecret(`${message}\n${changed.join('\n')}`)
    if (metadataSecret) {
      return { status: 'skipped', reason: 'secret-detected', detail: metadataSecret }
    }

    // Sauvegarde exacte de l'index utilisateur : l'ajout temporaire rend aussi les fichiers non
    // suivis visibles au scanner, puis `read-tree` restaure l'index sans toucher au workspace.
    indexTree = (await runGit(['write-tree'], repo)).trim()
    await runGit(paths?.length ? ['add', '--', ...paths] : ['add', '-A'], repo)
    const stagedDiff = await runGit(['diff', '--cached', indexTree, ...scope], repo)
    const secret = detectSecret(stagedDiff)
    if (secret) {
      await runGit(['read-tree', indexTree], repo)
      return { status: 'skipped', reason: 'secret-detected', detail: secret }
    }

    const baseSha = (await runGit(['rev-parse', 'HEAD'], repo)).trim()
    // fix-ok: cause mesurée — le crochet de commit refusait un nom réservé, et la clôture rendait
    // « failed » avec sa seule première ligne : aucun fichier nommé, aucun tour de réparation lancé
    // (test « le commit du tour lui-même porte le terme »). Le même contrôle passe ici AVANT le commit,
    // sur les seuls chemins du commit, et son refus nomme les fichiers (jamais le terme).
    const separation = await controleDeSeparation({
      copie: repo,
      base: baseSha,
      arbre: (await runGit(['write-tree'], repo)).trim(),
      message,
      git: runGit,
      ...(paths?.length ? { chemins: paths } : {})
    })
    if (!separation.ok) {
      await runGit(['read-tree', indexTree], repo)
      return { status: 'skipped', reason: 'separation-entreprise', detail: separation.raison }
    }
    const retrait = retraitDePublication(input.refusDePublication)
    if (retrait) {
      await runGit(['read-tree', indexTree], repo)
      return retrait
    }
    await runGit(
      paths?.length
        ? ['commit', '--only', '-m', message, '--', ...paths]
        : ['commit', '-m', message],
      repo
    )
    committed = true
    if (input.push === false) return { status: 'committed', files: changed.length }
    const publishedSha = (await runGit(['rev-parse', 'HEAD'], repo)).trim()
    return await publishRunCommits({
      repo,
      publication: { baseSha, publishedSha },
      branch,
      runGit,
      direct: input.direct,
      openPr: input.openPr,
      retenir: input.retenir,
      refusDePublication: input.refusDePublication,
      title: message
    })
  } catch (error) {
    if (indexTree && !committed) {
      try {
        await runGit(['read-tree', indexTree], repo)
      } catch {
        // L'échec reste rapporté ; cette restauration ne réécrit jamais le workspace.
      }
    }
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Publie le travail du run DÉJÀ COMMITÉ dans la base.
 *
 * Observé sur un run vert réel : la fusion du worktree committe le travail de l'agent
 * (`agent <runId>-N`), si bien que l'arbre est PROPRE au moment de la clôture. Le chemin « fichiers
 * modifiés » n'y voit alors rien et sortait en `no-changes` — la publication ne se déclenchait
 * jamais. C'est ce trou-là que cette fonction ferme.
 *
 * La propriété n'est jamais déduite du message : le moteur worktree fournit les deux SHA exacts.
 * Le push vise publishedSha, pas HEAD, donc un commit concurrent arrivé ensuite reste hors branche.
 */
export interface GitPublicationRange {
  baseSha: string
  publishedSha: string
}

const lignesDe = (sortie: string): string[] =>
  sortie
    .split(/\r?\n/u)
    .map((ligne) => ligne.trim())
    .filter(Boolean)

/**
 * LE TRAVAIL SEUL, REJOUÉ AU-DESSUS DU DISTANT. Le push direct envoie toute la branche locale : un
 * commit local que le dépôt refuse (terme d'entreprise, secret, run fusionné en local et pas encore
 * publiable) faisait échouer la publication de CHAQUE tour suivant, tous fils confondus, et le repli
 * sur la branche dédiée portait le même historique, donc le même refus. Mesuré le 2026-11-06 : un
 * run fusionné à 21:11 bloquait toutes les publications, seul un `/git` manuel en sortait.
 *
 * Ici, sans copie de travail ni changement de l'arbre : chaque commit de `baseSha..publishedSha` est
 * reposé sur la pointe du distant (`merge-tree` à trois voies, base = son parent), poussé, puis la
 * branche locale le reçoit par une fusion dont l'arbre est STRICTEMENT le sien (`update-ref`
 * conditionnel : un commit arrivé entre-temps n'est jamais écrasé).
 *
 * Refus, et repli sur le chemin d'avant, dès que le rejeu changerait le sens du travail : rien
 * d'autre que le travail au-dessus du distant (le refus vise alors le travail lui-même), un fichier
 * du travail aussi modifié par les commits locaux non publiés (il en dépend peut-être), une fusion
 * dans la plage, un conflit avec ce que le distant a reçu, ou un push du rejeu refusé à son tour.
 */
async function rejouerSurLeDistant(input: {
  refusDePublication?: RefusDePublication
  repo: string
  runGit: GitRunner
  branche: string
  baseSha: string
  publishedSha: string
}): Promise<
  | {
      distantAvant: string
      sha: string
      brancheLocaleRattachee: boolean
      controleNonFait?: true
      rattachementRefuse?: true
      rattachementSansControle?: true
    }
  | { refus: string; separation?: true; retrait?: true }
> {
  const { repo, runGit, branche, baseSha, publishedSha } = input
  const texte = (erreur: unknown): string =>
    (erreur instanceof Error ? erreur.message : String(erreur)).slice(0, 300)
  let distantAvant: string
  try {
    const suivi = `refs/remotes/origin/${branche}`
    await rejouerFetchConcurrent(() =>
      runGit(['fetch', '--quiet', 'origin', `+refs/heads/${branche}:${suivi}`], repo)
    )
    distantAvant = (await runGit(['rev-parse', suivi], repo)).trim()
  } catch (erreur) {
    return { refus: `branche distante illisible : ${texte(erreur)}` }
  }
  if (distantAvant === baseSha) return { refus: 'le refus vise le travail lui-même' }

  const base = (await runGit(['merge-base', distantAvant, baseSha], repo)).trim()
  const nonPublies = new Set(lignesDe(await runGit(['diff', '--name-only', base, baseSha], repo)))
  const travail = lignesDe(await runGit(['diff', '--name-only', baseSha, publishedSha], repo))
  const meles = travail.filter((fichier) => nonPublies.has(fichier))
  if (meles.length > 0) {
    return {
      refus: `fichiers aussi modifiés par des commits locaux non publiés : ${meles.slice(0, 5).join(', ')}`
    }
  }

  let pointe = distantAvant
  let controleNonFait = false
  for (const commit of lignesDe(
    await runGit(['rev-list', '--reverse', `${baseSha}..${publishedSha}`], repo)
  )) {
    const parents = (await runGit(['rev-list', '--parents', '-n', '1', commit], repo))
      .trim()
      .split(/\s+/u)
      .slice(1)
    if (parents.length !== 1) return { refus: `fusion dans la plage à publier (${commit})` }
    let arbre: string
    try {
      const sortie = await runGit(
        ['merge-tree', '--write-tree', `--merge-base=${parents[0]}`, pointe, commit],
        repo
      )
      arbre = (sortie.split(/\r?\n/u)[0] ?? '').trim()
    } catch (erreur) {
      return { refus: `conflit avec le distant : ${texte(erreur)}` }
    }
    const message = (await runGit(['log', '-1', '--format=%B', commit], repo)).trim()
    // fix-ok: cause mesurée — `commit-tree` ne lance aucun crochet : le rejeu créait ce commit sans le
    // contrôle des noms, et un élément réservé entrait dans l'historique local (test « commit de fin de
    // run » : le distant recevait le terme). Le contrôle passe avant, et son refus ne sort qu'en genre.
    const controle = await controleDeSeparation({
      copie: repo,
      base: pointe,
      arbre,
      message,
      git: runGit
    })
    if (!controle.ok) return { refus: 'élément réservé dans un commit à créer', separation: true }
    if (controle.avertissement) controleNonFait = true
    const refus = input.refusDePublication?.()
    if (refus) return { refus, retrait: true }
    pointe = (await runGit(['commit-tree', arbre, '-p', pointe, '-m', message], repo)).trim()
  }

  try {
    const refus = input.refusDePublication?.()
    if (refus) return { refus, retrait: true }
    await runGit(['push', 'origin', `${pointe}:refs/heads/${branche}`], repo, {
      env: ACCORD_PUSH_DIRECT
    })
  } catch (erreur) {
    return { refus: `push du rejeu refusé : ${texte(erreur)}` }
  }

  let brancheLocaleRattachee = false
  let rattachementRefuse = false
  let rattachementSansControle = false
  try {
    const arbreLocal = (await runGit(['rev-parse', `${publishedSha}^{tree}`], repo)).trim()
    const fusion = (await runGit(['merge-tree', '--write-tree', publishedSha, pointe], repo))
      .split(/\r?\n/u)[0]
      ?.trim()
    if (fusion === arbreLocal) {
      const messageDeRattachement = `Merge origin/${branche} : travail publié seul, au-dessus du distant`
      // fix-ok: cause mesurée — le rattachement créait son commit (commit-tree) sans contrôle : le test
      // « commit de rattachement » rendait `brancheLocaleRattachee: true` avec le terme dans l'arbre local.
      // Le rattachement emporte tout l'arbre local, donc les commits non publiés aussi. Le push du rejeu
      // est déjà parti à ce stade : un contrôle qui casse ferme le rattachement (le commit n'entre pas) et
      // le rapport le dit, distinct d'un refus. Sa cause (git, lecture du profil) n'y figure pas : elle peut
      // nommer le chemin réservé.
      const controle = await controleDeSeparation({
        copie: repo,
        base: pointe,
        arbre: arbreLocal,
        message: messageDeRattachement,
        git: runGit
      }).catch(() => 'impossible' as const)
      if (controle === 'impossible') {
        rattachementSansControle = true
      } else if (!controle.ok) {
        rattachementRefuse = true
      } else {
        if (controle.avertissement) controleNonFait = true
        const rattache = (
          await runGit(
            [
              'commit-tree',
              arbreLocal,
              '-p',
              publishedSha,
              '-p',
              pointe,
              '-m',
              messageDeRattachement
            ],
            repo
          )
        ).trim()
        await runGit(['update-ref', `refs/heads/${branche}`, rattache, publishedSha], repo)
        brancheLocaleRattachee = true
      }
    }
  } catch {
    // Publié quand même : la branche locale a bougé entre-temps, le rapport le dit (faux).
  }
  return {
    distantAvant,
    sha: pointe,
    brancheLocaleRattachee,
    ...(controleNonFait ? { controleNonFait: true as const } : {}),
    ...(rattachementRefuse ? { rattachementRefuse: true as const } : {}),
    ...(rattachementSansControle ? { rattachementSansControle: true as const } : {})
  }
}

async function publishRunCommits(input: {
  refusDePublication?: RefusDePublication
  repo: string
  /** Plage exacte attestée par la finalisation du worktree. */
  publication: Readonly<GitPublicationRange>
  branch: string
  runGit: GitRunner
  /**
   * ENCHAÎNEMENT GÉNÉRIQUE (choix utilisateur : « la règle dépend du repo, mais je veux
   * que ça reste générique »). Aucune liste de dépôts : c'est le DÉPÔT qui tranche par ses propres
   * règles. On tente d'abord le push sur la branche courante ; si quoi que ce soit le refuse (hook
   * pre-push, politique de branche du distant, retard non fast-forward), on retombe sur la branche
   * dédiée puis on ouvre une PR vers la branche courante.
   */
  direct?: boolean
  /**
   * Le push direct seul, sans rejeu ni branche dédiée (`publierLesCommitsLocaux`) : refusé, rien ne
   * part. `branch` n'est alors jamais poussée, sa garde de nom ne s'applique pas.
   */
  seulementDirect?: boolean
  openPr?: PrOpener
  retenir?: RetenirUnEnvoi
  title?: string
}): Promise<AutoCloseResult> {
  const { repo, publication, branch, runGit } = input
  if (!input.seulementDirect && PROTECTED.test(branch.trim())) {
    return { status: 'skipped', reason: 'protected-branch', detail: branch }
  }
  const { baseSha, publishedSha } = publication
  if (![baseSha, publishedSha].every((sha) => /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(sha))) {
    return { status: 'skipped', reason: 'invalid-publication-range', detail: 'SHA invalide' }
  }
  try {
    await runGit(['cat-file', '-e', `${baseSha}^{commit}`], repo)
    await runGit(['cat-file', '-e', `${publishedSha}^{commit}`], repo)
    await runGit(['merge-base', '--is-ancestor', baseSha, publishedSha], repo)
  } catch (error) {
    return {
      status: 'skipped',
      reason: 'invalid-publication-range',
      detail: error instanceof Error ? error.message : String(error)
    }
  }
  try {
    const range = `${baseSha}..${publishedSha}`
    const count = Number((await runGit(['rev-list', '--count', range], repo)).trim())
    if (!Number.isFinite(count) || count <= 0) return { status: 'skipped', reason: 'no-changes' }

    const files = (await runGit(['diff', '--name-only', range], repo))
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    const finalSecret = detectSecret(await runGit(['diff', range], repo))
    const publishedMetadata = await runGit(
      ['log', '--format=raw', '--name-only', '--no-renames', '-m', range],
      repo
    )
    const historyPatch = await runGit(
      [
        'log',
        '--format=',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '-m',
        '-p',
        '--unified=0',
        '--output-indicator-new=>',
        range
      ],
      repo
    )
    const secret =
      finalSecret ??
      detectSecret(publishedMetadata) ??
      detectSecret(addedPatchContent(historyPatch))
    if (secret) return { status: 'skipped', reason: 'secret-detected', detail: secret }

    const remotes = (await runGit(['remote'], repo)).trim()
    if (!remotes) return { status: 'skipped', reason: 'no-remote' }
    // Tout dépôt part vers son serveur, pas seulement celui d'Autowin (2026-11-21, choix de l'utilisateur :
    // la garde « dépôt tiers » du 08/11 gardait en local tout le travail d'un dépôt de l'utilisateur, conv-2106).
    // L'historique de base est fixe, l'accord de chacun de ses fils peut encore changer
    // pendant la lecture de la branche ou le rejeu précédant un envoi de secours.
    const locaux = input.retenir
      ? await lireLesCommits(repo, [baseSha, '--not', '--remotes=origin'], runGit)
      : []
    let base: string | undefined
    let directRefused: string | undefined
    if (input.direct) {
      const courante = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).trim()
      if (courante && courante !== 'HEAD') {
        base = courante
        const retrait = retraitDePublication(input.refusDePublication)
        if (retrait) return retrait
        directRefused = input.retenir?.(locaux)
        if (!directRefused) {
          try {
            await runGit(['push', 'origin', `${publishedSha}:refs/heads/${courante}`], repo, {
              env: ACCORD_PUSH_DIRECT
            })
            return { status: 'pushed', branch: courante, files: files.length, mode: 'direct' }
          } catch (error) {
            directRefused = (error instanceof Error ? error.message : String(error)).slice(0, 300)
          }
        }
        if (input.seulementDirect)
          return { status: 'failed', error: `push direct refusé : ${directRefused}` }
        const rejeu = await rejouerSurLeDistant({
          repo,
          runGit,
          refusDePublication: input.refusDePublication,
          branche: courante,
          baseSha,
          publishedSha
        })
        if ('sha' in rejeu) {
          return {
            status: 'pushed',
            branch: courante,
            files: files.length,
            mode: 'direct',
            directRefused,
            rejoue: rejeu
          }
        }
        if (rejeu.retrait)
          return { status: 'skipped', reason: 'publication-interdite', detail: rejeu.refus }
        // Un commit refusé par le contrôle des noms ne part ni ici ni sur la branche dédiée : arrêt net.
        if (rejeu.separation)
          return { status: 'skipped', reason: 'separation-entreprise', detail: 'commit' }
        directRefused = `${directRefused} ; rejeu sur le distant impossible : ${rejeu.refus}`.slice(
          0,
          600
        )
      }
    }
    if (input.seulementDirect)
      return { status: 'failed', error: 'tête détachée : aucune branche courante où pousser' }
    // La branche dédiée porte le même historique : le commit retenu partirait par là.
    const retenu = input.retenir?.(locaux)
    if (retenu) return { status: 'skipped', reason: 'publication-interdite', detail: retenu }
    const retrait = retraitDePublication(input.refusDePublication)
    if (retrait) return retrait
    await runGit(['push', 'origin', `${publishedSha}:refs/heads/${branch}`], repo)
    if (!input.direct || !base) return { status: 'pushed', branch, files: files.length }
    try {
      const pr = await (input.openPr ?? openPullRequest)({
        repo,
        head: branch,
        base,
        title: input.title ?? branch,
        runGit
      })
      return { status: 'pushed', branch, files: files.length, mode: 'pr', directRefused, pr }
    } catch (error) {
      const prError = (error instanceof Error ? error.message : String(error)).slice(0, 300)
      return { status: 'pushed', branch, files: files.length, mode: 'pr', directRefused, prError }
    }
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * PR par défaut : l'hébergeur est déduit de l'URL du distant (GitHub → `gh`, Azure DevOps → `az`).
 * Tout autre hébergeur lève : la branche reste poussée, la PR se fait à la main.
 */
export async function openPullRequest(input: {
  repo: string
  head: string
  base: string
  title: string
  runGit: GitRunner
}): Promise<string> {
  const url = (await input.runGit(['remote', 'get-url', 'origin'], input.repo)).trim()
  const { execFile } = await import('node:child_process')
  const { promisify } = await import('node:util')
  const exec = promisify(execFile)
  const body = 'Ouverte par l’enchaînement automatique d’Autowin OS après un run vert.'
  if (/github\.com/i.test(url)) {
    const { stdout } = await exec(
      'gh',
      [
        'pr',
        'create',
        '--head',
        input.head,
        '--base',
        input.base,
        '--title',
        input.title,
        '--body',
        body
      ],
      { cwd: input.repo, windowsHide: true, shell: process.platform === 'win32' }
    )
    return stdout.trim()
  }
  if (/dev\.azure\.com|visualstudio\.com/i.test(url)) {
    const { stdout } = await exec(
      'az',
      [
        'repos',
        'pr',
        'create',
        '--detect',
        'true',
        '--source-branch',
        input.head,
        '--target-branch',
        input.base,
        '--title',
        input.title,
        '--description',
        body,
        '--query',
        'pullRequestId',
        '--output',
        'tsv'
      ],
      { cwd: input.repo, windowsHide: true, shell: process.platform === 'win32' }
    )
    return `PR ${stdout.trim()}`
  }
  throw new Error(`hébergeur non reconnu pour ouvrir une PR (${url.replace(/\/\/[^@/]*@/, '//')})`)
}

/** Compatibilité des clôtures sans attestation worktree : attribution prudente par message. */
async function publishLegacyRunCommits(input: {
  refusDePublication?: RefusDePublication
  repo: string
  baseHead: string
  runId: string
  branch: string
  runGit: GitRunner
  direct?: boolean
  openPr?: PrOpener
  retenir?: RetenirUnEnvoi
  title?: string
}): Promise<AutoCloseResult> {
  try {
    const publishedSha = (await input.runGit(['rev-parse', 'HEAD'], input.repo)).trim()
    const subjects = (
      await input.runGit(['log', '--format=%s', `${input.baseHead}..${publishedSha}`], input.repo)
    )
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
    if (subjects.length === 0) return { status: 'skipped', reason: 'no-changes' }
    const foreign = subjects.find((subject) => !subject.includes(input.runId))
    if (foreign) return { status: 'skipped', reason: 'concurrent-commits', detail: foreign }
    return publishRunCommits({
      repo: input.repo,
      publication: { baseSha: input.baseHead, publishedSha },
      branch: input.branch,
      runGit: input.runGit,
      direct: input.direct,
      openPr: input.openPr,
      retenir: input.retenir,
      refusDePublication: input.refusDePublication,
      title: input.title
    })
  } catch (error) {
    return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
  }
}

/** Un commit de la plage, avec ce qu'il dit de son fil. */
export interface CommitLocal {
  sha: string
  /** Plus d'un parent : une fusion, dont les commits apportés sont aussi dans la plage. */
  parents: number
  sujet: string
  /** Le fil d'un passage de porte (ligne finale `Porte: conv-N`, `garder-un-essai.ts`). */
  porte?: string
}

/** Les commits de la branche courante que le distant n'a pas, et les fichiers qu'ils changent. */
export interface PlageDesCommitsLocaux {
  branche: string
  /** La pointe de `origin/<branche>` lue ici. Différente de `base` : le distant a des commits que la branche n'a pas. */
  amont: string
  /** Le dernier commit commun avec `origin/<branche>`. */
  base: string
  /** La pointe lue ici : c'est elle qui est contrôlée puis poussée, pas un HEAD relu plus tard. */
  tete: string
  fichiers: string[]
  /** Tous les commits de `base..tete`, fusions et commits qu'elles apportent compris. */
  commits: CommitLocal[]
}

/**
 * LES COMMITS RESTÉS SUR LA BRANCHE LOCALE : le passage d'un fil en copie y entre sans partir
 * (`garder-un-essai.ts`). `undefined` = rien à pousser : tête détachée, aucun suivi de
 * `origin/<branche>`, ou aucune avance. Une lecture git qui échoue au-delà lève : l'appelant le dit.
 */
export async function plageDesCommitsLocaux(
  repo: string,
  runGit: GitRunner
): Promise<PlageDesCommitsLocaux | undefined> {
  const branche = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).trim()
  if (!branche || branche === 'HEAD') return undefined
  const suivi = `refs/remotes/origin/${branche}`
  // Hors ligne, le suivi déjà connu sert : s'il est en retard, le push direct est refusé
  // (`publierLesCommitsLocaux` ne tente rien d'autre), et rien n'est perdu.
  await rejouerFetchConcurrent(() =>
    runGit(['fetch', '--quiet', 'origin', `+refs/heads/${branche}:${suivi}`], repo)
  ).catch(() => '')
  let amont: string
  try {
    amont = (await runGit(['rev-parse', '--verify', suivi], repo)).trim()
  } catch {
    return undefined
  }
  const tete = (await runGit(['rev-parse', 'HEAD'], repo)).trim()
  const base = (await runGit(['merge-base', amont, tete], repo)).trim()
  if (!base || base === tete) return undefined
  // `-z` : sans lui, git cite entre guillemets un chemin accentué, que les contrôles ne trouveraient pas.
  const fichiers = (await runGit(['diff', '--name-only', '-z', '--no-renames', base, tete], repo))
    .split('\0')
    .map((chemin) => chemin.trim())
    .filter(Boolean)
  const commits = await lireLesCommits(repo, [`${base}..${tete}`], runGit)
  return { branche, amont, base, tete, fichiers, commits }
}

/** Les commits d'une plage git, avec ce que chacun dit de son fil. */
async function lireLesCommits(
  repo: string,
  plage: readonly string[],
  runGit: GitRunner
): Promise<CommitLocal[]> {
  // Champs séparés par une tabulation, commits par un octet nul : un sujet ne contient ni l'un ni l'autre.
  const champs = '--format=%H%x09%P%x09%(trailers:key=Porte,valueonly,separator=%x2C)%x09%s'
  return (await runGit(['log', '-z', champs, ...plage], repo))
    .split('\0')
    .filter((ligne) => ligne.trim())
    .map((ligne): CommitLocal => {
      const [sha = '', parents = '', porte = '', ...sujet] = ligne.trim().split('\t')
      return {
        sha,
        parents: parents.split(' ').filter(Boolean).length,
        sujet: sujet.join('\t'),
        ...(porte.trim() ? { porte: porte.trim() } : {})
      }
    })
}

/**
 * Pousse `plage.tete`, et rien d'autre, par le PUSH DIRECT de toute publication (secret, garde de
 * dépôt). Ni rejeu au-dessus d'un distant qui a avancé, ni branche dédiée : l'un comme l'autre
 * enverrait un état que le typage et les tests de la passe n'ont pas jugé. Refusé, il reste sur la
 * branche locale, et la passe le dit.
 */
export async function publierLesCommitsLocaux(input: {
  refusDePublication?: RefusDePublication
  repo: string
  plage: PlageDesCommitsLocaux
  runGit: GitRunner
}): Promise<AutoCloseResult> {
  const { repo, plage, runGit } = input
  // Une autre branche pendant les contrôles (plusieurs minutes) : la pointe jugée n'est pas la sienne.
  const courante = (await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], repo)).trim()
  if (courante !== plage.branche)
    return {
      status: 'skipped',
      reason: 'invalid-publication-range',
      detail: `la branche courante est ${courante}, plus ${plage.branche}`
    }
  return publishRunCommits({
    repo,
    publication: { baseSha: plage.base, publishedSha: plage.tete },
    branch: plage.branche,
    runGit,
    direct: true,
    refusDePublication: input.refusDePublication,
    seulementDirect: true
  })
}

/** Nom de branche de publication d'un run — stable, lisible, jamais protégé. */
export function autoCloseBranch(runId: string): string {
  return `auto/${runId.replace(/[^A-Za-z0-9._-]+/g, '-')}`
}

/**
 * Empreinte des fichiers DÉJÀ modifiés dans un dépôt avant que le run ne commence. Sans elle, une
 * clôture emporte tout ce qui traînait dans l'arbre (mesuré : 44 `.md` préexistants côté Brain, du
 * travail concurrent côté projet) — soit exactement le « changements entremêlés » qu'on veut éviter.
 */
async function snapshotChangedPaths(repo: string, runGit: GitRunner): Promise<string[]> {
  try {
    return parsePorcelainPaths(await runGit(['status', '--porcelain=v1', '-z', '-uall'], repo))
  } catch {
    return [] // dépôt illisible → aucune baseline ; le filtrage se comporte comme avant
  }
}

/**
 * Candidats au run = modifiés maintenant, mais pas déjà modifiés avant. NÉCESSAIRE, PAS SUFFISANT :
 * une autre conversation a pu les modifier pendant le run (voir `closeScoped`).
 */
function pathsFromRun(before: readonly string[], after: readonly string[]): string[] {
  const preexisting = new Set(before)
  return after.filter((path) => !preexisting.has(path))
}

/**
 * Vrai si le texte porte la ligne de provenance qu'Autowin écrit dans une note Brain déposée POUR un
 * run : bloc « Provenance Autowin (v1) », ligne `- run: <runId>` (`commands.ts`, dépôt des leçons d'un
 * run). Ligne exacte : `run-7` ne vaut pas pour `run-77`.
 */
export function porteLaProvenanceDuRun(contenu: string, runId: string): boolean {
  const id = runId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`^- run: ${id}[ \\t]*\\r?$`, 'm').test(contenu)
}

/** Parmi les candidats, les fichiers lisibles qui portent la provenance du run. Illisible → pas à lui. */
async function fichiersPortantLaProvenance(
  repo: string,
  candidats: readonly string[],
  runId: string
): Promise<string[]> {
  if (candidats.length === 0) return []
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const gardes: string[] = []
  for (const chemin of candidats) {
    try {
      if (porteLaProvenanceDuRun(await readFile(join(repo, chemin), 'utf8'), runId))
        gardes.push(chemin)
    } catch {
      // Supprimé, dossier ou verrouillé : rien ne le rattache au run.
    }
  }
  return gardes
}

/** SHA de HEAD, ou undefined si le dépôt n'a pas d'historique lisible. */
async function headSha(repo: string, runGit: GitRunner): Promise<string | undefined> {
  try {
    return (await runGit(['rev-parse', 'HEAD'], repo)).trim() || undefined
  } catch {
    return undefined
  }
}

/** Photo d'un dépôt au démarrage : ce qui traînait déjà, ET où en était l'historique. */
export interface CloseBaseline {
  project: string[]
  brain: string[]
  /** HEAD au démarrage : sert à isoler les commits produits PAR le run (fusion du worktree). */
  projectHead?: string
  brainHead?: string
}

/** Photographie les deux dépôts au démarrage d'un run (best-effort, jamais bloquant). */
export async function captureCloseBaseline(
  projectRepo: string,
  /** Absent : le Brain n'est pas un dépôt (`brainEstUnDepot`), aucune commande git n'y est lancée. */
  brainRepo: string | undefined,
  runGit?: GitRunner
): Promise<CloseBaseline> {
  const git = runGit ?? (await defaultGitRunner())
  const [project, brain, projectHead, brainHead] = await Promise.all([
    snapshotChangedPaths(projectRepo, git),
    brainRepo ? snapshotChangedPaths(brainRepo, git) : Promise.resolve([]),
    headSha(projectRepo, git),
    brainRepo ? headSha(brainRepo, git) : Promise.resolve(undefined)
  ])
  return { project, brain, projectHead, brainHead }
}

/**
 * Les `git` partent du fil d'exécution dédié (`execution-hors-fil.ts`) : leur CRÉATION tenait la
 * fenêtre à chaque fin de tour (`gels.jsonl`, 2026-10-31 : `git rev-parse`/`git status` de
 * `chat-turn-publication.ts` et `photo-du-code.ts`, 65 s en une session, pire 19,9 s).
 */
export async function defaultGitRunner(): Promise<GitRunner> {
  const { execFileHorsFil } = await import('../gel/execution-hors-fil')
  const lancer = async (
    args: string[],
    cwd: string,
    env: Record<string, string> = {}
  ): Promise<string> =>
    (
      await execFileHorsFil('git', args, {
        cwd,
        windowsHide: true,
        // Le diff entier est lu pour y chercher un secret : le plafond par défaut d'execFile (1 Mo)
        // faisait tomber toute la publication d'un gros changement (run-2be0320894d3-1, 2026-10-11).
        maxBuffer: PLAFOND_SORTIE_GIT,
        ...(Object.keys(env).length ? { env: { ...process.env, ...env } } : {})
      })
    ).stdout
  return async (args, cwd, options) => {
    const distant = distantDuPush(args)
    // L'adresse lue par git applique ses réécritures (`insteadOf`) ; illisible, la clé du poste sert.
    const adresse = distant
      ? await lancer(['remote', 'get-url', '--push', distant], cwd).catch(() => '')
      : ''
    return lancer(args, cwd, { ...envDeLaCleDEnvoi(adresse), ...options?.env })
  }
}

/** 256 Mo : au-delà, la publication échoue en le disant plutôt que d'épuiser la mémoire. */
const PLAFOND_SORTIE_GIT = 256 * 1024 * 1024

export interface AutoCloseReport {
  runId: string
  branch: string
  project: AutoCloseResult
  /** Absent pour un tour de chat : il ne publie jamais le Brain. */
  brain?: AutoCloseResult
  at: string
  /** `chat` : fin d'un tour de chat ; absent : fin d'une tâche d'agent. */
  source?: 'chat'
  /**
   * Tour refusé, mais la demande finie juste avant est entrée seule dans la branche locale : `titre` la nomme.
   * `project` reste le refus de ce tour.
   */
  demandeEntree?: { titre: string; fichiers: string[] }
  /** Fichiers du tour LAISSÉS en attente faute de preuve qu'ils appartiennent à ce fil. */
  exclus?: Array<{
    path: string
    motif:
      | 'modifie-avant-le-tour'
      | 'touche-par-un-autre-fil'
      | 'autre-fil-en-cours'
      | 'tests-rouges'
      | 'import-hors-commit'
      | 'typage-rouge'
    /** Lignes ajoutées que le fil ne réclame pas : ce qui a fait échouer la preuve par lignes. */
    lignesNonReclamees?: number
    /** Motif `touche-par-un-autre-fil` : les fils qui ont touché le fichier pendant le tour. */
    fils?: string[]
    /** Motif `tests-rouges` : les fichiers de test en échec. */
    testsEnEchec?: string[]
    /** Motif `import-hors-commit` : les fichiers locaux importés qui ne partiraient pas avec lui. */
    importsHorsCommit?: string[]
    /** Motif `typage-rouge` : les premières erreurs nouvelles, `fichier: TSxxxx: message`. */
    erreursDeTypage?: string[]
  }>
  /** Tour de chat : les tests rejoués AVANT de pousser (absent = aucune vérification branchée). */
  verification?: VerificationAvantPublication
  /** Tour de chat : le typage de ce qui part (absent = aucun typage branché, ou aucun fichier TypeScript). */
  typage?: TypageAvantPublication
}

/**
 * Verdict des tests rejoués par le commit automatique du chat avant de pousser.
 *  - `vert`        : la portée a joué au moins un test, tous verts → on publie ;
 *  - `echec`       : rouge → rien n'est commité ;
 *  - `non-verifie` (suite coupée au plafond de temps comprise) bloque la publication. Seule une absence établie de tests est sans objet.
 */
export type VerificationAvantPublication =
  | {
      statut: 'sans-objet'
      raison: string
      /** Les fichiers qu'aucun test déclaré par le projet ne couvre : ceux-là seuls peuvent partir. */
      sansTest?: string[]
      /** Parmi eux, ceux qu'une suite complète jugera : fin de plan, ou nuit d'un envoi allégé. */
      aLaSuiteComplete?: string[]
    }
  | {
      statut: 'vert'
      commande: string
      testsJoues: number
      /**
       * Suites rouges dans la portée complète, vertes rejouées SEULES (demande utilisateur du
       * 2026-10-01), même si une autre est restée rouge : on publie, et le panneau les NOMME — un vert
       * obtenu ainsi ne se tait pas.
       */
      instablesSousCharge?: string[]
      /**
       * Suites restées rouges, mais DÉJÀ rouges au dernier commit, sans échec nouveau avec les
       * fichiers du tour : on publie, et le panneau les NOMME.
       */
      dejaRouges?: string[]
      /** Suites rouges dans l'arbre partagé, vertes avec ce qui part : le travail d'autres fils. */
      rougesDAilleurs?: string[]
      /** La suite ENTIÈRE déclarée par un projet sans vitest : elle rend un code, pas un compte. */
      suiteDuProjet?: true
      /** Fichiers partis avec les autres, qu'aucun test déclaré par le projet ne couvre : NOMMÉS. */
      sansTest?: string[]
      /** Les tests ciblés d'un lot de plan (`testsJoues` = fichiers de test), pas la suite entière. */
      testsCibles?: true
      /** Voir le verdict « sans objet ». */
      aLaSuiteComplete?: string[]
    }
  | {
      statut: 'echec'
      commande: string
      detail: string
      testsEnEchec: string[]
      /** Rouges au premier passage, vertes rejouées SEULES : elles ne sont pour rien dans ce refus. */
      instablesSousCharge?: string[]
    }
  | { statut: 'non-verifie'; raison: string; copieIndisponible?: true }

/**
 * Une publication Git locale deja fusionnee ne peut etre acquittee tant que sa copie distante reste
 * rejouable. Les blocages de contenu sont terminaux et visibles dans le rapport ; un echec transport
 * doit au contraire rester dans le journal de reprise. Un depot SANS distant est purement local : son
 * travail est deja arrive, rejouer l'envoi declarerait en echec chaque run reussi.
 */
export function projectPublicationNeedsRetry(report: AutoCloseReport): boolean {
  return report.project.status === 'failed'
}

/**
 * Message de commit : `type(zone): phrase (run-…)` tiré de la tâche du run (`titre-de-commit.ts`)
 * Une tâche qui ne nomme pas le travail garde l'ancien `auto(run-…): …`. Une tâche qui nomme l'entreprise
 * non plus : le contrôle de séparation refuserait le commit du run entier.
 */
function autoCloseMessage(task: string, runId: string, projectRepo: string): string {
  return titreDeCommitAuto({
    id: runId,
    demande: task,
    zoneParDefaut: 'agent',
    repli: 'travail agent',
    estReserve: texteReserve(projectRepo)
  })
}

/**
 * Clôture réelle d'un run vert : publie le PROJET (les commits du run) puis le BRAIN (les seules notes
 * portant la provenance du run). Chaque dépôt est indépendant : un échec côté Brain (réseau GED,
 * conflit) n'empêche pas la publication du projet.
 */
export async function closeGreenRunOnDisk(input: {
  refusDePublication?: RefusDePublication
  runId: string
  task: string
  projectRepo: string
  /** Absent : Brain réglé en simple dossier (aucun dépôt) — aucune commande git n'y est lancée. */
  brainRepo: string | undefined
  /** Fichiers déjà modifiés AVANT le run, par dépôt : ils sont exclus de la publication. */
  baseline?: Readonly<CloseBaseline>
  /** Publication projet attestée par le moteur worktree ; elle prime sur HEAD et le dirty courant. */
  projectPublication?: Readonly<GitPublicationRange>
  /** Après crash sans baseline Brain durable, interdit toute attribution opportuniste du dirty. */
  recoveredWithoutBrainBaseline?: boolean
  runGit?: GitRunner
  /** Enchaînement générique : push direct si le dépôt l'accepte, sinon branche dédiée + PR. */
  direct?: boolean
  openPr?: PrOpener
  retenir?: RetenirUnEnvoi
}): Promise<AutoCloseReport> {
  const chaine = {
    direct: input.direct,
    openPr: input.openPr,
    retenir: input.retenir,
    refusDePublication: input.refusDePublication
  }
  const runGit: GitRunner = input.runGit ?? (await defaultGitRunner())

  const branch = autoCloseBranch(input.runId)
  const message = autoCloseMessage(input.task, input.runId, input.projectRepo)

  /**
   * Publie un dépôt en n'y prenant QUE ce que le run a produit.
   *
   * « Modifié maintenant, et pas au départ du run » ne suffit PAS à dire « modifié par le run » : les
   * dépôts sont partagés entre conversations. Mesuré le 2026-10-13 : `be8c2f87 auto(run-a8a70cd0ee56-1)`
   * a commité 36 fichiers d'autres conversations, et `5089af8` côté Brain 10 notes d'autres fils (aucune
   * du run), poussées. `attribuer` garde donc, parmi ces fichiers, ceux qu'une preuve rattache au run.
   */
  const closeScoped = async (
    repo: string,
    before: readonly string[],
    baseHead: string | undefined,
    attribuer: (repo: string, candidats: readonly string[]) => Promise<string[]>
  ): Promise<AutoCloseResult> => {
    try {
      const after = parsePorcelainPaths(
        await runGit(['status', '--porcelain=v1', '-z', '-uall'], repo)
      )
      const mine = await attribuer(repo, pathsFromRun(before, after))
      // Arbre propre : le travail du run a pu être DÉJÀ commité par la fusion du worktree.
      if (mine.length === 0) {
        if (!baseHead) return { status: 'skipped', reason: 'no-changes' }
        return await publishLegacyRunCommits({
          repo,
          baseHead,
          runId: input.runId,
          branch,
          runGit,
          ...chaine,
          title: message
        })
      }
      return await autoCloseRun({ repo, branch, message, paths: mine, runGit, ...chaine })
    } catch (error) {
      return { status: 'failed', error: error instanceof Error ? error.message : String(error) }
    }
  }

  // Les DEUX dépôts sont traités au périmètre du run : côté projet aussi, un `add -A` emporterait le
  // travail en cours d'une autre session partageant l'arbre.
  const project = input.projectPublication
    ? await publishRunCommits({
        repo: input.projectRepo,
        publication: input.projectPublication,
        branch,
        runGit,
        ...chaine,
        title: message
      })
    : await closeScoped(
        input.projectRepo,
        input.baseline?.project ?? [],
        input.baseline?.projectHead,
        // Projet : AUCUN fichier modifié de l'arbre partagé n'est à un run. Un run qui modifie du code
        // travaille dans sa copie isolée, et son travail arrive dans la base par SES commits
        // (`agent <runId>-N`), publiés plus bas par `publishLegacyRunCommits`. Un run sans copie isolée
        // est classé lecture seule : ce qu'il aurait écrit reste visible et non commité, jamais mêlé.
        async () => []
      )
  const brainRepo = input.brainRepo
  const brain: AutoCloseResult = !brainRepo
    ? { status: 'skipped', reason: 'brain-sans-depot' }
    : input.recoveredWithoutBrainBaseline
      ? { status: 'skipped', reason: 'recovery-baseline-missing' }
      : await closeScoped(
          brainRepo,
          input.baseline?.brain ?? [],
          input.baseline?.brainHead,
          // Brain : seules les notes qui portent la provenance de CE run, écrite par l'app elle-même.
          (repo, candidats) => fichiersPortantLaProvenance(repo, candidats, input.runId)
        )

  return { runId: input.runId, branch, project, brain, at: new Date().toISOString() }
}
