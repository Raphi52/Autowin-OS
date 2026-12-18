import { describe, expect, it } from 'vitest'
import { createChatTurn, reduceChatTurn } from './chat-turn'

/**
 * VÉCU (conv-2808, 2026-12-18) : « ya encore le spinner sur cette conv ». Le premier tour avait
 * échoué en 2 s (lancement de Codex refusé) ; la ligne « Compréhension : … », calculée EN PARALLÈLE
 * du modèle (`lectures-du-tour.ts`), est arrivée 7 s APRÈS l'échec. Le `delta` repassait le tour à
 * `streaming` : le résumé du fil portait `hasStreamingTurn` pour toujours, d'où un spinner fantôme
 * sur la ligne du fil, même des heures et sept tours réussis plus tard.
 *
 * Un tour clos ne se rouvre que par `resumed` (vraie reprise) ; un texte tardif s'ajoute sans
 * rouvrir. Contrôle négatif : un tour encore ouvert, ou repris, reste `streaming`.
 */
describe('chat turn — un texte tardif ne rouvre pas un tour clos', () => {
  const texteTardif = {
    kind: 'delta' as const,
    streamId: 'lectures:retenue',
    text: 'Compréhension : « … »\n\n'
  }

  it.each([
    ['failed', { kind: 'failed' as const, error: 'Lancement de Codex refusé' }],
    ['completed', { kind: 'done' as const }],
    ['cancelled', { kind: 'cancelled' as const }],
    ['interrupted', { kind: 'interrupted' as const }]
  ])('garde le statut %s et ajoute le texte', (statut, fin) => {
    const clos = reduceChatTurn(createChatTurn('t'), fin)
    const apres = reduceChatTurn(clos, texteTardif)
    expect(apres.status).toBe(statut)
    expect(apres.parts.some((p) => p.kind === 'text' && p.text === texteTardif.text)).toBe(true)
  })

  it('un tour ouvert, ou repris après sa fin, reste en cours', () => {
    expect(reduceChatTurn(createChatTurn('t'), texteTardif).status).toBe('streaming')
    const echoue = reduceChatTurn(createChatTurn('t'), { kind: 'failed', error: 'x' })
    const repris = reduceChatTurn(echoue, { kind: 'resumed' })
    expect(reduceChatTurn(repris, texteTardif).status).toBe('streaming')
  })
})
