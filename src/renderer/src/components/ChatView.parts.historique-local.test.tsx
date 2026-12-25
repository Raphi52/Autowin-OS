// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantActivityGroup } from './ChatView.parts'

/** Le bouton « Créer l'historique local et lancer l'agent » : UN clic, un agent. */
const REFUS = 'Isolation bloquée : le moteur de bureaux workspace est indisponible pour ce projet.'
const cree = { dossier: 'D:\\Neuf', dejaLa: false, fichiers: 3, exclus: [] as unknown[] }
let container: HTMLDivElement
let root: Root
let etat: ReturnType<typeof vi.fn>
let creer: ReturnType<typeof vi.fn>
let lancer: ReturnType<typeof vi.fn>

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  etat = vi.fn(async () => ({ dossier: 'D:\\Neuf', manquant: true }))
  creer = vi.fn(async () => cree)
  lancer = vi.fn(async () => ({ ok: true }))
  Object.assign(window, { api: { historiqueLocalEtat: etat, historiqueLocalCreer: creer } })
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  Object.assign(window, { api: undefined })
})

async function rendre(
  action: { data?: unknown; args?: unknown } = {},
  props: Record<string, unknown> = {}
): Promise<void> {
  const complete = {
    kind: 'action',
    name: 'orchestrate',
    args: { task: 'ma tache' },
    ok: false,
    data: REFUS,
    ...action
  }
  await act(async () =>
    root.render(
      createElement(AssistantActivityGroup, {
        actions: [complete],
        conversationId: 'conv-1',
        onResume: lancer,
        ...props
      } as never)
    )
  )
}
const bouton = (): HTMLButtonElement | null =>
  container.querySelector('[data-testid="historique-local-creer"]')
const relancer = (): Element | null => container.querySelector('[data-testid="activity-resume"]')
const compteRendu = (): string =>
  container.querySelector('[data-testid="historique-local-compte-rendu"]')?.textContent ?? ''

describe('historique local depuis le refus', () => {
  it('un seul clic crée l’historique PUIS lance la demande refusée', async () => {
    creer.mockResolvedValue({ ...cree, exclus: [{ chemin: '.env', raison: 'secret' }] })
    await rendre()
    expect(relancer()).toBeNull()
    expect(bouton()?.textContent).toBe("Créer l'historique local et lancer l'agent")
    expect(compteRendu()).toContain('D:\\Neuf')
    await act(async () => bouton()!.click())
    expect(creer.mock.calls).toEqual([['conv-1']])
    expect(lancer.mock.calls).toEqual([['ma tache']])
    expect(creer.mock.invocationCallOrder[0]).toBeLessThan(lancer.mock.invocationCallOrder[0])
    expect(compteRendu()).toContain('3 fichier(s)')
    expect(compteRendu()).toContain('.env · peut contenir un secret')
    expect(bouton()).toBeNull()
    expect(relancer()).not.toBeNull()
  })

  it('double clic : une création, un lancement', async () => {
    await rendre()
    await act(async () => {
      const b = bouton()!
      b.click()
      b.click()
    })
    expect(creer).toHaveBeenCalledTimes(1)
    expect(lancer).toHaveBeenCalledTimes(1)
  })

  it('création en échec : rien n’est lancé, l’erreur se lit, le bouton reste', async () => {
    creer.mockRejectedValue(new Error('disque plein'))
    await rendre()
    await act(async () => bouton()!.click())
    expect(lancer).not.toHaveBeenCalled()
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('disque plein')
    expect(bouton()?.disabled).toBe(false)
  })

  it('lancement en échec : l’erreur se lit et « Relancer » prend la place', async () => {
    lancer.mockResolvedValue({ ok: false, error: 'plus de quota' })
    await rendre()
    await act(async () => bouton()!.click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('plus de quota')
    expect(bouton()).toBeNull()
    expect(relancer()).not.toBeNull()
  })

  it('le fil travaille encore : bouton désactivé, raison affichée', async () => {
    await rendre({}, { filOccupe: true })
    expect(bouton()?.disabled).toBe(true)
    expect(compteRendu()).toContain('dès que ce fil a fini')
    await act(async () => bouton()!.click())
    expect(creer).not.toHaveBeenCalled()
  })

  it('dossier déjà dans un dépôt : « Relancer », comme avant', async () => {
    etat.mockResolvedValue({ dossier: 'D:\\Neuf', manquant: false })
    await rendre()
    expect(bouton()).toBeNull()
    expect(relancer()).not.toBeNull()
  })

  it('autre refus : l’état du dossier n’est même pas demandé', async () => {
    await rendre({ data: 'Lancement bloqué : le distant origin est absent.' })
    expect(etat).not.toHaveBeenCalled()
    expect(bouton()).toBeNull()
    expect(relancer()).not.toBeNull()
  })

  it('refus sans texte de demande : aucun bouton', async () => {
    await rendre({ args: {} })
    expect(bouton()).toBeNull()
    expect(relancer()).toBeNull()
  })
})
