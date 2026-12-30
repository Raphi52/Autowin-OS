// @vitest-environment happy-dom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantActivityGroup } from './ChatView.parts'
import { ChatMessageRow } from './ChatMessageRow'
import type { ChatActionPart, Msg } from './chat-view-types'

/**
 * CE QU'UN GROUPE D'ACTIONS MONTRE ET FAIT, monté pour de vrai. Les règles pures (quel verdict, quel
 * détail, quel run) ont leur fichier ; ici on vérifie qu'elles arrivent à l'écran et au clic.
 */
let hote: HTMLDivElement
let root: Root

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  hote = document.body.appendChild(document.createElement('div'))
  root = createRoot(hote)
})
afterEach(() => {
  act(() => root.unmount())
  hote.remove()
})

const monter = (element: ReactElement): void => act(() => root.render(element))
const action = (name: string, ok: boolean, data?: unknown): ChatActionPart =>
  ({ kind: 'action', name, ok, data }) as ChatActionPart
const repere = (nom: string): HTMLElement | null => hote.querySelector(`[data-testid="${nom}"]`)
const cliquer = (element: Element | null): void => {
  if (!element) throw new Error('rien à cliquer')
  act(() => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
}

describe('des actions sans exécution à ouvrir', () => {
  const locales = [
    action('edit_file', true, { allowed: true, diff: '- a\n+ b' }),
    action('verify', true, { command: 'npm test', exitCode: 0, ok: true })
  ]

  it('ne proposent pas ↗, et leur clic n’ouvre rien ailleurs', () => {
    const ouvrir = vi.fn()
    monter(<AssistantActivityGroup actions={locales} onOpenLiveAction={ouvrir} />)
    expect(repere('activity-open-run')).toBeNull()
    cliquer(repere('activity-group'))
    cliquer(repere('activity-group'))
    expect(ouvrir).not.toHaveBeenCalled()
  })

  it('montrent leur détail sur place, une seule fois', () => {
    monter(<AssistantActivityGroup actions={locales} />)
    cliquer(repere('activity-group'))
    // Chaque étape se déplie à son tour quand elle a un détail.
    for (const etape of hote.querySelectorAll('[data-testid="activity-steps"] button'))
      if (etape.getAttribute('aria-expanded') === 'false') cliquer(etape)
    expect(hote.textContent!.split('+ b')).toHaveLength(2)
  })
})

describe('un groupe qui porte une exécution', () => {
  it('↗ ouvre celle qui a ÉCHOUÉ, pas la première venue', () => {
    const ouvrir = vi.fn()
    monter(
      <AssistantActivityGroup
        actions={[
          action('orchestrate', true, { runPath: 'runs/bonne/RUN.md' }),
          action('orchestrate', false, { runPath: 'runs/fautive/RUN.md' }),
          action('verify', true, { command: 'npm test', exitCode: 0, ok: true })
        ]}
        onOpenLiveAction={ouvrir}
      />
    )
    cliquer(repere('activity-open-run'))
    expect(ouvrir).toHaveBeenCalledExactlyOnceWith('history', 'runs/fautive/RUN.md')
  })
})

describe('le verdict du groupe', () => {
  it.each([
    [0, true, 'ok'],
    [1, false, 'failed']
  ])('exit %i se lit dans le fil, avec sa couleur', (exitCode, ok, etat) => {
    monter(
      <AssistantActivityGroup
        actions={[action('verify', true, { command: 'npm test', exitCode, ok })]}
      />
    )
    const verdict = repere('activity-outcome')
    expect(verdict?.textContent).toContain('npm test')
    expect(verdict?.textContent).toContain(`exit ${exitCode}`)
    expect(verdict?.classList.contains(`st-${etat}`)).toBe(true)
  })

  it('sans verdict à dire, rien n’est ajouté', () => {
    monter(<AssistantActivityGroup actions={[action('navigate', true, { ok: true })]} />)
    expect(repere('activity-outcome')).toBeNull()
  })
})

describe('un tour coupé', () => {
  const tour = (parts: unknown[]): Msg =>
    ({ role: 'assistant', content: '', parts }) as unknown as Msg
  const coupure = { kind: 'error', cause: 'turn', message: 'durée dépassée' }

  it('dit à côté de l’erreur ce qui avait déjà été fait', () => {
    monter(
      <ChatMessageRow
        conversationId="c"
        message={tour([action('edit_file', true, { path: 'src/a.ts' }), coupure])}
      />
    )
    expect(repere('erreur-bilan')?.textContent).toContain('1 réussie')
    expect(repere('erreur-bilan')?.textContent).toContain('src/a.ts')
  })

  it('n’ajoute aucun bilan quand rien n’avait été fait', () => {
    monter(<ChatMessageRow conversationId="c" message={tour([coupure])} />)
    expect(hote.textContent).toContain('durée dépassée')
    expect(repere('erreur-bilan')).toBeNull()
  })
})
