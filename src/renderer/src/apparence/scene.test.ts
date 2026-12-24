// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * UN FOND EST UNE IMAGE : dessinée une fois, redessinée quand la fenêtre change de taille, et rien
 * entre les deux. Il est derrière le chat et le Board : une boucle y coûterait pendant tout le travail.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une image demandée au navigateur (`requestAnimationFrame`),
 * un dessin de plus quand la souris bouge, clique ou que la fenêtre reprend le focus, un fond fermé qui
 * dessine encore, ou un fond fermé qui garde la mémoire de la carte graphique.
 */
const moteur = vi.hoisted(() => ({ dessins: 0, tailles: [] as number[][], pertes: 0 }))

vi.mock('three', async (original) => ({
  ...(await original<typeof import('three')>()),
  WebGLRenderer: class {
    outputColorSpace = ''
    compileAsync = async (): Promise<void> => undefined
    getContext = (): unknown => ({ getExtension: () => null, getParameter: () => 'une carte' })
    setPixelRatio = (): void => undefined
    setSize = (largeur: number, hauteur: number): void => {
      moteur.tailles.push([largeur, hauteur])
    }
    render = (): void => {
      moteur.dessins++
    }
    dispose = (): void => undefined
    forceContextLoss = (): void => {
      moteur.pertes++
    }
  }
}))

const { dessinerFond } = await import('./scene')
const image = vi.fn(() => 1)

beforeEach(() => {
  Object.assign(moteur, { dessins: 0, tailles: [], pertes: 0 })
  image.mockClear()
  vi.stubGlobal('requestAnimationFrame', image)
})
afterEach(() => vi.unstubAllGlobals())

describe('un fond est une image immobile', () => {
  // Une matière plate et la prairie, qui est en volume.
  for (const code of ['clair', 'orange'])
    it(`${code} : un seul dessin, quoi que fasse la souris`, async () => {
      const liberer = await dessinerFond(document.createElement('canvas'), code)
      for (const nom of ['pointermove', 'pointerdown', 'focus'])
        window.dispatchEvent(new Event(nom))
      document.dispatchEvent(new Event('visibilitychange'))
      expect(moteur.dessins).toBe(1)
      expect(image).not.toHaveBeenCalled()
      liberer()
    })

  it('se redessine à la nouvelle taille de la fenêtre, et plus jamais une fois fermé', async () => {
    const liberer = await dessinerFond(document.createElement('canvas'), 'clair')
    window.dispatchEvent(new Event('resize'))
    expect(moteur.dessins).toBe(2)
    expect(moteur.tailles.at(-1)).toEqual([window.innerWidth, window.innerHeight])
    liberer()
    window.dispatchEvent(new Event('resize'))
    expect(moteur.dessins).toBe(2)
    expect(moteur.pertes).toBe(1)
  })

  it('un contexte graphique perdu cache la toile : la page garde son image de repli', async () => {
    const toile = document.createElement('canvas')
    const liberer = await dessinerFond(toile, 'clair')
    toile.dispatchEvent(new Event('webglcontextlost'))
    expect(toile.style.display).toBe('none')
    liberer()
  })

  it('refuse un fond inconnu', async () => {
    await expect(dessinerFond(document.createElement('canvas'), 'inconnu')).rejects.toThrow(
      'inconnu'
    )
  })
})
