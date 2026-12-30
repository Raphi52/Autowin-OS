// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  basculerDansMosaique,
  fermerFenetreMosaique,
  fermerToutesFenetresMosaique,
  newConv,
  nouvelleFenetreMosaique,
  ouvrirDansMosaique,
  ouvrirSeuleDepuisMosaique,
  poserDansFenetreMosaique,
  repeindreLesFenetresVides,
  signalerFils,
  type GestesMosaiqueCtx
} from './chat-view-gestes-mosaique'
import { NEW_DRAFT_KEY, texteFil } from './chat-view-outils'
import type { Conv, Msg } from './chat-view-types'
import { etat, fauxCtx, poserPont } from './chat-view-ctx.test-helpers'

const dire = (texte: string): Msg => ({ role: 'user', content: texte }) as Msg
const images: FrameRequestCallback[] = []
const imageSuivante = (): void => images.splice(0).forEach((fn) => fn(0))

function banc(valeurs: Partial<GestesMosaiqueCtx> = {}, fenetres: string[] = []) {
  const ids = etat(fenetres)
  const fils = etat<Record<string, Msg[]>>({})
  const convs = etat<Conv[]>([])
  const ctx = fauxCtx<GestesMosaiqueCtx>({
    liveMessagesRef: { current: new Map() },
    mosaicIdsRef: { current: [...fenetres] },
    conseilRepris: vi.fn(() => undefined),
    setMosaicIds: ids.poser,
    setMosaicFils: fils.poser,
    setConvs: convs.poser,
    ...valeurs
  })
  return { ctx, ids, fils, convs }
}

beforeEach(() => {
  images.length = 0
  vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => images.push(fn))
})

describe('ouvrir une fenêtre', () => {
  it('montre tout de suite un fil déjà en mémoire, sans relire le disque', async () => {
    const conversation = vi.fn()
    poserPont({ conversation })
    const cache = [dire('vivant')]
    const { ctx, ids, fils } = banc({ liveMessagesRef: { current: new Map([['b', cache]]) } }, [
      'a'
    ])
    await ouvrirDansMosaique(ctx, 'b')
    expect(ids.valeur).toEqual(['a', 'b'])
    expect(ctx.mosaicIdsRef.current).toEqual(['a', 'b'])
    expect(fils.valeur.b).toBe(cache)
    expect(conversation).not.toHaveBeenCalled()
  })

  it('une mémoire vide se relit sur disque, et le fil lu y est gardé', async () => {
    poserPont({ conversation: vi.fn(async () => ({ messages: [dire('stocké')] })) })
    const { ctx, ids, fils } = banc({ liveMessagesRef: { current: new Map([['b', []]]) } }, ['b'])
    await ouvrirDansMosaique(ctx, 'b')
    expect(ids.valeur).toEqual(['b'])
    expect(ctx.mosaicIdsRef.current).toEqual(['b'])
    expect(fils.valeur.b).toMatchObject([{ role: 'user', content: 'stocké' }])
    expect(ctx.liveMessagesRef.current.get('b')).toBe(fils.valeur.b)
    expect(ctx.reprendreConseil).toHaveBeenCalledWith('b')
  })

  it('un fil inconnu du disque ouvre une fenêtre vide', async () => {
    poserPont({ conversation: vi.fn(async () => null) })
    const { ctx, fils } = banc()
    await ouvrirDansMosaique(ctx, 'b')
    expect(fils.valeur.b).toEqual([])
  })

  it('un fil rempli pendant la lecture gagne sur le disque', async () => {
    const vivant = [dire('direct')]
    const memoire = new Map<string, Msg[]>()
    poserPont({
      conversation: vi.fn(async () => {
        memoire.set('b', vivant)
        return { messages: [dire('vieux')] }
      })
    })
    const { ctx, fils } = banc({ liveMessagesRef: { current: memoire } })
    await ouvrirDansMosaique(ctx, 'b')
    expect(fils.valeur.b).toBe(vivant)
  })

  it('lecture en panne : montre ce que la mémoire a reçu, sinon rien', async () => {
    const vivant = [dire('direct')]
    const memoire = new Map<string, Msg[]>()
    poserPont({
      conversation: vi.fn(async (id: string) => {
        if (id === 'b') memoire.set('b', vivant)
        throw new Error('verrou')
      })
    })
    const { ctx, fils } = banc({ liveMessagesRef: { current: memoire } })
    await ouvrirDansMosaique(ctx, 'b')
    await ouvrirDansMosaique(ctx, 'c')
    expect(fils.valeur).toEqual({ b: vivant, c: [] })
    expect(ctx.reprendreConseil).toHaveBeenCalledWith('c')
  })

  const stocke = (tentative: string): unknown => ({
    messages: [
      { role: 'assistant', content: 'x', parts: [], runtime: { tentativeCouncil: tentative } }
    ]
  })

  it('un conseil clos pendant la lecture fait relire le fil', async () => {
    const conversation = vi.fn(async () => stocke('t1'))
    poserPont({ conversation })
    const conseilRepris = vi.fn().mockReturnValueOnce('t1').mockReturnValue(undefined)
    await ouvrirDansMosaique(banc({ conseilRepris }).ctx, 'b')
    expect(conversation).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['toujours en cours', ['t1', 't1'], 't1'],
    ['autre tentative sur disque', ['t1', 't2'], 't2']
  ])('un conseil %s ne fait pas relire', async (_n, [avant, apres], surDisque) => {
    const conversation = vi.fn(async () => stocke(surDisque))
    poserPont({ conversation })
    const conseilRepris = vi.fn().mockReturnValueOnce(avant).mockReturnValue(apres)
    await ouvrirDansMosaique(banc({ conseilRepris }).ctx, 'b')
    expect(conversation).toHaveBeenCalledOnce()
  })
})

describe('nouvelle fenêtre', () => {
  const creee = { id: 'n', title: 'Nouvelle conversation' }
  const reglages = (dossier: string | null = null): Partial<GestesMosaiqueCtx> => ({
    refreshRuntimeIdentity: vi.fn(async () => ({ provider: 'claude' })) as never,
    choixDeCreationDuFil: vi.fn(() => ({ modeleChoisi: { provider: 'claude' } })) as never,
    poserModeleArme: vi.fn(async (_c, choix) => choix),
    dossierNouveauFilRef: { current: dossier }
  })

  it('crée le fil avec ses choix, le range et l’ouvre avec son brouillon', async () => {
    const conversationsCreate = vi.fn(async () => creee)
    const conversationsSetProject = vi.fn(async () => undefined)
    poserPont({ conversationsCreate, conversationsSetProject })
    const { ctx, convs } = banc(reglages('C:/projet'))
    convs.poser([{ id: 'a' } as Conv])
    await nouvelleFenetreMosaique(ctx, 'à dire')
    expect(conversationsCreate).toHaveBeenCalledWith({
      title: 'Nouvelle conversation',
      category: 'claude',
      provider: 'claude',
      modeleChoisi: { provider: 'claude' }
    })
    expect(conversationsSetProject).toHaveBeenCalledWith('n', 'C:/projet')
    expect(ctx.poserModeleArme).toHaveBeenCalledWith(creee, {
      modeleChoisi: { provider: 'claude' }
    })
    expect(ctx.poserCompteArme).toHaveBeenCalledWith('n')
    expect(convs.valeur).toMatchObject([
      { id: 'n', projectPath: 'C:/projet', modeleChoisi: { provider: 'claude' }, messages: [] },
      { id: 'a' }
    ])
    expect(ctx.liveMessagesRef.current.get('n')).toEqual([])
    expect(ctx.ouvrirDansMosaique).toHaveBeenCalledWith('n')
    expect(ctx.poserDansFenetreMosaique).toHaveBeenCalledWith('n', 'à dire')
  })

  it('déjà dans la liste : la complète sans doubler, et sans toucher aux autres', async () => {
    const conversationsSetProject = vi.fn()
    poserPont({ conversationsCreate: vi.fn(async () => creee), conversationsSetProject })
    const { ctx, convs } = banc({
      ...reglages(),
      poserModeleArme: vi.fn(async () => ({
        modeleChoisi: { provider: 'claude' },
        modeleSousAgents: { provider: 'codex' }
      })) as never
    })
    convs.poser([{ id: 'n' }, { id: 'a' }] as Conv[])
    await nouvelleFenetreMosaique(ctx)
    expect(convs.valeur).toEqual([
      { id: 'n', modeleChoisi: { provider: 'claude' }, modeleSousAgents: { provider: 'codex' } },
      { id: 'a' }
    ])
    expect(conversationsSetProject).not.toHaveBeenCalled()
    expect(ctx.poserDansFenetreMosaique).not.toHaveBeenCalled()
  })

  it.each([
    [new Error('modèle inconnu'), 'modèle inconnu'],
    ['brut', 'brut']
  ])('création refusée (%s) : dit pourquoi, n’ouvre rien', async (panne, raison) => {
    poserPont({ conversationsCreate: vi.fn().mockRejectedValue(panne) })
    const { ctx } = banc(reglages())
    await nouvelleFenetreMosaique(ctx)
    const text = texteFil('modele.creationRefusee', { raison })
    expect(ctx.setModelChangeError).toHaveBeenCalledWith(text)
    expect(ctx.setAppNotice).toHaveBeenCalledWith({ text })
    expect(ctx.ouvrirDansMosaique).not.toHaveBeenCalled()
  })
})

describe('poser un brouillon dans une fenêtre', () => {
  it('attend que la saisie soit montée, puis écrit et place le curseur en fin', () => {
    const composersMosaiqueRef = { current: new Map() }
    const { ctx } = banc({ composersMosaiqueRef })
    poserDansFenetreMosaique(ctx, 'b', 'texte')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('b', 'texte')
    imageSuivante()
    const saisie = { setInput: vi.fn(), focusAt: vi.fn() }
    composersMosaiqueRef.current.set('b', saisie)
    imageSuivante()
    expect(saisie.setInput).toHaveBeenCalledExactlyOnceWith('texte')
    expect(saisie.focusAt).toHaveBeenCalledWith(-1)
    expect(images).toHaveLength(0)
  })

  it('abandonne après cinq images', () => {
    poserDansFenetreMosaique(banc({ composersMosaiqueRef: { current: new Map() } }).ctx, 'b', 't')
    let passees = 0
    while (images.length > 0 && passees < 20) {
      imageSuivante()
      passees++
    }
    expect(passees).toBe(5)
  })
})

describe('signaler', () => {
  it('en liste, prépare un fil neuf ; en mosaïque, une fenêtre neuve ; sans fil, rien', () => {
    const liste = banc({
      convViewModeRef: { current: 'list' },
      composerRef: { current: { focusAt: vi.fn() } } as never
    }).ctx
    signalerFils(liste, ['conv-1'])
    imageSuivante()
    expect(liste.newConv).toHaveBeenCalledOnce()
    expect(liste.setDraftInput).toHaveBeenCalledWith(
      NEW_DRAFT_KEY,
      expect.stringContaining('conv-1')
    )
    expect(liste.composerRef.current?.focusAt).toHaveBeenCalledWith(-1)

    const mosaique = banc({ convViewModeRef: { current: 'mosaic' } }).ctx
    signalerFils(mosaique, ['conv-1'])
    expect(mosaique.nouvelleFenetreMosaique).toHaveBeenCalledWith(expect.stringContaining('conv-1'))
    expect(mosaique.newConv).not.toHaveBeenCalled()

    const vide = banc({ convViewModeRef: { current: 'list' } }).ctx
    signalerFils(vide, [])
    expect(vide.newConv).not.toHaveBeenCalled()
  })
})

describe('fermer, basculer, quitter', () => {
  it('le même clic ouvre ou referme', async () => {
    const { ctx } = banc({}, ['a'])
    await basculerDansMosaique(ctx, 'a')
    expect(ctx.fermerFenetreMosaique).toHaveBeenCalledWith('a')
    expect(ctx.ouvrirDansMosaique).not.toHaveBeenCalled()
    await basculerDansMosaique(ctx, 'b')
    expect(ctx.ouvrirDansMosaique).toHaveBeenCalledExactlyOnceWith('b')
  })

  it('fermer une fenêtre garde les autres ; tout fermer vide tout', () => {
    const { ctx, ids, fils } = banc({}, ['a', 'b'])
    fils.poser({ a: [dire('a')], b: [dire('b')] })
    fermerFenetreMosaique(ctx, 'a')
    expect(ids.valeur).toEqual(['b'])
    expect(ctx.mosaicIdsRef.current).toEqual(['b'])
    expect(Object.keys(fils.valeur)).toEqual(['b'])
    fermerToutesFenetresMosaique(ctx)
    expect(ids.valeur).toEqual([])
    expect(ctx.mosaicIdsRef.current).toEqual([])
    expect(fils.valeur).toEqual({})
  })

  it('quitter la mosaïque ouvre le fil seul et demande sa place de lecture', async () => {
    const tours = etat(3)
    const cible = { id: 'a' } as Conv
    const { ctx } = banc({
      convsRef: { current: [cible] },
      setAtterrissageDemande: tours.poser
    })
    await ouvrirSeuleDepuisMosaique(ctx, 'a')
    expect(ctx.setConvViewMode).toHaveBeenCalledWith('list')
    expect(ctx.loadConv).toHaveBeenCalledWith(cible)
    expect(tours.valeur).toBe(4)
    await ouvrirSeuleDepuisMosaique(ctx, 'inconnu')
    expect(ctx.loadConv).toHaveBeenCalledOnce()
  })

  it('un fil neuf vide l’écran et rend caduque l’ouverture en cours', () => {
    const { ctx } = banc({
      activeRef: { current: 'a' },
      loadConversationRequestRef: { current: 4 },
      followTailRef: { current: false }
    })
    newConv(ctx)
    expect(ctx.loadConversationRequestRef.current).toBe(5)
    expect(ctx.resetConvLoad).toHaveBeenCalledOnce()
    expect(ctx.followTailRef.current).toBe(true)
    expect(ctx.activeRef.current).toBeNull()
    expect(ctx.setActiveId).toHaveBeenCalledWith(null)
    expect(ctx.setHasNewActivity).toHaveBeenCalledWith(false)
    expect(ctx.setListeTelOuverte).toHaveBeenCalledWith(false)
    expect(ctx.setMessages).toHaveBeenCalledWith([])
    expect(ctx.switchComposerDraft).toHaveBeenCalledWith(NEW_DRAFT_KEY)
    expect(ctx.refreshRuntimeIdentity).toHaveBeenCalledWith(true)
  })

  it('après un rechargement, relit les seules fenêtres sans fil', () => {
    const { ctx } = banc()
    repeindreLesFenetresVides(ctx, ['a', 'b'], { a: [] })
    expect(ctx.ouvrirDansMosaique).toHaveBeenCalledExactlyOnceWith('b')
  })
})
