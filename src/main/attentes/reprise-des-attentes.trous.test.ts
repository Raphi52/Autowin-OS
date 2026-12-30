import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import * as stdoutJournal from '../runs/stdout-journal'
import { suivreLAppelRepris } from './reprise-des-attentes'
import * as suiviDesAttentes from './suivi-des-attentes'

vi.mock('../runs/stdout-journal', { spy: true })
vi.mock('./suivi-des-attentes', { spy: true })

let dossier: string
let journalPath: string
let suivi: { arreter(): void } | undefined
let lues: Array<[string, boolean | undefined]>
let options: Parameters<typeof suiviDesAttentes.suivreLesAttentes>[0] | undefined
let arrets: number
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'reprise-attentes-'))
  journalPath = join(dossier, 'appel-1.stdout.jsonl')
  lues = []
  arrets = 0
  options = undefined
  vi.mocked(suiviDesAttentes.suivreLesAttentes).mockImplementation((o) => {
    options = o
    return {
      lireLigne: (ligne: string, neuve?: boolean) => void lues.push([ligne, neuve]),
      arreter: () => void (arrets += 1)
    } as never
  })
})
afterEach(() => {
  suivi?.arreter()
  suivi = undefined
  vi.clearAllMocks()
  rmSync(dossier, { recursive: true, force: true })
})
const suivre = (champs: object = {}): void => {
  suivi = suivreLAppelRepris({
    provider: 'claude',
    journalPath,
    emettre: () => undefined,
    dossier,
    pollMs: 10,
    ...champs
  })
}

describe('suivreLAppelRepris', () => {
  it('relit ce qui est déjà écrit sans le dire neuf, puis suit le neuf ; arrêté, il se tait', async () => {
    writeFileSync(journalPath, '{"n":1}\n')
    suivre()
    await attendreQue(() => lues.length > 0)
    appendFileSync(journalPath, '{"n":2}\n')
    await attendreQue(() => lues.length > 1)
    expect(lues).toEqual([
      ['{"n":1}', false],
      ['{"n":2}', undefined]
    ])
    expect(options?.cle).toBe('appel-1')
    suivi?.arreter()
    expect(arrets).toBe(1)
  })

  it('journal tenu un instant : le suivi attend et reprend', async () => {
    vi.mocked(stdoutJournal.tailJournalOnce).mockRejectedValueOnce(new Error('EBUSY'))
    writeFileSync(journalPath, '{"n":1}\n')
    suivre()
    await attendreQue(() => lues.length > 0)
    expect(lues).toEqual([['{"n":1}', false]])
  })

  it('un fournisseur qu’on ne sait pas lire n’est pas suivi', async () => {
    writeFileSync(journalPath, '{"n":1}\n')
    suivre({ provider: 'inconnu' })
    suivi?.arreter()
    expect(suiviDesAttentes.suivreLesAttentes).not.toHaveBeenCalled()
  })

  it('un silence arrive avec ses gestes ; sortie illisible : dits inconnus', async () => {
    const vus: unknown[] = []
    writeFileSync(journalPath, '{"n":1}\n')
    suivre({ agir: (s: unknown) => void vus.push(s) })
    await attendreQue(() => options !== undefined)
    const silence = { cause: 'modele-muet', silenceMs: 1, gestes: ['ancien'] } as never
    options!.agir!(silence)
    await attendreQue(() => vus.length === 1)
    suivi?.arreter()
    rmSync(journalPath)
    options!.agir!(silence)
    await attendreQue(() => vus.length === 2)
    expect(vus).toMatchObject([
      { silenceMs: 1, gestes: [] },
      { silenceMs: 1, gestes: ['sortie illisible : gestes inconnus'] }
    ])
  })
})
