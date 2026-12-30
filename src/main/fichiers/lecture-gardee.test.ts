import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from './attendre-que.test-helpers'
import { existeGarde, RELECTURE_MS } from './lecture-gardee'

const disque = vi.hoisted(() => ({ questions: 0 }))
vi.mock('node:fs', async (importOriginal) => {
  const reel = await importOriginal<typeof import('node:fs')>()
  const existsSync = (chemin: string): boolean => {
    disque.questions++
    return reel.existsSync(chemin)
  }
  return { ...reel, existsSync, default: { ...reel, existsSync } }
})

describe('existeGarde — le disque n’est plus interrogé en bloquant à chaque appel', () => {
  let racine: string
  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'existe-garde-'))
    disque.questions = 0
  })
  afterEach(() => {
    vi.restoreAllMocks()
    rmSync(racine, { recursive: true, force: true })
  })

  it('ne bloque qu’une fois pour un dossier présent', () => {
    for (let i = 0; i < 13; i++) expect(existeGarde(racine)).toBe(true)
    expect(disque.questions).toBe(1)
  })

  it('ne garde jamais une absence : un dossier créé après coup se voit tout de suite', () => {
    const tardif = join(racine, 'tardif')
    expect(existeGarde(tardif)).toBe(false)
    mkdirSync(tardif)
    expect(existeGarde(tardif)).toBe(true)
  })

  it('voit la disparition après une revérification en arrière-plan', async () => {
    const dossier = join(racine, 'retire')
    mkdirSync(dossier)
    expect(existeGarde(dossier)).toBe(true)
    rmSync(dossier, { recursive: true })
    const plusTard = Date.now() + RELECTURE_MS
    vi.spyOn(Date, 'now').mockReturnValue(plusTard)
    existeGarde(dossier)
    await attendreQue(() => !existeGarde(dossier))
  })
})
