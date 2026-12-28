import type { ApparenceDuPoste } from '../../../shared/apparence-du-poste'

/**
 * L'APPARENCE GARDÉE PAR LE MOTEUR, dans un fichier (`src/main/profil/apparence-reglage.ts`).
 *
 * Le stockage local reste la copie que lit l'interface, mais il est rangé par adresse : sur un autre
 * port il est vide. Au démarrage, le fichier fait donc foi et le remplit.
 */
interface Pont {
  lireApparence?: () => Promise<ApparenceDuPoste | null>
  ecrireApparence?: (apparence: ApparenceDuPoste) => Promise<void>
}

const pont = (): Pont | undefined => (globalThis as { api?: Pont }).api

/** Au-delà, l'interface s'ouvre avec son stockage local : un moteur muet ne doit pas la retenir. */
const DELAI_LECTURE_MS = 2_000

/** L'apparence du fichier ; `null` s'il n'y en a pas encore ; `undefined` si on n'a pas pu le savoir. */
export async function lireApparenceDuPoste(): Promise<ApparenceDuPoste | null | undefined> {
  const lire = pont()?.lireApparence
  if (!lire) return undefined
  let minuterie: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      lire(),
      new Promise<undefined>((fini) => {
        minuterie = setTimeout(() => fini(undefined), DELAI_LECTURE_MS)
      })
    ])
  } catch (erreur) {
    console.warn('[apparence] lecture du fichier impossible', erreur)
    return undefined
  } finally {
    clearTimeout(minuterie)
  }
}

export function garderApparenceSurLePoste(apparence: ApparenceDuPoste): void {
  const ecrire = pont()?.ecrireApparence
  if (!ecrire) return
  ecrire(apparence).catch((erreur: unknown) => {
    console.warn('[apparence] choix non enregistré dans le fichier', erreur)
  })
}
