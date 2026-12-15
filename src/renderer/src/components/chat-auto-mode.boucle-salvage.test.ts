import { describe, expect, it } from 'vitest'
import type { Msg } from './chat-view-types'
import { deciderRelanceAuto, texteDerniereDemande } from './chat-auto-mode'
import { PROMPT_SALVAGE } from '../../../shared/prompt-suivant'

/*
 * LA BOUCLE SANS FIN DU 2026-09-04, cote MODE AUTO — le bord le plus couteux.
 *
 * L'utilisateur (ou le mode auto) envoie l'ordre de tri. Le tri est fait de bout en bout, la seule
 * suite qui reste est de publier, et ce prompt de publication etait REECRIT en `/salvage`. Le mode
 * auto le renvoyait tout seul, a ses frais, indefiniment : le garde-fou « deux fois la meme suite »
 * ne mordait meme pas, puisque chaque tour reformule.
 */
const agent = (texte: string): Msg =>
  ({ role: 'assistant', content: texte, parts: [{ kind: 'text', text: texte }] }) as unknown as Msg
const humain = (texte: string): Msg => ({ role: 'user', content: texte }) as Msg

const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}
const REPONSE_PUBLIER = [
  '✅ Fait',
  '- tout trie',
  '👉 Recommandé — pousser les commits',
  'AUTOWIN_PROMPT_V1: Pousse les 6 commits locaux sur le depot distant.'
].join('\n')

describe('mode auto — le tri deja joue ne se rejoue pas', () => {
  it('une demande de tri ne délègue pas la publication', () => {
    const decision = deciderRelanceAuto({
      ...base,
      fil: [humain(PROMPT_SALVAGE), agent(REPONSE_PUBLIER)]
    })
    expect(decision).toMatchObject({ action: 'arreter', raison: 'suite-attend-utilisateur' })
  })

  /*
   * REVISION DU 2026-09-10. Avant, ce cas renvoyait `/salvage` : l'utilisateur demandait
   * une correction, l'agent inventait une publication, et le mode auto lancait un tri que personne
   * n'avait demande (« j'ai pas de git arrete de me casser les couilles pour publier »). Une
   * publication que la demande du tour n'evoque nulle part ne produit plus AUCUNE suite.
   */
  it('publication jamais demandee : ni publication, ni tri, aucune suite', () => {
    const decision = deciderRelanceAuto({
      ...base,
      fil: [humain('corrige le bouton stop'), agent(REPONSE_PUBLIER)]
    })
    expect(decision.action).not.toBe('envoyer')
  })

  it('ne transforme pas une publication en mandat plus large de trier et publier les autres travaux', () => {
    const decision = deciderRelanceAuto({
      ...base,
      fil: [humain('corrige le bouton stop puis pousse tout'), agent(REPONSE_PUBLIER)]
    })
    expect(decision).toMatchObject({ action: 'arreter', raison: 'suite-attend-utilisateur' })
  })

  it('la derniere demande se lit sur le dernier message utilisateur', () => {
    expect(texteDerniereDemande([humain('un'), agent('x'), humain('deux')])).toBe('deux')
    expect(texteDerniereDemande([agent('x')])).toBeNull()
  })
})

// Le drapeau de présence Git ne donne aucune autorisation de publier.
describe('mode auto — autorisation indépendante du dépôt', () => {
  it('sans dépôt, une publication non demandée attend aussi', () => {
    const decision = deciderRelanceAuto({
      ...base,
      depotPresent: false,
      fil: [humain('corrige le bouton stop'), agent(REPONSE_PUBLIER)]
    })
    expect(decision).toMatchObject({ action: 'arreter', raison: 'suite-attend-utilisateur' })
  })

  it('avec un depot, le garde-fou mord exactement comme avant', () => {
    const decision = deciderRelanceAuto({
      ...base,
      depotPresent: true,
      fil: [humain('corrige le bouton stop'), agent(REPONSE_PUBLIER)]
    })
    expect(decision.action).not.toBe('envoyer')
  })
})
