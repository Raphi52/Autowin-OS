import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { outilsDuChat } from '../chat/chat-mcp'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { dernieresGenes, genesStorePath } from '../runs/genes-store'
import { AppCommandBus, CATALOG } from './commands'

/** `signaler_gene` par le vrai bus : le fil vient de l'appel, jamais des arguments de l'agent. */
let base: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'bus-genes-'))
  configureAutowinAppDataBase(base)
})
afterEach(async () => {
  await attendreFichier(genesStorePath())
  configureAutowinAppDataBase(undefined)
  rmSync(base, { recursive: true, force: true })
})

const bus = (): AppCommandBus =>
  new AppCommandBus(
    {
      executionWorkspace: process.cwd(),
      conversations: { get: () => undefined, listResumes: () => [] }
    } as never,
    () => undefined
  )

describe('signaler_gene', () => {
  it('garde la phrase, signée du fil de l’appel', async () => {
    const r = await bus().exec(
      'signaler_gene',
      { gene: 'Le refus ne dit pas quoi écrire', conversationId: 'conv-autre' },
      'conv-1'
    )
    expect(r.ok).toBe(true)
    expect(dernieresGenes(5)).toMatchObject([
      { gene: 'Le refus ne dit pas quoi écrire', conversationId: 'conv-1' }
    ])
  })

  it('refuse une phrase vide ou un appel sans fil, et n’écrit rien', async () => {
    const vide = await bus().exec('signaler_gene', { gene: ' ' }, 'conv-1')
    expect(vide).toMatchObject({ ok: false, error: expect.stringContaining('`gene`') })
    const sansFil = await bus().exec('signaler_gene', { gene: 'une phrase' })
    expect(sansFil).toMatchObject({ ok: false, error: expect.stringContaining('fil') })
    expect(dernieresGenes(5)).toEqual([])
  })

  it('est offert aux agents du chat', () => {
    expect(outilsDuChat(CATALOG)).toContain('signaler_gene')
  })
})
