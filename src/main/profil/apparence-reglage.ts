import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { autowinAppDataRoot } from '../app/app-data'
import type { ApparenceDuPoste } from '../../shared/apparence-du-poste'

/**
 * LE THÈME ET L'APPARENCE CHOISIS, GARDÉS DANS UN FICHIER.
 *
 * Le stockage local de l'interface est rangé par adresse, port compris : quand 5173 est tenu au
 * lancement, Vite prend 5174 et l'interface y repart sans aucun choix. Ce fichier ne dépend pas de
 * l'adresse ; l'interface le relit avant son premier rendu (`renderer/src/apparence/apparence-poste.ts`).
 *
 * Rangé sous la racine de l'INSTANCE, comme la langue : une instance cachée de capture ne doit pas
 * changer le thème de l'app que l'utilisateur regarde.
 */
export const FICHIER_APPARENCE = 'apparence.json'

export interface ApparenceDeps {
  /** Racine des données de l'app ; défaut `autowinAppDataRoot()`. Injectable pour les tests. */
  racine?: string
}

export function apparenceReglageFile(deps: ApparenceDeps = {}): string {
  return join(deps.racine ?? autowinAppDataRoot(), FICHIER_APPARENCE)
}

const estCode = (valeur: unknown): valeur is string =>
  typeof valeur === 'string' && /^[a-z0-9-]{1,60}$/u.test(valeur)

/**
 * Seule la FORME est contrôlée : les listes de thèmes et de fonds vivent dans l'interface, qui
 * écarte à la lecture une valeur retirée depuis.
 */
function apparenceValide(valeur: unknown): ApparenceDuPoste | null {
  if (!valeur || typeof valeur !== 'object') return null
  const { theme, fond, panneaux, icones, taille } = valeur as Record<string, unknown>
  if (!estCode(theme) || !estCode(fond) || !estCode(panneaux) || !estCode(icones)) return null
  if (typeof taille !== 'number' || !Number.isFinite(taille)) return null
  return { theme, fond, panneaux, icones, taille }
}

/** L'apparence enregistrée, ou `null` : fichier absent, illisible ou abîmé. */
export function lireApparenceReglee(deps: ApparenceDeps = {}): ApparenceDuPoste | null {
  try {
    return apparenceValide(JSON.parse(readFileSync(apparenceReglageFile(deps), 'utf8')))
  } catch {
    return null
  }
}

/** Enregistre l'apparence. Une donnée abîmée est REFUSÉE : elle n'écrase pas un choix valable. */
export function ecrireApparenceReglee(valeur: unknown, deps: ApparenceDeps = {}): void {
  const apparence = apparenceValide(valeur)
  if (!apparence) throw new Error('Apparence invalide.')
  const fichier = apparenceReglageFile(deps)
  mkdirSync(dirname(fichier), { recursive: true })
  // Par renommage : une app arrêtée au milieu de l'écriture laisserait un fichier tronqué, donc perdu.
  const temporaire = `${fichier}.tmp`
  writeFileSync(temporaire, `${JSON.stringify(apparence, null, 2)}\n`, 'utf8')
  renameSync(temporaire, fichier)
}
