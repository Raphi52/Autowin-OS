import { BaseSequencer, type TestSpecification } from 'vitest/node'

/**
 * LES SUITES LONGUES PARTENT EN PREMIER.
 *
 * Vitest lance d'abord les plus GROS fichiers. Une suite courte à lire et longue à jouer partait donc en
 * dernier, et la fin du contrôle attendait qu'elle seule se termine. Celles-ci montent de vrais dépôts git :
 * leur durée est de l'attente, leur taille n'en dit rien. Relevé du 2026-12-24 sur 828 suites, de la plus
 * longue à la plus courte. Une suite absente de la liste garde l'ordre de Vitest.
 */
export const SUITES_LONGUES = [
  'src/main/chat/fin-de-tour.travail-separe.test.ts',
  'src/main/chat/fin-de-tour.integration.test.ts',
  'src/main/chat/fin-de-tour.refus-declare.test.ts',
  'src/main/providers/gardes-tour-codex.test.ts',
  'src/main/chat/chat-publication-verification.test.ts',
  'src/main/verify/projet-de-tests.publication.test.ts',
  'src/renderer/src/components/ChatComposer.council.test.tsx',
  'src/main/chat/chat-turn-publication.depot-quelconque.test.ts',
  'src/main/commands/commands.edit-file-git.test.ts',
  'src/renderer/src/components/chat-auto-mode.integration.test.ts',
  'src/main/fichiers/proprietaire-fichier.test.ts',
  'src/main/verify/verify-bureau-isole.test.ts'
]

/** Le rang d'un fichier de test : sa place dans la liste, ou après elle. */
export function rangDeDepart(chemin: string): number {
  const normalise = chemin.replace(/\\/gu, '/')
  const rang = SUITES_LONGUES.findIndex((suite) => normalise.endsWith(`/${suite}`))
  return rang < 0 ? SUITES_LONGUES.length : rang
}

export default class SuitesLonguesDAbord extends BaseSequencer {
  override async sort(fichiers: TestSpecification[]): Promise<TestSpecification[]> {
    const ordre = await super.sort(fichiers)
    // Le tri de JavaScript est stable : à rang égal, l'ordre de Vitest reste.
    return ordre.sort((a, b) => rangDeDepart(a.moduleId) - rangDeDepart(b.moduleId))
  }
}
