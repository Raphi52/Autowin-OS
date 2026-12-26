/**
 * LECTURE DES CHANGEMENTS DE SESSION WINDOWS pour scripts/gels-classement.mjs — la règle est dans src/shared/gels-sessions.ts.
 *
 * La règle qui nomme un gel « changement de session Bureau à distance » sert aussi au panneau de
 * performance de l'app : elle vit donc dans `src/shared`, et ce module n'y ajoute que la lecture
 * synchrone du journal de Windows, permise dans un script et interdite dans l'app.
 *
 * Module de scripts/gels-classement.mjs, pas une commande.
 */
import { execFileSync } from 'node:child_process'
import { commandeDesBascules, heuresDesBascules } from '../src/shared/gels-sessions.ts'

export {
  basculePendant,
  gelsEnAttenteDeNom,
  heuresDesBascules,
  NOM_CHANGEMENT_DE_SESSION,
  nommableParUneBascule,
  nommerParBascule
} from '../src/shared/gels-sessions.ts'

/** Heures des bascules depuis `depuisMs`, ou `undefined` quand le journal n'est pas lisible. */
export function lireBascules(depuisMs) {
  if (process.platform !== 'win32') return undefined
  const { programme, args } = commandeDesBascules(depuisMs)
  try {
    return heuresDesBascules(
      execFileSync(programme, args, {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20_000,
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore']
      })
    )
  } catch {
    return undefined
  }
}
