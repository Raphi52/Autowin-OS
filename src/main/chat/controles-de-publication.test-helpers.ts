import type { ControlesDuTour } from './chat-turn-publication'

/** Pour les essais d'attribution et de fusion qui ne testent pas le contrôleur lui-même. */
export const controlesReussis = {
  typerAvantPublication: async () => ({ statut: 'vert', projets: ['node', 'web'] }),
  verifierAvantPublication: async () => ({
    statut: 'vert',
    commande: 'vitest simulé',
    testsJoues: 1
  })
} satisfies ControlesDuTour
