// Finalisation, fusion et nettoyage après publication : méthodes de WorktreeManager déplacées telles quelles depuis worktree-manager.ts
// (lot 3). Chacune reçoit l'instance en `this` ; elles sont rattachées au prototype
// par attacherMethodes dans worktree-manager.ts, donc les appels `this.x(...)` restent identiques.
import { causeGit, sortieGit } from './cause-git'
import { randomUUID } from 'node:crypto'
import { balayerCoquillesVides, estCoquilleVide } from './coquilles-vides'
import {
  agentIdDeCopieHeritee,
  agentIdDeCopieNeuve,
  estUneCopieDAgent
} from '../copies/chemins-de-copies'
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { texteReserve } from '../git/controle-de-separation'
import type { FinalizeResult } from './worktree-manager-types'
import {
  SAFE_ID,
  POSE_DE_COPIE,
  messageCommitAgent,
  assertSafeId,
  shellPath,
  parseNullSeparatedPaths,
  detailFinalisationJetee,
  copieGardeeParUnPointDeReprise,
  estCopieDuDepot,
  tracerRetraitDeCopie,
  refDuReglement
} from './worktree-manager-outils'
import type { WorktreeManager } from './worktree-manager'

/**
 * Full-auto : committe le travail de l'agent dans sa copie puis le fusionne dans le repo de base.
 * - Rien à fusionner → { outcome: 'nothing' }.
 * - Merge propre → { outcome: 'merged' } + copie supprimée.
 * - Conflit réel → { outcome: 'conflict', files } : merge AVORTÉ, copie CONSERVÉE.
 * - Base sale/refus Git → { outcome: 'blocked', files } : aucun faux conflit, copie CONSERVÉE.
 */
/**
 * Enveloppe de `finalize` : TOUT refus repart avec une adresse, quand il y a quelque chose à sauver.
 *
 * Un juge externe a relevé le 2026-08-18 que la sécurisation n'était posée qu'au garde précoce
 * `operationInProgress`. Les refus DÉFINITIFS — `merge-failed` (quatre chemins) et `conflict` —
 * repartaient donc sans adresse, alors que ce sont les seuls que nulle reprise ne rattrape
 * (`merge-failed` est exclu des issues réessayables). On outillait le refus temporaire et on
 * laissait nu le refus définitif : l'inverse de ce qu'il faut.
 *
 * Un point de passage UNIQUE plutôt que cinq retours patchés : le geste est idempotent (il ne
 * réécrit pas une adresse déjà posée) et sans effet sur la base.
 */
export function finalize(
  this: WorktreeManager,
  agentId: string,
  options: {
    baseBranch?: string
    expectedAgentSha?: string
    /** Tâche du run : décrit le changement dans le message du commit (`messageCommitAgent`). */
    task?: string
    /**
     * Résolution humaine d'un conflit : `ours` garde le workspace sur les zones en conflit,
     * `theirs` garde la version de l'agent. Absent = merge strict (comportement automatique).
     */
    conflictStrategy?: 'ours' | 'theirs'
    /**
     * Arbre de la fusion que le contrôle (`controle-de-la-fusion-du-run.ts`) a trouvé vert. Présent :
     * la base n'avance que si la fusion réelle donne exactement cet arbre.
     */
    arbreControle?: string
    onPrepared?: (agentSha: string, baseSha: string) => void
    onIntegrated?: (integratedSha: string, agentSha: string, baseSha: string) => void
  } = {}
): FinalizeResult {
  const issue = this.finalizeSansSecours(agentId, options)
  if (issue.outcome !== 'blocked' && issue.outcome !== 'conflict') return issue
  if ('rescueRef' in issue && issue.rescueRef) return issue
  // `base-dirty` ne prend PAS le chemin du sauvetage : celui-ci committe le travail en cours de la
  // copie, ce qui contredirait la garde qu'on vient d'honorer. Mais ce n'est plus un cul-de-sac —
  // on pose une adresse d'ATTENTE sur le commit deja produit, sans rien ecrire chez l'utilisateur.
  // Le tour cesse ainsi de finir sur un echec sec. Voir `poserAttenteDIntegration`.
  if (issue.outcome === 'blocked' && issue.reason === 'base-dirty') {
    // fix-ok: une publication ne réécrit jamais l'arbre partagé : un fichier visé modifié par l'utilisateur refuse la publication.
    // Aucune écriture dans l'arbre de l'utilisateur : un fichier visé qu'il a modifié reste à lui, la
    // publication est refusée, la copie reste, et son travail devient atteignable par l'adresse d'attente.
    const attente = this.poserAttenteDIntegration(agentId)
    return { ...issue, ...(attente ? { stagedRef: attente } : {}) }
  }
  const path = this.pathFor(agentId)
  if (!existsSync(path)) return issue
  return this.secureWorkBeforeRefusal(agentId, path, options.task)
    ? { ...issue, rescueRef: this.rescueRef(agentId) }
    : issue
}

/**
 * ADRESSE D'ATTENTE — poser une adresse sur un refus `base-dirty`, sans rien toucher chez l'utilisateur.
 *
 * `base-dirty` refuse la publication parce que l'utilisateur a du travail non committe sur les
 * MEMES fichiers. Jusqu'ici le tour s'arretait la, sur un echec. Sur un arbre partage par plusieurs
 * sessions la cause ne disparait pas d'elle-meme : le fichier en cause etait
 * `src/main/agent-pilot/agent-pilot.ts`, qu'une autre session editait, et le repechage a rejoue trois fois la
 * MEME publication avant de renoncer.
 *
 * Ce que fait l'adresse : `update-ref` sur le commit que la copie a DEJA produit. Aucun fichier
 * ecrit, aucun merge, aucun commit du travail de l'utilisateur, aucun `checkout`. Le travail devient
 * ATTEIGNABLE (`git show <ref>`) et l'etat rendu cesse d'etre un echec terminal.
 *
 * Ce qu'il ne fait pas, et qui reste interdit : le ref de SAUVETAGE (`refs/autowin/rescue/*`), qui
 * COMMITTE le travail en cours de la copie, n'est toujours pas ecrit sur cette cause — c'est cela
 * que la regle « la garde base-dirty n'ecrit AUCUN ref » protegeait vraiment.
 *
 * Fail-open : si l'adresse ne peut pas etre ecrite, on rend `undefined` et l'appelant n'annonce
 * rien. Une adresse promise mais absente serait pire que pas d'adresse : l'utilisateur la chercherait pour rien.
 */
export function poserAttenteDIntegration(
  this: WorktreeManager,
  agentId: string
): string | undefined {
  const ref = `refs/autowin/integration/${agentId}`
  const path = this.pathFor(agentId)
  if (!existsSync(path)) return undefined
  const sha = this.tryGitFn(path, ['rev-parse', 'HEAD'])
  if (sha.code !== 0) return undefined
  const commit = sha.stdout.trim()
  if (!commit || !this.revisionExists(commit)) return undefined
  return this.tryGitFn(this.baseRepo, ['update-ref', ref, commit]).code === 0 ? ref : undefined
}

export function finalizeSansSecours(
  this: WorktreeManager,
  agentId: string,
  options: {
    baseBranch?: string
    expectedAgentSha?: string
    task?: string
    conflictStrategy?: 'ours' | 'theirs'
    arbreControle?: string
    onPrepared?: (agentSha: string, baseSha: string) => void
    onIntegrated?: (integratedSha: string, agentSha: string, baseSha: string) => void
  } = {}
): FinalizeResult {
  const expectedBaseBranch = options.baseBranch ?? this.currentBaseBranch()
  const path = this.pathFor(agentId)
  if (!existsSync(path)) {
    const branch = `autowin/recovery/${agentId}`
    const ref = this.tryGitFn(this.baseRepo, ['rev-parse', '--verify', branch])
    if (ref.code !== 0) return { outcome: 'nothing', agentId }
    const restore = this.tryGitFn(this.baseRepo, [
      '-c',
      'core.longpaths=true',
      'worktree',
      'add',
      path,
      branch
    ])
    if (restore.code !== 0) {
      return {
        outcome: 'blocked',
        agentId,
        files: [],
        reason: 'merge-failed',
        detail: 'La référence de récupération existe mais sa copie n’a pas pu être restaurée.'
      }
    }
  }

  // AVANT toute écriture : si la copie n'appartient pas à cette base, on sort sans `add` ni
  // `commit`. Déclencheur réel : au démarrage, `finalize` passe sur une copie laissée par un
  // autre workspace, où un développeur a du travail non commité — le commit `agent <id>` le
  // happait sur un HEAD détaché d'un dépôt tiers avant que la garde d'après ne dise « étrangère ».
  const ownershipIssue = this.ownershipIssue(path)
  if (ownershipIssue) {
    // Une reprise dont le commit est DEJA publie, sur un dossier qui a perdu son lien git (retrait
    // coupe par un verrou), n'a rien a fusionner : c'est un rangement a finir. `cleanupPublished`
    // n'ecrit rien dans un dossier dont l'appartenance n'est pas prouvee (garde identique).
    if (
      options.expectedAgentSha &&
      this.isPublished(options.expectedAgentSha, expectedBaseBranch)
    ) {
      return this.cleanupPublished(agentId, options.expectedAgentSha, expectedBaseBranch)
    }
    return {
      outcome: 'blocked',
      agentId,
      files: [],
      reason: 'merge-failed',
      detail: ownershipIssue
    }
  }

  const resumedCompensation = this.resumePendingCompensation(agentId, expectedBaseBranch)
  if (resumedCompensation) return resumedCompensation

  if (options.expectedAgentSha) {
    if (this.isPublished(options.expectedAgentSha, expectedBaseBranch)) {
      return this.cleanupPublished(agentId, options.expectedAgentSha, expectedBaseBranch)
    }
    const currentSha = this.git(path, ['rev-parse', 'HEAD'])
    const currentStatus = this.git(path, ['status', '--porcelain=v1', '-z'])
    if (currentSha !== options.expectedAgentSha || currentStatus.length > 0) {
      return {
        outcome: 'blocked',
        agentId,
        files: this.changedFiles(agentId),
        reason: 'merge-failed',
        detail: 'La copie a changé après la préparation de sa publication.'
      }
    }
  }

  const existingOperationFiles = this.operationInProgress()
  if (existingOperationFiles) {
    // On refuse toujours de publier — mais plus les mains vides. Ce refus arrivait AVANT que le
    // travail de la copie soit committé : il restait donc en fichiers libres, et le rapport
    // annonçait « rien n'est publié » sans que rien ne soit atteignable autrement qu'en fouillant
    // un dossier de worktree. Mesuré le 2026-08-18 : 216 refus `base-in-progress` contre 86
    // `base-dirty`, parce que l'utilisateur travaille en continu dans la base — ce refus est la
    // norme, pas l'exception, et il ne doit pas laisser le travail sans adresse.
    //
    // Le ref de SECOURS est délibérément DISTINCT de `refs/autowin/publications/<id>` : ce dernier
    // est le candidat d'une transaction de publication dont la reprise exige `baseSha` ET `sha`
    // pour ancêtres, et y écrire tôt transformerait un réessai réparable en `merge-failed` dur dès
    // que la base avance. Séparer les deux rôles laisse la transaction et sa compensation
    // INTACTES : rien du chemin de publication n'est touché ici.
    return {
      outcome: 'blocked',
      agentId,
      files: existingOperationFiles,
      reason: 'base-in-progress',
      ...(this.secureWorkBeforeRefusal(agentId, path, options.task)
        ? { rescueRef: this.rescueRef(agentId) }
        : {})
    }
  }

  const ignoredFiles = this.preservedIgnoredFiles(path)
  if (ignoredFiles.length > 0) {
    return {
      outcome: 'blocked',
      agentId,
      files: ignoredFiles,
      // PAS `merge-failed` : aucune fusion n'est tentée ici. Mesuré le 2026-08-21 :
      // le libellé de fusion a envoyé le diagnostic chercher un conflit git inexistant.
      reason: 'ignored-deliverables',
      detail: 'La copie contient des fichiers ignorés non régénérables.'
    }
  }

  // Le commit de la copie passe par le crochet du dépôt : son refus est une issue bloquée, pas une
  // exception. Le travail reste dans la copie, et rien n'est publié.
  let commitDeCopie: { sha: string; committed: boolean }
  try {
    commitDeCopie = this.commitCopyIfDirty(agentId, path, options.task)
  } catch (erreur) {
    // fix-ok: src/main/store/worktree-manager-finalisation.ts — cause mesurée : le try enveloppait aussi `git add`, un verrou d’index était étiqueté refus du crochet.
    // Seul le refus du `git commit` est une issue bloquée ; un autre échec de la copie remonte.
    if (!(erreur instanceof RefusDuCommitDeCopie)) throw erreur
    return {
      outcome: 'blocked',
      agentId,
      files: [],
      reason: 'commit-refused',
      detail: `Commit de la copie refusé, rien n’a été publié : ${causeDuCommitDeCopie(erreur.erreurGit)}`
    }
  }
  const { sha, committed } = commitDeCopie
  const baseSha = this.git(this.baseRepo, ['rev-parse', 'HEAD'])
  options.onPrepared?.(sha, baseSha)
  // La copie n'a rien apporté au-delà de la base → rien à fusionner ; on range.
  const rangerUneCopieSansApport = (): FinalizeResult => {
    const lateCommit = this.headAdvance(path, sha)
    if (lateCommit.advanced) {
      return {
        outcome: 'blocked',
        agentId,
        files: lateCommit.files,
        reason: 'merge-failed',
        detail: 'La copie a reçu un nouveau commit avant son nettoyage.'
      }
    }
    const unpublishedFiles = this.unpublishedFiles(path)
    if (unpublishedFiles.length > 0) {
      return {
        outcome: 'blocked',
        agentId,
        files: unpublishedFiles,
        reason: 'merge-failed',
        detail: 'La copie a reçu de nouveaux fichiers avant son nettoyage.'
      }
    }
    const agentCleanup = this.cleanupAgentWorktree(agentId, path, sha)
    if (agentCleanup.advanced) {
      return {
        outcome: 'blocked',
        agentId,
        files: agentCleanup.files,
        reason: 'merge-failed',
        detail: 'La copie a reçu un nouveau commit pendant son nettoyage.'
      }
    }
    if (!agentCleanup.ok) {
      return {
        outcome: 'blocked',
        agentId,
        files: agentCleanup.files,
        reason: 'merge-failed',
        detail: 'La copie agent sans changement n’a pas pu être nettoyée.'
      }
    }
    return { outcome: 'nothing', agentId }
  }
  if (sha === baseSha) return rangerUneCopieSansApport()

  // Une copie dont le commit est INCONNU de cette base ne peut pas y être fusionnée : copie
  // laissée par un autre dépôt (le dossier de copies est partagé entre workspaces), ou objets
  // élagués. Sans cette garde, `git diff a...b` échouait en « Invalid symmetric difference
  // expression » — bruyant au démarrage, mais surtout la liste de fichiers repartait VIDE, donc
  // plus rien ne bloquait et la fusion s'enchaînait sur une copie étrangère.
  const unknown = this.objetsPresents([baseSha, sha], 'commit')
    ? undefined
    : [baseSha, sha].find((rev) => !this.revisionExists(rev))
  if (unknown) {
    return {
      outcome: 'blocked',
      agentId,
      files: [],
      reason: 'merge-failed',
      detail: `Le commit ${unknown.slice(0, 8)} n’existe pas dans ce dépôt : copie étrangère ou objets élagués.`
    }
  }

  // `--no-renames` : sans lui, un renommage n'est nommé que par son nouveau chemin. L'ancien, supprimé
  // par la publication, passait alors pour un chemin de l'utilisateur : le garde de la transaction
  // refusait main APRÈS que git eut écrit l'index (lot laissé préparé dans le dossier, 04/12/2026 ;
  // worktree-manager.renommage.test.ts).
  const agentFiles = parseNullSeparatedPaths(
    this.git(this.baseRepo, ['diff', '--name-only', '--no-renames', '-z', `${baseSha}...${sha}`])
  )
  /*
   * AUCUN FICHIER À PUBLIER = RIEN À FUSIONNER, même si `sha` n'est plus égal à HEAD.
   *
   * Cas réel : l'agent a écrit directement dans la base, sa copie est restée vide, et la base a
   * avancé entre-temps (publication d'un autre fil). Le commit de la copie est alors CONTENU dans
   * HEAD sans lui être égal : il n'y a rien à fusionner. Aller jusqu'à la publication mettait le
   * garde de `preparePublishHooks` devant une liste de fichiers VIDE ; or `git status --` sans
   * chemin couvre tout l'arbre, donc le moindre fichier non commité d'un autre fil faisait refuser
   * la transaction (`base-in-progress`, « update aborted by the reference-transaction hook »), et
   * le refus se répétait à chaque reprise. Mesuré du 05 au 07/11 : 13 refus sur 40.
   */
  if (agentFiles.length === 0) return rangerUneCopieSansApport()
  const blockingDirtyFiles = this.blockingDirtyFiles(agentFiles)
  if (blockingDirtyFiles.length > 0) {
    return {
      outcome: 'blocked',
      agentId,
      files: blockingDirtyFiles,
      reason: 'base-dirty'
    }
  }

  // Le merge potentiellement conflictuel s'exécute dans une copie éphémère appartenant à Autowin.
  // Le workspace utilisateur n'est publié que par fast-forward : il n'y a donc jamais de
  // MERGE_HEAD Autowin à attribuer puis à annuler dans la base.
  //
  // `worktree add` peuple la copie en passant à git un `GIT_DIR` = `<copie>/.git`, que git pour Windows
  // refuse au-delà de 220 caractères (« '$GIT_DIR' too big »), `core.longpaths` compris : un travail
  // validé restait dehors dès que les données de l'app étaient rangées profond. Le nom est donc court,
  // et la copie est peuplée depuis son propre dossier, où ce plafond ne s'applique pas.
  const integrationPath = join(
    this.worktreeRoot,
    `integration__${agentId}__${randomUUID().slice(0, 8)}`
  )
  const integrationAdd = this.tryGitFn(this.baseRepo, [
    '-c',
    'core.longpaths=true',
    'worktree',
    'add',
    '--no-checkout',
    '--detach',
    integrationPath,
    baseSha
  ])
  const integrationPrete =
    integrationAdd.code !== 0
      ? integrationAdd
      : this.tryGitFn(
          integrationPath,
          ['-c', 'core.longpaths=true', 'read-tree', '-m', '-u', 'HEAD'],
          POSE_DE_COPIE
        )
  if (integrationPrete.code !== 0) {
    if (integrationAdd.code === 0) {
      this.cleanupWorktree(integrationPath, true, { raison: 'copie d’intégration non peuplée' })
    }
    return {
      outcome: 'blocked',
      agentId,
      files: agentFiles,
      reason: 'merge-failed',
      detail: causeGit(integrationPrete) || undefined
    }
  }
  let integrationResult: FinalizeResult
  try {
    integrationResult = (() => {
      const merge = this.tryGitFn(integrationPath, [
        '-c',
        'commit.gpgsign=false',
        'merge',
        '--no-edit',
        ...(options.conflictStrategy ? ['-X', options.conflictStrategy] : []),
        sha
      ])
      if (merge.code !== 0) {
        const operationFiles = this.operationInProgress(integrationPath)
        const files = operationFiles ?? []
        if (operationFiles) {
          const abort = this.tryGitFn(integrationPath, ['merge', '--abort'])
          if (abort.code !== 0) {
            const mergeDetail = causeGit(merge)
            const abortDetail = causeGit(abort)
            return {
              outcome: 'blocked',
              agentId,
              files: files.length > 0 ? files : agentFiles,
              reason: 'merge-failed',
              detail: [mergeDetail, `git merge --abort: ${abortDetail || 'échec inconnu'}`]
                .filter(Boolean)
                .join('\n')
            }
          }
        }
        if (files.length > 0) {
          // La copie agent reste intacte pour une résolution assistée ultérieure.
          return { outcome: 'conflict', agentId, files, baseSha, agentSha: sha }
        }
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'merge-failed',
          detail: causeGit(merge) || undefined
        }
      }

      const integratedSha = this.git(integrationPath, ['rev-parse', 'HEAD'])
      const operationBeforePublish = this.operationInProgress()
      if (operationBeforePublish) {
        return {
          outcome: 'blocked',
          agentId,
          files: operationBeforePublish,
          reason: 'base-in-progress'
        }
      }
      const dirtyBeforePublish = this.blockingDirtyFiles(agentFiles)
      if (dirtyBeforePublish.length > 0) {
        return {
          outcome: 'blocked',
          agentId,
          files: dirtyBeforePublish,
          reason: 'base-dirty'
        }
      }
      if (this.git(this.baseRepo, ['rev-parse', 'HEAD']) !== baseSha) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'base-in-progress',
          detail: 'La base a avancé pendant la préparation de l’intégration.'
        }
      }

      if (!this.isExpectedBaseBranch(expectedBaseBranch)) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'base-in-progress',
          detail: 'La branche courante a changé pendant la préparation de l’intégration.'
        }
      }

      const expectedIndexTree = this.git(this.baseRepo, ['write-tree'])
      const publicationRef = this.publicationMarkerRef(agentId)
      const existingPublication = this.tryGitFn(this.baseRepo, [
        'rev-parse',
        '--verify',
        publicationRef
      ])
      let publicationSha = integratedSha
      let createPublicationMarker = false
      if (existingPublication.code === 0) {
        const candidate = existingPublication.stdout.trim()
        const validCandidate =
          this.revisionExists(candidate) &&
          this.tryGitFn(this.baseRepo, ['merge-base', '--is-ancestor', baseSha, candidate]).code ===
            0 &&
          this.tryGitFn(this.baseRepo, ['merge-base', '--is-ancestor', sha, candidate]).code === 0
        if (!validCandidate) {
          return {
            outcome: 'blocked',
            agentId,
            files: agentFiles,
            reason: 'merge-failed',
            detail: 'La transaction de publication durable ne correspond plus à ce run.'
          }
        }
        publicationSha = candidate
      } else {
        createPublicationMarker = true
      }

      // Ce qui entre doit être ce qui a été contrôlé : la base a pu avancer depuis le contrôle, et la
      // fusion porte alors un arbre que personne n'a vérifié. Refus réessayable : la reprise refait le
      // contrôle sur la fusion du moment.
      if (
        options.arbreControle &&
        this.git(this.baseRepo, ['rev-parse', `${publicationSha}^{tree}`]) !== options.arbreControle
      ) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'base-in-progress',
          detail:
            'La fusion a changé depuis son contrôle (la base a avancé) : elle sera recontrôlée.'
        }
      }

      const publishHooksPath = this.preparePublishHooks(
        agentId,
        integrationPath,
        baseSha,
        publicationSha,
        expectedBaseBranch,
        publicationRef,
        agentFiles,
        expectedIndexTree
      )
      if (createPublicationMarker) {
        const marker = this.tryGitFn(this.baseRepo, [
          '-c',
          `core.hooksPath=${shellPath(publishHooksPath)}`,
          'update-ref',
          publicationRef,
          integratedSha
        ])
        if (marker.code !== 0) {
          const markerDetail = causeGit(marker)
          const guarded = sortieGit(marker).includes('AUTOWIN_GUARD:')
          return {
            outcome: 'blocked',
            agentId,
            files: guarded ? this.workingTreeFiles(this.baseRepo) : agentFiles,
            reason: guarded ? 'base-in-progress' : 'merge-failed',
            detail: markerDetail || 'La transaction de publication n’a pas pu être rendue durable.'
          }
        }
      }
      options.onIntegrated?.(publicationSha, sha, baseSha)
      const publish = this.tryGitFn(this.baseRepo, [
        '-c',
        `core.hooksPath=${shellPath(publishHooksPath)}`,
        'merge',
        '--ff-only',
        publicationSha
      ])
      if (publish.code === 0 && existsSync(join(publishHooksPath, 'post-hook-change'))) {
        const hookRejected = existsSync(join(publishHooksPath, 'post-hook-rejected'))
        const compensation = this.compensatePostHookChange(
          agentId,
          publishHooksPath,
          agentFiles,
          baseSha,
          publicationSha,
          expectedBaseBranch
        )
        if (!compensation.ok) {
          return {
            outcome: 'blocked',
            agentId,
            files: compensation.files,
            reason: 'merge-failed',
            preserveAgentFiles: true,
            detail:
              compensation.detail ?? 'La publication compensée n’a pas pu être libérée sans course.'
          }
        }
        return {
          outcome: 'blocked',
          agentId,
          files: compensation.files,
          reason: hookRejected ? 'merge-failed' : 'base-in-progress',
          preserveAgentFiles: true,
          detail: hookRejected
            ? 'Le hook reference-transaction utilisateur a refusé la publication.'
            : 'L’index utilisateur a changé dans un hook pendant la publication.'
        }
      }
      if (publish.code === 0) {
        return { outcome: 'merged', agentId, committed, baseSha, publishedSha: publicationSha }
      }
      const publishDetail = causeGit(publish)
      if (existsSync(join(publishHooksPath, 'post-hook-change'))) {
        const hookRejected = existsSync(join(publishHooksPath, 'post-hook-rejected'))
        const compensation = this.compensatePostHookChange(
          agentId,
          publishHooksPath,
          agentFiles,
          baseSha,
          publicationSha,
          expectedBaseBranch,
          false
        )
        if (!compensation.ok) {
          return {
            outcome: 'blocked',
            agentId,
            files: compensation.files,
            reason: 'merge-failed',
            preserveAgentFiles: true,
            detail:
              compensation.detail ??
              'Le refus du hook n’a pas pu être compensé et libéré sans course.'
          }
        }
        return {
          outcome: 'blocked',
          agentId,
          files: compensation.files,
          reason: hookRejected ? 'merge-failed' : 'base-in-progress',
          preserveAgentFiles: true,
          detail: hookRejected
            ? 'Le hook reference-transaction utilisateur a refusé la publication.'
            : 'Le hook utilisateur a modifié le workspace ; la publication a été refusée.'
        }
      }
      if (!this.acknowledgePublication(agentId, publicationSha)) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'merge-failed',
          detail: 'La transaction refusée n’a pas pu être libérée sans course.'
        }
      }
      if (sortieGit(publish).includes('AUTOWIN_GUARD:index-changed')) {
        return {
          outcome: 'blocked',
          agentId,
          files: this.workingTreeFiles(this.baseRepo),
          reason: 'base-in-progress',
          detail: 'L’index utilisateur a changé pendant la publication.'
        }
      }

      const operationAfterPublish = this.operationInProgress()
      if (operationAfterPublish) {
        return {
          outcome: 'blocked',
          agentId,
          files: operationAfterPublish,
          reason: 'base-in-progress'
        }
      }
      if (this.git(this.baseRepo, ['rev-parse', 'HEAD']) !== baseSha) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'base-in-progress',
          detail: 'La base a avancé pendant la publication de l’intégration.'
        }
      }

      if (!this.isExpectedBaseBranch(expectedBaseBranch)) {
        return {
          outcome: 'blocked',
          agentId,
          files: agentFiles,
          reason: 'base-in-progress',
          detail: 'La branche courante a changé pendant la publication de l’intégration.'
        }
      }

      const currentDirtyFiles = this.blockingDirtyFiles(agentFiles)
      if (currentDirtyFiles.length > 0) {
        return {
          outcome: 'blocked',
          agentId,
          files: currentDirtyFiles,
          reason: 'base-dirty'
        }
      }
      return {
        outcome: 'blocked',
        agentId,
        files: agentFiles,
        reason: 'merge-failed',
        detail: publishDetail || undefined
      }
    })()
  } catch (erreur) {
    integrationResult = {
      outcome: 'blocked',
      agentId,
      files: agentFiles,
      reason: 'merge-failed',
      detail: detailFinalisationJetee(erreur)
    }
  }

  const publishHooksPath = join(integrationPath, '.autowin-publish-hooks')
  if (
    existsSync(join(publishHooksPath, 'post-hook-change')) &&
    !existsSync(join(publishHooksPath, 'compensation-complete'))
  ) {
    const durablePlan = this.readCompensationPlan(agentId)
    if (!durablePlan || durablePlan === 'invalid' || !this.compensationPlanRefsMatch(durablePlan)) {
      return {
        outcome: 'blocked',
        agentId,
        files: integrationResult.outcome === 'merged' ? agentFiles : integrationResult.files,
        reason: 'merge-failed',
        preserveAgentFiles: true,
        detail:
          (integrationResult.outcome === 'blocked' ? integrationResult.detail : undefined) ??
          'La copie d’intégration conserve les snapshots non encore promus de la compensation.'
      }
    }
  }
  const integrationCleanup = this.cleanupWorktree(integrationPath, true, {
    raison: 'copie d’intégration terminée'
  })
  if (!integrationCleanup.ok) {
    if (integrationResult.outcome !== 'merged') {
      return {
        outcome: 'blocked',
        agentId,
        files: agentFiles,
        reason: 'merge-failed',
        detail: 'La copie d’intégration en échec n’a pas pu être nettoyée.'
      }
    }
    return {
      outcome: 'cleanup-pending',
      agentId,
      files: agentFiles,
      baseSha: integrationResult.baseSha,
      publishedSha: integrationResult.publishedSha ?? sha,
      agentSha: sha,
      detail: 'La copie d’intégration n’a pas pu être nettoyée.'
    }
  }

  if (integrationResult.outcome === 'merged') {
    const lateCommit = this.headAdvance(path, sha)
    if (lateCommit.advanced) {
      return {
        outcome: 'published-residue',
        agentId,
        files: lateCommit.files,
        baseSha: integrationResult.baseSha,
        publishedSha: integrationResult.publishedSha ?? sha,
        agentSha: sha,
        detail: 'La copie a reçu un nouveau commit pendant sa publication.'
      }
    }
    const unpublishedFiles = this.unpublishedFiles(path)
    if (unpublishedFiles.length > 0) {
      return {
        outcome: 'published-residue',
        agentId,
        files: unpublishedFiles,
        baseSha: integrationResult.baseSha,
        publishedSha: integrationResult.publishedSha ?? sha,
        agentSha: sha,
        detail: 'La copie a reçu de nouveaux fichiers pendant sa publication.'
      }
    }
    const agentCleanup = this.cleanupAgentWorktree(agentId, path, sha)
    if (agentCleanup.advanced) {
      return {
        outcome: 'published-residue',
        agentId,
        files: agentCleanup.files,
        baseSha: integrationResult.baseSha,
        publishedSha: integrationResult.publishedSha ?? sha,
        agentSha: sha,
        detail: 'La copie a reçu un nouveau commit pendant son nettoyage.'
      }
    }
    if (!agentCleanup.ok) {
      if (agentCleanup.files.length > 0) {
        return {
          outcome: 'published-residue',
          agentId,
          files: agentCleanup.files,
          baseSha: integrationResult.baseSha,
          publishedSha: integrationResult.publishedSha ?? sha,
          agentSha: sha,
          detail: 'La copie a reçu de nouveaux fichiers pendant son rangement.'
        }
      }
      return {
        outcome: 'cleanup-pending',
        agentId,
        files: agentFiles,
        baseSha: integrationResult.baseSha,
        publishedSha: integrationResult.publishedSha ?? sha,
        agentSha: sha,
        detail: 'La base est publiée, mais la copie agent n’a pas pu être nettoyée.'
      }
    }
  }
  return integrationResult
}

export function isPublished(
  this: WorktreeManager,
  expectedSha: string,
  baseBranch?: string
): boolean {
  const target = baseBranch ? `refs/heads/${baseBranch}` : 'HEAD'
  return (
    this.tryGitFn(this.baseRepo, ['merge-base', '--is-ancestor', expectedSha, target]).code === 0
  )
}

export function publicationMarkerRef(this: WorktreeManager, agentId: string): string {
  assertSafeId(agentId, 'agentId')
  return `refs/autowin/publications/${agentId}`
}

/**
 * Référence de SECOURS : elle donne une adresse durable au travail d'un run dont la publication a
 * été refusée. Distincte de `publicationMarkerRef` À DESSEIN — celle-là est le candidat d'une
 * transaction dont la reprise valide l'ascendance ; celle-ci ne promet rien d'autre que « le
 * travail est là, atteignable, non publié ».
 *
 * Nommée en ANGLAIS comme tous les espaces de noms de refs de ce fichier (`publications`,
 * `compensations`, `locks`, `recovery`). Elle s'appelait `secours` : un juge externe a relevé le
 * 2026-08-18 que c'était le seul namespace français du dépôt, invisible à un `grep` anglais.
 */
export function rescueRef(this: WorktreeManager, agentId: string): string {
  assertSafeId(agentId, 'agentId')
  return `refs/autowin/rescue/${agentId}`
}

/**
 * Committe la copie si elle porte des changements non committés. Rend la SHA de sa tête.
 *
 * Le MÊME message que le commit de publication (`agent <id>`) est employé À DESSEIN : ce n'est pas
 * un commit de secours parallèle, c'est celui que la reprise publiera. Un libellé décoratif
 * polluait l'historique publié, et un test l'a attrapé en épinglant le message exact
 * (`worktree-recovery.integration`) — la bonne réaction était d'aligner le message, pas de
 * desserrer son assertion. Factorisé parce que `finalize` et `secureWorkBeforeRefusal` faisaient
 * la même séquence à l'identique (relevé par un juge externe).
 */
export function commitCopyIfDirty(
  this: WorktreeManager,
  agentId: string,
  path: string,
  task?: string
): { sha: string; committed: boolean } {
  rendreLeTravailDAvantReglement.call(this, agentId, path)
  const dirty = this.git(path, ['status', '--porcelain=v1', '-z']).length > 0
  if (dirty) {
    this.git(path, ['add', '-A'])
    const message = messageCommitAgent(agentId, task, texteReserve(path))
    try {
      this.git(path, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', message])
    } catch (erreur) {
      throw new RefusDuCommitDeCopie(erreur)
    }
  }
  return { sha: this.git(path, ['rev-parse', 'HEAD']), committed: dirty }
}

/**
 * L'app s'est arrêtée pendant un règlement de conflit : la copie porte la branche principale à moitié
 * réglée, marqueurs compris. Aucun commit ne doit partir de là. Le travail d'avant est rendu d'abord ;
 * si git ne peut pas le rendre, l'erreur remonte et rien n'est enregistré.
 */
function rendreLeTravailDAvantReglement(
  this: WorktreeManager,
  agentId: string,
  path: string
): void {
  const ref = refDuReglement(agentId)
  const avant = this.tryGitFn(this.baseRepo, ['rev-parse', '--verify', '--quiet', ref])
  if (avant.code !== 0) return
  this.git(path, ['-c', 'core.longpaths=true', 'reset', '--hard', avant.stdout.trim()])
  this.git(path, ['-c', 'core.longpaths=true', 'clean', '-fd'])
  this.git(this.baseRepo, ['update-ref', '-d', ref])
}

/**
 * Le `git commit` d'une copie a échoué : le crochet du dépôt refuse, ou l'identité manque. Porte la
 * sortie de git ; distingue ce cas d'un échec de `git add`, qui n'est pas un refus.
 */
class RefusDuCommitDeCopie extends Error {
  readonly erreurGit: unknown
  constructor(erreurGit: unknown) {
    super('commit de copie refusé')
    this.erreurGit = erreurGit
  }
}

/**
 * La cause que git donne lui-même, sa sortie d'erreur. La ligne de commande de l'erreur n'est pas
 * reprise : elle contient le titre du commit.
 */
function causeDuCommitDeCopie(erreur: unknown): string {
  const sortie =
    typeof erreur === 'object' && erreur !== null && 'stderr' in erreur ? String(erreur.stderr) : ''
  return sortie.replace(/\s+/g, ' ').trim() || 'git n’a pas donné de cause'
}

/**
 * Committe le travail de la copie et lui donne une adresse durable, AVANT un refus de publication.
 *
 * Sans ça, un refus laissait le travail en fichiers libres dans un dossier de worktree : rien ne
 * le désignait, et le rapport disait « rien n'est publié » sans dire où regarder. Le geste est
 * volontairement minimal et sans effet sur la base : un commit dans la COPIE, puis un `update-ref`
 * d'une référence privée. Aucun hook de publication, aucune validation de l'arbre de
 * l'utilisateur — écrire ce ref ne touche ni sa branche, ni son index, ni ses fichiers.
 *
 * **FAIL-CLOSED sur l'ambiguïté.** Rend `true` uniquement sur preuve POSITIVE que la copie a
 * produit quelque chose. La version précédente déduisait « rien à sauver » de
 * `git rev-parse HEAD@{1}` : quand le reflog est absent (`core.logAllRefUpdates=false`, une
 * configuration git réelle et hors du contrôle de l'app), cette commande sort en 128, la garde ne
 * se déclenchait pas, et un ref était posé sur un commit STRICTEMENT INCHANGÉ en rendant `true` —
 * l'utilisateur lisait « travail atteignable » pour un travail inexistant. Un juge externe l'a
 * reproduit en isolation le 2026-08-18, sur du code déjà poussé, alors que le commentaire de cette
 * fonction affirmait exactement l'inverse. `rev-list --not --branches --remotes` répond à la vraie
 * question — « cette copie porte-t-elle des commits qu'aucune branche ne connaît ? » — sans
 * dépendre d'un reflog, et toute réponse illisible vaut refus.
 */
export function secureWorkBeforeRefusal(
  this: WorktreeManager,
  agentId: string,
  path: string,
  task?: string
): boolean {
  try {
    // Ordre choisi pour le COÛT : les lectures d'abord, et on sort au plus tôt. Ce chemin s'exécute
    // à CHAQUE refus, et un refus est la norme sur un dépôt partagé — deux tests de compensation,
    // déjà proches de leur budget, ont dépassé le délai sous charge quand la vérification
    // d'appartenance (3 appels git) était faite avant même de savoir s'il y avait quelque chose à
    // sauver. Le cas fréquent « rien à sauver » ne coûte donc plus qu'une lecture.
    const dirty = this.git(path, ['status', '--porcelain=v1', '-z']).length > 0
    if (!dirty) {
      // Répond à la vraie question — « cette copie porte-t-elle des commits qu'aucune branche ne
      // connaît ? » — sans dépendre d'un reflog. Toute réponse illisible vaut REFUS (fail-closed).
      const ahead = this.tryGitFn(path, [
        'rev-list',
        '--count',
        'HEAD',
        '--not',
        '--branches',
        '--remotes'
      ])
      if (ahead.code !== 0) return false
      if (Number.parseInt(ahead.stdout.trim() || '0', 10) === 0) return false
    }
    // JAMAIS d'écriture sans appartenance PROUVÉE, et ce contrôle vient AVANT le commit : trois
    // tests l'ont attrapé quand la sécurisation était trop large — une copie d'un autre dépôt, et
    // une copie dont l'appartenance Git est indémontrable, ne doivent recevoir AUCUNE écriture, pas
    // même un commit « pour les sauver ». Sécuriser est un service ; il ne justifie pas d'écrire là
    // où le reste du module s'interdit de toucher.
    if (this.ownershipIssue(path)) return false
    const { sha } = this.commitCopyIfDirty(agentId, path, task)
    return this.tryGitFn(this.baseRepo, ['update-ref', this.rescueRef(agentId), sha]).code === 0
  } catch {
    // Sécuriser est un BONUS : son échec ne doit jamais transformer un refus propre en exception.
    return false
  }
}

/** Supprime l'ancre transactionnelle seulement après persistance durable de la SHA publiée. */
export function acknowledgePublication(
  this: WorktreeManager,
  agentId: string,
  publishedSha: string
): boolean {
  const ref = this.publicationMarkerRef(agentId)
  const before = this.tryGitFn(this.baseRepo, ['rev-parse', '--verify', ref])
  if (before.code !== 0) return true
  if (before.stdout.trim() !== publishedSha) return false
  const deletion = this.tryGitFn(this.baseRepo, ['update-ref', '-d', ref, publishedSha])
  const current = this.tryGitFn(this.baseRepo, ['rev-parse', '--verify', ref])
  return deletion.code === 0 && current.code !== 0
}

/**
 * Reprend uniquement le rangement d'une copie dont la SHA est déjà dans la base.
 * Aucun commit ni merge n'est exécuté ici : une écriture tardive conserve le bureau.
 */
export function cleanupPublished(
  this: WorktreeManager,
  agentId: string,
  publishedSha: string,
  baseBranch?: string,
  agentSha = publishedSha
): FinalizeResult {
  assertSafeId(agentId, 'agentId')
  if (!this.isPublished(publishedSha, baseBranch)) {
    return {
      outcome: 'blocked',
      agentId,
      files: [],
      reason: 'merge-failed',
      detail: 'La publication annoncée n’est pas présente dans la base.'
    }
  }

  if (existsSync(this.worktreeRoot)) {
    for (const entry of readdirSync(this.worktreeRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith(`integration__${agentId}__`)) continue
      const cleanup = this.cleanupWorktree(join(this.worktreeRoot, entry.name), true, {
        raison: 'copie d’intégration publiée'
      })
      if (!cleanup.ok) {
        return {
          outcome: 'cleanup-pending',
          agentId,
          files: [],
          publishedSha,
          agentSha,
          detail: 'Le retour est publié ; le rangement de la copie technique sera réessayé.'
        }
      }
    }
  }

  const path = this.pathFor(agentId)
  if (!existsSync(path)) {
    const recoveryBranch = `autowin/recovery/${agentId}`
    const recoveryRef = this.tryGitFn(this.baseRepo, [
      'rev-parse',
      '--verify',
      `refs/heads/${recoveryBranch}`
    ])
    if (recoveryRef.code !== 0) return { outcome: 'merged', agentId, committed: false }
    const recoverySha = recoveryRef.stdout.trim()
    if (recoverySha !== agentSha) {
      const files = parseNullSeparatedPaths(
        this.tryGitFn(this.baseRepo, ['diff', '--name-only', '-z', `${agentSha}..${recoverySha}`])
          .stdout
      )
      return this.recoveredPublishedResidue(agentId, recoveryBranch, publishedSha, agentSha, files)
    }
    const deleteRef = this.deleteRecoveryRefIfExpected(recoveryBranch, agentSha)
    if (deleteRef.advanced) {
      return this.recoveredPublishedResidue(
        agentId,
        recoveryBranch,
        publishedSha,
        agentSha,
        deleteRef.files
      )
    }
    return deleteRef.deleted
      ? { outcome: 'merged', agentId, committed: false }
      : {
          outcome: 'cleanup-pending',
          agentId,
          files: [],
          publishedSha,
          agentSha,
          detail: 'Le retour est publié ; sa référence de récupération sera rangée plus tard.'
        }
  }
  const ownershipIssue = this.ownershipIssue(path)
  if (ownershipIssue) {
    return {
      outcome: 'cleanup-pending',
      agentId,
      files: [],
      publishedSha,
      agentSha,
      detail: ownershipIssue
    }
  }
  const lateCommit = this.headAdvance(path, agentSha)
  const unpublishedFiles = this.unpublishedFiles(path)
  if (lateCommit.advanced || unpublishedFiles.length > 0) {
    return {
      outcome: 'published-residue',
      agentId,
      files: [...new Set([...lateCommit.files, ...unpublishedFiles])],
      publishedSha,
      agentSha,
      detail: 'La copie a reçu du nouveau travail après sa publication et reste conservée.'
    }
  }
  const agentCleanup = this.cleanupAgentWorktree(agentId, path, agentSha)
  if (agentCleanup.advanced) {
    return {
      outcome: 'published-residue',
      agentId,
      files: agentCleanup.files,
      publishedSha,
      agentSha,
      detail: 'La copie a reçu un nouveau commit pendant son rangement.'
    }
  }
  if (!agentCleanup.ok) {
    if (agentCleanup.files.length > 0) {
      return {
        outcome: 'published-residue',
        agentId,
        files: agentCleanup.files,
        publishedSha,
        agentSha,
        detail: 'La copie a reçu de nouveaux fichiers pendant son rangement.'
      }
    }
    return {
      outcome: 'cleanup-pending',
      agentId,
      files: agentCleanup.files,
      publishedSha,
      agentSha,
      detail: 'Le retour est publié ; le rangement du bureau sera réessayé.'
    }
  }
  return { outcome: 'merged', agentId, committed: false }
}

/** Supprime la copie de l'agent (idempotent). */
export function remove(this: WorktreeManager, agentId: string): void {
  const path = this.pathFor(agentId)
  if (!existsSync(path)) return
  if (this.hasActiveProcesses(agentId)) {
    throw new Error(`La copie ${agentId} est encore utilisée par un CLI actif.`)
  }
  const expectedSha = this.git(path, ['rev-parse', 'HEAD'])
  const result = this.cleanupAgentWorktree(agentId, path, expectedSha)
  if (!result.ok) {
    throw new Error(`La copie ${agentId} contient encore du travail et a été conservée.`)
  }
}

/**
 * ANCRE le commit d'un bureau sur sa branche de secours, s'il apporte quelque chose.
 *
 * Le dossier d'un bureau en HEAD DETACHE est la SEULE chose qui rend son commit joignable : Git
 * compte le HEAD d'un worktree parmi ses racines, mais aucun `for-each-ref` ne le voit. Supprimer
 * le dossier sans avoir pose de ref, c'est donc rendre le commit invisible au recensement et
 * candidat au `gc` -- meme geste, meme perte, quelle que soit la porte de sortie emprunte.
 *
 * Idempotent, et volontairement SILENCIEUX en cas d'echec : poser une adresse est un filet, pas une
 * condition. Un bureau qui n'apporte rien par rapport a la base n'en recoit pas -- on ne garde pas
 * d'adresse pour du vide.
 */
export function ancrerAvantSuppression(this: WorktreeManager, agentId: string, path: string): void {
  const branche = `autowin/recovery/${agentId}`
  const tete = this.tryGitFn(path, ['rev-parse', 'HEAD'])
  if (tete.code !== 0) return
  if (!this.apporteQuelqueChose(tete.stdout.trim(), 'HEAD')) return
  this.mettreAlAbriSiDivergente(branche, tete.stdout.trim())
  this.tryGitFn(this.baseRepo, ['branch', '-f', branche, tete.stdout.trim()])
}

/**
 * GARE le travail qu'une adresse de secours porte DEJA, avant qu'on ecrive par-dessus.
 *
 * DEFAUT VECU le 2026-08-26, signale par un juge contrarian puis REPRODUIT par un test : l'identite
 * d'un bureau est STABLE par tache (`cleDeBureau` — c'est tout le levier anti-residus du 25/08), donc
 * deux tentatives sur la meme cible partagent le meme `agentId`, donc la meme adresse de secours. Un
 * `branch -f` y ecrivait sans regarder : le travail de la tentative 1, correctement ancre, etait
 * DESANCRE par l'ancrage de la tentative 2. La perte n'etait pas supprimee, seulement decalee d'un
 * cran — on ne perdait plus au premier balayage, on perdait au second.
 *
 * On n'ecrase que ce qui ne perd rien : une adresse absente, identique, ou dont le nouveau commit
 * DESCEND (fast-forward). Sinon l'ancien sommet part sous une adresse distincte, dans le meme espace
 * `autowin/recovery/` — donc toujours vue par le recensement, dont le filtre accepte ce nom.
 *
 * Un ancien sommet qui n'apporte plus rien par rapport a la base n'est pas gare : on ne garde pas
 * d'adresse pour du vide.
 */
export function mettreAlAbriSiDivergente(
  this: WorktreeManager,
  branche: string,
  nouveauSha: string
): void {
  const existant = this.tryGitFn(this.baseRepo, ['rev-parse', '--verify', `refs/heads/${branche}`])
  if (existant.code !== 0) return
  const ancien = existant.stdout.trim()
  if (!ancien || ancien === nouveauSha) return
  const descend =
    this.tryGitFn(this.baseRepo, ['merge-base', '--is-ancestor', ancien, nouveauSha]).code === 0
  if (descend) return
  if (!this.apporteQuelqueChose(ancien, 'HEAD')) return
  this.tryGitFn(this.baseRepo, ['branch', '-f', `${branche}-${ancien.slice(0, 12)}`, ancien])
}

/**
 * Abandon d'un bureau retenu.
 *
 * Se documentait « appele seulement apres confirmation UI » — ce n'etait plus vrai : `identiteDeBureau`
 * l'appelle pour RECYCLER un bureau a la tentative suivante, sans qu'aucun humain ne voie rien. On
 * ancre donc avant de balayer, comme les autres portes de sortie.
 */
/**
 * Retire les coquilles vides deja accumulees dans la racine des bureaux.
 *
 * La garde de `cleanupWorktree` tarit la PRODUCTION ; celle-ci nettoie le STOCK -- les coquilles
 * laissees avant qu'elle existe, ou par un chemin qui ne passe pas par le nettoyage (une session
 * concurrente, un `git worktree remove` lance a la main). `git worktree prune` ne les voit pas :
 * elles ne sont deja plus au registre.
 *
 * Ne retire QUE ce dont l'absence de valeur est demontree : aucun fichier hors `.git`.
 */
export function balayerLesCoquilles(this: WorktreeManager): string[] {
  /*
   * ANCRER AVANT DE BALAYER — la meme porte que `discard`, qui l'appelle deja.
   *
   * Trou trouve au cycle 2 de l'audit du 2026-08-26, a la couture de deux chantiers menes en
   * parallele. `estCoquilleVide` juge sur les FICHIERS ; or le residu que ce balayage existe pour
   * ramasser (un `git worktree remove` interrompu) laisse justement un dossier sans fichier de
   * travail mais avec un `.git` et un HEAD sur un commit ORPHELIN. La doc promettait qu'« un
   * bureau porteur de travail non repris n'est JAMAIS purge par ce chemin » : vrai quand la valeur
   * est dans les fichiers, FAUX quand elle est dans le commit.
   *
   * Et le recensement des bureaux detaches ne voit un commit que par `existsSync(bureau)` : le
   * dossier parti, le commit devient invisible pour toujours. Les deux reparations de la perte de
   * travail se detruisaient l'une l'autre a leur jonction.
   *
   * `ancrerAvantSuppression` ne pose une branche que si le commit APPORTE quelque chose : une
   * coquille sans travail propre est balayee comme avant, sans laisser de ref derriere elle.
   */
  // fix-ok: la racine unique est partagée entre dépôts : une coquille n'y est ancrée ni retirée que si elle appartient à ce dépôt (lien `.git` vers son répertoire commun).
  const commonDir = this.gitCommonDir(this.baseRepo)
  const appartientIci = (chemin: string): boolean => estCopieDuDepot(chemin, commonDir)
  const racines = [this.worktreeRoot, this.racineCopiesDeTaches].filter((racine) =>
    existsSync(racine)
  )
  for (const racine of racines) {
    for (const entry of readdirSync(racine, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const agentId =
        racine === this.worktreeRoot
          ? agentIdDeCopieHeritee(entry.name)
          : agentIdDeCopieNeuve(entry.name)
      if (agentId === undefined || !SAFE_ID.test(agentId)) continue
      const chemin = join(racine, entry.name)
      if (racine !== this.worktreeRoot && !appartientIci(chemin)) continue
      if (!estCoquilleVide(chemin)) continue
      this.ancrerAvantSuppression(agentId, chemin)
    }
  }
  // Chaque racine balayée applique la garde du point de reprise et écrit sa propre trace de retrait, après la suppression.
  // fix-ok: chaque racine balayée porte son journal des retraits, sous la racine où la copie a été retirée.
  const balayer = (racine: string, retenir?: (nom: string) => boolean): string[] => {
    const supprimees = balayerCoquillesVides(
      racine,
      (chemin) => copieGardeeParUnPointDeReprise(this.copiesProtegees, chemin),
      retenir
    )
    for (const nom of supprimees) {
      const chemin = join(racine, nom)
      const trace = tracerRetraitDeCopie(racine, chemin, 'coquille vide retirée')
      if (trace) this.noterEchecDeBalayage(chemin, trace)
    }
    return supprimees
  }
  return [
    ...balayer(this.worktreeRoot),
    ...balayer(
      this.racineCopiesDeTaches,
      (nom) => estUneCopieDAgent(nom) && appartientIci(join(this.racineCopiesDeTaches, nom))
    )
  ]
}

export function discard(this: WorktreeManager, agentId: string): void {
  const path = this.pathFor(agentId)
  if (!existsSync(path)) return
  if (this.hasActiveProcesses(agentId)) {
    throw new Error(`La copie ${agentId} est encore utilisée par un CLI actif.`)
  }
  const ownershipIssue = this.ownershipIssue(path)
  if (ownershipIssue) throw new Error(ownershipIssue)
  this.ancrerAvantSuppression(agentId, path)
  // fix-ok: la garde du point de reprise est au retrait ; un jet demandé par l'utilisateur déclare donc son motif (passeOutre), sinon il serait refusé.
  const cleanup = this.cleanupWorktree(path, true, {
    raison: 'jeter le travail retenu',
    passeOutre: 'jeté sur demande explicite de l’utilisateur'
  })
  if (!cleanup.ok) {
    throw new Error(cleanup.detail ?? `La copie ${agentId} n’a pas pu être supprimée.`)
  }
}
