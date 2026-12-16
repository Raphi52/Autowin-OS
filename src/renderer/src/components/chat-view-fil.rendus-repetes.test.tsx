// @vitest-environment happy-dom
/**
 * LE FIL DES MESSAGES NE RECALCULE PAS TOUTES SES LIGNES À CHAQUE DELTA NI SUR DES CHANGEMENTS VOISINS.
 *
 * Mesure sur 7 jours (`gels-classement.mjs --jours 7`) : 110 gels `renderer:vue-chat-fil`, 390,9 s cumulés
 * (pire 31,1 s). Deux causes synchrones mesurées dans le rendu du fil :
 *  1. `filRendu` (chat-view-liste.tsx) re-balayait TOUS les messages clos via `askReponseDuFil` et
 *     `lastUserPromptBefore` à chaque morceau de réponse reçu (O(n²) sur un long fil) et recréait
 *     tous les éléments React `<Fragment><ChatMessageRow /></Fragment>` au lieu de réutiliser les
 *     lignes inchangées.
 *  2. `FilDesMessages` (chat-view-fil-messages.tsx) n'était pas mémoïsé et passait l'objet entier
 *     `liveRuns` au contexte `RunsEnDirect` : une activité sur une AUTRE conversation, un brouillon
 *     ou des fonctions recréées redessinaient `VueMesuree id="chat-fil"`.
 *
 * Entrées qui font échouer ces tests si la correction est fausse :
 *  (a) recalcul de toutes les lignes à chaque delta → centaines d'appels à `askReponseDuFil` /
 *      `lastUserPromptBefore` sur 15 deltas d'un fil de 80 messages, rouge ;
 *  (b) cache de lignes jamais invalidé quand l'utilisateur répond à une question `ask` → la réponse
 *      ne ferme jamais la question (reste non répondue), rouge ;
 *  (c) `FilDesMessages` sans `memo` ou comparant `liveRuns` entier / les callbacks par identité →
 *      `rendus['chat-fil'] > 0` sur des changements hors du fil ouvert, rouge ;
 *  (d) `memo` trop large qui ignore `filRendu` ou `liveRuns[activeId]` → le fil n'affiche plus les
 *      mises à jour de sa propre conversation, rouge ;
 *  (e) callbacks figés au premier rendu → `mouseup` appelle l'ancien `surRelachementDansLeFil`, rouge.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { ScopedLiveRun, OrchStep } from './chat-view-model'
import type { AsstMsg } from './chat-view-types'
import * as activite from './thinking-block-corps'

const compteur = {
  askReponse: 0,
  lastUserPrompt: 0
}

vi.mock('./chat-message-keys', async (importOriginal) => {
  const reel = await importOriginal<typeof import('./chat-message-keys')>()
  return {
    ...reel,
    askReponseDuFil: (...args: Parameters<typeof reel.askReponseDuFil>) => {
      compteur.askReponse += 1
      return reel.askReponseDuFil(...args)
    },
    lastUserPromptBefore: (...args: Parameters<typeof reel.lastUserPromptBefore>) => {
      compteur.lastUserPrompt += 1
      return reel.lastUserPromptBefore(...args)
    }
  }
})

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
const { ChatMessageRow } = await import('./ChatMessageRow')
const { messagesLesPlusLourds, oublierRendusRecents } = await import('./rendu-long')
const { FilDesMessages } = await import('./chat-view-fil-messages')
type ProprietesFil = Parameters<typeof FilDesMessages>[0]

function razRendus(): void {
  for (const zone of Object.keys(rendus)) rendus[zone] = 0
}

const attendre = (ms: number): Promise<void> => new Promise((fin) => setTimeout(fin, ms))

async function attendreFilComplet(conteneur: HTMLElement, attendu: number): Promise<void> {
  for (let i = 0; i < 120 && conteneur.querySelectorAll('.msg').length < attendu; i += 1) {
    await act(async () => attendre(5))
  }
  expect(conteneur.querySelectorAll('.msg').length).toBe(attendu)
}

const LONG_FIL = Array.from({ length: 80 }, (_, i) =>
  i % 2 === 0
    ? { role: 'user', content: `question ${i}` }
    : {
        role: 'assistant',
        content: `réponse ${i}`,
        done: true,
        status: 'completed',
        parts: [{ kind: 'text', text: `réponse ${i}` }]
      }
)

describe('fil Chat — mémoïsation incrémentale des lignes pendant le streaming', () => {
  beforeAll(installRafShim)
  let h: Awaited<ReturnType<typeof mountChat>> | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
  })

  it('15 deltas sur un fil de 80 messages : ne re-balaie PAS les 40 messages clos', async () => {
    let pilote: ((event: unknown) => void) | undefined
    const convA = conversation('A', LONG_FIL)
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([convA]),
        conversation: vi.fn().mockResolvedValue(convA),
        onPilotEvent: vi.fn((rappel: (event: unknown) => void) => {
          pilote = rappel
          return vi.fn()
        })
      })
    )
    await h.click('.conv-pick')
    await attendreFilComplet(h.container, LONG_FIL.length)

    // Premier delta : ouvre la 81e bulle (assistant en streaming).
    await act(async () => {
      pilote?.({ conversationId: 'A', kind: 'delta', text: 'début ', streamId: 's1' })
      await attendre(20)
    })

    compteur.askReponse = 0
    compteur.lastUserPrompt = 0
    for (let i = 0; i < 15; i += 1) {
      await act(async () => {
        pilote?.({ conversationId: 'A', kind: 'delta', text: `m${i} `, streamId: 's1' })
        await attendre(20)
      })
    }

    // Témoin : les 15 morceaux sont bien affichés dans la bulle en cours.
    expect(h.container.textContent).toContain('m14')
    // Sans cache par ligne : 15 deltas × 41 messages assistant = 615 appels chacun.
    // Avec cache incrémental : seule la bulle modifiée recalcule `askReponse`, et aucun
    // `lastUserPromptBefore` supplémentaire car aucun message utilisateur n'a changé.
    expect(compteur.askReponse, 'les 40 messages clos ne doivent pas être re-balayés').toBeLessThanOrEqual(
      20
    )
    expect(
      compteur.lastUserPrompt,
      'le prompt utilisateur précédent ne change pas pendant un delta'
    ).toBeLessThanOrEqual(5)
  })

  it('invalide la ligne concernée quand l’utilisateur répond à une question ask', async () => {
    const convAsk = conversation('A', [
      { role: 'user', content: 'Quel thème ?' },
      {
        role: 'assistant',
        content: '',
        done: true,
        status: 'completed',
        parts: [
          {
            kind: 'action',
            name: 'ask',
            ok: true,
            status: 'completed',
            data: {
              question: 'Choisis une option',
              options: ['Option Alpha', 'Option Beta']
            }
          }
        ]
      }
    ])
    h = await mountChat(
      chatApi({
        conversations: vi.fn().mockResolvedValue([convAsk]),
        conversation: vi.fn().mockResolvedValue(convAsk)
      })
    )
    await h.click('.conv-pick')
    await attendreFilComplet(h.container, 2)

    // Avant réponse : les boutons de choix sont actifs (pas encore répondu).
    const boutonsAvant = h.container.querySelectorAll('.askd-choix')
    expect(boutonsAvant.length).toBe(2)
    expect(h.container.querySelector('.askd-choix[data-choisi="oui"]')).toBeNull()

    // L'utilisateur envoie la réponse choisie : le cache de lignes DOIT se mettre à jour.
    await h.type('Option Alpha')
    await h.click('.composer-send')
    await act(async () => attendre(20))

    expect(h.container.textContent).toContain('Option Alpha')
    expect(
      h.container.querySelector('.askd-choix[data-choisi="oui"]'),
      'la question ask doit se fermer et surligner la réponse choisie'
    ).not.toBeNull()
  })
})

describe('fil Chat — gros journal pendant une réponse courte', () => {
  beforeAll(installRafShim)

  // Volumes au moment des deux gels, avant les blocs HTML de fin de tour.
  // fix-ok: src/renderer/src/components/chat-view-fil.rendus-repetes.test.tsx — les avis multilignes
  // créaient des lignes d'action en double et jusqu'à 88 954 signes de légende sur ces exemples.
  it.each([
    { signes: 1022, lignes: 135, volume: 39_370, taches: 0 },
    { signes: 1544, lignes: 197, volume: 148_717, taches: 13 }
  ])(
    '$lignes avis, $volume signes : une ligne par action, sans retraiter le journal à chaque mot',
    async ({ signes, lignes, volume, taches }) => {
      const commande = "cat <<'FIN'\n" + 'contenu\n'.repeat(taches ? 280 : 95) + 'FIN'
      const journal = taches
        ? Array.from({ length: taches }, () => [
            `Bash · ${commande}`,
            `tache de fond en cours - ${commande}`,
            `Bash en cours - 10 s - ${commande}`,
            `tache de fond terminee - ${commande}`,
            'Bash terminé - 12 s'
          ]).flat()
        : [`Bash · ${commande}`, ...[1, 2, 3, 4].map((s) => `Bash en cours - ${s} s - ${commande}`)]
      // Dans le second cas une dernière commande est encore en cours (40 avis multilignes).
      if (taches) journal.push(`Bash · ${commande}`, `tache de fond en cours - ${commande}`)
      const lectures = (lignes - journal.length) / 2
      let reste = volume - journal.join('').length
      const fin = 'Read terminé - 1 s - bilan\ncomplet'
      for (let n = lectures; n > 0; n--) {
        const longueur = Math.floor(reste / n)
        journal.push(`Read · ${n}`.padEnd(longueur - fin.length, 'x'), fin)
        reste -= longueur
      }
      const text = '**Début** '.padEnd(signes, 'x')
      const reasoning = ('Paragraphe avec `code`.'.padEnd(285, 'a') + '\n\n')
        .repeat(70)
        .slice(0, 20_000)
      const message: AsstMsg = {
        role: 'assistant',
        turnId: 'tour-long',
        status: 'streaming',
        done: false,
        parts: [{ kind: 'text', text }],
        reasoning,
        providerStatusLog: journal,
        providerStatus: journal.at(-1)!
      }
      const host = document.createElement('div')
      const root = createRoot(host)
      const bilan = vi.spyOn(activite, 'bilanDesActions')
      const rendre = async (m: AsstMsg): Promise<void> => {
        await act(async () => root.render(<ChatMessageRow message={m} conversationId="A" />))
      }
      try {
        oublierRendusRecents()
        await rendre(message)
        const mesure = messagesLesPlusLourds()[0]
        expect(mesure?.ms).toBeLessThan(500)
        expect.soft(mesure?.taille).toBe(signes + reasoning.length + volume)
        expect
          .soft(host.querySelectorAll('.thinking-frise-ligne'))
          .toHaveLength(lectures + taches + 1)
        const legende = host.querySelector('.thinking-block--actions .anneau-legende')
        expect(legende?.textContent).toBe(taches ? 'Bash ×13BashRead ×65' : 'BashRead ×65')
        expect(host.querySelector('[data-testid="action-block-body"]')?.textContent).toContain(
          commande
        )
        expect(host.querySelector('.md strong')?.textContent).toBe('Début')
        expect(bilan).toHaveBeenCalled()
        bilan.mockClear()
        await rendre({ ...message, parts: [{ kind: 'text', text: text + ' **Suite**' }] })
        expect(host.querySelector('.md')?.textContent).toContain('Suite')
        expect.soft(bilan.mock.calls.length).toBe(0)
        await rendre({
          ...message,
          providerStatusLog: [...journal, 'Grep · motif'],
          providerStatus: 'Grep · motif'
        })
        expect(host.querySelector('[data-testid="action-block-body"]')?.textContent).toContain(
          'Grep · motif'
        )
      } finally {
        bilan.mockRestore()
        await act(async () => root.unmount())
        oublierRendusRecents()
      }
    }
  )
})

const ACTIVE_REF = { current: 'A' }
const BASCULE_REF = { current: false }
const SCROLL_TOP_REF = { current: 0 }
const DESCENTE_REF = { current: false }
const FOLLOW_REF = { current: true }
const GESTE_REF = { current: false }
const SCROLL_REF = { current: null }
const PHRASES: string[] = []
const USAGES: ProprietesFil['usagesAccueil'] = []
const MESSAGES_NON_VIDES: ProprietesFil['messages'] = [
  { role: 'user', content: 'bonjour' },
  {
    role: 'assistant',
    done: true,
    status: 'completed',
    parts: [{ kind: 'text', text: 'salut' }]
  }
]
const FIL_RENDU_STABLE = [
  createElement('div', { key: 'u0', className: 'msg user' }, 'bonjour'),
  createElement('div', { key: 'a1', className: 'msg assistant' }, 'salut')
]

function runFactice(convId: string, statut: string): ScopedLiveRun<OrchStep> {
  return {
    convId,
    runId: `run-${convId}`,
    phase: 'build',
    steps: [{ step: 'phase', role: 'build', status: statut as OrchStep['status'], detail: statut }]
  } as unknown as ScopedLiveRun<OrchStep>
}

function proprietesFil(remplacer: Partial<ProprietesFil> = {}): ProprietesFil {
  return {
    activeDirectiveReceipts: [],
    activeId: 'A',
    activeRef: ACTIVE_REF,
    annulerEnvoi: () => undefined,
    basculeConvRef: BASCULE_REF,
    brouillonPresent: false,
    busy: false,
    busyConversations: new Set<string>(),
    convLoad: { status: 'idle' },
    dernierScrollTopRef: SCROLL_TOP_REF,
    descenteEnVolRef: DESCENTE_REF,
    filRendu: FIL_RENDU_STABLE,
    followTailRef: FOLLOW_REF,
    gesteLecteurRef: GESTE_REF,
    isActive: true,
    liveRuns: {},
    loadConv: async () => undefined,
    messages: MESSAGES_NON_VIDES,
    phrasesAccueil: PHRASES,
    pointerMomentVideo: () => undefined,
    remplirSaisie: () => undefined,
    envoyerDepuisLaPage: null,
    repriseEnCours: false,
    scrollRef: SCROLL_REF,
    setHasNewActivity: () => undefined,
    setScrolledAwayFromTail: () => undefined,
    surRelachementDansLeFil: () => undefined,
    usagesAccueil: USAGES,
    ...remplacer
  }
}

describe('FilDesMessages — isolé des événements hors de son fil, réactif aux siens', () => {
  beforeAll(installRafShim)
  let racine: Root | null = null
  let conteneur: HTMLDivElement | null = null
  afterEach(async () => {
    if (racine) await act(async () => racine?.unmount())
    racine = null
    conteneur?.remove()
    conteneur = null
  })

  async function rendre(p: ProprietesFil): Promise<void> {
    if (!conteneur) {
      conteneur = document.createElement('div')
      document.body.append(conteneur)
      racine = createRoot(conteneur)
    }
    await act(async () => racine?.render(createElement(FilDesMessages, p)))
  }

  it('ne redessine PAS chat-fil sur liveRuns d’une autre conv, brouillon, busyConversations ou callbacks neufs', async () => {
    await rendre(proprietesFil())
    razRendus()

    for (let i = 0; i < 10; i += 1) {
      await rendre(
        proprietesFil({
          liveRuns: { B: runFactice('B', `etape-${i}`) },
          brouillonPresent: i % 2 === 0,
          busyConversations: new Set(['B', `C-${i}`]),
          activeDirectiveReceipts: [],
          envoyerDepuisLaPage: null,
          loadConv: async () => undefined,
          surRelachementDansLeFil: () => undefined
        })
      )
    }

    expect(rendus['chat-fil'] ?? 0, 'aucun rendu de chat-fil sur du bruit hors fil').toBe(0)
  })

  it('SE redessine quand liveRuns du fil actif ou filRendu change, et appelle le callback du dernier rendu', async () => {
    const ancienRelachement = vi.fn()
    const recentRelachement = vi.fn()
    await rendre(proprietesFil({ surRelachementDansLeFil: ancienRelachement }))
    razRendus()

    // Seul le callback change : aucun rendu, mais le clic suivant appelle bien le récent.
    await rendre(proprietesFil({ surRelachementDansLeFil: recentRelachement }))
    expect(rendus['chat-fil'] ?? 0).toBe(0)
    await act(async () => {
      conteneur?.querySelector('.chat-scroll')?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
    })
    expect(ancienRelachement).not.toHaveBeenCalled()
    expect(recentRelachement).toHaveBeenCalledTimes(1)

    // Un run du fil ACTIF change : chat-fil DOIT se redessiner.
    await rendre(
      proprietesFil({
        surRelachementDansLeFil: recentRelachement,
        liveRuns: { A: runFactice('A', 'en-cours') }
      })
    )
    expect(rendus['chat-fil'] ?? 0).toBe(1)

    // Un nouveau message arrive dans filRendu : chat-fil DOIT se redessiner et l'afficher.
    const nouveauFil = [
      ...FIL_RENDU_STABLE,
      createElement('div', { key: 'u2', className: 'msg user' }, 'nouveau message')
    ]
    await rendre(
      proprietesFil({
        surRelachementDansLeFil: recentRelachement,
        liveRuns: { A: runFactice('A', 'en-cours') },
        filRendu: nouveauFil
      })
    )
    expect(rendus['chat-fil'] ?? 0).toBe(2)
    expect(conteneur?.textContent).toContain('nouveau message')
  })
})
