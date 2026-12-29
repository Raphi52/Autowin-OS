// @vitest-environment happy-dom
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChatMosaic } from './ChatMosaic'
import {
  avancerHorloge,
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

/**
 * CE QUE LA VUE CHAT BRANCHE, monté pour de vrai : chaque bloc gardé derrière sa barrière, le run fautif
 * ouvert au clic, la dépense du fil, le constat d'échecs répétés, les runs gardés une fois finis.
 */
const { enPanne, recu, fragile } = await vi.hoisted(async () => {
  const { createElement } = await import('react')
  const enPanne = new Set<string>()
  /** Les dernières propriétés passées à chaque bloc. */
  const recu: Record<string, Record<string, unknown>> = {}
  /** Les vrais blocs, qui lèvent une erreur d'affichage tant que leur nom est dans `enPanne`. */
  const fragile = async (
    original: () => Promise<unknown>,
    noms: Record<string, string>
  ): Promise<Record<string, unknown>> => {
    const reel = (await original()) as Record<string, ComponentType<object>>
    const blocs = Object.entries(noms).map(([exporte, nom]) => [
      exporte,
      function BlocFragile(proprietes: object) {
        recu[nom] = proprietes as Record<string, unknown>
        if (enPanne.has(nom)) throw new Error(`panne de ${nom}`)
        return createElement(reel[exporte]!, proprietes)
      }
    ])
    return { ...reel, ...Object.fromEntries(blocs) }
  }
  return { enPanne, recu, fragile }
})
vi.mock('./WorkflowsPanel', (o) => fragile(o, { WorkflowsPanel: 'panneau' }))
vi.mock('./NavigateurIntegre', (o) => fragile(o, { NavigateurIntegre: 'navigateur' }))
vi.mock('./TableauDesLots', (o) => fragile(o, { TableauDesLots: 'tableau' }))
vi.mock('./SuperConvMosaique', (o) =>
  fragile(o, { SuperConvDuChat: 'frise', BandeauSuperConv: 'bandeau' })
)
vi.mock('./ChatComposer', (o) => fragile(o, { ChatComposer: 'saisie' }))
vi.mock('./ChatMessageRow', (o) => fragile(o, { ChatMessageRow: 'message' }))

const PLAN = {
  id: 'plan-1',
  chef: 'A',
  cle: 'k',
  titre: 'Plan',
  parallele: 1,
  toursLances: 1,
  statut: 'en-cours',
  avertissements: [],
  creeLe: 1,
  lots: [{ rang: 1, titre: 'Lot', demande: 'x', fichiers: [], etat: 'fait', fil: 'L1' }]
}
const plansDeLots = async (geste: string, fil: string): Promise<unknown> =>
  geste === 'tous'
    ? { ok: true, plans: [PLAN] }
    : geste === 'voir'
      ? { ok: true, vue: fil === 'A' ? { plan: PLAN, role: 'chef' } : null }
      : { ok: true, phrases: {} }

let vue: ChatHarness | undefined
type Recepteur = (evenement: Record<string, unknown>) => void
// Tous les abonnés, comme le vrai canal : la vue et ses panneaux écoutent chacun de leur côté.
const abonnesApp = new Set<Recepteur>()
const abonnesPilote = new Set<Recepteur>()
const versApp: Recepteur = (evenement) => abonnesApp.forEach((suite) => suite(evenement))
const versPilote: Recepteur = (evenement) => abonnesPilote.forEach((suite) => suite(evenement))
const abonner = (abonnes: Set<Recepteur>) => (suite: Recepteur) => {
  abonnes.add(suite)
  return () => abonnes.delete(suite)
}

const laisserFinir = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((fin) => setTimeout(fin, 0))
  })
async function monter(api: Record<string, unknown> = {}, messages: unknown[] = []): Promise<void> {
  vue = await mountChat(
    chatApi({
      conversations: vi.fn().mockResolvedValue([conversation('A', messages), conversation('B')]),
      onAppEvent: abonner(abonnesApp),
      onPilotEvent: abonner(abonnesPilote),
      ...api
    })
  )
  await ouvrirFil('A')
}
async function ouvrirFil(id: string): Promise<void> {
  await vue!.click(`[data-conversation-id="${id}"] .conv-pick`)
  await laisserFinir()
}
const zonesEnPanne = (hote: ParentNode = vue!.container): string[] =>
  [...hote.querySelectorAll<HTMLElement>('[data-testid="barriere-erreur"]')].map(
    (bloc) => bloc.dataset.zone ?? ''
  )
const DETAILS = 'button.workflow-toggle'

beforeEach(() => {
  installRafShim()
  localStorage.clear()
  enPanne.clear()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(async () => {
  await vue?.unmount()
  vue = undefined
  vi.useRealTimers()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('la descente vers le dernier message', () => {
  it('n’atterrit pas (le fil grandit sans cesse) : le bouton « Dernière réponse » le dit', async () => {
    let hauteur = 1_000
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(
      () => (hauteur += 500)
    )
    await monter({}, [
      { role: 'user', content: 'question' },
      { role: 'assistant', content: 'réponse', status: 'completed' }
    ])
    // Quarante images au plus : la descente s'arrête alors sans avoir touché le bas.
    for (let image = 0; image < 45; image += 1)
      await act(() => new Promise<void>((fin) => requestAnimationFrame(() => fin())))
    expect(vue!.container.querySelector('.chat-jump-latest')?.textContent).toContain(
      'Dernière réponse'
    )
  })
})

describe('la rangée de saisie', () => {
  it('le trombone vient avant le mode auto et la question à côté', async () => {
    await monter({}, [{ role: 'user', content: 'question' }])
    const rang = [
      ...vue!.container.querySelectorAll(
        '.attachment-button, [data-testid="composer-auto-toggle"], [data-testid="composer-question-a-cote"]'
      )
    ]
    expect(rang).toHaveLength(3)
    expect([...rang[0]!.classList]).toContain('attachment-button')
  })
})

describe('la pastille d’état d’un fil', () => {
  it('travail en cours ou fini : même case, une info-bulle au survol, et le chat n’a aucun titre', async () => {
    const reponse = { role: 'assistant', content: 'fait', status: 'completed' }
    const fini = { lastMessageRole: 'assistant', lastAssistantStatus: 'completed', messageCount: 2 }
    await monter({
      conversations: vi.fn().mockResolvedValue([
        { ...conversation('A', [{ role: 'user', content: 'x' }, reponse]), ...fini },
        {
          ...conversation('B', [{ role: 'user', content: 'x' }, reponse]),
          ...fini,
          hasStreamingTurn: true
        }
      ])
    })
    const pastille = (fil: string): HTMLElement =>
      vue!.container.querySelector<HTMLElement>(
        `[data-conversation-id="${fil}"] .conv-state-slot > .conversation-state`
      )!
    expect(pastille('A').className).toBe('conversation-state is-completed')
    // Le même atome que partout ailleurs, à la largeur de la case (18 px, `ChatView.css`).
    expect([...pastille('B').classList]).toEqual(expect.arrayContaining(['aw-atom', 'is-running']))
    expect(pastille('B').getAttribute('style')).toContain('18px')
    for (const fil of ['A', 'B']) expect(pastille(fil).title, fil).toMatch(/\S — \S/)
    expect(vue!.container.querySelector('h1')).toBeNull()
  })
})

describe('un bloc en panne n’emporte ni ses voisins ni le fil suivant', () => {
  const message = { role: 'user', content: 'bonjour' }
  it.each([
    ['message', 'chat-fil', undefined],
    ['saisie', 'chat-saisie', undefined],
    ['tableau', 'chat-lots', undefined],
    ['frise', 'chat-lots', undefined],
    ['panneau', 'chat-workflows', DETAILS],
    ['navigateur', 'chat-navigateur', '.barre-fil-bouton[aria-label*="avigateur"]']
  ])('%s (%s)', async (nom, zone, ouvrir) => {
    await monter({ plansDeLots }, [message])
    if (ouvrir) await vue!.click(ouvrir)
    await laisserFinir()
    expect(zonesEnPanne()).toEqual([])
    enPanne.add(nom)
    // Un nouveau rendu du même fil, comme à chaque mot reçu.
    await ouvrirFil('B')
    await ouvrirFil('A')
    if (ouvrir && !zonesEnPanne().length) await vue!.click(ouvrir)
    expect(zonesEnPanne()).toEqual([zone])
    expect(vue!.container.querySelectorAll('.conv-item').length).toBeGreaterThanOrEqual(2)
    if (nom !== 'saisie') expect(vue!.textarea()).not.toBeNull()
    if (nom !== 'message') expect(vue!.container.textContent).toContain('bonjour')

    enPanne.clear()
    await ouvrirFil('B')
    expect(zonesEnPanne()).toEqual([])
  })

  it.each([
    ['message', 'chat-fil'],
    ['bandeau', 'chat-lots']
  ])('dans la mosaïque aussi : %s (%s)', async (nom, zone) => {
    enPanne.add(nom)
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { plansDeLots, onAppEvent: () => () => undefined }
    })
    const hote = document.body.appendChild(document.createElement('div'))
    const racine = createRoot(hote)
    const fenetre = (id: string, messages: unknown[]): never =>
      ({ id, title: `Titre ${id}`, messages, busy: false }) as never
    await act(async () =>
      racine.render(
        <ChatMosaic
          fenetres={[fenetre('A', [message]), fenetre('X', [])]}
          onClose={vi.fn()}
          onOuvrirSeule={vi.fn()}
          rendreComposer={(id) => <textarea data-testid={`saisie-${id}`} />}
          onNouvelleConversation={vi.fn()}
          liensDeLots={new Map([['L1', { chef: 'A', rang: 1, total: 1 }]])}
        />
      )
    )
    await laisserFinir()
    expect(zonesEnPanne(hote)).toEqual([zone])
    expect(hote.querySelector('[data-testid="saisie-X"]')).not.toBeNull()
    await act(async () => racine.unmount())
  })
})

describe('l’action en erreur mène à SON exécution', () => {
  const run = (nom: string, mtime: number): Record<string, unknown> => ({
    subject: nom,
    session: 'A',
    path: `runs/${nom}/RUN.md`,
    mtime,
    summary: { status: 'red', dodTotal: 1, dodChecked: 0, journalEvents: 1, defauts: 0 }
  })

  it('↗ ouvre la trace du run fautif, même s’il n’est pas le plus récent', async () => {
    const runTrace = vi.fn().mockResolvedValue(null)
    await monter(
      {
        conversationRuns: vi.fn().mockResolvedValue([run('recent', 9), run('fautif', 1)]),
        runTrace
      },
      [
        {
          role: 'assistant',
          content: '',
          status: 'done',
          done: true,
          parts: [
            {
              kind: 'action',
              name: 'orchestrate',
              ok: false,
              data: { runPath: 'runs/fautif/RUN.md' }
            }
          ]
        }
      ]
    )
    await vue!.click('[data-testid="activity-open-run"]')
    await laisserFinir()
    expect(runTrace.mock.calls).toEqual([['runs/fautif/RUN.md']])
    expect(vue!.container.querySelector('.runs-pane')).not.toBeNull()
  })
})

describe('les exécutions du panneau', () => {
  const montrees = (): Array<[string, string, string]> =>
    (recu.panneau!.visibleLiveRuns as Array<[string, Record<string, string>]>).map(([, run]) => [
      run.convId!,
      run.task!,
      run.status!
    ])

  it('ne sont que celles de ce fil, et restent relisibles une fois finies', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await monter()
    await act(async () => {
      versApp({ type: 'orchestrate-start', convId: 'A', runPath: 'run-A', task: 'travail A' })
      versApp({ type: 'orchestrate-start', convId: 'B', runPath: 'run-B', task: 'travail B' })
    })
    await vue!.click(DETAILS)
    await laisserFinir()
    expect(montrees()).toEqual([['A', 'travail A', 'running']])
    const onglet = [...vue!.container.querySelectorAll<HTMLElement>('button[role="tab"]')].find(
      (bouton) => bouton.textContent?.trim() === 'Runs'
    )!
    await act(async () => onglet.click())
    expect(vue!.container.querySelector('.live-run')?.textContent).toContain('travail A')

    await act(async () =>
      versApp({ type: 'orchestrate-end', convId: 'A', runPath: 'run-A', status: 'green' })
    )
    await avancerHorloge(10 * 60_000)
    expect(montrees()).toEqual([['A', 'travail A', 'green']])
  })
})

describe('la dépense du fil', () => {
  it('est demandée pour CE fil, et relue quand le tour se termine', async () => {
    const costBreakdown = vi.fn().mockResolvedValue([{ key: 'chat', calls: 1, costUsd: 2 }])
    let finir!: (reponse: { ok: boolean }) => void
    await monter({
      costBreakdown,
      pilotChat: vi.fn(() => new Promise((fin) => (finir = fin)))
    })
    expect(vue!.container.querySelector('[data-testid="conversation-cost"]')).not.toBeNull()
    expect(costBreakdown).toHaveBeenLastCalledWith('actor', 'A')
    await vue!.type('vas-y')
    await vue!.click('.composer-send')
    const pendant = costBreakdown.mock.calls.length
    await act(async () => {
      versPilote({ kind: 'done', conversationId: 'A' })
      finir({ ok: true })
    })
    await laisserFinir()
    expect(costBreakdown.mock.calls.length).toBeGreaterThan(pendant)
  })
})

describe('des échecs à répétition', () => {
  const refuse = {
    role: 'assistant',
    content: '',
    status: 'done',
    done: true,
    parts: [
      {
        kind: 'action',
        name: 'orchestrate',
        ok: true,
        data: { status: 'failed', valid: false, gateBlocked: true }
      }
    ]
  }
  const constat = (): string | undefined =>
    vue!.container.querySelector('[data-testid="friction-echecs-repetes"]')?.textContent ??
    undefined

  it('se disent au-dessus de la saisie au troisième, pas avant', async () => {
    await monter({}, [refuse, refuse])
    expect(constat()).toBeUndefined()
    await vue!.unmount()
    await monter({}, [refuse, refuse, refuse])
    expect(constat()).toContain('3')
  })
})
