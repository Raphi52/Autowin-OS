// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { usePanneauOutils, type PanneauOutilsCtx } from './chat-view-panneau-outils'
import { monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

type Etat = { conversationId: string; onglets: { id: string }[] }
const etat = (conversationId: string, ...ids: string[]): Etat => ({
  conversationId,
  onglets: ids.map((id) => ({ id }))
})

let demonter = (): void => {}
afterEach(() => {
  demonter()
  demonter = () => {}
  delete (window as unknown as Record<string, unknown>).api
})

function monter(over: Partial<PanneauOutilsCtx> = {}): {
  lire: () => ReturnType<typeof usePanneauOutils>
  changer: (suite: Partial<PanneauOutilsCtx>) => void
} {
  let ctx: PanneauOutilsCtx = {
    activeId: 'conv-1',
    activeRef: { current: 'conv-1' },
    convViewMode: 'list',
    demandeBureaux: 0,
    isActive: true,
    ...over
  }
  const crochet = monterCrochet(() => usePanneauOutils(ctx))
  demonter = crochet.demonter
  return {
    lire: crochet.lire,
    changer: (suite) => {
      ctx = { ...ctx, ...suite }
      crochet.redessiner()
    }
  }
}

/** Le navigateur du processus principal ; `dire` y joue un changement d'onglets. */
function navigateur(depart: Etat | Promise<Etat> = etat('conv-1', 'o1')): {
  dire: (e: Etat) => void
  seTaire: ReturnType<typeof vi.fn>
} {
  let suite: (e: Etat) => void = () => {}
  const seTaire = vi.fn()
  poserPont({
    navigateur: {
      reglages: { lire: async () => ({ ouvrirLiensDuChatIci: true }) },
      surEtat: (cb: (e: Etat) => void) => {
        suite = cb
        return seTaire
      },
      etat: async () => depart
    }
  })
  return { dire: (e) => act(() => suite(e)), seTaire }
}

const presser = (over: KeyboardEventInit): boolean => {
  const touche = new KeyboardEvent('keydown', {
    key: 'B',
    ctrlKey: true,
    shiftKey: true,
    cancelable: true,
    ...over
  })
  act(() => void document.dispatchEvent(touche))
  return touche.defaultPrevented
}

describe('le panneau du fil', () => {
  it('le navigateur s’ouvre et se ferme dans le fil affiché seulement', () => {
    const vue = monter()
    act(() => vue.lire().basculerNavigateur())
    expect(vue.lire().navigateurOuvert).toBe(true)
    vue.changer({ activeId: 'conv-2' })
    expect(vue.lire().navigateurOuvert).toBe(false)
    vue.changer({ activeId: 'conv-1' })
    act(() => vue.lire().basculerNavigateur())
    expect(vue.lire().navigateurOuvert).toBe(false)
  })

  it('le panneau ouvert sur le fil neuf passe au fil créé', () => {
    const vue = monter({ activeId: null, activeRef: { current: null } })
    act(() => vue.lire().setPanneaux(() => ({ [vue.lire().placePanneau]: 'bureaux' })))
    expect(vue.lire().bureauxOuverts).toBe(true)
    act(() => vue.lire().adopterPanneauDuFilNeuf('conv-9'))
    expect(vue.lire().bureauxOuverts).toBe(false)
    vue.changer({ activeId: 'conv-9' })
    expect(vue.lire().bureauxOuverts).toBe(true)
  })

  it('une demande de bureaux attend le fil du démarrage, puis ouvre une seule fois', () => {
    const vue = monter({ demandeBureaux: 1 })
    expect(vue.lire().bureauxOuverts).toBe(false)
    act(() => vue.lire().setFilDuMontagePose(true))
    expect(vue.lire().bureauxOuverts).toBe(true)
    act(() => vue.lire().setPanneaux(() => ({})))
    vue.changer({ activeId: 'conv-1' })
    expect(vue.lire().bureauxOuverts).toBe(false)
    vue.changer({ demandeBureaux: 2 })
    expect(vue.lire().bureauxOuverts).toBe(true)
  })

  it('sans demande, aucun bureau ne s’ouvre', () => {
    const vue = monter()
    act(() => vue.lire().setFilDuMontagePose(true))
    expect(vue.lire().bureauxOuverts).toBe(false)
  })
})

describe('les raccourcis', () => {
  it('Ctrl+Maj+B bascule le navigateur, rien d’autre ne le fait', () => {
    const vue = monter()
    for (const autre of [{ ctrlKey: false }, { shiftKey: false }, { altKey: true }, { key: 'n' }])
      expect(presser(autre)).toBe(false)
    expect(vue.lire().navigateurOuvert).toBe(false)
    expect(presser({})).toBe(true)
    expect(vue.lire().navigateurOuvert).toBe(true)
    expect(presser({ ctrlKey: false, metaKey: true })).toBe(true)
    expect(vue.lire().navigateurOuvert).toBe(false)
  })

  it.each([
    { isActive: false },
    { convViewMode: 'mosaic' as const },
    { activeId: null, activeRef: { current: null } }
  ])('sans fil sous les yeux (%o), ni navigateur ni question à côté', (over) => {
    const vue = monter(over)
    expect(presser({})).toBe(false)
    expect(presser({ key: ';', shiftKey: false })).toBe(false)
    expect(vue.lire().questionACoteOuverte).toBe(false)
  })

  it('Ctrl+; ouvre puis ferme la question à côté ; la vue partie n’écoute plus', () => {
    const vue = monter()
    const question = (): boolean => presser({ key: ';', shiftKey: false })
    expect(question()).toBe(true)
    expect(vue.lire().questionACoteOuverte).toBe(true)
    question()
    expect(vue.lire().questionACoteOuverte).toBe(false)
    demonter()
    demonter = () => {}
    expect([question(), presser({})]).toEqual([false, false])
  })
})

describe('les pages ouvertes par l’agent', () => {
  it('un onglet neuf du fil affiché se compte ; ouvrir le panneau remet à zéro', async () => {
    const pont = navigateur()
    const vue = monter()
    await act(suites)
    expect(vue.lire().reglagesNavigateurRef.current).toEqual({ ouvrirLiensDuChatIci: true })
    pont.dire(etat('conv-1', 'o1'))
    expect(vue.lire().pagesNonVues).toBe(0)
    pont.dire(etat('conv-1', 'o1', 'o2', 'o3'))
    expect(vue.lire().pagesNonVues).toBe(2)
    act(() => vue.lire().oublierNouveaute('navigateur', 'o2'))
    expect(vue.lire().pagesNonVues).toBe(1)
    act(() => vue.lire().basculerNavigateur())
    expect(vue.lire().pagesNonVues).toBe(0)
    demonter()
    demonter = () => {}
    expect(pont.seTaire).toHaveBeenCalledOnce()
  })

  it('un fil jamais vu, ou un autre fil, ne compte rien', async () => {
    const pont = navigateur(new Promise<Etat>(() => {}))
    const vue = monter()
    pont.dire(etat('conv-1', 'o1'))
    pont.dire(etat('conv-2', 'p1'))
    pont.dire(etat('conv-2', 'p1', 'p2'))
    expect(vue.lire().pagesNonVues).toBe(0)
    vue.changer({ activeId: 'conv-2' })
    expect(vue.lire().pagesNonVues).toBe(0)
  })

  it('l’état relu en retard ne remplace pas ce que l’agent a déjà montré', async () => {
    let rendre = (_: Etat): void => {}
    const pont = navigateur(new Promise<Etat>((r) => (rendre = r)))
    const vue = monter()
    pont.dire(etat('conv-1', 'o1', 'o2'))
    rendre(etat('conv-1', 'o1'))
    await act(suites)
    pont.dire(etat('conv-1', 'o1', 'o2'))
    expect(vue.lire().pagesNonVues).toBe(0)
  })

  it('un bureau signalé se compte à sa place', () => {
    const vue = monter()
    act(() => vue.lire().signalerNouveaute('conv-1', 'bureaux', ['b1']))
    expect(vue.lire().bureauxNonVus).toBe(1)
    expect(vue.lire().pagesNonVues).toBe(0)
  })
})
