import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/**
 * OÙ VIVENT LES TESTS D'UN FICHIER — le projet le plus proche, pas la racine du dépôt.
 *
 * Vécu le 2026-12-15 sur un dépôt dont le seul `package.json` est dans `web/` : tout ce qui lisait la
 * racine concluait « aucun test » : `verify` refusait (deux relances du tour pour rien) et l'envoi
 * restait bloqué, alors que les tests de `web/` étaient verts.
 */

const ANTISLASH = String.fromCharCode(92)
/** Dossiers qui ne portent jamais un projet du dépôt. */
const DOSSIER_A_PASSER = /^(?:\.|node_modules$|bin$|obj$|dist$|out$)/i

export function scriptsDeclares(dir: string): Record<string, string> | null {
  const chemin = join(dir, 'package.json')
  if (!existsSync(chemin)) return null
  try {
    return (
      (JSON.parse(readFileSync(chemin, 'utf8')) as { scripts?: Record<string, string> }).scripts ??
      {}
    )
  } catch {
    return null
  }
}

/** Conserve pour la voie de PORTEE, qui n'ajoute aucun drapeau : seul « vitest existe-t-il ? » compte. */
export function declareVitest(
  cwd: string,
  lireScripts: (dir: string) => Record<string, string> | null = scriptsDeclares
): boolean {
  const scripts = lireScripts(cwd)
  if (!scripts) return false
  return ['test:unit', 'test:run', 'tests', 'test'].some((nom) =>
    (scripts[nom] ?? '').includes('vitest')
  )
}

/** `''` = la racine. `undefined` = aucun projet vitest au-dessus de ce fichier. */
export function dossierDeTests(depot: string, chemin: string): string | undefined {
  const segments = chemin.split(ANTISLASH).join('/').split('/').filter(Boolean)
  if (segments.includes('..') || /^[a-zA-Z]:$/.test(segments[0] ?? '')) return undefined
  for (let n = segments.length - 1; n >= 0; n--) {
    const dossier = segments.slice(0, n).join('/')
    if (declareVitest(join(depot, dossier))) return dossier
  }
  return undefined
}

/** Les chemins rangés par projet de tests, chacun RELATIF à son projet. Les autres sont écartés. */
export function parDossierDeTests(
  depot: string,
  chemins: readonly string[]
): Map<string, string[]> {
  const groupes = new Map<string, string[]>()
  for (const chemin of chemins) {
    const dossier = dossierDeTests(depot, chemin)
    if (dossier === undefined) continue
    const relatif = dossier ? chemin.slice(dossier.length + 1) : chemin
    groupes.set(dossier, [...(groupes.get(dossier) ?? []), relatif])
  }
  return groupes
}

/**
 * Les sous-dossiers du dépôt, sur DEUX niveaux (`web/`, `apps/web/`) : au-delà, lister un gros dépôt
 * coûterait du temps à chaque contrôle.
 */
export function sousDossiers(depot: string): string[] {
  const sous = (dossier: string): string[] => {
    try {
      return readdirSync(join(depot, dossier), { withFileTypes: true })
        .filter((e) => e.isDirectory() && !DOSSIER_A_PASSER.test(e.name))
        .map((e) => (dossier ? `${dossier}/${e.name}` : e.name))
    } catch {
      return []
    }
  }
  const premiers = sous('')
  return [...premiers, ...premiers.flatMap(sous)]
}

/** Ceux qui portent un `package.json`. */
export function projetsImbriques(depot: string): string[] {
  return sousDossiers(depot).filter((d) => existsSync(join(depot, d, 'package.json')))
}

/**
 * Le dossier où rejouer une vérification demandée depuis `depot` : le projet du fichier visé, sinon la
 * racine si elle déclare ce qu'on cherche, sinon le SEUL projet imbriqué qui le déclare. Plusieurs
 * candidats : la racine, dont le refus reste juste — en choisir un au hasard prouverait autre chose.
 */
export function dossierDeVerification(
  depot: string,
  declare: (dossier: string) => boolean,
  cible?: string
): string {
  if (cible?.trim()) {
    const duFichier = dossierDeTests(depot, cible.trim())
    if (duFichier !== undefined) return duFichier
  }
  if (declare(depot)) return ''
  const candidats = projetsImbriques(depot).filter((d) => declare(join(depot, d)))
  return candidats.length === 1 ? candidats[0] : ''
}
