// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ObservatoryView } from './ObservatoryView'
import type { HarnessTraceEvent } from './harness-timeline-model'
import type {
  ActionDeTimeline,
  DemandeDeTimeline,
  PageDeTimeline,
  PaquetDeFil
} from '../../../shared/timeline-multi-fils'

/**
 * La vue « Toutes les conversations » DANS l'Observatory : ce qu'un clic ouvre, ce que le retour rend, et
 * ce qui est lu quand personne ne regarde.
 */
const MINUTE = 60_000
type Emetteur = (event: { type: string; convId?: string }) => void
const ecouteurs = new Set<Emetteur>()
const actionTracee = (): void =>
  ecouteurs.forEach((ecouteur) => ecouteur({ type: 'causal-trace-updated' }))

const evenement = (conversationId: string, rang: number): HarnessTraceEvent => ({
  id: `${conversationId}-e${rang}`,
  conversationId,
  turnId: `${conversationId}-tour`,
  timestamp: new Date(Date.now() - (30 - rang) * MINUTE).toISOString(),
  sequence: rang,
  type: 'model-response',
  status: 'completed',
  channel: 'assistant',
  actor: { id: 'agent', kind: 'model', label: 'Agent' },
  payloads: [{ kind: 'text', content: `contenu ${conversationId} ${rang}` }],
  observation: { boundary: 'renderer', fidelity: 'exact' }
})
const action = (
  id: string,
  rang: number,
  plus: Partial<ActionDeTimeline> = {}
): ActionDeTimeline => ({
  cle: `${id}-a${rang}`,
  eventId: `${id}-e${rang}`,
  tourId: `${id}-tour`,
  famille: 'geste',
  debut: Date.now() - rang * 200 * MINUTE,
  fin: Date.now() - rang * 200 * MINUTE,
  etat: 'ok',
  resume: `résumé ${id} ${rang}`,
  ...plus
})
const paquet = (id: string, actions: ActionDeTimeline[], complet = true): PaquetDeFil => ({
  id,
  version: { generation: 1, rang: complet ? 1 : 2 },
  complet,
  actions,
  tours: [],
  illisibles: 0
})
const page = (fils: PaquetDeFil[], plus: Partial<PageDeTimeline> = {}): PageDeTimeline => ({
  fils,
  erreurs: [],
  reste: [],
  ...plus
})

type Api = ReturnType<typeof api>
function api() {
  return {
    conversations: vi.fn().mockResolvedValue(
      ['conv-1', 'conv-2'].map((id, i) => ({
        id,
        title: `Fil ${id}`,
        provider: 'claude',
        updatedAt: 2 - i
      }))
    ),
    promptCalls: vi.fn().mockResolvedValue([]),
    promptTraceSummary: vi.fn().mockResolvedValue([]),
    authorizeDiagnostics: vi.fn().mockResolvedValue(null),
    promptTracesGlobal: vi.fn().mockResolvedValue([]),
    causalTrace: vi.fn(async (id: string) => [evenement(id, 1), evenement(id, 2)]),
    timelineDesFils: vi.fn(async (demande: DemandeDeTimeline) =>
      Object.keys(demande.connus).length
        ? page([])
        : page([
            paquet('conv-1', [action('conv-1', 1), action('conv-1', 2)]),
            paquet('conv-2', [action('conv-2', 1, { etat: 'echec' }), action('conv-2', 2)])
          ])
    ),
    onAppEvent: vi.fn((ecouteur: Emetteur) => {
      ecouteurs.add(ecouteur)
      return () => ecouteurs.delete(ecouteur)
    })
  }
}

const patienter = (ms = 80): Promise<void> =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms))
  })

describe('Observatory · toutes les conversations', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })
  let root: Root | null = null
  let vue: HTMLDivElement
  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    vue?.remove()
    root = null
    ecouteurs.clear()
  })

  const rendre = (active: boolean): Promise<void> =>
    act(async () => root?.render(createElement(ObservatoryView, { active })))
  const cliquer = async (selecteur: string): Promise<void> => {
    const cible = vue.querySelector<HTMLElement>(selecteur)
    expect(cible, selecteur).not.toBeNull()
    await act(async () => cible?.click())
    await patienter()
  }
  async function ouvrir(mock: Api = api()): Promise<Api> {
    Object.defineProperty(window, 'api', { configurable: true, value: mock })
    vue = document.createElement('div')
    document.body.append(vue)
    root = createRoot(vue)
    await rendre(true)
    await patienter()
    expect(mock.timelineDesFils).not.toHaveBeenCalled()
    await cliquer('[data-testid="observatory-vue-fils"]')
    return mock
  }
  const LIGNE = '[data-testid="toutes-conversations-ligne"]'
  const lignes = (): string[] =>
    [...vue.querySelectorAll<HTMLElement>(LIGNE)].map((l) => l.dataset.conversation ?? '')

  it('s’ouvre sur la Chronologie, et une ligne par conversation dans la vue d’ensemble', async () => {
    await ouvrir()
    expect(lignes().sort()).toEqual(['conv-1', 'conv-2'])
    expect(vue.querySelectorAll('.toutes-conv__action')).toHaveLength(4)
    expect(vue.querySelector(`${LIGNE}[data-conversation="conv-2"]`)?.textContent).toContain(
      '1 échec'
    )
  })

  it('un clic sur une ligne ouvre SA conversation, sans action choisie', async () => {
    const mock = await ouvrir()
    await cliquer(`${LIGNE}[data-conversation="conv-2"]`)
    expect(mock.causalTrace.mock.calls.at(-1)?.[0]).toBe('conv-2')
    expect(vue.querySelector('.observatory-turn')).not.toBeNull()
    expect(vue.querySelector('.observatory-event-detail')).toBeNull()
    expect(vue.querySelector<HTMLElement>('[data-testid="toutes-conversations"]')?.hidden).toBe(
      true
    )
  })

  it('un clic sur une barre ouvre la bonne action de la bonne conversation', async () => {
    await ouvrir()
    await cliquer('[data-event="conv-2-e1"]')
    await patienter()
    expect(vue.querySelector('.observatory-event-detail')?.textContent).toContain(
      'contenu conv-2 1'
    )
  })

  it('le retour rend la période, la recherche, le filtre et le défilement', async () => {
    await ouvrir()
    await act(async () =>
      [...vue.querySelectorAll<HTMLElement>('.toutes-conv__groupe button')]
        .find((b) => b.textContent === '7 j')
        ?.click()
    )
    const champ = vue.querySelector<HTMLInputElement>('.toutes-conv input[type="search"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        champ,
        'conv-2'
      )
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await cliquer('.toutes-conv__barre > button')
    const liste = vue.querySelector<HTMLElement>('[data-testid="toutes-conversations-liste"]')!
    await act(async () => {
      liste.scrollTop = 120
      liste.dispatchEvent(new Event('scroll'))
    })
    const etat = (): string =>
      [...vue.querySelectorAll('.toutes-conv [aria-pressed="true"]')]
        .map((b) => b.textContent)
        .join('|')
    const avant = etat()
    expect(lignes()).toEqual(['conv-2'])

    await cliquer(`${LIGNE} .toutes-conv__nom`)
    // Une liste masquée perd son défilement : le navigateur le remet à zéro.
    liste.scrollTop = 0
    await cliquer('[data-testid="observatory-retour-fils"]')
    expect(etat()).toBe(avant)
    expect(champ.value).toBe('conv-2')
    expect(lignes()).toEqual(['conv-2'])
    expect(liste.scrollTop).toBe(120)
  })

  it('une action ajoutée apparaît en moins de 2 s ; vue masquée, rien n’est lu', async () => {
    const mock = await ouvrir()
    mock.timelineDesFils.mockResolvedValueOnce(
      page([paquet('conv-1', [action('conv-1', 3)], false)])
    )
    expect(mock.timelineDesFils).toHaveBeenCalledTimes(1)
    await act(async () => {
      for (let i = 0; i < 5; i += 1) actionTracee()
    })
    await patienter(1_200)
    expect(mock.timelineDesFils).toHaveBeenCalledTimes(2)
    expect(vue.querySelector('[data-event="conv-1-e3"]')).not.toBeNull()

    const muet = async (): Promise<void> => {
      const lectures = mock.timelineDesFils.mock.calls.length
      await act(async () => actionTracee())
      await patienter(1_000)
      expect(mock.timelineDesFils).toHaveBeenCalledTimes(lectures)
    }
    await cliquer(LIGNE)
    await muet()
    await cliquer('[data-testid="observatory-retour-fils"]')
    await rendre(false)
    await muet()
  })

  it('une panne s’affiche, garde les lignes lisibles et se réessaie', async () => {
    const mock = api()
    mock.timelineDesFils.mockResolvedValueOnce(
      page([paquet('conv-1', [action('conv-1', 1)])], {
        erreurs: [{ id: 'conv-2', message: 'trace illisible' }]
      })
    )
    await ouvrir(mock)
    expect(vue.querySelector('[role="alert"]')?.textContent).toContain('conv-2 : trace illisible')
    expect(lignes()).toEqual(['conv-1'])
  })

  it('une panne totale ne se fait jamais passer pour « aucune action »', async () => {
    const mock = api()
    mock.timelineDesFils.mockRejectedValueOnce(new Error('lecteur arrêté'))
    await ouvrir(mock)
    expect(vue.querySelector('[role="alert"]')?.textContent).toContain('lecteur arrêté')
    expect(vue.querySelector('.toutes-conv__vide')).toBeNull()
    await cliquer('.toutes-conv__erreur button')
    expect(vue.querySelector('.toutes-conv__erreur')).toBeNull()
    expect(lignes()).toHaveLength(2)
  })
})
