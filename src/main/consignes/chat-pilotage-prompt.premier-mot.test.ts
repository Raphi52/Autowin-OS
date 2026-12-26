import { describe, expect, it } from 'vitest'
import { buildChatPilotagePrompt } from './chat-pilotage-prompt'

/*
 * UN MOT AVANT LE PREMIER OUTIL. Cette consigne remplace celle du CLI, et rien n'y demandait de parler avant
 * d'agir. MESURÉ le 2026-12-26 sur trois questions jouées deux fois (claude-opus-5-6) : le premier texte
 * arrivait en 9,5 à 24,5 s sans cette ligne, en 1,4 à 1,8 s avec elle.
 */
describe('consigne du chat — premier mot', () => {
  it('demande une phrase avant le premier outil, avec ou sans outils directs', () => {
    for (const outilsDirects of [[], ['verify']]) {
      const consigne = buildChatPilotagePrompt([], { outilsDirects })
      expect(consigne).toMatch(
        /PREMIER MOT : si tu commences par un outil, écris juste avant UNE phrase/
      )
      expect(consigne).toContain('sans annoncer de résultat')
    }
  })
})
