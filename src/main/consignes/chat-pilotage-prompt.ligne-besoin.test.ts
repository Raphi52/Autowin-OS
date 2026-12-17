import { describe, expect, it } from 'vitest'
import {
  buildChatPilotagePrompt,
  CONSIGNE_ENVOI_INTERDIT,
  CONSIGNE_LIGNE_BESOIN
} from './chat-pilotage-prompt'
import { interdictionDeclaree, lireLigneBesoin } from '../../shared/ligne-besoin'
import { consignePhaseEnAttente } from '../agent-pilot/phase-apres-grow'

describe('consigne de la ligne de besoin (carte des besoins, lot 2)', () => {
  const lecture = [
    { name: 'get_state', args: {}, description: 'lire', annotations: { readOnlyHint: true } }
  ]
  const action = [{ name: 'orchestrate', args: {}, description: 'agir' }]

  it('est servie au chat, tour de lecture compris', () => {
    expect(buildChatPilotagePrompt(action)).toContain(CONSIGNE_LIGNE_BESOIN)
    expect(buildChatPilotagePrompt(lecture)).toContain(CONSIGNE_LIGNE_BESOIN)
  })

  it('chaque valeur que la consigne enseigne est une valeur que le code sait lire', () => {
    const valeurs = [
      ...CONSIGNE_LIGNE_BESOIN.matchAll(/`(nouveau|suite(?: conv-NNN)?|aucun)`/gu)
    ].map((m) => m[1].replace('NNN', '42'))
    expect(valeurs).toEqual(['nouveau', 'suite', 'suite conv-42', 'aucun'])
    for (const valeur of valeurs)
      expect(lireLigneBesoin(`AUTOWIN_BESOIN_V1: ${valeur}`), valeur).not.toBeNull()
  })

  it('laisse les lignes de suite et de fin en dernier', () => {
    expect(CONSIGNE_LIGNE_BESOIN).toMatch(
      /AVANT les lignes `AUTOWIN_PROMPT_V1` ou `AUTOWIN_FIN_V1`/u
    )
  })

  it('demande la ligne avant le départ du travail, y compris pour /build après grow', () => {
    const phrase = CONSIGNE_LIGNE_BESOIN.split(/(?<=\.)\s+/u).find((texte) =>
      /AUTOWIN_BESOIN_V1.*avant.*orchestrate/iu.test(texte)
    )
    expect(phrase).toBeDefined()
    expect(phrase!.length).toBeLessThanOrEqual(200)
    expect(consignePhaseEnAttente('build')).toContain(phrase)
  })

  it('enseigne en une phrase courte les deux suffixes que le code sait lire', () => {
    expect(CONSIGNE_LIGNE_BESOIN).toContain(CONSIGNE_ENVOI_INTERDIT)
    expect(CONSIGNE_ENVOI_INTERDIT.length).toBeLessThanOrEqual(350)
    const suffixes = [...CONSIGNE_ENVOI_INTERDIT.matchAll(/` (· [^`]+)`/gu)].map((m) => m[1])
    expect(
      suffixes.map((suffixe) => interdictionDeclaree(`AUTOWIN_BESOIN_V1: suite ${suffixe}`))
    ).toEqual(['envoi', 'commit'])
  })
})
