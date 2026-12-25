import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * LE RATÉ REJOUÉ (2026-12-25) : le disque système a cessé de répondre 56 s puis 82 s, et la fenêtre
 * est restée figée tout ce temps sur deux petits fichiers de l'installation du Brain, relus à chaque
 * appel. Ici, une lecture synchrone coûte `disque.attenteMs` une fois le disque « saturé ».
 */
const disque = vi.hoisted(() => ({ attenteMs: 0, lectures: 0 }))

vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  const attendre = (chemin: unknown): void => {
    if (!/config\.json|service-token/.test(String(chemin))) return
    disque.lectures++
    if (disque.attenteMs)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, disque.attenteMs)
  }
  const readFileSync = ((...args: Parameters<typeof reel.readFileSync>) => {
    attendre(args[0])
    return reel.readFileSync(...args)
  }) as typeof reel.readFileSync
  const existsSync = ((chemin: string) => {
    attendre(chemin)
    return reel.existsSync(chemin)
  }) as typeof reel.existsSync
  return { ...reel, readFileSync, existsSync, default: { ...reel, readFileSync, existsSync } }
})

import { RELECTURE_MS } from '../fichiers/lecture-gardee'
import { sharedBrainOrigin } from './brain-paths'
import { brainServiceToken } from './brain-retrieval'

let env: NodeJS.ProcessEnv
let installation: string
const configurer = (port: number): void =>
  writeFileSync(
    join(installation, 'config.json'),
    JSON.stringify({ brain_root: 'D:/un-brain', port }),
    'utf8'
  )

beforeEach(() => {
  const local = mkdtempSync(join(tmpdir(), 'autowin-brain-sans-gel-'))
  installation = join(local, 'AutowinBrain')
  mkdirSync(installation)
  configurer(8766)
  writeFileSync(join(installation, 'service-token'), 'jeton-a\n', 'utf8')
  env = { LOCALAPPDATA: local }
  disque.attenteMs = 0
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(env.LOCALAPPDATA!, { recursive: true, force: true })
})

describe('installation du Brain — la fenêtre n’attend pas le disque', () => {
  it('disque saturé après le démarrage : origine et jeton rendus sans une seule lecture bloquante', () => {
    sharedBrainOrigin(env)
    brainServiceToken(env)
    disque.attenteMs = 300
    disque.lectures = 0
    const debut = Date.now()
    for (let i = 0; i < 3; i++) {
      expect(sharedBrainOrigin(env)).toBe('http://127.0.0.1:8766')
      expect(brainServiceToken(env)).toBe('jeton-a')
    }
    expect(disque.lectures).toBe(0)
    expect(Date.now() - debut).toBeLessThan(200)
  })

  it('un port ou un jeton changé sur disque est repris, sans redémarrer l’app', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    sharedBrainOrigin(env)
    brainServiceToken(env)
    configurer(9001)
    writeFileSync(join(installation, 'service-token'), 'jeton-b\n', 'utf8')
    vi.setSystemTime(Date.now() + RELECTURE_MS)
    await vi.waitFor(() => {
      expect(sharedBrainOrigin(env)).toBe('http://127.0.0.1:9001')
      expect(brainServiceToken(env)).toBe('jeton-b')
    })
  })

  it('un jeton absent n’est pas gardé : posé après coup, il est vu à l’appel suivant', () => {
    rmSync(join(installation, 'service-token'))
    expect(brainServiceToken(env)).toBe('')
    writeFileSync(join(installation, 'service-token'), 'jeton-neuf', 'utf8')
    expect(brainServiceToken(env)).toBe('jeton-neuf')
  })

  it('une installation retirée n’est plus servie de mémoire', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    expect(brainServiceToken(env)).toBe('jeton-a')
    rmSync(join(installation, 'service-token'))
    vi.setSystemTime(Date.now() + RELECTURE_MS)
    await vi.waitFor(() => expect(brainServiceToken(env)).toBe(''))
  })
})
