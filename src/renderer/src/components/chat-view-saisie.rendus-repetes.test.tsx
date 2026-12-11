// @vitest-environment happy-dom
/**
 * LA ZONE DE SAISIE NE SE REDESSINE PAS À CHAQUE MORCEAU DE RÉPONSE.
 *
 * Mesure du 2026-12-03 (`gels.jsonl`) : 472 gels `renderer:vue-chat-saisie`, 1 492 s. L'étiquette
 * vient de `sousBlocDominant` (rendu-long.ts) : le sous-bloc du chat qui a le PLUS rendu dans les 2 s
 * d'avant. Mesuré ici avant correction : 30 morceaux reçus dans le fil ouvert = 30 rendus de la saisie
 * (et 30 du fil), alors qu'elle n'affiche rien de ce qui a changé. Cause : `SaisieDuFil` n'avait pas
 * de `memo` et recevait à chaque rendu de ChatView une douzaine de fonctions neuves, plus
 * `mentionSources` et `propositionsSuite` recalculés en objets neufs sur `messages`.
 *
 * Entrées qui font échouer ces tests si la correction est fausse :
 *  (a) un `memo` qui compare `mentionSources`/`propositionsSuite` par identité → 30 rendus, rouge ;
 *  (b) un `memo` qui ignore les données (toujours « égal ») → une suite nouvelle ou une pièce jointe
 *      ajoutée ne s'affiche pas, rouge ;
 *  (c) des fonctions figées au premier rendu → l'envoi appelle l'ancien `send`, rouge.
 */
import { act, createElement, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

/** Les rendus par zone, tels que l'instrument des gels les reçoit (`VueMesuree` → `noterRendu`). */
const rendus: Record<string, number> = {}
vi.mock('./rendu-long', async (importOriginal) => {
  const reel = await importOriginal<typeof import('./rendu-long')>()
  return {
    ...reel,
    noterRendu: (id: string, ms: number, maintenant?: number) => {
      rendus[id] = (rendus[id] ?? 0) + 1
      return reel.noterRendu(id, ms, maintenant)
    }
  }
})

const { chatApi, conversation, installRafShim, mountChat } = await import('./ChatView.harness')
const { SaisieDuFil } = await import('./chat-view-saisie')
type ProprietesSaisie = Parameters<typeof SaisieDuFil>[0]

function remettreAZero(): void {
  for (const zone of Object.keys(rendus)) rendus[zone] = 0
}

const attendre = (ms: number): Promise<void> => new Promise((fin) => setTimeout(fin, ms))

describe('zone de saisie — un morceau de réponse ne la redessine pas', () => {
  beforeAll(installRafShim)
  let h: Awaited<ReturnType<typeof mountChat>> | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
  })

  it('30 morceaux reçus dans le fil ouvert : le fil se redessine, la saisie non', async () => {
    let pilote: ((event: unknown) => void) | undefined
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([conversation('A'), conversation('B')]),
        conversation: vi.fn(async (id: string) => conversation(id)),
        // Comme sur le poste : des comptes Claude, donc `comptesDeConversation` recréé à chaque rendu.
        claudeAccounts: vi.fn().mockResolvedValue({
          activeId: 'principal',
          accounts: [{ id: 'principal', displayName: 'Compte principal', tier: 'max' }]
        }),
        onPilotEvent: vi.fn((rappel: (event: unknown) => void) => {
          pilote = rappel
          return vi.fn()
        })
      })
    )
    await h.click('.conv-pick')
    for (let i = 0; i < 20; i += 1) await act(() => attendre(5))
    // Le premier morceau ouvre la réponse (le fil devient occupé) : la saisie a le droit de suivre.
    await act(async () => {
      pilote?.({ conversationId: 'A', kind: 'delta', text: 'x', streamId: 's' })
      await attendre(20)
    })
    remettreAZero()
    // Chaque événement dans SA tâche, avec le temps d'un vidage du tampon : un morceau = un rendu.
    for (let i = 0; i < 30; i += 1)
      await act(async () => {
        pilote?.({ conversationId: 'A', kind: 'delta', text: 'y', streamId: 's' })
        await attendre(20)
      })
    // Témoin : les morceaux sont bien arrivés jusqu'à la vue, sinon le test ne prouverait rien.
    expect(rendus['chat-fil'] ?? 0, 'le fil doit suivre la réponse').toBeGreaterThanOrEqual(20)
    expect(rendus['chat-saisie'] ?? 0, 'la saisie ne doit pas suivre chaque morceau').toBe(0)
  })
})

// L'état de ChatView garde son identité d'un rendu à l'autre : on fait de même.
const AUTO_VIDE = new Set<string>()
const CADRAGE_REPLIE: Record<string, string> = {}
// Les refs sont des `useRef` de ChatView : même objet à chaque rendu.
const COMPOSER_REF = createRef<never>()
const CLE_BROUILLON_REF = { current: 'A' }
const FICHIER_REF = { current: null }
const CADRAGE_RUN_REF = { current: {} }
const HYPOTHESES = {}
const INTERRUPTIONS = new Set<string>()
const SKILLS: ProprietesSaisie['skillCommands'] = []

/** Des propriétés complètes de la saisie, toutes neuves à chaque appel — comme ChatView les rend. */
function proprietes(remplacer: Partial<ProprietesSaisie> = {}): ProprietesSaisie {
  return {
    activeId: 'A',
    addFiles: async () => undefined,
    attachmentError: null,
    attachments: [],
    autoConvs: AUTO_VIDE,
    autoNouveauFil: false,
    basculerModeAuto: () => undefined,
    pageReact: false,
    basculerPageReact: () => undefined,
    bindingEffectif: null,
    busy: false,
    cadrageReplie: CADRAGE_REPLIE,
    composerDraftKeyRef: CLE_BROUILLON_REF,
    composerRef: COMPOSER_REF,
    // Recréé à chaque rendu de ChatView, avec un `onSelect` neuf.
    comptesDeConversation: {
      accounts: [
        { id: 'principal', displayName: 'Compte principal' },
        { id: 'pro', displayName: 'Compte pro' }
      ],
      activeId: 'principal',
      busy: false,
      error: null,
      onSelect: () => undefined
    },
    fileInputRef: FICHIER_REF,
    friction: undefined,
    ghostRecommendation: null,
    handleBtw: () => false,
    hypothesesCadrage: HYPOTHESES,
    interruptingConversations: INTERRUPTIONS,
    // Recalculés sur `messages` : objets neufs, contenu identique.
    mentionSources: { runs: [], files: [{ kind: 'file', id: 'src/a.ts', label: 'a.ts' }] },
    propositionsSuite: [{ texte: 'Lancer les tests', score: 8 }],
    questionACoteOuverte: false,
    queueCurrentMessage: () => undefined,
    rendrePiecesJointesEnAttente: (fichiers) =>
      fichiers.length
        ? createElement('div', { className: 'pj' }, fichiers.map((f) => f.name).join(','))
        : null,
    resumeAvailable: false,
    resumePilotTurn: async () => undefined,
    retirerPieceJointeDuBrouillonCourant: () => undefined,
    runDuCadrageRef: CADRAGE_RUN_REF,
    send: async () => undefined,
    setBrouillonPresent: () => undefined,
    setCadrageReplie: () => undefined,
    setDraftInput: () => undefined,
    setQuestionACoteOuverte: () => undefined,
    skillCommands: SKILLS,
    stopPilotTurn: () => undefined,
    ...remplacer
  } as ProprietesSaisie
}

describe('zone de saisie — elle suit ce qu’elle affiche et appelle les fonctions du dernier rendu', () => {
  beforeAll(installRafShim)
  let racine: Root | null = null
  let conteneur: HTMLDivElement | null = null
  afterEach(async () => {
    if (racine) await act(async () => racine?.unmount())
    racine = null
    conteneur?.remove()
    conteneur = null
  })

  async function rendre(p: ProprietesSaisie): Promise<void> {
    if (!conteneur) {
      conteneur = document.createElement('div')
      document.body.append(conteneur)
      racine = createRoot(conteneur)
    }
    await act(async () => racine?.render(createElement(SaisieDuFil, p)))
  }
  const suites = (): string[] =>
    [
      ...(conteneur?.querySelectorAll('[data-testid="composer-suite"] .composer-suite-texte') ?? [])
    ].map((n) => n.textContent ?? '')

  it('mêmes données en objets neufs, fonctions neuves : aucun rendu', async () => {
    await rendre(proprietes())
    remettreAZero()
    for (let i = 0; i < 5; i += 1) await rendre(proprietes())
    expect(rendus['chat-saisie'] ?? 0).toBe(0)
    expect(suites()).toEqual(['Lancer les tests'])
  })

  it('une suite nouvelle ou une pièce jointe ajoutée : la saisie se redessine', async () => {
    await rendre(proprietes())
    remettreAZero()
    await rendre(proprietes({ propositionsSuite: [{ texte: 'Publier', score: 9 }] }))
    expect(rendus['chat-saisie'] ?? 0).toBe(1)
    expect(suites()).toEqual(['Publier'])
    const fichier = {
      name: 'note.txt',
      kind: 'text',
      mimeType: 'text/plain',
      size: 3,
      content: 'abc'
    }
    await rendre(
      proprietes({
        propositionsSuite: [{ texte: 'Publier', score: 9 }],
        attachments: [fichier] as unknown as ProprietesSaisie['attachments']
      })
    )
    expect(rendus['chat-saisie'] ?? 0).toBe(2)
    expect(conteneur?.querySelector('.pj')?.textContent).toBe('note.txt')
  })

  it('l’envoi appelle le `send` du DERNIER rendu, même quand la saisie ne s’est pas redessinée', async () => {
    const ancien = vi.fn(async () => undefined)
    const recent = vi.fn(async () => undefined)
    await rendre(proprietes({ send: ancien }))
    await act(async () => {
      const champ = conteneur?.querySelector('textarea') as HTMLTextAreaElement
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        champ,
        'bonjour'
      )
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
    remettreAZero()
    await rendre(proprietes({ send: recent }))
    expect(rendus['chat-saisie'] ?? 0, 'seule la fonction a changé').toBe(0)
    await act(async () => {
      ;(conteneur?.querySelector('[data-testid="composer-send"]') as HTMLElement).click()
    })
    expect(ancien).not.toHaveBeenCalled()
    expect(recent).toHaveBeenCalledTimes(1)
  })

  it('le choix d’un compte appelle le `onSelect` du DERNIER rendu', async () => {
    const ancien = vi.fn()
    const recent = vi.fn()
    const comptes = (
      onSelect: (id: string) => void
    ): ProprietesSaisie['comptesDeConversation'] => ({
      ...proprietes().comptesDeConversation!,
      onSelect
    })
    await rendre(proprietes({ comptesDeConversation: comptes(ancien) }))
    remettreAZero()
    await rendre(proprietes({ comptesDeConversation: comptes(recent) }))
    expect(rendus['chat-saisie'] ?? 0, 'seule la fonction a changé').toBe(0)
    await act(async () => {
      ;(conteneur?.querySelector('[data-testid="model-quota-trigger"]') as HTMLElement).click()
    })
    await act(async () => {
      ;(document.querySelector('[data-testid="model-quota-account-pro"]') as HTMLElement).click()
    })
    expect(ancien).not.toHaveBeenCalled()
    expect(recent).toHaveBeenCalledWith('pro')
  })
})
