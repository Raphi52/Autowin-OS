// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { AttentesFigeesReglage } from './AttentesFigeesReglage'
;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

let demonter = async (): Promise<void> => undefined
afterEach(() => demonter())

async function monter(attentesAgir: (permis?: boolean) => Promise<boolean>) {
  Object.defineProperty(window, 'api', { configurable: true, value: { attentesAgir } })
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  demonter = async () => {
    await act(async () => root.unmount())
    container.remove()
  }
  await act(async () => root.render(createElement(AttentesFigeesReglage)))
  const bouton = container.querySelector<HTMLButtonElement>('[role="switch"]')!
  return { container, bouton, cliquer: () => act(async () => bouton.click()) }
}

it('montre l’état gardé, et l’éteint d’un clic', async () => {
  const api = vi.fn(async (permis?: boolean) => permis ?? true)
  const { bouton, cliquer } = await monter(api)
  expect(bouton.getAttribute('aria-checked')).toBe('true')
  expect(bouton.textContent).toBe('Arrête et prévient l’agent')
  await cliquer()
  expect(api).toHaveBeenLastCalledWith(false)
  expect(bouton.getAttribute('aria-checked')).toBe('false')
  expect(bouton.textContent).toBe('Observe seulement')
})

it('réglage non enregistré : l’état reste le vrai, et l’échec se dit', async () => {
  const { container, bouton, cliquer } = await monter(async (permis) => {
    if (permis !== undefined) throw new Error('disque plein')
    return true
  })
  await cliquer()
  expect(bouton.getAttribute('aria-checked')).toBe('true')
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
})

it('illisible : l’interrupteur reste inerte', async () => {
  const { container, bouton } = await monter(async () => Promise.reject(new Error('non')))
  expect(bouton.disabled).toBe(true)
  expect(container.querySelector('[role="alert"]')).not.toBeNull()
})
