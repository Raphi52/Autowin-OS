import { describe, expect, it, vi } from 'vitest'
import { creerSuiviDesPublications, PLAFOND_PUBLICATION_MS } from './publications-en-vol'
import ts from 'typescript'
import {
  affectations,
  appelUnique,
  appels,
  chercher,
  lireLeCode,
  option
} from '../app/structure-du-code.test-helpers'

/**
 * LE REDÉMARRAGE ATTEND LA PUBLICATION D'UN TOUR FINI (maintenance du 2026-11-01).
 *
 * Vécu : le 31/10 à 23:33, puis le 01/11 à 07:25, la publication d'un tour fini a été coupée par un
 * redémarrage une minute plus tard. Ses fichiers sont restés non commités. Les deux chemins de
 * redémarrage doivent la voir : la relance au repos (`auRepos`) ET l'appel direct de `restart_app`
 * (`bus.conversationsEnVol`). Un correctif qui n'en couvrirait qu'un laisserait l'autre couper.
 */
describe('publications en vol', () => {
  it('une publication compte de son début à sa fin', () => {
    const suivi = creerSuiviDesPublications()
    const fin = suivi.debut('conv-1')
    expect(suivi.conversations()).toEqual(['conv-1'])
    fin()
    expect(suivi.conversations()).toEqual([])
  })

  it('deux publications du même fil : il reste occupé jusqu’à la seconde', () => {
    const suivi = creerSuiviDesPublications()
    const premiere = suivi.debut('conv-1')
    const seconde = suivi.debut('conv-1')
    expect(suivi.conversations()).toEqual(['conv-1'])
    premiere()
    expect(suivi.conversations()).toEqual(['conv-1'])
    seconde()
    expect(suivi.conversations()).toEqual([])
  })

  it('une publication bloquée n’interdit pas le redémarrage pour toujours', () => {
    let horloge = 1_000
    const suivi = creerSuiviDesPublications(() => horloge)
    suivi.debut('conv-1')
    horloge += PLAFOND_PUBLICATION_MS - 1
    expect(suivi.conversations()).toEqual(['conv-1'])
    horloge += 1
    expect(suivi.conversations()).toEqual([])
    // Elle n'a pourtant pas rendu son issue : la reprise au ménage la doublerait.
    expect(suivi.enCours('conv-1')).toBe(true)
  })

  it('« Laisser finir » : un envoi annoncé retient le redémarrage au-delà du plafond, pas les autres', async () => {
    let horloge = 1_000
    const suivi = creerSuiviDesPublications(() => horloge)
    const fin = suivi.debut('conv-1', Promise.resolve(true))
    suivi.debut('une-question', Promise.resolve(false))
    await Promise.resolve()
    suivi.laisserFinir()
    horloge += PLAFOND_PUBLICATION_MS + 1
    expect(suivi.conversations()).toEqual(['conv-1'])
    fin()
    expect(suivi.conversations()).toEqual([])
  })

  it('seule une publication qui porte un travail est annoncée, avec son rang', async () => {
    const prevenir = vi.fn()
    const suivi = creerSuiviDesPublications(() => 7, undefined, prevenir)
    suivi.debut('une-question', Promise.resolve(false))
    const finPremiere = suivi.debut('conv-1', Promise.resolve(true))
    suivi.debut('conv-2', Promise.resolve(true))
    expect(suivi.integrations()).toEqual([])
    await Promise.resolve()
    expect(suivi.integrations()).toEqual([
      { conversationId: 'conv-1', depuis: 7, avant: 0 },
      { conversationId: 'conv-2', depuis: 7, avant: 1 }
    ])
    expect(prevenir).toHaveBeenCalledTimes(2)
    finPremiere()
    expect(suivi.integrations()).toEqual([{ conversationId: 'conv-2', depuis: 7, avant: 0 }])
    expect(prevenir).toHaveBeenCalledTimes(3)
  })

  it('le rang ne compte que le même projet : deux projets ne s’attendent pas', async () => {
    const suivi = creerSuiviDesPublications(() => 7)
    suivi.debut('conv-1', Promise.resolve(true), 'autowin')
    suivi.debut('conv-2', Promise.resolve(true), 'jeu')
    suivi.debut('conv-3', Promise.resolve(true), 'autowin')
    await Promise.resolve()
    expect(suivi.integrations().map((i) => [i.conversationId, i.avant])).toEqual([
      ['conv-1', 0],
      ['conv-2', 0],
      ['conv-3', 1]
    ])
  })

  it('une publication close avant que son travail soit connu ne s’annonce pas après coup', async () => {
    const prevenir = vi.fn()
    const suivi = creerSuiviDesPublications(undefined, undefined, prevenir)
    suivi.debut('conv-1', Promise.resolve(true))()
    await Promise.resolve()
    expect(suivi.integrations()).toEqual([])
    expect(prevenir).not.toHaveBeenCalled()
  })
})

/**
 * Le reste est joué : la file git attend la publication (`ipc/chat-travaux-d-agents.test.ts`), et la
 * publication d'un tour est comptée jusqu'à sa fin (`ipc/chat-tour.deroule.test.ts`).
 */
describe('branchement dans index.ts, qu’aucun test ne peut exécuter', () => {
  const code = lireLeCode('src/main/index.ts')
  /** La variable qui rend les fils occupés, quel que soit son nom : celle que lit `restart_app`. */
  const occupees = affectations(code, 'bus.conversationsEnVol')[0]!.right.getText()
  const declaration = (nom: string): ts.Node =>
    chercher(code, ts.isVariableDeclaration).find((v) => v.name.getText() === nom)!.initializer!

  it('restart_app et la relance au repos comptent un tour en cours ET une publication en vol', () => {
    expect(appels(declaration(occupees), 'publicationsEnVol.conversations')).toHaveLength(1)
    expect(appels(declaration(occupees), 'activeChatTurns.inFlightConversations')).toHaveLength(1)
    const auRepos = option(appelUnique(code, 'armerRelanceAutoMoteur'), 'auRepos')!
    expect(appels(auRepos, occupees)).toHaveLength(1)
  })

  it('« Quitter » pose la question, et « Laisser finir » est tenu', () => {
    const sortie = option(appelUnique(code, 'createWindowing'), 'sortieConfirmee')!.getText()
    expect(appels(declaration(sortie), 'publicationsEnVol.laisserFinir')).toHaveLength(1)
  })
})
