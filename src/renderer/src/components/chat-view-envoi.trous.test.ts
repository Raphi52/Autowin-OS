// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { monterLeBanc, type BancDeLEnvoi } from './chat-view-envoi.harness'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let banc: BancDeLEnvoi
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
})
afterEach(async () => {
  await banc?.demonter()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('« Reprendre en précisant… »', () => {
  it('remplit la saisie, y pose le curseur à la fin, et n’envoie rien', async () => {
    banc = monterLeBanc()
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.refineResumeDraft('Range le menu', 'failed', 'disque plein'))
    const gestes = banc.releve()
    expect(banc.brouillon('c1').input).toContain('Range le menu')
    expect(banc.brouillon('c1').input).toContain('disque plein')
    expect(gestes.slice(-2)).toEqual(['image suivante()', 'focusAt(-1)'])
    expect(gestes.filter((geste) => geste.startsWith('api.'))).toEqual([])
  })
})
