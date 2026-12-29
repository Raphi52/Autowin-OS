// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ObservatoryView } from './ObservatoryView'

describe('Observatoire : les diagnostics se chargent seuls', () => {
  let racine: Root | null = null

  afterEach(async () => {
    await act(async () => racine?.unmount())
    racine = null
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  it('demande l’accès et charge les traces à l’ouverture, sans bouton à presser', async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    const acces = 'jeton-de-test'
    const promptTracesGlobal = vi.fn().mockResolvedValue([])
    vi.stubGlobal('api', {
      conversations: vi.fn().mockResolvedValue([]),
      promptCalls: vi.fn().mockResolvedValue([]),
      promptTraceSummary: vi.fn().mockResolvedValue([]),
      causalTrace: vi.fn().mockResolvedValue([]),
      authorizeDiagnostics: vi.fn().mockResolvedValue(acces),
      promptTracesGlobal
    })
    const page = document.createElement('div')
    document.body.append(page)
    racine = createRoot(page)
    await act(async () => {
      racine!.render(createElement(ObservatoryView, { active: true }))
      await new Promise((fin) => setTimeout(fin, 20))
    })

    expect(promptTracesGlobal).toHaveBeenCalledWith(acces)
    expect(page.querySelector('[role="dialog"]')).toBeNull()
    expect(page.textContent).not.toMatch(/déverrouiller/i)
  })
})
