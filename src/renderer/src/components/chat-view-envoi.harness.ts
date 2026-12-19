import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import { useToursEtEnvoi, type ToursEtEnvoiCtx } from './chat-view-envoi'
import type { ChatAttachment, ComposerDraft, Msg, QueuedDirective } from './chat-view-types'

/**
 * Le banc de l'envoi : il joue `useToursEtEnvoi` SEUL, avec des dépendances factices, et note dans
 * l'ordre chaque appel, chaque écriture partagée et chaque pose d'effet. Les suites `ChatView.*`
 * montent tout l'écran : elles voient le résultat, jamais un ordre qui change entre deux gestes.
 */
export type Api = Record<string, (...args: never[]) => unknown>

const court = (texte: string): string =>
  JSON.stringify(texte.length > 70 ? `${texte.slice(0, 70)}…` : texte)

function resume(valeur: unknown): string {
  if (typeof valeur === 'function') return 'fn'
  if (typeof valeur === 'string') return court(valeur)
  if (Array.isArray(valeur)) return `[${valeur.map(resume).join(', ')}]`
  if (valeur instanceof Set) return `Set${resume([...valeur])}`
  if (!valeur || typeof valeur !== 'object') return String(valeur)
  const v = valeur as Record<string, unknown>
  if (v.role === 'user')
    return `U:${court(String(v.content))}${v.automatique ? '(auto)' : ''}${resumePieces(v.attachments)}`
  if (v.role === 'assistant')
    return `A:${v.status ?? 'sans-statut'}${v.done ? '/fini' : ''}${resumeParties(v)}`
  const cles = Object.entries(v).filter(([, x]) => x !== undefined)
  return `{${cles.map(([c, x]) => `${c}: ${/^(ts|.*At)$/.test(c) ? '…' : resume(x)}`).join(', ')}}`
}
const resumePieces = (pieces: unknown): string =>
  Array.isArray(pieces) && pieces.length
    ? `+${pieces.map((p: { name: string; content?: string }) => p.name + (p.content ? '*' : '')).join('+')}`
    : ''
const resumeParties = (m: Record<string, unknown>): string =>
  Array.isArray(m.parts) && m.parts.length
    ? ` ${m.parts.map((p: Record<string, unknown>) => `${p.kind}=${court(String(p.text ?? p.message ?? p.name))}`).join('|')}`
    : m.content
      ? ` ${court(String(m.content))}`
      : ''

export const humain = (content: string): Msg => ({ role: 'user', content }) as Msg
export const agent = (texte: string, plus: Record<string, unknown> = {}): Msg =>
  ({
    role: 'assistant',
    status: 'completed',
    done: true,
    parts: [{ kind: 'text', text: texte }],
    ...plus
  }) as unknown as Msg
export const piece = (name: string): ChatAttachment =>
  ({ name, mimeType: 'text/plain', size: 3, kind: 'text', content: 'abc' }) as ChatAttachment

/** Ce qu'un scénario peut régler ; tout le reste a une valeur neutre. */
export interface Reglage {
  actif?: string | null
  fils?: Record<string, Msg[]>
  occupes?: string[]
  armes?: string[]
  saisie?: string
  pieces?: ChatAttachment[]
  files?: Record<string, QueuedDirective[]>
  api?: Api
  ctx?: Partial<ToursEtEnvoiCtx>
}

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
export function monterLeBanc(reglage: Reglage = {}) {
  const trace: string[] = []
  const note = (nom: string, ...args: unknown[]): void => {
    while (args.length && args.at(-1) === undefined) args.pop()
    trace.push(`${nom}(${args.map(resume).join(', ')})`)
  }
  /** Une fonction factice : son appel se note, puis elle fait son vrai effet sur l'état du banc. */
  const geste =
    <A extends unknown[], R>(nom: string, effet?: (...args: A) => R) =>
    (...args: A): R => {
      note(nom, ...args)
      return effet?.(...args) as R
    }
  const ref = <T>(nom: string, initial: T): { current: T } => {
    let valeur = initial
    return {
      get current() {
        return valeur
      },
      set current(suivante: T) {
        note(`${nom} =`, suivante)
        valeur = suivante
      }
    }
  }
  class Ensemble extends Set<string> {
    constructor(
      private nom: string,
      valeurs: string[] = []
    ) {
      super()
      for (const v of valeurs) super.add(v)
    }
    add(v: string): this {
      if (this.nom) note(`${this.nom}.add`, v)
      return super.add(v)
    }
    delete(v: string): boolean {
      const la = super.delete(v)
      note(`${this.nom}.delete`, v, la)
      return la
    }
  }
  class Table<V> extends Map<string, V> {
    constructor(
      private nom: string,
      valeurs: Record<string, V> = {}
    ) {
      super()
      for (const [c, v] of Object.entries(valeurs)) super.set(c, v)
    }
    set(c: string, v: V): this {
      if (this.nom) note(`${this.nom}.set`, c, v)
      return super.set(c, v)
    }
    delete(c: string): boolean {
      const la = super.delete(c)
      note(`${this.nom}.delete`, c, la)
      return la
    }
  }

  const actif = reglage.actif === undefined ? 'c1' : reglage.actif
  const fils = reglage.fils ?? { c1: [] }
  const vivants = new Table<Msg[]>('fils', fils)
  const file = new Table<QueuedDirective[]>('', reglage.files ?? {})
  const occupes = new Set(reglage.occupes ?? [])
  const armes = new Set(reglage.armes ?? [])
  const brouillons = new Map<string, ComposerDraft>()
  const cleSaisie = actif ?? '__nouveau__'
  brouillons.set(cleSaisie, {
    input: reglage.saisie ?? '',
    attachments: reglage.pieces ?? [],
    error: null
  })
  const brouillon = (cle: string): ComposerDraft =>
    brouillons.get(cle) ?? { input: '', attachments: [], error: null }
  const convs = Object.keys(fils).map((id) => ({ id, title: id, provider: 'claude', category: '' }))

  const api: Api = {
    modelQuotas: () => new Promise(() => undefined),
    pilotChat: async () => ({ ok: true }),
    pilotChatActive: async () => ({ active: false }),
    cancelPilotChat: async () => ({ ok: true }),
    markResponseDisplayed: async () => undefined,
    conversations: async () => convs,
    conversation: async (id: string) => ({ id, messages: [] }),
    conversationsCreate: async () => ({ id: 'neuf' }),
    conversationsSetProject: async () => undefined,
    conversationsFork: async () => ({ id: 'copie' }),
    conversationsRename: async () => undefined,
    injectDirective: async () => ({ ok: true, messageId: 'm1' }),
    plansDeLots: async () => ({ ok: true }),
    repriseEnAttente: async () => null,
    providerLogin: async () => undefined,
    ...(reglage.api as Record<string, never>)
  }
  const apiNotee = Object.fromEntries(
    Object.entries(api).map(([nom, fn]) => [nom, fn && geste(`api.${nom}`, fn as never)])
  )
  ;(window as unknown as { api: unknown }).api = apiNotee

  const ctx = {
    activeId: actif,
    activeRef: ref('activeRef', actif),
    adopterPanneauDuFilNeuf: geste('adopterPanneauDuFilNeuf'),
    annulerEnvoiEnAttente: geste('annulerEnvoiEnAttente'),
    annulerRelanceProgrammee: geste('annulerRelanceProgrammee', (id: string) => {
      const p = ctx.autoProgrammeesRef.current.get(id)
      if (p) window.clearTimeout(p.minuteur)
      ctx.autoProgrammeesRef.current.delete(id)
    }),
    autoActif: actif !== null && armes.has(actif),
    autoAllumageManuelRef: ref('autoAllumageManuelRef', false),
    autoArmePour: (id: string | null | undefined) => !!id && armes.has(id),
    autoConvs: armes,
    autoDiffereesRef: { current: new Table<number>('differees') },
    autoEssaisRef: { current: new Table<number>('essais') },
    autoEtatsRef: { current: new Map() },
    autoFilAmorceRef: ref('autoFilAmorceRef', null as string | null),
    autoNouveauFilRef: ref('autoNouveauFilRef', false),
    autoProgrammeesRef: { current: new Table('programmees') },
    autoRepriseApresRedemarrageRef: ref('autoRepriseApresRedemarrageRef', false),
    autoSuiviesRef: { current: new Ensemble('suivies') },
    autoTic: 0,
    brouillonPresent: false,
    busy: actif !== null && occupes.has(actif),
    busyConversations: new Set(occupes),
    busyConversationsRef: { current: occupes },
    conseilsActifs: new Set<string>(),
    signalerConseil: geste('signalerConseil'),
    compactionEnAttenteRef: { current: new Set<string>() },
    composerDraftKeyRef: ref('composerDraftKeyRef', cleSaisie),
    composerDraftsRef: { current: new Table('brouillons') },
    composerRef: { current: { focusAt: geste('focusAt') } },
    composerSelectionGenerationRef: { current: 0 },
    choixDeCreationDuFil: geste('choixDeCreationDuFil', () => ({})),
    convs,
    convsRef: ref('convsRef', convs),
    depotPresent: true,
    dernierScrollTopRef: ref('dernierScrollTopRef', 0),
    desarmerAuto: geste('desarmerAuto', (id: string | null | undefined) => {
      if (id) armes.delete(id)
    }),
    dossierNouveauFilRef: { current: null },
    drainApresVerrouRef: { current: new Set<string>() },
    drainerApresVerrou: geste('drainerApresVerrou'),
    effacerArretAuto: geste('effacerArretAuto'),
    enqueueMessage: geste('enqueueMessage'),
    envoyerALaSuite: geste('envoyerALaSuite'),
    followTailRef: ref('followTailRef', true),
    forkFromMessage: geste('forkFromMessage', async () => undefined),
    gardeChaine: () => ({
      quotaHebdoPct: null,
      toursAutoDAffilee: 0,
      seuilsChaine: { quotaHebdoPct: 80, toursAutoMax: 6 }
    }),
    gesteLecteurRef: ref('gesteLecteurRef', true),
    getComposerDraft: brouillon,
    interruptingConversationsRef: { current: new Set<string>() },
    journaliserSaisie: geste('journaliserSaisie'),
    lancerCompactionAuto: geste('lancerCompactionAuto'),
    liveMessagesRef: { current: vivants },
    liveRuns: {},
    loadConv: geste('loadConv', async () => undefined),
    lotsRetenusDansLeFil: () => false,
    mentionSourcesRef: { current: { runs: [], files: [] } },
    messages: actif ? (fils[actif] ?? []) : [],
    modifierEtRelancer: geste('modifierEtRelancer', async () => undefined),
    nextQueueEntryIdRef: { current: 100 },
    ouvrirDansMosaique: geste('ouvrirDansMosaique', async () => undefined),
    patchLast: (id: string, fn: (m: never) => void) => {
      const fil = vivants.get(id) ?? []
      const dernier = fil.at(-1)
      if (dernier?.role !== 'assistant') return note('patchLast', id, 'sans réponse')
      const suivant = { ...dernier, parts: [...dernier.parts] }
      fn(suivant as never)
      fil[fil.length - 1] = suivant
      note('patchLast', id, suivant)
    },
    poserCompteArme: geste('poserCompteArme', async () => undefined),
    poserModeleArme: geste('poserModeleArme', async (_fil: unknown, choix: unknown) => choix),
    poserPageArmee: geste('poserPageArmee', async () => undefined),
    positionARestaurerRef: ref('positionARestaurerRef', null),
    publierFil: geste('publierFil'),
    queueRef: { current: file },
    quotaHebdoRef: ref('quotaHebdoRef', null as number | null),
    refreshRuntimeIdentity: geste('refreshRuntimeIdentity', async () => ({ provider: 'claude' })),
    retirerDirectiveReceipt: geste('retirerDirectiveReceipt'),
    revenirAuTour: geste('revenirAuTour', async () => undefined),
    scrollRef: { current: { scrollTop: 42 } },
    sendLocksRef: { current: new Ensemble('verrous') },
    setActiveId: geste('setActiveId'),
    setAppNotice: geste('setAppNotice'),
    setArretsAuto: geste('setArretsAuto'),
    setAtterrissageDemande: geste('setAtterrissageDemande'),
    setAutoConvs: geste('setAutoConvs'),
    setAutoNouveauFil: geste('setAutoNouveauFil'),
    setAutoTic: geste('setAutoTic'),
    setConversationBusy: geste('setConversationBusy', (id: string, oui: boolean) => {
      if (oui) occupes.add(id)
      else occupes.delete(id)
    }),
    setConversationInterrupting: geste(
      'setConversationInterrupting',
      (id: string, oui: boolean) => {
        if (oui) ctx.interruptingConversationsRef.current.add(id)
        else ctx.interruptingConversationsRef.current.delete(id)
      }
    ),
    setConversationQueue: geste('setConversationQueue', (id: string, next: QueuedDirective[]) => {
      if (next.length) Map.prototype.set.call(file, id, next)
      else Map.prototype.delete.call(file, id)
    }),
    setConvs: geste('setConvs'),
    setConvViewMode: geste('setConvViewMode'),
    setDirectiveReceipt: geste('setDirectiveReceipt'),
    setDraftAttachments: geste(
      'setDraftAttachments',
      (cle: string, maj: (avant: ChatAttachment[]) => ChatAttachment[]) => {
        const apres = maj(brouillon(cle).attachments)
        note(
          '  pièces du brouillon',
          cle,
          apres.map((p) => p.name)
        )
        brouillons.set(cle, { ...brouillon(cle), attachments: apres })
      }
    ),
    setDraftError: geste('setDraftError'),
    setDraftInput: geste('setDraftInput', (cle: string, input: string) => {
      brouillons.set(cle, { ...brouillon(cle), input })
    }),
    setHasNewActivity: geste('setHasNewActivity'),
    setQuotaHebdoConnu: geste('setQuotaHebdoConnu'),
    setScrolledAwayFromTail: geste('setScrolledAwayFromTail'),
    stopDemandeRef: { current: new Ensemble('stopDemandes') },
    stoppedQueueDrainRef: { current: new Ensemble('filesGelees') },
    teteRetenueParLeVerrou: () => false,
    texteDuComposer: () => brouillon(ctx.composerDraftKeyRef.current).input,
    toursAutoRef: { current: new Table<number>('toursAuto') },
    vueMonteeRef: { current: true },
    ...reglage.ctx
  } as unknown as ToursEtEnvoiCtx

  const espions = [
    ...(['addEventListener', 'removeEventListener'] as const).map((nom) => {
      const vrai = window[nom].bind(window) as (...a: unknown[]) => void
      return vi.spyOn(window, nom).mockImplementation(((type: string, ...reste: unknown[]) => {
        if (type.startsWith('autowin:')) note(nom, type)
        vrai(type, ...reste)
      }) as never)
    }),
    ...(['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] as const).map((nom) => {
      const vrai = window[nom].bind(window) as (...a: unknown[]) => unknown
      return vi.spyOn(window, nom).mockImplementation(((...args: unknown[]) => {
        note(nom, ...(nom.startsWith('set') ? [args[1]] : []))
        return vrai(...args)
      }) as never)
    }),
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((rappel) => {
      note('image suivante')
      queueMicrotask(() => rappel(0))
      return 0
    })
  ]

  let rendus = 0
  let hook!: ReturnType<typeof useToursEtEnvoi>
  let courant = ctx
  function Banc(): null {
    rendus += 1
    hook = useToursEtEnvoi(courant)
    return null
  }
  const racine = createRoot(document.createElement('div'))
  const dessiner = (): Promise<void> => act(async () => racine.render(createElement(Banc)))

  return {
    ctx,
    api: apiNotee,
    brouillon,
    note,
    get hook() {
      return hook
    },
    get rendus() {
      return rendus
    },
    monter: dessiner,
    /** Le rendu suivant de ChatView : de nouvelles valeurs, les mêmes refs. */
    async redessiner(suite: Partial<ToursEtEnvoiCtx> = {}): Promise<void> {
      courant = {
        ...courant,
        busy: actif !== null && occupes.has(actif),
        busyConversations: new Set(occupes),
        ...suite
      }
      await dessiner()
    },
    async demonter(): Promise<void> {
      await act(async () => racine.unmount())
      for (const espion of espions) espion.mockRestore()
    },
    /** La trace depuis le dernier relevé. */
    releve(): string[] {
      return trace.splice(0)
    }
  }
}
export type BancDeLEnvoi = ReturnType<typeof monterLeBanc>
