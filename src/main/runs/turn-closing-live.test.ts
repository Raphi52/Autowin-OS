import { describe, expect, it } from 'vitest'
import { closingTurnDelivery, closingStreamId } from './turn-closing'

/**
 * LE TEXTE DE CLÔTURE DOIT ÊTRE LIVRÉ AU FIL LIVE, PAS SEULEMENT ÉCRIT SUR DISQUE.
 *
 * MESURÉ le 2026-08-17 (tour « finis ça une bonne fois pour toutes ») : le message
 * persisté ne portait qu'UNE part de texte, de flux `<turnId>:closing`. L'utilisateur n'a vu que la
 * ligne « ⛔ Workflow BLOQUÉ par le gate » ; tout le reste n'est apparu qu'à l'envoi du message
 * suivant, qui relit le store. Le renderer, lui, ne reçoit que `done`, dont son réducteur jette le
 * texte — donc un texte porté par le seul `done` n'atteint JAMAIS le fil vivant.
 *
 * Distinct du défaut de défilement corrigé le même jour : là le texte était rendu mais hors champ,
 * ici il n'arrive pas du tout.
 */
describe('livraison du texte de clôture', () => {
  // L'enregistrement ET l'envoi au fil vivant se jouent dans `turn-terminal-state.test.ts`.
  it('rend le texte sur le flux de clôture du tour', () => {
    const livraison = closingTurnDelivery('turn-9', '  ⛔ Workflow BLOQUÉ par le gate  ')

    expect(livraison).toEqual({
      kind: 'delta',
      streamId: closingStreamId('turn-9'),
      text: '⛔ Workflow BLOQUÉ par le gate'
    })
  })

  /**
   * Un tour qui a DEJA parle garde son texte final des lors qu'il dit quelque chose de NEUF — que
   * ce soit un verdict d'orchestration ou le compte-rendu d'un tour ordinaire. Le motif n'est plus
   * « l'outcome est distinct » mais « ce texte n'a pas encore ete affiche » : c'est le contenu qui
   * tranche, et c'est ce qui rend le bloc de cloture d'un tour bavard enfin visible.
   */
  it('livre la clôture d’un tour qui a déjà parlé, car son texte est NEUF', () => {
    const livraison = closingTurnDelivery('turn-9', 'verdict final', 'préambule déjà diffusé')

    expect(livraison?.text).toBe('verdict final')
  })

  it('ne livre rien quand il n’y a rien à dire, ni quand le done ne fait que répéter le streamé', () => {
    expect(closingTurnDelivery('turn-9', '   ')).toBeUndefined()
    expect(
      closingTurnDelivery('turn-9', 'déjà dit en streaming', 'déjà dit en streaming')
    ).toBeUndefined()
  })
})

/**
 * REGRESSION 2026-09-09 : « le resultat de scout m'a ete rendu 2 fois ».
 *
 * Le modele ecrit lui-meme le compte-rendu d'orchestration en direct (agent-pilot rend la parole au
 * modele apres `orchestrate`), puis le `done` reprend ce meme texte. Avec un `outcome` non vide, la
 * clôture etait republiee telle quelle : le fil affichait deux fois le tableau du scout.
 */
describe('clôture d’orchestration déjà streamée', () => {
  it('ne republie rien quand le texte de clôture est exactement celui déjà streamé', () => {
    const texte = '✅ Workflow terminé · statut succeeded\n\n| # | Score |\n|---|---|\n| 1 | 78 |'
    expect(closingTurnDelivery('turn-1', texte, texte)).toBeUndefined()
  })

  it('ne republie QUE le reste quand la cloture prolonge le texte streame', () => {
    const streame = 'Workflow termine - statut succeeded'
    const livraison = closingTurnDelivery(
      'turn-2',
      `${streame}\n\nFait\n1. Le resultat demande a ete produit.`,
      streame
    )
    expect(livraison?.text).toBe('Fait\n1. Le resultat demande a ete produit.')
  })

  it('publie tout quand rien n’a été streamé (tour muet après orchestration)', () => {
    const livraison = closingTurnDelivery('turn-3', 'compte-rendu', '')
    expect(livraison?.text).toBe('compte-rendu')
  })
})
