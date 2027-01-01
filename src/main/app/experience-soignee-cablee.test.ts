import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import type { ContexteDuTour } from '../agent-pilot/contexte-du-tour'
import { etatInitialDuTour, type EtatDuTour } from '../agent-pilot/etat-du-tour'
import {
  relanceAnnonceSansAction,
  relanceCorrectionApresEchec,
  relanceDeFin
} from '../agent-pilot/relances-du-tour'
import { argumentsDuPilote } from '../chat/tour-joue.test-helpers'
import { chercher, lireLeCode } from './structure-du-code.test-helpers'

/**
 * LE DRAPEAU D'EXPÉRIENCE DOIT ÊTRE RÉELLEMENT PASSÉ — sinon les gardes sont inertes.
 *
 * MESURÉ le 2026-08-16 : 8 sondes, exactitude 8/8, et pourtant **0 conforme** au juge d'expérience,
 * avec « bloc de clôture absent » sur chacune. Les trois gardes existaient, étaient testées, et ne
 * s'armaient jamais : `index.ts` ne passait pas `exigerExperienceSoignee`, qui vaut `false` par
 * défaut. Du code juste, entièrement inerte.
 *
 * Ce n'est pas la première fois sur cet arbre partagé : le paramètre du tour coupé, son passage à
 * `buildTurnMessages` et son champ de type avaient déjà disparu la veille, chacun repéré par le
 * typecheck. Ici RIEN ne le signalait — un argument optionnel non passé compile parfaitement.
 *
 * D'où ce test : un vrai tour de chat part avec un modèle simulé, et on lit ce que le pilote a reçu.
 */
const relanceDeForme = (tour: ContexteDuTour): unknown =>
  relanceDeFin(tour, {
    blocsIllisibles: [],
    texteProvider: tour.etat.visibleTextThisTurn,
    reponse: tour.etat.visibleTextThisTurn
  })

describe('câblage de l’expérience soignée', () => {
  it('le CHAT passe le drapeau — sans quoi les gardes sont inertes', async () => {
    // Le rang se lit dans la signature du pilote : un paramètre inséré avant lui ne trompe pas ce test.
    const [chatDuPilote] = chercher(
      lireLeCode('src/main/agent-pilot/agent-pilot.ts'),
      ts.isMethodDeclaration
    ).filter((methode) => methode.name.getText() === 'chat')
    const rang = chatDuPilote.parameters.findIndex(
      (parametre) => parametre.name.getText() === 'exigerExperienceSoignee'
    )
    expect(rang).toBeGreaterThan(0)
    expect((await argumentsDuPilote('Corrige le panneau'))[rang]).toBe(true)
  })

  it.each<[string, (tour: ContexteDuTour) => unknown, Partial<EtatDuTour>]>([
    [
      'annonce sans action',
      relanceAnnonceSansAction,
      { visibleTextThisTurn: 'Je vais d’abord identifier les fichiers concernés.' }
    ],
    [
      'échec non corrigé',
      (tour) => relanceCorrectionApresEchec(tour, false),
      { visibleTextThisTurn: 'Voilà.', echecDeLaDerniereIteration: true }
    ],
    [
      'conclusion absente',
      relanceDeForme,
      { visibleTextThisTurn: 'Corrigé.', changementCeTour: true }
    ]
  ])('garde « %s » : elle mord avec le drapeau, jamais sans', (_nom, garde, champs) => {
    const tour = (exigerExperienceSoignee: boolean): ContexteDuTour => {
      const etat = etatInitialDuTour({
        resumeSessionId: undefined,
        compteAuDepart: undefined,
        blocsDuTour: [],
        maxIter: 12,
        conversationId: undefined,
        snapshot: { runs: [] } as unknown as Parameters<typeof etatInitialDuTour>[0]['snapshot']
      })
      return {
        etat: Object.assign(etat, champs),
        exigerExperienceSoignee,
        latestUserMessage: 'corrige le panneau',
        history: [],
        catalog: [],
        workspaceDuTour: ''
      } as unknown as ContexteDuTour
    }
    expect(garde(tour(true))).toBeDefined()
    expect(garde(tour(false))).toBeUndefined()
  })
})
