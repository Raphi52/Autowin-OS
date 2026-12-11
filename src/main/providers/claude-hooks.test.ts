import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listAgyHooks } from './claude-hooks'

describe('listAgyHooks', () => {
  let home: string

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'agy-hooks-'))
    mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
  })

  afterEach(() => {
    rmSync(home, { recursive: true, force: true })
  })

  it('lit les entrées nommées agy (PreToolUse groupé, PreInvocation plat, désactivé et masquage secret)', () => {
    writeFileSync(
      join(home, '.gemini', 'config', 'hooks.json'),
      JSON.stringify({
        'autowin-gardes-tour': {
          PreToolUse: [
            {
              matcher: '*',
              hooks: [{ type: 'command', command: 'node D:\\AutoWinOS\\scripts\\garde-agy-tour.mjs' }]
            }
          ],
          PreInvocation: [
            { type: 'command', command: 'node D:\\AutoWinOS\\scripts\\garde-agy-tour.mjs' }
          ]
        },
        desactive: {
          enabled: false,
          Stop: [{ type: 'command', command: 'check.exe token=supersecret' }]
        }
      }),
      'utf8'
    )

    const items = listAgyHooks(home, home)
    expect(items).toHaveLength(3)
    expect(items[0]).toMatchObject({
      label: 'autowin-gardes-tour · PreToolUse',
      event: 'PreToolUse',
      matcher: '*',
      enabled: true,
      scope: 'global'
    })
    expect(items[1]).toMatchObject({
      label: 'autowin-gardes-tour · PreInvocation',
      event: 'PreInvocation',
      enabled: true
    })
    expect(items[1].matcher).toBeUndefined()
    expect(items[2]).toMatchObject({
      label: 'desactive · Stop',
      event: 'Stop',
      enabled: false,
      description: 'check.exe token=[REDACTED]'
    })
  })
})
