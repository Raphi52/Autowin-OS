// @vitest-environment happy-dom
import { act, createElement, forwardRef, useImperativeHandle } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * CE QUE LA VUE FAIT DE LA CAMÉRA, avec une fausse scène 3D qui retient la pose. Les règles pures vivent
 * dans `graph-camera.test.ts` et `graph-etiquettes-cadence.test.ts` ; ici on vérifie que la vue s'en sert.
 * Entrées qui doivent faire échouer : une fiche fermée ou un Brain quitté qui laisse le gros plan, ou des
 * étiquettes relues à chaque image alors que rien n'a bougé (la fenêtre en mourait, 2 894 passages).
 */
type Point = { x: number; y: number; z: number }
const scene = vi.hoisted(() => ({
  pose: { x: 0, y: 0, z: 0 } as Point,
  cible: { x: 0, y: 0, z: 0 } as Point,
  proprietes: {} as Record<string, (...a: unknown[]) => void>
}))

vi.mock('react-force-graph-3d', () => ({
  default: forwardRef(function FausseScene(proprietes: Record<string, unknown>, ref) {
    scene.proprietes = proprietes as typeof scene.proprietes
    useImperativeHandle(ref, () => ({
      cameraPosition: (position?: Point, cible?: Point) => {
        if (position) scene.pose = { ...position }
        if (cible) scene.cible = { ...cible }
        return scene.pose
      },
      controls: () => ({ target: scene.cible, mouseButtons: {}, touches: {}, update: vi.fn() }),
      graph2ScreenCoords: (x: number, y: number) => ({ x, y }),
      d3Force: () => ({ distance: vi.fn(), strength: vi.fn() }),
      d3ReheatSimulation: vi.fn(),
      pauseAnimation: vi.fn(),
      resumeAnimation: vi.fn(),
      refresh: vi.fn(),
      scene: () => ({ add: vi.fn(), remove: vi.fn(), traverse: vi.fn(), children: [] }),
      zoomToFit: vi.fn()
    }))
    return null
  })
}))

import { GraphView } from './GraphView'
import { oublierRendusRecents, vueDominanteRecente } from './rendu-long'

const DEPART = { x: 10, y: 20, z: 900 }
const NOEUDS = [1, 2].map((n) => ({
  id: `notes/${n}.md`,
  label: `note ${n}`,
  group: 1,
  file: `C:/brain/notes/${n}.md`,
  theme: 'theme/a',
  themes: ['theme/a'],
  x: 100 * n,
  y: 50,
  z: 30
}))
let hote: HTMLDivElement
let root: Root
let mesures: number

const attendre = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 12; i += 1) await Promise.resolve()
  })
/** Joue les images que la vue a demandées, sans dépendre de l'horloge du poste. */
let images: Array<FrameRequestCallback | undefined>
const passerUneImage = (): void => {
  const aJouer = images
  images = []
  act(() => aJouer.forEach((image) => image?.(0)))
}
const ouvrir = async (n: number): Promise<void> => {
  await act(async () => scene.proprietes.onNodeClick!(NOEUDS[n]))
  await attendre()
}

beforeEach(async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  localStorage.clear()
  images = []
  const poses = { decalage: 0 }
  vi.stubGlobal('requestAnimationFrame', (image: FrameRequestCallback) => {
    images.push(image)
    return (poses.decalage += 1)
  })
  vi.stubGlobal('cancelAnimationFrame', () => undefined)
  mesures = 0
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => {
    mesures += 1
    return 20
  })
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
  window.matchMedia = vi.fn().mockReturnValue({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn()
  })
  const graphe = { nodes: NOEUDS, links: [] }
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      listBrains: vi.fn().mockResolvedValue([
        { id: 'a', label: 'A', path: 'C:/a', sizeMb: 1, kind: 'vault' },
        { id: 'b', label: 'B', path: 'C:/b', sizeMb: 1, kind: 'vault' }
      ]),
      loadBrainGraphPreview: vi.fn().mockResolvedValue(graphe),
      loadBrainGraph: vi.fn().mockResolvedValue(graphe),
      loadBrainThemes: vi.fn().mockResolvedValue([{ id: 'theme/a', label: 'A', count: 2 }]),
      loadBrainThemeNodes: vi.fn().mockResolvedValue([]),
      loadBrainNeighborhood: vi.fn().mockResolvedValue({ nodes: [], links: [] }),
      readNodeFile: vi.fn().mockResolvedValue({ path: 'a.md', content: 'contenu' }),
      searchBrain: vi.fn().mockResolvedValue({ status: 'empty', note: '', query: '', results: [] }),
      listInbox: vi.fn().mockResolvedValue([]),
      brainAffectations: vi.fn().mockResolvedValue({ affectations: [] })
    }
  })
  hote = document.body.appendChild(document.createElement('div'))
  root = createRoot(hote)
  await act(async () =>
    root.render(createElement(GraphView, { active: true, onCleanMemory: vi.fn() }))
  )
  await attendre()
  scene.pose = { ...DEPART }
  scene.cible = { x: 1, y: 2, z: 3 }
})
afterEach(() => {
  act(() => root.unmount())
  hote.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('le point de vue est rendu quand on quitte une fiche', () => {
  it('fermée après deux fiches de suite : on revient d’où l’on était parti', async () => {
    await ouvrir(0)
    expect(scene.pose).not.toEqual(DEPART)
    await ouvrir(1)
    await act(async () => scene.proprietes.onBackgroundClick!())
    expect(scene.pose).toEqual(DEPART)
    expect(scene.cible).toEqual({ x: 1, y: 2, z: 3 })
  })

  it('la vue rendue n’est pas rejouée : la fiche suivante repart de la pose du moment', async () => {
    await ouvrir(0)
    await act(async () => scene.proprietes.onBackgroundClick!())
    scene.pose = { x: 7, y: 7, z: 700 }
    await ouvrir(1)
    await act(async () => scene.proprietes.onBackgroundClick!())
    expect(scene.pose).toEqual({ x: 7, y: 7, z: 700 })
  })

  it('en changeant de Brain, on ne reste pas en gros plan sur un nœud absent', async () => {
    await ouvrir(0)
    const choix = hote.querySelector('.graph-toolbar select') as HTMLSelectElement
    await act(async () => {
      choix.value = 'C:/b'
      choix.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(scene.pose).toEqual(DEPART)
  })
})

describe('les étiquettes de thèmes ne travaillent que si la vue a bougé', () => {
  const etiquette = (): HTMLElement => hote.querySelector('.theme-cluster-label') as HTMLElement
  const placer = (): void => {
    etiquette().style.transform = 'none'
  }
  const placee = (): boolean => etiquette().style.transform !== 'none'

  it.each([
    ['image par image', () => passerUneImage()],
    ['à chaque pas de la simulation', () => act(() => scene.proprietes.onEngineTick!())]
  ])('%s : rien n’est relu ni replacé sans mouvement, tout l’est après', (_nom, declencher) => {
    declencher()
    declencher()
    placer()
    const avant = mesures
    for (let i = 0; i < 5; i += 1) declencher()
    expect(placee()).toBe(false)
    scene.pose = { ...DEPART, z: 500 }
    declencher()
    expect(placee()).toBe(true)
    // La taille d'une étiquette ne change pas avec la caméra : elle n'est mesurée qu'une fois.
    expect(mesures).toBe(avant)
  })

  it('un passage long porte son nom dans le relevé des gels', () => {
    passerUneImage()
    oublierRendusRecents()
    let horloge = 0
    vi.spyOn(performance, 'now').mockImplementation(() => (horloge += 80))
    scene.pose = { ...DEPART, z: 400 }
    act(() => scene.proprietes.onEngineTick!())
    expect(vueDominanteRecente()).toBe('graph:etiquettes')
  })
})
