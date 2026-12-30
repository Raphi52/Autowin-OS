import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executerRelaisAcp } from './agy-acp'

vi.mock('./agy-acp', () => ({ executerRelaisAcp: vi.fn() }))

/** Le programme lancé pour de vrai : son entrée, ses lignes, son code de sortie. */
describe('agy-acp-relais : le programme du relais', () => {
  const stdin = Object.getOwnPropertyDescriptor(process, 'stdin')!
  let entree: PassThrough
  let lignes: string[]
  let sortie: Promise<number>

  beforeEach(() => {
    vi.resetModules()
    entree = new PassThrough()
    lignes = []
    Object.defineProperty(process, 'stdin', { value: entree, configurable: true })
    vi.spyOn(process.stdout, 'write').mockImplementation((t) => (lignes.push(String(t)), true))
    sortie = new Promise((resoudre) => {
      vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
        resoudre(code)
        // Un vrai `exit` ne revient pas : la suite ne doit pas s’exécuter.
        return new Promise(() => undefined)
      }) as never)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(executerRelaisAcp).mockReset()
    Object.defineProperty(process, 'stdin', stdin)
    process.removeAllListeners('SIGTERM')
  })

  const jouer = async (brut: string): Promise<number> => {
    await import('./agy-acp-relais')
    entree.end(brut)
    return sortie
  }

  it.each([
    ['  ', 'entrée ACP vide'],
    ['{"bin": ', 'entrée ACP JSON invalide']
  ])('entrée « %s » : une ligne d’erreur, puis le code 1', async (brut, error) => {
    vi.mocked(executerRelaisAcp).mockResolvedValue(0)
    expect(await jouer(brut)).toBe(1)
    expect(lignes.map((l) => JSON.parse(l))[0]).toEqual({
      event: 'result',
      result: { status: 'ERROR', error }
    })
  })

  it('entrée lisible : le relais est joué, ses lignes sortent, son code est rendu', async () => {
    vi.mocked(executerRelaisAcp).mockImplementation(async (recu, deps) => {
      deps.ecrireLigne(JSON.stringify(recu))
      return 7
    })
    expect(await jouer(' {"bin":"agy"} ')).toBe(7)
    expect(lignes).toEqual(['{"bin":"agy"}\n'])
  })
})
