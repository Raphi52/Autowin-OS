import { describe, expect, it } from 'vitest'
import {
  DELAI_ENTRE_DEUX_REPECHAGES_MS,
  ESSAIS_AUTOMATIQUES_MAX,
  estRepechable,
  travauxARepecher,
  type CandidatAuRepechage
} from './repechage-automatique'

/**
 * LE DÉFAUT que ces tests verrouillent : rien ne repêchait un travail tout seul. Republier
 * n'existait que comme un bouton — `worktree:retry-recovery` est un `ipcMain.handle` sans aucun
 * appelant automatique. Quatorze travaux terminés dormaient sur des branches de secours parce que
 * personne n'avait ouvert le bon panneau.
 *
 * Ces tests tiennent les deux exigences opposées : repêcher SEUL ce qui est récupérable, et ne
 * JAMAIS toucher à ce qui demande une vraie décision humaine.
 */

const candidat = (partiel: Partial<CandidatAuRepechage>): CandidatAuRepechage => ({
  runId: 'run-1',
  ...partiel
})

describe('qui mérite d’être repêché sans demander à personne', () => {
  it('repêche un travail dont la reprise s’est épuisée — le cas des quatorze dormants', () => {
    expect(
      estRepechable(candidat({ publication: 'pending', attentionReason: 'retry-exhausted' }))
    ).toBe(true)
  })

  it('repêche un travail JAMAIS JUGÉ — onze des quatorze sont des `command-edit` sans verdict', () => {
    expect(
      estRepechable(
        candidat({ publication: 'pending', attentionReason: 'retry-exhausted', verdict: undefined })
      )
    ).toBe(true)
  })

  it('NE repêche JAMAIS un travail jugé mauvais, même si tout le reste l’y autorise', () => {
    // L'entrée qui DOIT faire échouer une garde trop permissive : elle coche chaque condition de
    // reprise, et seul `red` la retient.
    expect(
      estRepechable(
        candidat({ publication: 'pending', attentionReason: 'retry-exhausted', verdict: 'red' })
      )
    ).toBe(false)
  })

  it('repêche un refus de fusion, qui se répare souvent tout seul quand la base se calme', () => {
    expect(
      estRepechable(candidat({ publication: 'blocked', attentionReason: 'merge-failed' }))
    ).toBe(true)
  })

  it('laisse tranquille un travail bloqué pour une raison qui EXIGE une décision humaine', () => {
    expect(
      estRepechable(candidat({ publication: 'blocked', attentionReason: 'conflict' }))
    ).toBe(false)
  })

  it('ne touche pas à un travail déjà publié', () => {
    expect(estRepechable(candidat({ publication: 'published' }))).toBe(false)
  })

  it('ne touche pas à un travail qui n’attend rien', () => {
    expect(estRepechable(candidat({ publication: 'pending' }))).toBe(false)
  })

  // Entrées qui doivent faire échouer une correction fausse :
  // - un travail validé vert encore en `pending` ou `cleanup-pending` avec `base-dirty` / `base-in-progress`,
  //   ou `blocked` avec `retry-exhausted`, DOIT être repêché dès que la base est libre ;
  // - un travail interrompu, annulé ou en cours (`interrupted`, `cancelled`, `running`) NE DOIT JAMAIS
  //   être repêché même avec `base-dirty` ou `retry-exhausted`.
  it('repêche un travail validé vert en attente (`pending` / `cleanup-pending`) bloqué par la base, ou `blocked` + `retry-exhausted`', () => {
    expect(
      estRepechable(
        candidat({ publication: 'pending', attentionReason: 'base-dirty', verdict: 'green' })
      )
    ).toBe(true)
    expect(
      estRepechable(
        candidat({ publication: 'pending', attentionReason: 'base-in-progress', verdict: 'green' })
      )
    ).toBe(true)
    expect(
      estRepechable(
        candidat({ publication: 'blocked', attentionReason: 'retry-exhausted', verdict: 'green' })
      )
    ).toBe(true)
  })

  it('reprend immédiatement un travail vert `pending` + `base-dirty` dès que le dépôt est libre', () => {
    const enAttente = candidat({
      runId: 'vert-pending',
      publication: 'pending',
      attentionReason: 'base-dirty',
      verdict: 'green'
    })
    // Dépôt encore occupé : aucune tentative.
    expect(travauxARepecher([enAttente], new Map(), 1_000, new Map(), () => true)).toEqual([])
    // Dépôt libre : repris immédiatement même après le plafond.
    expect(
      travauxARepecher(
        [enAttente],
        new Map([['vert-pending', 999]]),
        1_000,
        new Map([['vert-pending', ESSAIS_AUTOMATIQUES_MAX + 2]]),
        () => false
      )
    ).toEqual(['vert-pending'])
  })

  it('DISCRIMINANT : ne repêche JAMAIS un travail interrompu, annulé ou encore en cours', () => {
    for (const verdict of ['interrupted', 'cancelled', 'running'] as const) {
      expect(
        estRepechable(candidat({ publication: 'blocked', attentionReason: 'base-dirty', verdict }))
      ).toBe(false)
      expect(
        estRepechable(
          candidat({ publication: 'pending', attentionReason: 'retry-exhausted', verdict })
        )
      ).toBe(false)
    }
  })
})

describe('à quelle cadence le balayage repasse', () => {
  const dormant = candidat({
    runId: 'dormant',
    publication: 'pending',
    attentionReason: 'retry-exhausted'
  })

  it('emporte au PREMIER tour un travail jamais tenté automatiquement', () => {
    expect(travauxARepecher([dormant], new Map(), 1_000_000)).toEqual(['dormant'])
  })

  it('ne le martèle pas : juste après un essai, il est laissé au repos', () => {
    const derniers = new Map([['dormant', 1_000_000]])
    expect(travauxARepecher([dormant], derniers, 1_000_000 + 1_000)).toEqual([])
  })

  it('le reprend une fois le délai écoulé', () => {
    const derniers = new Map([['dormant', 1_000_000]])
    expect(
      travauxARepecher([dormant], derniers, 1_000_000 + DELAI_ENTRE_DEUX_REPECHAGES_MS)
    ).toEqual(['dormant'])
  })

  it('une horloge qui RECULE ne gèle pas un travail pour toujours', () => {
    // Changement d'heure, machine remise à l'heure : sans cette garde, `maintenant - dernier` reste
    // négatif et le travail n'est plus jamais repêché.
    const derniers = new Map([['dormant', 5_000_000]])
    expect(travauxARepecher([dormant], derniers, 1_000)).toEqual(['dormant'])
  })

  it('ne rend que les repêchables, en ignorant les autres du même lot', () => {
    const lot = [
      dormant,
      candidat({ runId: 'juge-mauvais', publication: 'pending', attentionReason: 'retry-exhausted', verdict: 'red' }),
      candidat({ runId: 'publie', publication: 'published' })
    ]
    expect(travauxARepecher(lot, new Map(), 1_000_000)).toEqual(['dormant'])
  })
})

describe('le plafond du balayage', () => {
  const dormant = candidat({
    runId: 'dormant',
    publication: 'blocked',
    attentionReason: 'merge-failed'
  })

  it('RENONCE apres trois essais automatiques, au lieu de s’acharner', () => {
    // LE DEFAUT que ce plafond corrige, mesuré sur l'app le 2026-08-24 : sans lui, le balayage
    // repêchait indéfiniment 21 travaux qu'aucune reprise ne pouvait publier, RESTAURANT leur copie
    // à chaque passage — 682 Mo recréés, soit exactement les orphelins qu'on voulait supprimer.
    const essais = new Map([['dormant', ESSAIS_AUTOMATIQUES_MAX]])
    expect(travauxARepecher([dormant], new Map(), 9_000_000, essais)).toEqual([])
  })

  it('accepte encore juste AVANT le plafond — on ne renonce pas trop tôt', () => {
    // L'entrée qui doit faire échouer un plafond posé un cran trop bas.
    const essais = new Map([['dormant', ESSAIS_AUTOMATIQUES_MAX - 1]])
    expect(travauxARepecher([dormant], new Map(), 9_000_000, essais)).toEqual(['dormant'])
  })

  it('sans compteur fourni, se comporte comme avant — aucun travail bloqué par surprise', () => {
    expect(travauxARepecher([dormant], new Map(), 9_000_000)).toEqual(['dormant'])
  })
})
