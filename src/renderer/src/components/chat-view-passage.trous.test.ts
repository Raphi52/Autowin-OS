// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agirSurPassage,
  insererElementChoisi,
  ouvrirDansLeNavigateur,
  recevoirElementCible,
  surClicLienDuFil,
  surRelachementDansLeFil,
  usePassageSelectionne,
  type PassageCtx
} from './chat-view-passage'
import type { ElementCible } from './alt-clic'
import type { ElementChoisiNavigateur } from '../../../shared/navigateur'
import { fauxCtx, monterCrochet, poserPont } from './chat-view-ctx.test-helpers'

const focusAt = vi.fn()
beforeEach(() => {
  focusAt.mockClear()
  vi.stubGlobal('requestAnimationFrame', (suite: () => void) => {
    suite()
    return 0
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
  delete (window as unknown as Record<string, unknown>).api
})

const composer = { current: { focusAt } as never }

describe('sélectionner un passage du fil', () => {
  function relacher(
    zone: { left: number; top: number },
    texte = 'un passage'
  ): ReturnType<typeof vi.fn> {
    document.body.innerHTML =
      '<div id="cadre"><div id="fil"><p class="msg">un passage</p></div></div>'
    const fil = document.querySelector<HTMLDivElement>('#fil')!
    const noeud = document.querySelector('.msg')!.firstChild
    vi.spyOn(document.querySelector('#cadre')!, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 200
    } as DOMRect)
    vi.spyOn(window, 'getSelection').mockReturnValue({
      rangeCount: 1,
      isCollapsed: false,
      anchorNode: noeud,
      focusNode: noeud,
      toString: () => texte,
      getRangeAt: () => ({ getBoundingClientRect: () => zone })
    } as unknown as Selection)
    const setPassageSelectionne = vi.fn()
    surRelachementDansLeFil(
      fauxCtx<PassageCtx>({
        activeRef: { current: 'conv-1' },
        scrollRef: { current: fil },
        setPassageSelectionne
      })
    )
    return setPassageSelectionne
  }

  it('pose la barre au-dessus du passage, dans le cadre du fil', () => {
    expect(relacher({ left: 130, top: 260 })).toHaveBeenCalledWith({
      fil: 'conv-1',
      texte: 'un passage',
      gauche: 30,
      haut: 60
    })
  })

  it('ne sort jamais du cadre : ni à gauche, ni au ras du haut', () => {
    expect(relacher({ left: 90, top: 210 })).toHaveBeenCalledWith(
      expect.objectContaining({ gauche: 0, haut: 40 })
    )
  })

  it('une sélection vide retire la barre', () => {
    expect(relacher({ left: 130, top: 260 }, '  ')).toHaveBeenCalledWith(null)
  })

  it('sans fil à l’écran, la barre est retirée sans erreur', () => {
    const setPassageSelectionne = vi.fn()
    surRelachementDansLeFil(fauxCtx<PassageCtx>({ setPassageSelectionne }))
    expect(setPassageSelectionne).toHaveBeenCalledWith(null)
  })
})

describe('agir sur un passage', () => {
  it('le cite à la suite du brouillon, vide la sélection, ferme la barre et rend la main', () => {
    const removeAllRanges = vi.fn()
    vi.spyOn(window, 'getSelection').mockReturnValue({ removeAllRanges } as unknown as Selection)
    const setDraftInput = vi.fn()
    const setPassageSelectionne = vi.fn()
    agirSurPassage(
      fauxCtx<PassageCtx>({
        composerDraftKeyRef: { current: 'conv-1' },
        composerRef: composer,
        setDraftInput,
        setPassageSelectionne,
        texteDuComposer: () => 'déjà écrit'
      }),
      'citer',
      'un passage'
    )
    expect(setDraftInput).toHaveBeenCalledWith('conv-1', 'déjà écrit\n\n> un passage\n\n')
    expect(removeAllRanges).toHaveBeenCalledOnce()
    expect(setPassageSelectionne).toHaveBeenCalledWith(null)
    expect(focusAt).toHaveBeenCalledWith(-1)
  })
})

describe('élément choisi dans le navigateur intégré', () => {
  const element = (captureDataUrl?: string): ElementChoisiNavigateur =>
    ({
      id: 'e1',
      url: 'http://localhost:5173/',
      selecteur: '#menu',
      styles: { police: 'Inter', taille: '12px', couleur: 'red', fond: 'blue', marges: '0' },
      captureDataUrl
    }) as unknown as ElementChoisiNavigateur

  function inserer(capture?: string): { addFiles: PassageCtx['addFiles']; pose: unknown[] } {
    const addFiles = vi.fn<PassageCtx['addFiles']>().mockResolvedValue()
    const setDraftInput = vi.fn()
    insererElementChoisi(
      fauxCtx<PassageCtx>({
        addFiles,
        composerDraftKeyRef: { current: 'conv-1' },
        composerRef: composer,
        setDraftInput,
        texteDuComposer: () => 'avant'
      }),
      element(capture)
    )
    return { addFiles, pose: setDraftInput.mock.calls[0] }
  }

  it('ajoute son texte au brouillon ; sans capture, aucune pièce jointe', () => {
    const { addFiles, pose } = inserer()
    expect(pose).toEqual(['conv-1', expect.stringMatching(/^avant\n\n[\s\S]*#menu/)])
    expect(addFiles).not.toHaveBeenCalled()
    expect(focusAt).toHaveBeenCalledWith(-1)
  })

  it('joint sa capture, reconnue par son nom', () => {
    const { addFiles } = inserer(`data:image/png;base64,${btoa('image')}`)
    const [images, cible, cle] = vi.mocked(addFiles).mock.calls[0]
    expect(images).toHaveLength(1)
    expect(cible).toBeUndefined()
    expect(cle!({ name: 'e1.png', size: 5 })).toBe('e1.png')
  })
})

describe('cliquer un lien du fil', () => {
  function cliquer(
    over: Partial<React.MouseEvent<HTMLElement>> = {},
    ctx: Partial<PassageCtx> = {},
    href = 'http://localhost:5173/page'
  ): { ouvrir: PassageCtx['ouvrirDansLeNavigateur']; empeche: () => void } {
    document.body.innerHTML = `<a href="${href}"><b>page</b></a>`
    const ouvrir = vi.fn<PassageCtx['ouvrirDansLeNavigateur']>().mockResolvedValue()
    const empeche = vi.fn()
    surClicLienDuFil(
      fauxCtx<PassageCtx>({
        activeRef: { current: 'conv-1' },
        ouvrirDansLeNavigateur: ouvrir,
        ...ctx
      }),
      {
        defaultPrevented: false,
        button: 0,
        ctrlKey: false,
        shiftKey: false,
        metaKey: false,
        target: document.querySelector('b'),
        preventDefault: empeche,
        ...over
      } as unknown as React.MouseEvent<HTMLElement>
    )
    return { ouvrir, empeche }
  }
  beforeEach(() => poserPont({ navigateur: {} }))

  it('un lien local s’ouvre dans le panneau du fil, pas ailleurs', () => {
    const { ouvrir, empeche } = cliquer()
    expect(ouvrir).toHaveBeenCalledWith('conv-1', 'http://localhost:5173/page')
    expect(empeche).toHaveBeenCalledOnce()
  })

  it.each([
    ['déjà traité', { defaultPrevented: true }],
    ['au clic du milieu', { button: 1 }],
    ['avec Ctrl', { ctrlKey: true }],
    ['avec Maj', { shiftKey: true }],
    ['avec Cmd', { metaKey: true }],
    ['hors d’un élément', { target: null as never }]
  ])('un clic %s garde son chemin', (_cas, over) => {
    const { ouvrir, empeche } = cliquer(over)
    expect(ouvrir).not.toHaveBeenCalled()
    expect(empeche).not.toHaveBeenCalled()
  })

  it('rien non plus hors d’un lien, sans fil ouvert ou sans navigateur intégré', () => {
    expect(cliquer({ target: document.body }).ouvrir).not.toHaveBeenCalled()
    expect(cliquer({}, { activeRef: { current: null } }).ouvrir).not.toHaveBeenCalled()
    poserPont({})
    expect(cliquer().ouvrir).not.toHaveBeenCalled()
  })

  it('un lien du web ne s’ouvre ici que si le réglage est actif', () => {
    const web = 'https://example.org/'
    expect(cliquer({}, {}, web).ouvrir).not.toHaveBeenCalled()
    const reglages = (ici: boolean): Partial<PassageCtx> => ({
      reglagesNavigateurRef: { current: { ouvrirLiensDuChatIci: ici } as never }
    })
    expect(cliquer({}, reglages(false), web).ouvrir).not.toHaveBeenCalled()
    expect(cliquer({}, reglages(true), web).ouvrir).toHaveBeenCalledWith('conv-1', web)
  })
})

describe('ouvrir une adresse dans le navigateur intégré', () => {
  const adresse = 'http://localhost:5173/'
  function pont(onglets: unknown[] | Error): Record<string, ReturnType<typeof vi.fn>> {
    const navigateur = {
      etat: vi.fn(async () => {
        if (onglets instanceof Error) throw onglets
        return { onglets }
      }),
      activerOnglet: vi.fn(async () => {}),
      ouvrir: vi.fn(async () => {})
    }
    poserPont({ navigateur })
    return navigateur
  }
  const contexte = (): PassageCtx =>
    fauxCtx<PassageCtx>({ composerDraftKeyRef: { current: 'brouillon' } })

  it('reprend l’onglet déjà ouvert sur cette adresse, et montre le panneau', async () => {
    const api = pont([
      { id: 'o1', url: 'http://localhost/' },
      { id: 'o2', url: adresse }
    ])
    const ctx = contexte()
    await ouvrirDansLeNavigateur(ctx, 'conv-1', adresse)
    expect(api.activerOnglet).toHaveBeenCalledWith('o2')
    expect(api.ouvrir).not.toHaveBeenCalled()
    expect(vi.mocked(ctx.setPanneaux).mock.calls[0][0]({})).toEqual({ 'conv-1': 'navigateur' })
    expect(ctx.setDraftError).not.toHaveBeenCalled()
  })

  it('ouvre un onglet neuf pour une adresse nouvelle', async () => {
    const api = pont([{ id: 'o1', url: 'http://localhost/' }])
    await ouvrirDansLeNavigateur(contexte(), 'conv-1', adresse)
    expect(api.ouvrir).toHaveBeenCalledWith('conv-1', adresse)
    expect(api.activerOnglet).not.toHaveBeenCalled()
  })

  it('un refus se lit sous la saisie', async () => {
    pont(new Error('Trop d’onglets'))
    const ctx = contexte()
    await ouvrirDansLeNavigateur(ctx, 'conv-1', adresse)
    expect(ctx.setDraftError).toHaveBeenCalledWith('brouillon', 'Trop d’onglets')
  })

  it('sans navigateur intégré, rien ne s’ouvre', async () => {
    poserPont({})
    const ctx = contexte()
    await ouvrirDansLeNavigateur(ctx, 'conv-1', adresse)
    expect(ctx.setPanneaux).not.toHaveBeenCalled()
  })
})

describe('l’élément désigné par Alt+clic', () => {
  const setInput = vi.fn()
  const focusFenetre = vi.fn()
  beforeEach(() => {
    setInput.mockClear()
    focusFenetre.mockClear()
  })
  function recevoir(cible: Partial<ElementCible>, over: Partial<PassageCtx> = {}): PassageCtx {
    const ctx = fauxCtx<PassageCtx>({
      addFiles: vi.fn<PassageCtx['addFiles']>().mockResolvedValue(),
      brouillonVisible: () => 'visible',
      composerRef: composer,
      composersMosaiqueRef: { current: new Map() },
      convViewMode: 'list',
      getComposerDraft: () => ({ input: 'avant', conseil: undefined }) as never,
      ...over
    })
    recevoirElementCible(ctx, { texte: '[bouton]', ...cible } as ElementCible)
    return ctx
  }
  const fenetres = (): Partial<PassageCtx> => ({
    convViewMode: 'mosaic',
    composersMosaiqueRef: {
      current: new Map([['conv-2', { setInput, focusAt: focusFenetre } as never]])
    }
  })

  it('s’ajoute au brouillon visible, sans changer de vue', () => {
    const ctx = recevoir({})
    expect(ctx.setDraftInput).toHaveBeenCalledWith('visible', 'avant\n\n[bouton]')
    expect(ctx.setConvViewMode).not.toHaveBeenCalled()
    expect(ctx.addFiles).not.toHaveBeenCalled()
    expect(focusAt).toHaveBeenCalledWith(-1)
  })

  it('redésigné, il n’est pas redit', () => {
    const ctx = recevoir({}, { getComposerDraft: () => ({ input: 'voir [bouton]' }) as never })
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })

  it('désigné dans une fenêtre de mosaïque, il va dans SA saisie', () => {
    const ctx = recevoir({ fenetre: 'conv-2' }, fenetres())
    expect(ctx.setDraftInput).toHaveBeenCalledWith('conv-2', 'avant\n\n[bouton]')
    expect(setInput).toHaveBeenCalledWith('avant\n\n[bouton]', undefined)
    expect(ctx.setConvViewMode).not.toHaveBeenCalled()
    expect(focusFenetre).toHaveBeenCalledWith(-1)
    expect(focusAt).not.toHaveBeenCalled()
  })

  it('une mosaïque sans fenêtre repasse à la liste, seule vue où le texte se voit', () => {
    const ctx = recevoir({}, { convViewMode: 'mosaic' })
    expect(ctx.setConvViewMode).toHaveBeenCalledWith('list')
  })

  it('son image est jointe au même brouillon, reconnue par son nom', () => {
    const image = new File(['x'], 'bouton.png')
    const ctx = recevoir({ image })
    const [images, cible, cle] = vi.mocked(ctx.addFiles).mock.calls[0]
    expect([images, cible]).toEqual([[image], 'visible'])
    expect(cle!(image)).toBe('bouton.png')
  })
})

describe('la barre du passage se ferme', () => {
  const passage = { fil: 'conv-1', texte: 'x', gauche: 0, haut: 40 }
  function ouvrir(): { ouverte: () => boolean; fil: HTMLDivElement; demonter: () => void } {
    const fil = document.createElement('div')
    const scrollRef = { current: fil }
    const crochet = monterCrochet(() => usePassageSelectionne({ scrollRef }))
    act(() => crochet.lire().setPassageSelectionne(passage))
    return {
      ouverte: () => crochet.lire().passageSelectionne !== null,
      fil,
      demonter: crochet.demonter
    }
  }
  const selection = (isCollapsed: boolean | null): void => {
    vi.spyOn(window, 'getSelection').mockReturnValue(
      isCollapsed === null ? null : ({ isCollapsed } as Selection)
    )
    act(() => void document.dispatchEvent(new Event('selectionchange')))
  }

  it('quand la sélection se vide, pas quand elle change', () => {
    const barre = ouvrir()
    selection(false)
    expect(barre.ouverte()).toBe(true)
    selection(true)
    expect(barre.ouverte()).toBe(false)
    barre.demonter()
  })

  it('sur Échap, pas sur une autre touche', () => {
    const barre = ouvrir()
    const touche = (key: string): void =>
      act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key })))
    touche('a')
    expect(barre.ouverte()).toBe(true)
    touche('Escape')
    expect(barre.ouverte()).toBe(false)
    barre.demonter()
  })

  it('quand le fil défile, et elle n’écoute plus rien une fois fermée', () => {
    const barre = ouvrir()
    const retireDuFil = vi.spyOn(barre.fil, 'removeEventListener')
    const retire = vi.spyOn(document, 'removeEventListener')
    act(() => void barre.fil.dispatchEvent(new Event('scroll')))
    expect(barre.ouverte()).toBe(false)
    expect(retireDuFil).toHaveBeenCalledWith('scroll', expect.any(Function))
    expect(retire.mock.calls.map(([nom]) => nom)).toEqual(
      expect.arrayContaining(['selectionchange', 'keydown'])
    )
    barre.demonter()
  })
})
