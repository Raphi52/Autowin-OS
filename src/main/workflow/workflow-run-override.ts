import { applyWorkflowProfile } from './workflow-profile-apply'
import { graphOf, loadWorkflowProfiles, workflowProfileIssues } from './workflow-profiles'
import type { WorkflowRunOverride } from '../orchestration/orchestrator'
import type { WorkflowProfile, WorkflowProfilesFile } from './workflow-profiles'

/**
 * Traduire un workflow nommé en contrat de run.
 *
 * Vivait dans `workflow-bench-ipc.ts` tant que la confrontation existait ; elle a été retirée, mais
 * cette traduction sert AUSSI l'activation normale d'un workflow depuis la vue. Déplacée telle
 * quelle, sans changement de comportement.
 */
export function overrideFor(profile: WorkflowProfile | null): WorkflowRunOverride | undefined {
  if (!profile) return undefined
  const effectif = applyWorkflowProfile({ roles: {} }, profile)
  const graph = graphOf(profile)
  return {
    identity: { name: profile.name, source: 'manuel' },
    ...(graph ? { graph } : {}),
    ...(effectif.phases?.length ? { phases: effectif.phases } : {}),
    ...(effectif.allocation ? { allocation: effectif.allocation } : {}),
    instructionFor: (phase) => effectif.instructionFor(phase)
  }
}

/**
 * Le workflow que l'agent NOMME en lançant un run (`orchestrate`, argument `workflow`) : la demande
 * qui vient de faire naître un workflow est ainsi la première à tourner avec, au lieu d'espérer que
 * le choix automatique le retienne.
 *
 * `explicit` : nommé, donc jamais écarté en silence parce que la demande semblerait légère. Un id
 * inconnu, désactivé ou injouable est REFUSÉ avant le run : partir sur un autre workflow sans le
 * dire serait pire que ne pas partir.
 */
export function overrideParId(
  id: string,
  fichier: WorkflowProfilesFile = loadWorkflowProfiles()
): WorkflowRunOverride {
  const profil = fichier.profiles.find((p) => p.id === id)
  if (!profil) {
    throw new Error(
      `workflow inconnu : « ${id} ». Identifiants existants : ${fichier.profiles.map((p) => p.id).join(', ') || 'aucun'}.`
    )
  }
  if (profil.enabled === false) {
    throw new Error(
      `workflow « ${profil.name} » désactivé par l’utilisateur dans la vue Workflows : choisis-en un autre.`
    )
  }
  const defauts = workflowProfileIssues(profil)
  if (defauts.length) {
    throw new Error(`workflow « ${profil.name} » injouable : ${defauts.join(' ; ')}`)
  }
  return {
    ...overrideFor(profil),
    explicit: true,
    identity: { name: profil.name, source: 'modele' }
  }
}
