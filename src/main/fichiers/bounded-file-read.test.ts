import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readBoundedUtf8FileWithin } from './bounded-file-read'

const sandboxes: string[] = []

afterEach(() => {
  for (const path of sandboxes.splice(0)) rmSync(path, { recursive: true, force: true })
})

describe('bounded file reads', () => {
  it('rejects an oversized file and a target outside the allowed canonical root', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bounded-read-'))
    sandboxes.push(root)
    const allowed = join(root, 'allowed')
    const outside = join(root, 'outside')
    mkdirSync(allowed, { recursive: true })
    mkdirSync(outside, { recursive: true })
    const large = join(allowed, 'large.md')
    const secret = join(outside, 'secret.md')
    writeFileSync(large, 'x'.repeat(101), 'utf8')
    writeFileSync(secret, 'secret', 'utf8')

    await expect(readBoundedUtf8FileWithin(large, [allowed], 100)).rejects.toThrow(
      /volumineux|limite/i
    )
    await expect(readBoundedUtf8FileWithin(secret, [allowed], 100)).rejects.toThrow(
      /racine|autoris/i
    )
  })
})
