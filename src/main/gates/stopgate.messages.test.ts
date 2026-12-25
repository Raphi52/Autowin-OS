/**
 * LES MOTIFS DE REFUS SONT ÉCRITS POUR L'UTILISATEUR, PAS POUR LE MÉCANISME.
 *
 * Demandé le 20/08, : « Statut "red" : la clôture a été refusée en amont. / DoD non
 * tenue : « Mutation demandee produite avec une preuve executable ». — je comprends même pas ce que
 * ça veut dire ». Trois jargons dans deux lignes : `red` (le statut interne du RUN.md), « clôture »
 * (le fait de fermer un run), « DoD » (Definition of Done, la liste de ce qui était promis). Le
 * message disait la vérité et n'apprenait rien.
 *
 * Ces chaînes SORTENT de l'app : elles s'affichent dans le fil de conversation. Elles doivent donc
 * se lire sans connaître le vocabulaire du moteur.
 */
import { describe, expect, it } from 'vitest'
import {
  CLOSURE_UPSTREAM_REFUSAL,
  MOTIF_AUCUN_VRAI_TEST,
  arretDeLaReparation,
  evaluateClosure
} from './stopgate'
import { vraiTestManquant } from '../orchestration/orchestrator-contrats'

/** Aucun terme de mécanique interne ne doit survivre dans un message montré à l'utilisateur. */
const JARGON = ['DoD', 'clôture', 'red', 'open', '!=', 'Statut "']

describe('motifs de refus — lisibles sans le vocabulaire du moteur', () => {
  it('un run en échec dit QUI a échoué, sans parler de « statut red » ni de « clôture »', () => {
    const refus = evaluateClosure({ status: 'red', dod: [] })
    expect(refus.blocked).toBe(true)
    const motif = refus.reasons[0]
    expect(motif).toBe(CLOSURE_UPSTREAM_REFUSAL)
    for (const mot of JARGON) expect(motif).not.toContain(mot)
    expect(motif.toLowerCase()).toContain('échec')
  })

  it('un run jamais fermé le dit en français, sans « statut open »', () => {
    const motif = evaluateClosure({ status: 'open', dod: [] }).reasons[0]
    for (const mot of JARGON) expect(motif).not.toContain(mot)
    expect(motif.toLowerCase()).toContain('pas termin')
  })

  it('une promesse non tenue NOMME la promesse, sans dire « DoD »', () => {
    const motif = evaluateClosure({
      status: 'green',
      dod: [
        { checked: false, hasContent: true, label: 'Mutation demandée produite avec une preuve' }
      ]
    }).reasons[0]
    for (const mot of JARGON) expect(motif).not.toContain(mot)
    expect(motif).toContain('Mutation demandée produite avec une preuve')
    expect(motif.toLowerCase()).toContain('promis')
  })

  it('sans libellé, elle compte les promesses — toujours sans jargon', () => {
    const motif = evaluateClosure({
      status: 'green',
      dod: [
        { checked: false, hasContent: true },
        { checked: false, hasContent: true }
      ]
    }).reasons[0]
    for (const mot of JARGON) expect(motif).not.toContain(mot)
    expect(motif).toContain('2')
  })

  it('un contrôle en échec explique ce qu’est un code de sortie', () => {
    const motif = evaluateClosure({ status: 'green', dod: [], signalExitCode: 1 }).reasons[0]
    for (const mot of JARGON) expect(motif).not.toContain(mot)
    expect(motif).toContain('1')
    expect(motif).toContain('0 = réussi')
  })
})

describe('une modification relue mais jamais testée', () => {
  const tache = 'Dans accueil.txt, remplace AVANT par APRES. Rien d’autre.'
  const preuve = (
    kind: 'mutation' | 'inspection' | 'verification',
    command?: string,
    ok = true
  ) => ({
    type: 'command_execution' as const,
    status: 'completed' as const,
    summary: command ?? 'accueil.txt',
    kind,
    ok,
    ...(command ? { command } : { path: 'accueil.txt' })
  })

  it('le refus nomme le test absent et ce qui le lève, sans parler d’échec déclaré', () => {
    const { blocked, reasons } = evaluateClosure({
      status: 'green',
      dod: [],
      vraiTestManquant: vraiTestManquant(tache, [
        preuve('mutation'),
        preuve('inspection', 'git diff')
      ])
    })
    expect(blocked).toBe(true)
    expect(reasons).toEqual([MOTIF_AUCUN_VRAI_TEST])
    expect(MOTIF_AUCUN_VRAI_TEST).toMatch(/Aucun vrai test .* après la modification/)
    expect(MOTIF_AUCUN_VRAI_TEST).toContain('node --test')
  })

  it('un vrai test réussi le lève ; un test rouge, non ; sans modification, ce n’est pas le motif', () => {
    const avec = (...p: ReturnType<typeof preuve>[]): boolean => vraiTestManquant(tache, p)
    expect(avec(preuve('mutation'), preuve('verification', 'node --test a.test.mjs'))).toBe(false)
    expect(avec(preuve('mutation'), preuve('verification', 'node --test a.test.mjs', false))).toBe(
      true
    )
    expect(avec(preuve('inspection', 'git diff'))).toBe(false)
  })

  it('un échec réellement déclaré garde son message', () => {
    expect(evaluateClosure({ status: 'red', dod: [] }).reasons).toEqual([CLOSURE_UPSTREAM_REFUSAL])
  })

  it('répété une fois, il laisse encore un passage : build sait le lever', () => {
    const repete = (motif: string): string | undefined =>
      arretDeLaReparation({
        tentative: 1,
        reparationsAccordees: 2,
        plafondDur: 24,
        motifsCourants: [motif],
        motifsPrecedents: [motif],
        refusIdentiquesConsecutifs: 1
      })
    expect(repete(MOTIF_AUCUN_VRAI_TEST)).toBeUndefined()
    expect(repete(CLOSURE_UPSTREAM_REFUSAL)).toMatch(/hors de portée de build/)
  })
})
