import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppCommandBus } from '../commands/commands'
import { ouvrirCopieDeBase } from '../git/comparaison-a-la-base'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import { rougesDuLot } from './rouges-du-lot'
import { testsCiblesDuProjet } from './tests-cibles-du-projet'

/** Les règles seules ; le parcours réel (git, lanceur, fusion) est dans `rouges-du-lot.parcours.test.ts`. */
vi.mock('../git/comparaison-a-la-base', () => ({ ouvrirCopieDeBase: vi.fn() }))
vi.mock('./tests-cibles-du-projet', () => ({ testsCiblesDuProjet: vi.fn() }))

const COMMANDE = 'npm run test:cibles'
const echec = (...testsEnEchec: string[]) => ({
  statut: 'echec' as const,
  commande: COMMANDE,
  detail: 'rouge',
  testsEnEchec
})
const vert = (testsJoues: number, sansTest?: string[]): VerificationAvantPublication => ({
  statut: 'vert',
  commande: COMMANDE,
  testsJoues,
  testsCibles: true,
  ...(sansTest ? { sansTest, aLaSuiteComplete: sansTest } : {})
})

const fermer = vi.fn(async () => undefined)
/** Ce que rend chaque rejeu : dans la copie du lot, puis dans la base. */
function rejeux(par: { lot?: VerificationAvantPublication; base?: VerificationAvantPublication }) {
  vi.mocked(testsCiblesDuProjet).mockImplementation(async (_bus, racine) =>
    racine === 'BASE' ? par.base : par.lot
  )
}
const juger = (rouges: string[], fichiers = ['jeu.gd', 'image.png']) =>
  rougesDuLot({
    bus: {} as AppCommandBus,
    repo: 'LOT',
    fichiers,
    echec: echec(...rouges),
    sinon: vert(5, ['image.png'])
  })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(ouvrirCopieDeBase).mockResolvedValue({ chemin: 'BASE', fermer })
})

describe('un test ciblé rouge n’est imputé au lot que s’il en est la cause', () => {
  it('déjà rouge dans la base : le lot entre, le test est nommé, les fichiers sans test aussi', async () => {
    rejeux({ lot: echec('a'), base: echec('a') })
    expect(await juger(['a'])).toEqual({ ...vert(5, ['image.png']), dejaRouges: ['a'] })
    expect(fermer).toHaveBeenCalledTimes(1)
  })

  it('vert dans la base : c’est le lot', async () => {
    rejeux({ lot: echec('a'), base: vert(1) })
    expect(await juger(['a'])).toMatchObject({ statut: 'echec', testsEnEchec: ['a'] })
  })

  it('un seul rouge du lot suffit au refus, et lui seul est à corriger', async () => {
    rejeux({ lot: echec('a', 'b'), base: echec('a') })
    const v = await juger(['a', 'b', 'lent'])
    expect(v).toMatchObject({
      statut: 'echec',
      testsEnEchec: ['b'],
      instablesSousCharge: ['lent']
    })
    expect(v).toHaveProperty('detail', expect.stringContaining('déjà rouge(s) avant le lot : a'))
  })

  it('rouge sous charge, vert seul : le lot entre, sans ouvrir la base', async () => {
    rejeux({ lot: vert(1) })
    expect(await juger(['lent'])).toEqual({
      ...vert(5, ['image.png']),
      instablesSousCharge: ['lent']
    })
    expect(ouvrirCopieDeBase).not.toHaveBeenCalled()
  })

  it('un test rouge que le lot modifie reste le sien, même déjà rouge avant', async () => {
    rejeux({ lot: echec('a'), base: echec('a') })
    expect(await juger(['a'], ['a'])).toMatchObject({ statut: 'echec', testsEnEchec: ['a'] })
  })

  it.each<[string, Parameters<typeof rejeux>[0]]>([
    ['rejeu sans verdict', { lot: { statut: 'non-verifie', raison: 'coupé' } }],
    ['rejeu qui ne joue pas tous les rouges', { lot: vert(1) }],
    ['rejeu qui laisse un test de côté', { lot: vert(2, ['b']) }],
    ['rejeu rouge sans nom', { lot: echec() }],
    [
      'base sans verdict',
      { lot: echec('a', 'b'), base: { statut: 'non-verifie', raison: 'coupé' } }
    ]
  ])('le doute laisse le refus entier : %s', async (_, par) => {
    rejeux(par)
    expect(await juger(['a', 'b'])).toMatchObject({ statut: 'echec', testsEnEchec: ['a', 'b'] })
  })

  it('copie de la base impossible : le refus reste', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.mocked(ouvrirCopieDeBase).mockRejectedValue(new Error('git'))
    rejeux({ lot: echec('a') })
    expect(await juger(['a'])).toMatchObject({ statut: 'echec', testsEnEchec: ['a'] })
  })
})
