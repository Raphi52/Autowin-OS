// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useLancerEnFils } from './chat-view-lancer-en-fils'
import {
  EVT_FILS_LANCES,
  EVT_LANCER_EN_FILS,
  confirmerLancement,
  lancerAvecFilet,
  lireSouvenir,
  type ConfirmationDeLancement,
  type DemandeDeLancement
} from './proposition-fils-evenements'

/*
 * LE DERNIER FILET DE « LANCER EN N FILS » (2e relecture externe, point bas). Une erreur
 * imprévue APRÈS la création de branches répondait « Lancé : » avec une liste VIDE : les fils déjà
 * ouverts, qui travaillaient, n'étaient nommés nulle part sur la carte. Entrées qui font échouer
 * l'ancienne version : une branche créée puis une erreur ; une erreur APRÈS la réponse du lancement,
 * qui écrasait un reçu juste par un échec.
 */
const DEMANDE: DemandeDeLancement = {
  mode: 'fils',
  plan: [],
  cle: 'autowin:fils-lances:test:1'
}

let recues: ConfirmationDeLancement[]
const ecouter = (event: Event): void => {
  recues.push((event as CustomEvent<ConfirmationDeLancement>).detail)
}
beforeEach(() => {
  localStorage.clear()
  recues = []
  window.addEventListener(EVT_FILS_LANCES, ecouter)
})
afterEach(() => window.removeEventListener(EVT_FILS_LANCES, ecouter))

describe('lancerAvecFilet', () => {
  it('une erreur après une branche créée nomme ce fil sur la carte, et le dit interrompu', async () => {
    await lancerAvecFilet(async (_demande, suivi) => {
      suivi.fils.push({ id: 'conv-9', titre: 'Titre des fiches' })
      throw new Error('panne imprévue')
    }, DEMANDE)
    expect(recues).toHaveLength(1)
    expect(recues[0]!.fils).toEqual([{ id: 'conv-9', titre: 'Titre des fiches' }])
    expect(recues[0]!.refus?.[0]).toMatch(/interrompu.*panne imprévue/u)
    // Le reçu est ÉCRIT, pas seulement annoncé : une carte qui naît après le relit.
    expect(lireSouvenir(DEMANDE.cle)).toMatchObject({ fils: [{ id: 'conv-9' }] })
  })

  it('une erreur APRÈS la réponse du lancement n’écrase pas son reçu', async () => {
    await lancerAvecFilet(async (demande, suivi) => {
      suivi.fils.push({ id: 'conv-9', titre: 'A' })
      confirmerLancement({ cle: demande.cle, mode: demande.mode, fils: [...suivi.fils] })
      suivi.confirme = true
      throw new Error('après coup')
    }, DEMANDE)
    expect(recues).toHaveLength(1)
    expect(recues[0]!.refus).toBeUndefined()
    expect(lireSouvenir(DEMANDE.cle)).toEqual({
      mode: 'fils',
      fils: [{ id: 'conv-9', titre: 'A' }]
    })
  })

  it('sans erreur, le filet ne répond rien de lui-même', async () => {
    await lancerAvecFilet(async () => {}, DEMANDE)
    expect(recues).toHaveLength(0)
  })
})

describe('la carte cliquée pendant une panne', () => {
  it('la mosaïque tombe après la création des branches : le reçu nomme les fils déjà ouverts', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const demande: DemandeDeLancement = {
      ...DEMANDE,
      conversationId: 'conv-1',
      turnId: 't1',
      plan: ['A', 'B'].map((titre) => ({ taches: [{ titre, demande: titre, fichiers: [] }] }))
    } as unknown as DemandeDeLancement
    let rang = 0
    vi.stubGlobal('api', {
      conversation: async () => ({
        messages: [
          { role: 'user', messageId: 'm1' },
          { role: 'assistant', turnId: 't1' }
        ]
      }),
      conversationsFork: async () => ({ id: `conv-${10 + ++rang}` }),
      conversations: async () => []
    })
    const ctx = {
      activeRef: { current: 'conv-1' },
      convsRef: { current: [] },
      setConvs: () => undefined,
      setConvViewMode: () => undefined,
      setAppNotice: () => undefined,
      envoyerALaSuite: () => undefined,
      ouvrirDansMosaique: async () => {
        throw new Error('panne imprévue')
      }
    } as unknown as Parameters<typeof useLancerEnFils>[0]
    const Ecouteur = (): null => {
      useLancerEnFils(ctx)
      return null
    }
    const racine = createRoot(document.createElement('div'))
    await act(async () => racine.render(createElement(Ecouteur)))
    window.dispatchEvent(new CustomEvent(EVT_LANCER_EN_FILS, { detail: demande }))
    await vi.waitFor(() => expect(recues).toHaveLength(1))
    expect(recues[0]!.fils).toEqual([
      { id: 'conv-11', titre: 'A' },
      { id: 'conv-12', titre: 'B' }
    ])
    expect(recues[0]!.refus?.[0]).toMatch(/interrompu.*panne imprévue/u)
    await act(async () => racine.unmount())
    vi.unstubAllGlobals()
  })
})
