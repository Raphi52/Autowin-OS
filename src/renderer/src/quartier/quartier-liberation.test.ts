import { describe, expect, it, vi } from 'vitest'
import { preparerALaDemande, rendreLesImages } from './quartier-liberation'

/*
 * Le décor « libéré » gardait ses ~330 Mo jusqu'à un ramassage forcé (mesuré par
 * `scripts/cdp-fuite-fenetre.mjs --gestes veille`) : une toile dont on perd la référence ne rend sa
 * surface que lorsque le ramasse-miettes passe, et rien ne le presse.
 */
describe('rendreLesImages', () => {
  it('vide les toiles et ferme les images décompressées', () => {
    const toile = { width: 3024, height: 9520 }
    const bitmap = { width: 10, height: 10, close: vi.fn() }
    rendreLesImages([
      toile as unknown as HTMLCanvasElement,
      undefined,
      bitmap as unknown as ImageBitmap
    ])
    expect(toile).toEqual({ width: 0, height: 0 })
    expect(bitmap.close).toHaveBeenCalledOnce()
  })
})

describe('preparerALaDemande', () => {
  it('prépare une seule fois, et rend null en attendant', async () => {
    const fabriquer = vi.fn(async (cle: string) => `planche ${cle}`)
    const d = preparerALaDemande(fabriquer, vi.fn())
    expect(d.lire('renard')).toBeNull()
    expect(d.lire('renard')).toBeNull()
    await d.preparer('renard')
    expect(d.lire('renard')).toBe('planche renard')
    expect(fabriquer).toHaveBeenCalledOnce()
  })

  it('retente à la demande suivante un chargement en échec', async () => {
    const fabriquer = vi.fn<(cle: string) => Promise<string>>()
    fabriquer.mockRejectedValueOnce(new Error('réseau')).mockResolvedValueOnce('planche')
    const d = preparerALaDemande(fabriquer, vi.fn())
    await expect(d.preparer('panda')).rejects.toThrow('réseau')
    await expect(d.preparer('panda')).resolves.toBe('planche')
  })

  it('rend tout ce qui est prêt quand la scène se ferme', async () => {
    const rendre = vi.fn()
    const d = preparerALaDemande(async (cle: string) => cle, rendre)
    await d.preparer('tanuki')
    await d.preparer('renard')
    d.liberer()
    expect(rendre.mock.calls.map(([p]) => p)).toEqual(['tanuki', 'renard'])
    expect(d.lire('tanuki')).toBeNull()
  })

  it('rend aussi la planche qui finit de se préparer APRÈS la fermeture', async () => {
    const rendre = vi.fn()
    let finir: (p: string) => void = () => undefined
    const fabriquer = vi.fn(() => new Promise<string>((r) => (finir = r)))
    const d = preparerALaDemande(fabriquer, rendre)
    const attente = d.preparer('panda')
    d.liberer()
    finir('planche')
    await attente
    expect(rendre).toHaveBeenCalledExactlyOnceWith('planche')
    expect(d.lire('panda')).toBeNull()
    expect(fabriquer).toHaveBeenCalledOnce()
  })
})
