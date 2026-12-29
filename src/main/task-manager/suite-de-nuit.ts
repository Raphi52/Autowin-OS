import type { IssueDeSuiteComplete } from '../orchestration/suite-complete-du-plan'
import { AGENT_STUDIO_DEFAULT_PROVIDER } from '../../shared/task-provider'
import type { TaskDispatcher } from './task-scheduler'
import type { TaskStore } from './task-store'
import type { ScheduledTaskInput } from './types'

/**
 * LA SUITE COMPLÈTE DE LA NUIT : le filet de l'envoi allégé (`verify/envoi-allege.ts`).
 *
 * L'app joue la suite elle-même, sans agent : une nuit verte ne coûte aucun appel de modèle et n'ouvre
 * aucun fil. Tout le reste part dans un fil, suite non jouée comprise : une nuit sans preuve qui se
 * tairait laisserait croire que le filet tient.
 */
export const SUITE_DE_NUIT_SEED_ID = 'suite-de-nuit-v1'

export function suiteDeNuitSeed(): ScheduledTaskInput {
  return {
    title: 'Suite complète de tests — chaque nuit',
    prompt:
      'Trouve lequel des envois ci-dessous a causé cet échec, corrige la cause dans le code et prouve-le ' +
      'en rejouant les seuls tests nommés. Ne relance pas la suite complète : la nuit prochaine le fera. ' +
      'N’affaiblis aucun test pour le faire passer.',
    action: 'suite-complete',
    enabled: true,
    mode: 'active-only',
    destination: {
      kind: 'new',
      title: 'Suite de nuit en échec',
      category: 'Qualite',
      provider: AGENT_STUDIO_DEFAULT_PROVIDER
    },
    schedule: {
      startDate: '2026-12-27',
      time: '03:00',
      timeZone: 'Europe/Paris',
      recurrence: { unit: 'day', interval: 1 }
    }
  }
}

/** Pose la tâche une seule fois ; supprimée par l'utilisateur, elle ne revient pas. */
export function seedSuiteDeNuit(store: TaskStore, envoiAllege: boolean): string | undefined {
  // Sans envoi allégé, la portée large protège déjà chaque envoi : la nuit n'aurait rien à rattraper.
  if (!envoiAllege || store.hasSeed(SUITE_DE_NUIT_SEED_ID)) return undefined
  try {
    if (store.listTasks().some((tache) => tache.action === 'suite-complete')) return undefined
    return store.create(suiteDeNuitSeed()).id
  } finally {
    store.markSeeded(SUITE_DE_NUIT_SEED_ID)
  }
}

/**
 * Peut-on laisser à la nuit ce qu'aucun test n'a regardé ? Seulement si son dernier passage est vert :
 * une tâche allumée mais manquée, interrompue ou encore en cours n'a rien jugé.
 *
 * `completed` ne suffit pas : une suite rouge ou coupée ouvre un fil, et c'est alors la réussite de ce
 * fil que le passage enregistre. Seule une nuit verte finit sans fil (`dispatcherAvecSuiteDeNuit`).
 */
export function laNuitTient(store: TaskStore): boolean {
  return store.listTasks().some((tache) => {
    if (!tache.enabled || tache.action !== 'suite-complete') return false
    const dernier = store.dernierPassage(tache.id)
    return dernier?.status === 'completed' && !dernier.conversationId
  })
}

export interface SuiteDeNuitDeps {
  /** Reçoit toute autre tâche telle quelle, et l'échec de la nuit pour ouvrir son fil. */
  suivant: TaskDispatcher
  jouer: () => Promise<IssueDeSuiteComplete>
  /** Une ligne par commit fait depuis cette date (ms). */
  envoisDepuis: (depuis: number) => Promise<string>
}

const messageDe = (erreur: unknown): string =>
  erreur instanceof Error ? erreur.message : String(erreur)

export function dispatcherAvecSuiteDeNuit(deps: SuiteDeNuitDeps): TaskDispatcher {
  return {
    async run(task, occurrence, ...reste) {
      if (task.action !== 'suite-complete') return deps.suivant.run(task, occurrence, ...reste)
      const issue = await deps.jouer().catch((erreur: unknown): IssueDeSuiteComplete => ({
        etat: 'indisponible',
        detail: messageDe(erreur)
      }))
      if (issue.etat === 'verte' || issue.etat === 'sans-objet') return { status: 'completed' }
      const envois = await deps
        // Depuis l'échéance, pas depuis maintenant : un rattrapage couvre aussi les nuits manquées.
        .envoisDepuis(occurrence.scheduledFor - 24 * 3_600_000)
        .catch((erreur: unknown) => `liste illisible : ${messageDe(erreur)}`)
      const prompt = [
        issue.etat === 'rouge'
          ? 'La suite complète de cette nuit est rouge.'
          : 'La suite complète de cette nuit n’a pas pu se jouer jusqu’au bout.',
        issue.detail,
        '',
        task.prompt,
        '',
        'Envois depuis la veille de cette nuit :',
        envois || 'aucun'
      ].join('\n')
      return deps.suivant.run({ ...task, prompt }, occurrence, ...reste)
    }
  }
}
