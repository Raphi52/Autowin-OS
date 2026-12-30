import { afterEach, describe, expect, it, vi } from 'vitest'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { arreterLeRelaisDuJournal, processusPortantLeMotif } from './arret-du-relais'

vi.mock('../gel/execution-hors-fil', () => ({ execFileHorsFil: vi.fn() }))
afterEach(() => vi.restoreAllMocks())

describe.runIf(process.platform === 'win32')('la recherche du relais dans les processus', () => {
  it('impossible : dite dans le journal, et rien n’est tué', async () => {
    vi.mocked(execFileHorsFil).mockRejectedValueOnce(new Error('délai dépassé'))
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const tuer = vi.fn(async () => undefined)
    expect(await arreterLeRelaisDuJournal('j.jsonl', { tuer })).toEqual([])
    expect(tuer).not.toHaveBeenCalled()
    expect(avertir).toHaveBeenCalledOnce()
  })

  it('ne garde que des numéros de processus, jamais le nôtre ni zéro', async () => {
    vi.mocked(execFileHorsFil).mockResolvedValueOnce({
      stdout: `1\r\n0\r\n-4\r\nbruit\r\n\r\n${process.pid}\r\n 812 \r\n`
    } as never)
    expect(await processusPortantLeMotif('QUJD')).toEqual([1, 812])
  })
})
