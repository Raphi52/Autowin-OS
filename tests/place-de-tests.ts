import type { TestProject } from 'vitest/node'
import { prendreUnePlace } from '../scripts/places-de-tests.mjs'

/** Jusqu'à ce nombre de fichiers, un lancement est petit : 141 des 267 lancements du 2026-12-25. */
export const PETIT_LANCEMENT = 3

/**
 * Ce lancement est-il assez gros pour faire la queue ? Les fichiers se comptent, jamais les arguments :
 * `vitest run src/shared` n'en a qu'un et en joue des centaines. `vitest related` compte comme gros :
 * savoir combien de fichiers il jouera demande justement le parcours des dépendances qui le ralentit.
 */
export async function estGros(vitest: {
  filenamePattern?: string[]
  config: { related?: string[] }
  globTestSpecifications: (filtres?: string[]) => Promise<readonly unknown[]>
}): Promise<boolean> {
  if (vitest.config.related?.length || !vitest.filenamePattern?.length) return true
  return (await vitest.globTestSpecifications(vitest.filenamePattern)).length > PETIT_LANCEMENT
}

/**
 * Une place du poste pour la durée d'un gros lancement (`scripts/places-de-tests.mjs`). Le mode veille n'en
 * prend pas : il la garderait des heures sans rien jouer. `vitest.live.config.ts` non plus : ses tests
 * attendent un modèle distant, pas le processeur.
 */
export default async function setup({
  vitest
}: TestProject): Promise<(() => Promise<void>) | void> {
  if (vitest.config.watch || !(await estGros(vitest))) return
  const cibles = vitest.filenamePattern ?? vitest.config.related ?? []
  const place = await prendreUnePlace({ cibles })
  return place.liberer
}
