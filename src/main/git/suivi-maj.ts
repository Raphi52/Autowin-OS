import type {
  AttenteDeRedemarrage,
  EchecDeMiseAJour,
  UpdateAction
} from '../../shared/update-contract'
import {
  abortUpdateConflict,
  applyUpdate,
  checkForUpdate,
  lireSignatureMaj,
  type ApplyResult,
  type UpdateStatus
} from './git-update'

/**
 * SUIVI DE LA MISE À JOUR dans le processus principal : « en cours » et le dernier échec.
 *
 * POURQUOI ICI ET PAS DANS LA PAGE (vécu le 2026-10-25, conv-178) : la page qui avait cliqué
 * « Fusionner » a été rechargée 27 à 40 fois pendant que `git merge` écrivait dans le dossier d'où
 * tourne l'interface. La réponse « échec » est arrivée à une page qui n'existait plus ; la page
 * neuve montrait de nouveau « Fusionner », sans l'erreur ni « Faire réparer ». Le processus
 * principal, lui, survit au rechargement : il garde ce que la page doit retrouver.
 *
 * Mémoire VOLONTAIREMENT vive (jamais sur disque) : un redémarrage de l'app repart d'un état relu
 * sur le dépôt, pas d'un échec qui ne le décrit peut-être plus.
 */

/** Ce que rend `update:check` : l'état du dépôt, plus ce que le processus principal a retenu. */
export interface EtatDeMiseAJour extends UpdateStatus {
  /** Une mise à jour tourne en ce moment (lancée par une page qui a pu être rechargée depuis). */
  applying?: UpdateAction
  /** Le dernier échec, tant qu'il décrit encore le dépôt. */
  lastFailure?: EchecDeMiseAJour
  /** La mise à jour est posée et attend son redémarrage : plus rien à lancer d'ici là. */
  attenteRedemarrage?: AttenteDeRedemarrage
}

export interface ResultatDeMiseAJour extends ApplyResult {
  attenteRedemarrage?: AttenteDeRedemarrage
}

export interface DependancesSuiviMaj {
  verifier: (cwd: string) => Promise<UpdateStatus>
  appliquer: (cwd: string, action?: UpdateAction) => Promise<ApplyResult>
  /** Tête locale + référence de l'équipe : si elle change, l'échec ne décrit plus le dépôt. */
  signature: (cwd: string) => Promise<string>
  maintenant: () => number
}

const DEPENDANCES: DependancesSuiviMaj = {
  verifier: (cwd) => checkForUpdate(cwd),
  appliquer: (cwd, action) =>
    action === 'abort-conflict'
      ? abortUpdateConflict(cwd)
      : applyUpdate(cwd, action ? { strategy: action } : {}),
  signature: (cwd) => lireSignatureMaj(cwd),
  maintenant: () => Date.now()
}

export interface SuiviMaj {
  verifier: (cwd: string) => Promise<EtatDeMiseAJour>
  /**
   * `avantRedemarrage` décide si l'app peut redémarrer tout de suite (`undefined`) ou doit attendre.
   * Elle fait partie de la mise à jour : tant que l'utilisateur n'a pas répondu, une page rechargée
   * lit « en cours » et un second clic est refusé.
   */
  appliquer: (
    cwd: string,
    action?: UpdateAction,
    avantRedemarrage?: () => Promise<AttenteDeRedemarrage | undefined>
  ) => Promise<ResultatDeMiseAJour>
}

export function creerSuiviMaj(deps: DependancesSuiviMaj = DEPENDANCES): SuiviMaj {
  let enCours: { cwd: string; action: UpdateAction } | undefined
  let dernierStatut: { cwd: string; statut: UpdateStatus } | undefined
  /** Jamais remise à zéro : seule la fin du processus charge la mise à jour. */
  let attente: { cwd: string; etat: AttenteDeRedemarrage } | undefined
  let retenu: { cwd: string; signature: string; echec: EchecDeMiseAJour } | undefined

  return {
    async verifier(cwd) {
      // Pendant l'opération, AUCUN git par-dessus (fetch, status) : on rend le dernier état connu,
      // marqué « en cours », et la page revient demander un peu plus tard.
      if (enCours?.cwd === cwd) {
        const base: UpdateStatus =
          dernierStatut?.cwd === cwd ? dernierStatut.statut : { available: true, behind: 0 }
        return { ...base, available: true, applying: enCours.action }
      }
      if (attente?.cwd === cwd)
        return { available: true, behind: 0, attenteRedemarrage: attente.etat }
      const statut = await deps.verifier(cwd)
      dernierStatut = { cwd, statut }
      if (retenu?.cwd === cwd && (await deps.signature(cwd)) !== retenu.signature)
        retenu = undefined
      return retenu?.cwd === cwd ? { ...statut, lastFailure: retenu.echec } : statut
    },

    async appliquer(cwd, action, avantRedemarrage) {
      // Une page rechargée remontrait le bouton : un second clic lançait une fusion par-dessus la
      // première. Refusé, et SANS toucher à l'échec retenu — le vrai résultat est encore à venir.
      if (enCours) {
        return {
          ok: false,
          error: 'Une mise à jour est déjà en cours : attends qu’elle se termine avant de relancer.'
        }
      }
      if (attente?.cwd === cwd) return { ok: true, attenteRedemarrage: attente.etat }
      enCours = { cwd, action: action ?? 'fast-forward' }
      retenu = undefined
      try {
        let resultat: ApplyResult
        try {
          resultat = await deps.appliquer(cwd, action)
        } catch (error) {
          resultat = { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
        // Une QUESTION (`needsChoice`) n'est pas un échec : la page la pose, rien n'est à réparer.
        if (!resultat.ok && !resultat.needsChoice && resultat.error) {
          retenu = {
            cwd,
            signature: await deps.signature(cwd).catch(() => ''),
            echec: {
              error: resultat.error,
              ...(resultat.strategy ? { strategy: resultat.strategy } : {}),
              ...(resultat.conflits?.length ? { conflits: resultat.conflits } : {}),
              at: deps.maintenant()
            }
          }
        }
        if (resultat.ok && resultat.relaunch && !resultat.reload) {
          const etat = await avantRedemarrage?.()
          if (etat) {
            attente = { cwd, etat }
            return { ...resultat, attenteRedemarrage: etat }
          }
        }
        return resultat
      } finally {
        enCours = undefined
      }
    }
  }
}
