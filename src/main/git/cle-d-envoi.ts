import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { autowinAppDataRoot } from '../app/app-data'

/**
 * LA CLÉ D'ENVOI D'UN DÉPÔT. Un poste peut avoir plusieurs comptes GitHub, et la clé par défaut de SSH
 * n'ouvre qu'un dépôt : l'envoi automatique échouait alors à chaque fois (« denied to deploy key »), et le
 * travail restait bloqué. `cles-d-envoi.json`, dans les données de l'app, dit quelle clé sert à quel dépôt :
 *   { "github.com/moi/mon-depot": "C:/Users/moi/.ssh/ma_cle" }
 * Elle vaut pour la seule commande d'envoi : ni la config git ni celle de SSH ne changent. Aucune clé n'est
 * jamais essayée au hasard : un dépôt absent du fichier garde la clé du poste.
 */
export const FICHIER_DES_CLES = 'cles-d-envoi.json'

/** `git@hote:moi/depot.git`, `ssh://git@hote/moi/depot` et `https://hote/moi/depot` → `hote/moi/depot`. */
export function depotDeLAdresse(adresse: string): string | undefined {
  const texte = adresse.trim()
  const lu =
    /^(?:ssh|https?):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/iu.exec(texte) ??
    /^(?:[^@/\s]+@)?([^/:\s]{2,}):(?!\/\/)(.+)$/u.exec(texte)
  if (!lu) return undefined
  return `${lu[1]}/${lu[2]!.replace(/^\/+|\/+$|\.git\/?$/gu, '')}`.toLowerCase()
}

/** GIT_SSH_COMMAND passe par un shell : un chemin qui pourrait en sortir est ignoré. */
const CHEMIN_SUR = /^[\p{L}\p{N} ._:/~()-]+$/u

function lireLesCles(racine: string): Map<string, string> {
  try {
    const brut = readFileSync(join(racine, FICHIER_DES_CLES), 'utf8').replace(/^\uFEFF/u, '')
    const lu = JSON.parse(brut) as Record<string, unknown>
    return new Map(
      Object.entries(lu).flatMap(([depot, cle]) =>
        typeof cle === 'string' ? [[depot.trim().toLowerCase(), cle.replace(/\\/gu, '/')]] : []
      )
    )
  } catch {
    return new Map()
  }
}

/** Ce qu'il faut ajouter à l'environnement d'un `git push` vers cette adresse ; vide = rien à changer. */
export function envDeLaCleDEnvoi(
  adresse: string,
  racine = autowinAppDataRoot()
): Record<string, string> {
  const depot = depotDeLAdresse(adresse)
  const cle = depot && lireLesCles(racine).get(depot)
  if (!cle || !CHEMIN_SUR.test(cle) || !existsSync(cle)) return {}
  return { GIT_SSH_COMMAND: `ssh -i "${cle}" -o IdentitiesOnly=yes -o BatchMode=yes` }
}

/** Le distant visé par `git push …` : le premier mot qui n'est pas une option. */
export function distantDuPush(args: readonly string[]): string | undefined {
  return args[0] === 'push' ? args.slice(1).find((mot) => !mot.startsWith('-')) : undefined
}
