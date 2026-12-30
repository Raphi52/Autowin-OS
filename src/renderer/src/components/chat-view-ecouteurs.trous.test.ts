// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ecouterOuvertureDeConversation,
  ecouterPrefillEtBrainwash,
  type EcouteursCtx
} from './chat-view-ecouteurs'
import { etat, fauxCtx, suites } from './chat-view-ctx.test-helpers'
import { NEW_DRAFT_KEY } from './chat-view-outils'
import { installerRelaisPrefill } from './relais-prefill'
import type { Conv, Msg } from './chat-view-types'

const fil = (id: string): Conv => ({ id, title: id }) as Conv
const emettre = (nom: string, detail: unknown): boolean =>
  window.dispatchEvent(new CustomEvent(nom, { detail, cancelable: true }))
const prefill = (detail: unknown): boolean => emettre('autowin:prefill-conversation', detail)
const ouvrir = (detail: unknown): boolean => emettre('autowin:open-conversation', detail)

/** Le chat ouvert sur « A » ; `neufs` : ce que la relecture de la liste apporte. */
function banc(options: { vue?: 'list' | 'mosaic'; neufs?: string[] } = {}): {
  ctx: EcouteursCtx
  actif: { valeur: string | null }
  messages: { valeur: Msg[] }
  focus: ReturnType<typeof vi.fn>
} {
  const actif = etat<string | null>('A')
  const messages = etat<Msg[]>([{ role: 'user', content: 'ancien fil' } as Msg])
  const convsRef = { current: [fil('A'), fil('B')] }
  const focus = vi.fn()
  const ctx = fauxCtx<EcouteursCtx>({
    activeRef: { current: 'A' },
    convsRef,
    convViewModeRef: { current: options.vue ?? 'list' },
    composerRef: { current: { focus } as never },
    refreshConvs: vi.fn(async () => {
      convsRef.current = [...convsRef.current, ...(options.neufs ?? []).map(fil)]
    }),
    ouvrirDansMosaique: vi.fn(async () => undefined),
    setActiveId: actif.poser,
    setMessages: messages.poser
  })
  return { ctx, actif, messages, focus }
}

let retirer: Array<() => void> = []
beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (suite: () => void) => (suite(), 1))
})
afterEach(() => {
  for (const geste of retirer) geste()
  retirer = []
  vi.unstubAllGlobals()
})
const ecouter = (ctx: EcouteursCtx): void => {
  retirer.push(ecouterPrefillEtBrainwash(ctx), ecouterOuvertureDeConversation(ctx))
}

describe('demande venue d’un autre écran (pré-remplissage)', () => {
  it('un fil déjà en liste s’ouvre, sans relire la liste ni vider l’écran', () => {
    const { ctx, messages } = banc()
    ecouter(ctx)
    prefill({ conversationId: 'B' })
    expect(ctx.loadConv).toHaveBeenCalledWith(fil('B'))
    expect(ctx.refreshConvs).not.toHaveBeenCalled()
    expect(messages.valeur).toHaveLength(1)
    // Une simple sélection ne touche pas à la saisie.
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
  })

  it('un fil créé à l’instant : l’écran quitte l’ancien fil, la liste est relue, puis le fil chargé', async () => {
    const { ctx, actif, messages } = banc({ neufs: ['N'] })
    ecouter(ctx)
    prefill({ conversationId: 'N' })
    expect(actif.valeur).toBe('N')
    expect(ctx.activeRef.current).toBe('N')
    expect(messages.valeur).toEqual([])
    await suites()
    expect(ctx.loadConv).toHaveBeenCalledWith(fil('N'))
  })

  it.each([
    ['l’utilisateur est parti ailleurs entre-temps', ['N'], 'A'],
    ['le fil reste introuvable', [], 'N']
  ])('%s : rien n’est chargé par-dessus', async (_cas, neufs, ouSuisJe) => {
    const { ctx } = banc({ neufs })
    ecouter(ctx)
    prefill({ conversationId: 'N' })
    ctx.activeRef.current = ouSuisJe
    await suites()
    expect(ctx.loadConv).not.toHaveBeenCalled()
  })

  it('le texte se dépose dans la saisie du fil visé, curseur dedans, rien n’est envoyé', () => {
    const { ctx, focus } = banc()
    ecouter(ctx)
    prefill({ conversationId: 'B', prompt: 'Traite le ticket' })
    expect(ctx.switchComposerDraft).toHaveBeenCalledWith('B')
    expect(ctx.setDraftInput).toHaveBeenCalledWith('B', 'Traite le ticket')
    expect(focus).toHaveBeenCalledOnce()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('sans fil, le texte va au brouillon neuf ; « envoyer » part tout de suite', () => {
    const { ctx, focus } = banc()
    ecouter(ctx)
    prefill({ prompt: 'Bonjour', send: true })
    expect(ctx.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, 'Bonjour')
    expect(ctx.send).toHaveBeenCalledWith('Bonjour', { targetConversationId: undefined })
    expect(focus).not.toHaveBeenCalled()
    expect(ctx.loadConv).not.toHaveBeenCalled()
  })

  it.each([[undefined], [{}], [{ send: true }]])('une demande vide (%j) ne fait rien', (detail) => {
    const { ctx } = banc()
    ecouter(ctx)
    prefill(detail)
    for (const geste of [ctx.loadConv, ctx.setDraftInput, ctx.send, ctx.switchComposerDraft])
      expect(geste).not.toHaveBeenCalled()
  })

  it('en mosaïque : la fenêtre s’ouvre, puis le texte y est posé ou envoyé ; le fil unique ne bouge pas', async () => {
    for (const envoyer of [false, true]) {
      const { ctx } = banc({ vue: 'mosaic' })
      const fin = ecouterPrefillEtBrainwash(ctx)
      prefill({ conversationId: 'B', prompt: 'Répare', send: envoyer })
      await suites()
      expect(ctx.refreshConvs).not.toHaveBeenCalled()
      expect(ctx.ouvrirDansMosaique).toHaveBeenCalledWith('B')
      expect(ctx.loadConv).not.toHaveBeenCalled()
      if (envoyer) {
        expect(ctx.setDraftInput).toHaveBeenCalledWith('B', 'Répare')
        expect(ctx.send).toHaveBeenCalledWith('Répare', { targetConversationId: 'B' })
        expect(ctx.poserDansFenetreMosaique).not.toHaveBeenCalled()
      } else {
        expect(ctx.poserDansFenetreMosaique).toHaveBeenCalledWith('B', 'Répare')
        expect(ctx.send).not.toHaveBeenCalled()
      }
      fin()
    }
  })

  it('en mosaïque, un fil neuf est d’abord relu ; sans texte, la fenêtre s’ouvre et rien d’autre', async () => {
    const { ctx } = banc({ vue: 'mosaic', neufs: ['N'] })
    ecouter(ctx)
    prefill({ conversationId: 'N', send: true })
    await suites()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
    expect(ctx.ouvrirDansMosaique).toHaveBeenCalledWith('N')
    expect(ctx.poserDansFenetreMosaique).not.toHaveBeenCalled()
    expect(ctx.send).not.toHaveBeenCalled()
  })

  it('une demande émise avant l’affichage du chat est servie une fois ; retiré, il n’écoute plus', () => {
    const relais = installerRelaisPrefill()
    retirer.push(relais)
    prefill({ prompt: 'en avance' })
    const { ctx } = banc()
    const fin = ecouterPrefillEtBrainwash(ctx)
    expect(ctx.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, 'en avance')
    fin()
    vi.mocked(ctx.setDraftInput).mockClear()
    prefill({ prompt: 'chat fermé' })
    emettre('autowin:brainwash', { prompt: 'chat fermé' })
    expect(ctx.setDraftInput).not.toHaveBeenCalled()
    // Le chat fermé a rendu la main au relais : la demande attend le prochain affichage.
    const suivant = banc().ctx
    retirer.push(ecouterPrefillEtBrainwash(suivant))
    expect(suivant.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, 'chat fermé')
  })

  it('« nettoyer un Brain » : fil neuf, texte posé, curseur dedans', () => {
    const { ctx, focus } = banc()
    ecouter(ctx)
    emettre('autowin:brainwash', {})
    expect(ctx.newConv).not.toHaveBeenCalled()
    emettre('autowin:brainwash', { prompt: 'Nettoie' })
    expect(ctx.newConv).toHaveBeenCalledOnce()
    expect(ctx.setDraftInput).toHaveBeenCalledWith(NEW_DRAFT_KEY, 'Nettoie')
    expect(focus).toHaveBeenCalledOnce()
  })
})

describe('ouvrir un fil depuis un autre écran', () => {
  it.each([
    ['identifiant nu', 'B'],
    ['objet', { conversationId: 'B' }]
  ])('%s : la demande est reçue, le fil chargé et ses fiches relues', async (_forme, detail) => {
    const { ctx } = banc()
    ecouter(ctx)
    expect(ouvrir(detail)).toBe(false)
    await suites()
    expect(ctx.refreshConvs).not.toHaveBeenCalled()
    expect(ctx.loadConv).toHaveBeenCalledWith(fil('B'))
    expect(ctx.refreshFiches).toHaveBeenCalledOnce()
    expect(ctx.ouvrirDansMosaique).not.toHaveBeenCalled()
    expect(ctx.replayTurnJournal).not.toHaveBeenCalled()
  })

  it('un fil neuf est d’abord relu ; en mosaïque sa fenêtre s’ouvre ; son tour est rejoué', async () => {
    const { ctx } = banc({ vue: 'mosaic', neufs: ['N'] })
    ecouter(ctx)
    ouvrir({ conversationId: 'N', turnId: 't1' })
    await suites()
    expect(ctx.refreshConvs).toHaveBeenCalledOnce()
    expect(ctx.loadConv).toHaveBeenCalledWith(fil('N'))
    expect(ctx.ouvrirDansMosaique).toHaveBeenCalledWith('N')
    expect(ctx.replayTurnJournal).toHaveBeenCalledWith('N', 't1')
  })

  it('un fil introuvable n’ouvre rien ; une demande sans fil n’est pas prise', async () => {
    const { ctx } = banc({ vue: 'mosaic' })
    ecouter(ctx)
    ouvrir('absent')
    await suites()
    for (const geste of [ctx.loadConv, ctx.ouvrirDansMosaique, ctx.refreshFiches])
      expect(geste).not.toHaveBeenCalled()
    expect(ouvrir(undefined)).toBe(true)
    expect(ouvrir({ turnId: 't1' })).toBe(true)
    expect(ctx.replayTurnJournal).not.toHaveBeenCalled()
  })

  it('retiré, il n’écoute plus', () => {
    const { ctx } = banc()
    ecouterOuvertureDeConversation(ctx)()
    expect(ouvrir('B')).toBe(true)
  })
})
