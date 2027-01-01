import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noterLaDemandeFinie } from './demande-finie'

/**
 * L'état noté est ce que la porte fera entrer seul si la demande suivante est refusée : noté à tort, il publie
 * un travail à moitié écrit ; oublié, il perd une demande finie. Git est joué ici ; les tours entiers passent
 * par `fin-de-tour.harness.ts`.
 */
const copie = vi.hoisted(() => ({ base: 'base' as string | undefined, arbre: async () => 'arbre' }))
vi.mock('../git/photo-du-code', async (importer) => ({
  ...(await importer<typeof import('../git/photo-du-code')>()),
  lireLaBaseDuFil: async () => copie.base
}))
vi.mock('../orchestration/garder-un-essai', async (importer) => ({
  ...(await importer<typeof import('../orchestration/garder-un-essai')>()),
  arbreDeLaCopie: () => copie.arbre()
}))

const REF = 'refs/autowin/demande-finie/conv-1'
const FINI = [
  { role: 'user', content: 'Corrige la facture' },
  { role: 'assistant', content: 'Facture corrigée.', turnId: 't1', status: 'completed' }
]
let gestes: string[]
let note: string
let fichiers: string
beforeEach(() => {
  gestes = []
  note = ''
  fichiers = 'a.ts\0'
  copie.base = 'base'
  copie.arbre = async () => 'arbre'
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const git = async (args: string[]): Promise<string> => {
  if (args[0] === 'for-each-ref') return note
  if (args[0] === 'diff') return fichiers
  gestes.push(args[0] === '-c' ? args.slice(2, 6).join(' ') : args.join(' '))
  return args.includes('commit-tree') ? 'etat\n' : ''
}
const noter = (
  plus: Partial<Parameters<typeof noterLaDemandeFinie>[0]> = {}
): Promise<string | undefined> =>
  noterLaDemandeFinie({
    copie: tmpdir(),
    conversationId: 'conv-1',
    messages: FINI,
    demande: 'Autre chose',
    tourRepris: false,
    runGit: git,
    ...plus
  })
const ECRITS = ['commit-tree arbre -p base', `update-ref ${REF} etat`]

describe('noterLaDemandeFinie', () => {
  it('une demande finie est notée sur la base du fil ; déjà notée telle quelle, elle est rendue', async () => {
    expect(await noter()).toBe('etat')
    expect(gestes).toEqual(ECRITS)
    gestes = []
    note = 'ancien base arbre\n'
    expect(await noter()).toBe('ancien')
    expect(gestes).toEqual([])
    // Un autre contenu, ou une base qui a avancé : l'ancien état ne vaut plus.
    for (const perime of ['ancien base autre-arbre', 'ancien autre-base arbre']) {
      gestes = []
      note = perime
      expect(await noter(), perime).toBe('etat')
      expect(gestes, perime).toEqual(ECRITS)
    }
  })

  it('un travail coupé ou repris ne finit rien : l’état d’avant reste, s’il vaut encore', async () => {
    const coupe = [FINI[0]!, { ...FINI[1]!, status: 'interrupted' }]
    note = 'ancien base autre-arbre'
    expect(await noter({ tourRepris: true })).toBe('ancien')
    expect(await noter({ messages: coupe })).toBe('ancien')
    expect(await noter({ messages: [] })).toBe('ancien')
    note = 'ancien autre-base arbre'
    expect(await noter({ tourRepris: true })).toBeUndefined()
    expect(gestes).toEqual([])
  })

  it('plus aucun écart avec la base : l’état noté est retiré ; sans état, rien à retirer', async () => {
    fichiers = ''
    expect(await noter()).toBeUndefined()
    expect(gestes).toEqual([])
    note = 'ancien base autre-arbre'
    expect(await noter()).toBeUndefined()
    expect(gestes).toEqual([`update-ref -d ${REF} ancien`])
  })

  it('sans copie, sans base ou avec un nom de fil douteux : rien', async () => {
    expect(await noter({ copie: undefined })).toBeUndefined()
    expect(await noter({ copie: join(tmpdir(), 'autowin-jamais-cree') })).toBeUndefined()
    expect(await noter({ conversationId: '../x' })).toBeUndefined()
    copie.base = undefined
    expect(await noter()).toBeUndefined()
    expect(gestes).toEqual([])
    expect(console.warn).not.toHaveBeenCalled()
  })

  it('une panne de git ne retient pas le tour, et se dit', async () => {
    copie.arbre = () => Promise.reject(new Error('index verrouillé'))
    expect(await noter()).toBeUndefined()
    expect(vi.mocked(console.warn).mock.calls[0]!.join(' ')).toContain('index verrouillé')
  })

  it('trop lent : le tour part sans l’état, et rien n’est écrit ensuite', async () => {
    vi.useFakeTimers()
    for (const vide of [false, true]) {
      fichiers = vide ? '' : 'a.ts\0'
      note = vide ? 'ancien base autre-arbre' : ''
      gestes = []
      let repondre!: (arbre: string) => void
      copie.arbre = () => new Promise((suite) => (repondre = suite))
      const attendu = noter()
      await vi.advanceTimersByTimeAsync(4_999)
      const vu = vi.fn()
      void attendu.then(vu)
      await vi.advanceTimersByTimeAsync(0)
      expect(vu).not.toHaveBeenCalled()
      await vi.advanceTimersByTimeAsync(1)
      expect(await attendu).toBeUndefined()
      repondre('arbre')
      await vi.advanceTimersByTimeAsync(10)
      expect(gestes.filter((geste) => geste.startsWith('update-ref'))).toEqual([])
    }
    // À temps, le minuteur est rendu : il ne tient pas l'app ouverte.
    copie.arbre = async () => 'arbre'
    await noter()
    expect(vi.getTimerCount()).toBe(0)
  })
})
