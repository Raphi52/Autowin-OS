import { parentPort, workerData } from 'node:worker_threads'
import { autoriserSondageBloquant, WorktreeManager } from './worktree-manager'
import { observerGit } from './worktree-manager-outils'
import {
  optionsDuGestionnaireDuWorker,
  type DonneesDuWorker,
  type WorktreeOperationRequest
} from './worktree-operation-protocol'

if (!parentPort) throw new Error('worktree-operation-worker doit être exécuté dans un Worker')
const port = parentPort

// Ici, un sondage d'empreinte bloquant ne gele l'interface de personne : l'appelant attend
// deja la reponse de ce worker. C'est le SEUL endroit ou la voie synchrone reste ouverte.
autoriserSondageBloquant()

// Chaque commande git est signalée au fil principal PENDANT qu'elle tourne : une commande bloquée
// ne répond plus, et c'est ce signal qui nomme, au délai, ce que l'opération attendait.
observerGit((evenement) => port.postMessage({ type: 'etape', ...evenement }))

// Le gestionnaire se construit par `optionsDuGestionnaireDuWorker`, testée : la racine unique y arrive.
const manager = new WorktreeManager(optionsDuGestionnaireDuWorker(workerData as DonneesDuWorker))

port.on('message', (request: WorktreeOperationRequest) => {
  try {
    let value: unknown
    switch (request.operation) {
      case 'prepare': {
        const context = request.context ?? manager.describeForLaunch(request.agentId)
        value = { context, path: manager.acquire(request.agentId, context) }
        break
      }
      case 'changedFiles':
        value = manager.changedFiles(request.agentId)
        break
      case 'fichiersDuTravail':
        value = manager.fichiersDuTravailDeLaCopie(request.agentId)
        break
      case 'finalize':
        value = manager.finalize(request.agentId, {
          ...request.options,
          onPrepared: (agentSha, baseSha) =>
            port.postMessage({ type: 'prepared', agentSha, baseSha }),
          onIntegrated: (integratedSha, agentSha, baseSha) =>
            port.postMessage({ type: 'integrated', integratedSha, agentSha, baseSha })
        })
        break
      case 'cleanupPublished':
        value = manager.cleanupPublished(
          request.agentId,
          request.publishedSha,
          request.baseBranch,
          request.agentSha
        )
        break
      case 'acknowledgePublication':
        value = manager.acknowledgePublication(request.agentId, request.publishedSha)
        break
      case 'recensementNonPublies': {
        const baseRef = request.baseRef ?? 'HEAD'
        value = {
          ids: manager.travauxNonPublies(baseRef),
          apercu: manager
            .apercuTravauxNonPublies(baseRef, request.limite ?? 6)
            // `lectureEchouee` TRAVERSE le worker : sans lui, une lecture git ratee se relit
            // « bureau vide » de l'autre cote et fait JETER du travail (cycle 2, audit 2026-08-26).
            .map((e) => ({
              agentId: e.agentId,
              date: e.date,
              fichiers: e.fichiers,
              verdict: e.verdict,
              lectureEchouee: e.lectureEchouee
            }))
        }
        break
      }
      case 'verdictsRetention':
        value = manager.verdictsRetention()
        break
      case 'commitsDejaReferences':
        value = manager.commitsDejaReferences(request.shas)
        break
      case 'preserverEtLiberer':
        manager.copiesProtegees = new Set(request.copiesProtegees)
        value = manager.preserverEtLiberer(request.agentId)
        break
      case 'recoveryInventory':
        // fix-ok: ce fil d'opérations a son propre gestionnaire, qui ne connaît pas les points de reprise : son balayage retirait la copie d'un run reprenable
        // La garde arrive avec la requête, AVANT le balayage, qui tourne dans recoveryInventory().
        manager.copiesProtegees = new Set(request.copiesProtegees ?? [])
        value = manager.recoveryInventory()
        break
      case 'describe':
        value = manager.describe(request.agentId)
        break
      case 'hasActiveProcesses':
        value = manager.hasActiveProcesses(request.agentId)
        break
      case 'discard':
        manager.discard(request.agentId)
        value = true
        break
      case 'validateRecoveryContext':
        value = manager.validateRecoveryContext(request.agentId, request.context)
        break
      case 'readConflictDiff':
        value = manager.readConflictDiff(request.agentId, request.snapshot)
        break
    }
    port.postMessage({ type: 'result', value, termineA: Date.now() })
  } catch (error) {
    port.postMessage({
      type: 'error',
      error: error instanceof Error ? error.message : String(error),
      termineA: Date.now()
    })
  }
})
