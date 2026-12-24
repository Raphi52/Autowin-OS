import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { assertHooksProof } from './cdp-proof-validation.mjs'

describe('CDP proof validation', () => {
  it('rejects zero hooks and accepts a selected non-empty Hooks view', () => {
    expect(() =>
      assertHooksProof({ selectedTab: 'Hooks · 0', selectedSource: 'Codex', hookCount: 0 })
    ).toThrow(/aucun hook/i)
    expect(() =>
      assertHooksProof({ selectedTab: 'Hooks · 2', selectedSource: 'Codex', hookCount: 2 })
    ).not.toThrow()
  })

  it.each([['cdp-hooks.mjs', 'assertHooksProof(state)']])(
    '%s invokes its non-vacuity validator before reporting success',
    (script, call) => {
      const source = readFileSync(new URL(script, import.meta.url), 'utf8')
      expect(source).toContain(call)
      expect(source.indexOf(call)).toBeLessThan(source.indexOf('Page.captureScreenshot'))
    }
  )

  it('routes every maintained viewport override through the restoring lease', () => {
    const scriptsDir = new URL('.', import.meta.url)
    const offenders = readdirSync(scriptsDir)
      .filter((name) => name.endsWith('.mjs') && !name.endsWith('.test.mjs'))
      .filter((name) => {
        const source = readFileSync(new URL(name, scriptsDir), 'utf8')
        // Deux formes rendent la taille (cdp-device-metrics.mjs) : le `finally`, et le bail des
        // scripts qui sortent par process.exit.
        return (
          source.includes('Emulation.setDeviceMetricsOverride') &&
          !/\b(?:with|bail)DeviceMetricsOverride\b/.test(source)
        )
      })

    expect(offenders).toEqual([])
  })
})
