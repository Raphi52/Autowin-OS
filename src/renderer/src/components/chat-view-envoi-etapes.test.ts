// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ancreDeCopie,
  chargeDuTour,
  cloreLeTour,
  enregistrerLEnvoi,
  origineDeLEnvoi,
  preparerEnvoi,
  recevoirLeRefus,
  relancerApresSurcharge,
  rendreLaDemande
} from './chat-view-envoi-etapes'
import { agent, humain, piece } from './chat-view-envoi.harness'
import type { AsstMsg, ChatAttachment, Msg } from './chat-view-types'
import { declarerVueChatMontee } from './vue-chat-montee'

/** Chaque étape jouée SEULE, sans monter l'écran. Leur enchaînement : `chat-view-envoi.ordre.test.ts`. */
const ref = <T>(current: T): { current: T } => ({ current })
const SANS_MENTION = { runs: [], files: [] }
const SURCHARGE = 'API Error: 529 Overloaded'

/** Applique l'écriture d'une étape à la dernière réponse du fil, comme `patchLast` de ChatView. */
const filPatchable = (depart: Partial<AsstMsg> = {}) => {
  const reponse = agent('', { status: 'streaming', done: false, parts: [], ...depart }) as AsstMsg
  return {
    reponse,
    patchLast: (_id: string, ecrire: (m: AsstMsg) => void): void => ecrire(reponse)
  }
}
const erreurs = (m: AsstMsg): string[] =>
  m.parts.flatMap((p) => (p.kind === 'error' ? [`${p.cause} : ${p.message}`] : []))

beforeEach(() => {
  vi.stubGlobal('requestAnimationFrame', (suite: () => void) => queueMicrotask(suite))
  window.localStorage.clear()
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('preparerEnvoi', () => {
  const ctx = (plus = {}) =>
    ({
      activeRef: ref('c1'),
      busy: false,
      busyConversationsRef: ref(new Set<string>()),
      composerDraftKeyRef: ref('c1'),
      composerSelectionGenerationRef: ref(7),
      getComposerDraft: (cle: string) => ({
        input: '',
        attachments: [piece(`${cle}.txt`)],
        error: null
      }),
      sendLocksRef: ref(new Set<string>()),
      ...plus
    }) as never

  it('réserve les pièces du brouillon à l’envoi tapé, jamais à un envoi automatique', () => {
    expect(preparerEnvoi(ctx())?.outgoingAttachments.map((p) => p.name)).toEqual(['c1.txt'])
    expect(preparerEnvoi(ctx(), { keepComposerDraft: true })?.outgoingAttachments).toEqual([])
    const imposees = [piece('rejeu.txt')]
    expect(
      preparerEnvoi(ctx(), { keepComposerDraft: true, piecesJointesImposees: imposees })
        ?.outgoingAttachments
    ).toBe(imposees)
  })

  it('un fil occupé ou verrouillé refuse, sans bloquer les autres', () => {
    const occupe = { busyConversationsRef: ref(new Set(['c2'])) }
    expect(preparerEnvoi(ctx(occupe), { targetConversationId: 'c2' })).toBeNull()
    expect(preparerEnvoi(ctx(occupe))?.sourceConversationId).toBe('c1')
    expect(preparerEnvoi(ctx({ sendLocksRef: ref(new Set(['c1'])) }))).toBeNull()
  })

  it('fil neuf : son verrou est celui du brouillon neuf, et l’écran occupé le retient', () => {
    const neuf = { activeRef: ref(null) }
    expect(preparerEnvoi(ctx(neuf))).toMatchObject({
      sourceConversationId: null,
      sendLockKey: '__new__',
      sendSelectionGeneration: 7
    })
    expect(preparerEnvoi(ctx({ ...neuf, busy: true }))).toBeNull()
  })
})

describe('origine d’un envoi', () => {
  it.each([
    [undefined, undefined],
    [{ automatique: true }, undefined],
    [{ suiteDuModeAuto: true }, 'mode-auto'],
    [{ redemarrage: 'auto' }, 'redemarrage'],
    [{ redemarrage: 'simple', suiteDuModeAuto: true }, 'redemarrage'],
    [{ automatique: true, origineRejouee: 'mode-auto' }, 'mode-auto']
  ] as const)('%j → %s', (options, attendue) => {
    expect(origineDeLEnvoi(options)).toBe(attendue)
  })

  it('une pièce sans texte ne journalise rien, mais remplace l’attente du fil', () => {
    const gestes: string[] = []
    const ctx = {
      annulerRelanceProgrammee: (id: string) => gestes.push(`annule ${id}`),
      autoEtatsRef: ref(new Map()),
      effacerArretAuto: (id: string) => gestes.push(`efface ${id}`),
      journaliserSaisie: () => gestes.push('journal'),
      liveMessagesRef: ref(new Map([['c1', [humain('Relis'), agent('Fait.', { turnId: 't1' })]]])),
      stopDemandeRef: ref(new Set(['c1'])),
      toursAutoRef: ref(new Map([['c1', 4]]))
    }
    enregistrerLEnvoi(ctx as never, 'c1', '')
    expect(gestes).toEqual(['annule c1', 'efface c1'])
    // Un geste humain solde le tour affiché et remet la série à zéro.
    expect(ctx.autoEtatsRef.current.get('c1')).toEqual({ tour: 'tour:t1', prompt: null })
    expect(ctx.toursAutoRef.current.has('c1')).toBe(false)
    expect(ctx.stopDemandeRef.current.size).toBe(0)
  })

  it('une sortie de file ne compte pas un tour et ne remet rien à zéro', () => {
    const ctx = {
      annulerRelanceProgrammee: () => undefined,
      autoEtatsRef: ref(new Map()),
      journaliserSaisie: () => undefined,
      liveMessagesRef: ref(new Map()),
      stopDemandeRef: ref(new Set(['c1'])),
      toursAutoRef: ref(new Map([['c1', 4]]))
    }
    enregistrerLEnvoi(ctx as never, 'c1', 'Suite', { automatique: true })
    expect(ctx.toursAutoRef.current.get('c1')).toBe(4)
    expect(ctx.stopDemandeRef.current.has('c1')).toBe(true)
  })
})

describe('chargeDuTour', () => {
  it('le fil garde le texte tapé, le message transmis porte les cibles désignées', () => {
    const fil = [humain('Relis @run:essai'), agent('')]
    const run = { kind: 'run' as const, id: 'essai', label: 'essai', hint: 'vert' }
    const [envoye] = chargeDuTour(fil, [], { runs: [run], files: [] })
    expect(envoye.content).toBe('Relis @run:essai\n\n[contexte désigné]\n- run essai (vert)')
    expect((fil[0] as { content: string }).content).toBe('Relis @run:essai')
  })

  it('une image passée voyage en miniature, la pièce du message courant en entier', () => {
    const passee = {
      ...humain('Avant'),
      attachments: [{ name: 'a.png', thumbnail: 'data:image/png;base64,AA==' }]
    }
    const courante = [piece('b.txt')] as ChatAttachment[]
    const charge = chargeDuTour(
      [passee as unknown as Msg, agent('Vu.'), humain('Et là ?'), agent('')],
      courante,
      SANS_MENTION
    )
    expect(charge).toHaveLength(3)
    expect(charge[0].attachments?.[0]).toMatchObject({
      name: 'a.png (miniature)',
      content: 'AA=='
    })
    expect(charge[2].attachments).toBe(courante)
  })

  it('seule la suite du mode auto porte sa marque : un message tapé n’attend jamais', () => {
    const fil = [humain('Suite'), agent('')]
    const transmis = (auto?: boolean): object =>
      chargeDuTour(fil, [], SANS_MENTION, undefined, undefined, undefined, auto)[0]
    expect(transmis(true)).toMatchObject({ suiteDuModeAuto: true })
    expect(transmis()).not.toHaveProperty('suiteDuModeAuto')
  })

  it('une réponse passée dit ses actions, ses fichiers et ses erreurs', () => {
    const reponse = agent('', {
      parts: [
        { kind: 'text', text: 'Je regarde.' },
        { kind: 'action', name: 'verify', ok: false },
        { kind: 'artifact', artifact: { name: 'bilan.xlsx' } },
        { kind: 'error', cause: 'turn', message: 'coupé' }
      ]
    })
    const [, transmise] = chargeDuTour(
      [humain('Vas-y'), reponse, humain('Alors ?'), agent('')],
      [],
      SANS_MENTION
    )
    expect(transmise).toEqual({
      role: 'assistant',
      content: 'Je regarde.\n[a exécuté verify (échec)]\n[artefact bilan.xlsx]\n⚠️ coupé'
    })
  })
})

describe('recevoirLeRefus', () => {
  const refus = (res: object, tentatives = 0) => {
    const fil = filPatchable()
    const reprise = recevoirLeRefus(fil, 'c1', { ok: false, ...res }, tentatives, 'm0')
    return { reprise, statut: fil.reponse.status, erreurs: erreurs(fil.reponse) }
  }
  it('dit la cause, et « erreur » quand l’app n’en donne pas', () => {
    expect(refus({ error: 'modèle absent' })).toEqual({
      reprise: null,
      statut: 'failed',
      erreurs: ['turn : modèle absent']
    })
    expect(refus({}).erreurs).toEqual(['turn : erreur'])
  })
  it('un arrêt voulu n’est ni une erreur ni une surcharge à reprendre', () => {
    expect(refus({ cancelled: true, error: SURCHARGE })).toEqual({
      reprise: null,
      statut: 'cancelled',
      erreurs: []
    })
  })
  it('surcharge : annonce la reprise, puis le renoncement au plafond', () => {
    expect(refus({ error: SURCHARGE }).reprise).toEqual({
      tentative: 1,
      attenteMs: 30_000,
      ancre: 'm0'
    })
    const plafond = refus({ error: SURCHARGE }, 3)
    expect(plafond.reprise).toBeNull()
    expect(plafond.erreurs[0]).toContain('3 reprises automatiques')
  })
})

describe('rendreLaDemande', () => {
  it('efface le fil créé pour rien, rend le fil d’origine et la saisie', () => {
    const vivants = new Map<string, Msg[]>([
      ['c1', [humain('optimiste')]],
      ['neuf', [humain('optimiste')]]
    ])
    const gestes: unknown[][] = []
    const noter =
      (nom: string) =>
      (...args: unknown[]): void =>
        void gestes.push([nom, ...args])
    const precedents = [humain('Avant')]
    rendreLaDemande(
      {
        liveMessagesRef: ref(vivants),
        publierFil: noter('fil'),
        setConversationBusy: noter('occupe'),
        setDraftAttachments: noter('pieces'),
        setDraftError: noter('erreur'),
        setDraftInput: noter('saisie')
      } as never,
      { sourceConversationId: 'c1', sendDraftKey: 'c1', outgoingAttachments: [] } as never,
      { value: 'Relis', precedents, convId: 'neuf' },
      'disque plein'
    )
    expect(vivants.get('c1')).toBe(precedents)
    expect(vivants.has('neuf')).toBe(false)
    expect(gestes).toEqual([
      ['occupe', 'c1', false],
      ['occupe', 'neuf', false],
      ['fil', 'c1', precedents],
      ['saisie', 'c1', 'Relis'],
      ['pieces', 'c1', expect.any(Function)],
      ['erreur', 'c1', 'Envoi impossible : disque plein']
    ])
  })
})

describe('cloreLeTour', () => {
  const clore = async (
    depart: Partial<AsstMsg>,
    options: { vivant?: boolean; vueMontee?: boolean; dejaDecidee?: object } = {}
  ) => {
    const affiches: string[] = []
    vi.stubGlobal('api', undefined)
    Object.assign(window, {
      api: {
        pilotChatActive: async () => ({ active: options.vivant === true }),
        markResponseDisplayed: async (_id: string, texte: string) => void affiches.push(texte)
      }
    })
    const fil = filPatchable(depart)
    const occupations: boolean[] = []
    const reprise = await cloreLeTour(
      {
        liveMessagesRef: ref(new Map([['c1', [humain('Relis'), fil.reponse]]])),
        patchLast: fil.patchLast,
        setConversationBusy: (_id: string, oui: boolean) => void occupations.push(oui),
        vueMonteeRef: ref(options.vueMontee !== false)
      } as never,
      'c1',
      (options.dejaDecidee ?? null) as never,
      0,
      'm0'
    )
    return { reprise, affiches, occupations, reponse: fil.reponse }
  }
  const texte = (text: string): AsstMsg['parts'] => [{ kind: 'text', text }]

  it('un tour vivant côté app reste ouvert', async () => {
    const { reponse, occupations } = await clore({}, { vivant: true })
    expect(reponse).toMatchObject({ status: 'streaming', done: false })
    expect(occupations).toEqual([])
  })

  it('une réponse finie mais vide le dit ; une réponse coupée garde son libellé', async () => {
    expect((await clore({ status: 'completed' })).reponse.parts).toEqual([
      { kind: 'text', text: expect.stringMatching(/réponse/i) }
    ])
    expect((await clore({})).reponse).toMatchObject({ status: 'interrupted', parts: [] })
  })

  it('vue remontée pendant le tour : le texte lu est celui de la vue à l’écran', async () => {
    const entier = [humain('Relis'), agent('Début, et toute la suite.')]
    const retirer = declarerVueChatMontee(() => new Map([['c1', entier]]))
    const fini = { status: 'completed', parts: texte('Début') } as Partial<AsstMsg>
    expect((await clore(fini, { vueMontee: false })).affiches).toEqual([
      'Début, et toute la suite.'
    ])
    expect((await clore(fini)).affiches).toEqual(['Début'])
    retirer()
  })

  it('surcharge rendue en texte : reprise ; déjà décidée, elle n’est pas comptée deux fois', async () => {
    const rendue = (): Partial<AsstMsg> => ({ status: 'completed', parts: texte(SURCHARGE) })
    const revelee = await clore(rendue())
    expect(revelee.reprise).toEqual({ tentative: 1, attenteMs: 30_000, ancre: 'm0' })
    expect(erreurs(revelee.reponse)).toHaveLength(1)
    const dejaDecidee = { tentative: 2, attenteMs: 60_000 }
    const connue = await clore(rendue(), { dejaDecidee })
    expect(connue.reprise).toBe(dejaDecidee)
    expect(erreurs(connue.reponse)).toEqual([])
  })
})

describe('relancerApresSurcharge', () => {
  const rejouer = async (api: object, ancre?: string) => {
    vi.useFakeTimers()
    Object.assign(window, { api })
    const send = vi.fn(async () => undefined)
    const loadConv = vi.fn(async () => undefined)
    const fini = relancerApresSurcharge(
      { send, loadConv, setConvs: vi.fn() } as never,
      'c1',
      'Relis',
      [],
      { tentative: 2, attenteMs: 60_000, ancre },
      'mode-auto'
    )
    await vi.advanceTimersByTimeAsync(59_999)
    expect(send).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    await fini
    return send.mock.calls[0] as unknown as [string, { targetConversationId: string }]
  }
  it('rejoue dans la copie, sinon dans le fil d’origine', async () => {
    const copie = {
      conversationsFork: async () => ({ id: 'copie' }),
      conversations: async () => [{ id: 'copie' }]
    }
    expect(await rejouer(copie, 'm0')).toEqual([
      'Relis',
      {
        targetConversationId: 'copie',
        keepComposerDraft: true,
        automatique: true,
        piecesJointesImposees: [],
        origineRejouee: 'mode-auto',
        repriseSurcharge: 2
      }
    ])
    const enPanne = { ...copie, conversationsFork: () => Promise.reject(new Error('disque')) }
    expect((await rejouer(enPanne, 'm0'))[1].targetConversationId).toBe('c1')
    expect((await rejouer({ ...copie, conversations: async () => [] }, 'm0'))[1]).toMatchObject({
      targetConversationId: 'c1'
    })
    expect((await rejouer({}))[1].targetConversationId).toBe('c1')
  })

  it('la copie part du dernier message enregistré avant la demande', () => {
    expect(ancreDeCopie([{ ...humain('Avant'), messageId: 'm1' }, agent('Vu.')])).toBe('m1')
    expect(ancreDeCopie([humain('jamais enregistré')])).toBeUndefined()
  })
})
