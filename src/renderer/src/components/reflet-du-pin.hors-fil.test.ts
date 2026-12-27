// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * LA BORDURE LUMINEUSE NE SE DESSINE PLUS DANS LE FIL DE L'AFFICHAGE. Peinte 30 fois par seconde sur
 * chaque bloc en cours, elle y prenait 8 % du temps et réveillait la page entière à chaque image, pendant
 * la frappe et le défilement (relevé du 2026-12-22 sur l'app ouverte). Un travailleur la dessine ; s'il
 * ne démarre pas, la page la dessine comme avant.
 */
type Message = { quoi: string; id?: number; visible?: boolean; reglage?: { l: number; h: number } }
const observateurs = {
  champ: [] as Array<(e: unknown[]) => void>,
  taille: [] as Array<(e: unknown[]) => void>
}
let travailleurs: FauxTravailleur[] = []
let demarre = true

class FauxTravailleur {
  recus: Message[] = []
  transferts: unknown[] = []
  onmessage: ((e: unknown) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  termine = false
  constructor() {
    travailleurs.push(this)
    setTimeout(() => (demarre ? this.onmessage?.({ data: 'pret' }) : this.onerror?.({})), 0)
  }
  postMessage(message: Message, transferts: unknown[] = []): void {
    this.recus.push(message)
    this.transferts.push(...transferts)
  }
  terminate(): void {
    this.termine = true
  }
}

const dessins = vi.fn()
const transferer = vi.fn(() => ({ toile: 'hors fil' }))

beforeEach(() => {
  vi.resetModules()
  travailleurs = []
  demarre = true
  dessins.mockClear()
  transferer.mockClear()
  observateurs.champ.length = 0
  observateurs.taille.length = 0
  const observateur = (liste: Array<(e: unknown[]) => void>) =>
    class {
      constructor(rappel: (e: unknown[]) => void) {
        liste.push(rappel)
      }
      observe = vi.fn()
      unobserve = vi.fn()
    }
  vi.stubGlobal('IntersectionObserver', observateur(observateurs.champ))
  vi.stubGlobal('ResizeObserver', observateur(observateurs.taille))
  vi.stubGlobal('OffscreenCanvas', class {})
  vi.stubGlobal('Worker', FauxTravailleur)
  vi.stubGlobal(
    'Image',
    class {
      src = ''
      decode = async (): Promise<void> => undefined
    }
  )
  HTMLCanvasElement.prototype.transferControlToOffscreen = transferer as never
  HTMLCanvasElement.prototype.getContext = (() => ({
    drawImage: () => undefined,
    getImageData: (_x: number, _y: number, l: number, h: number) => ({
      data: new Uint8ClampedArray(l * h * 4)
    }),
    createImageData: (l: number, h: number) => ({ data: new Uint8ClampedArray(l * h * 4) }),
    putImageData: dessins
  })) as never
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

function bloc(): HTMLElement {
  const conteneur = document.createElement('span')
  for (const classe of ['cadre-reflet__lumiere', 'cadre-reflet__anneau']) {
    const canvas = document.createElement('canvas')
    canvas.className = classe
    conteneur.append(canvas)
  }
  document.body.append(conteneur)
  return conteneur
}
const paraitre = (target: HTMLElement): void => {
  observateurs.taille[0]([{ target, contentRect: { width: 376, height: 66 } }])
  observateurs.champ[0]([{ target, isIntersecting: true }])
}
const attendre = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms))

describe('la bordure lumineuse — hors du fil de l’affichage', () => {
  it('se dessine dans le travailleur : la page ne peint rien', async () => {
    const { brancherLeReflet } = await import('./reflet-du-pin')
    const conteneur = bloc()
    brancherLeReflet(conteneur)
    paraitre(conteneur)
    await attendre(120)
    const [travailleur] = travailleurs
    expect(travailleur.recus.map((m) => m.quoi)).toEqual(['source', 'poser', 'regler', 'montrer'])
    expect(travailleur.recus[2].reglage).toMatchObject({ l: 356, h: 46 })
    expect(transferer).toHaveBeenCalledTimes(2)
    expect(dessins).not.toHaveBeenCalled()
  })

  it('un bloc monté deux fois de suite (React en développement) n’est confié qu’une fois', async () => {
    const { brancherLeReflet } = await import('./reflet-du-pin')
    const conteneur = bloc()
    brancherLeReflet(conteneur)()
    brancherLeReflet(conteneur)
    paraitre(conteneur)
    await attendre(60)
    expect(transferer).toHaveBeenCalledTimes(2)
    expect(travailleurs[0].recus.at(-1)).toMatchObject({ quoi: 'montrer', visible: true })
    expect(travailleurs[0].recus.map((m) => m.quoi)).not.toContain('retirer')
  })

  it('un bloc fini est rendu : le travailleur le retire', async () => {
    const { brancherLeReflet } = await import('./reflet-du-pin')
    const conteneur = bloc()
    const debrancher = brancherLeReflet(conteneur)
    paraitre(conteneur)
    await attendre(30)
    debrancher()
    conteneur.remove()
    await attendre(30)
    expect(travailleurs[0].recus.at(-1)?.quoi).toBe('retirer')
  })

  it('sans travailleur, la page dessine la bordure elle-même', async () => {
    demarre = false
    const { brancherLeReflet } = await import('./reflet-du-pin')
    const conteneur = bloc()
    const debrancher = brancherLeReflet(conteneur)
    paraitre(conteneur)
    await vi.waitFor(() => expect(dessins).toHaveBeenCalled())
    expect(transferer).not.toHaveBeenCalled()
    expect(travailleurs[0].termine).toBe(true)
    // Débranchée, elle cesse de peindre ; sinon sa boucle survivrait au test et casserait la suite.
    debrancher()
    conteneur.remove()
    await attendre(100)
    dessins.mockClear()
    await attendre(100)
    expect(dessins).not.toHaveBeenCalled()
  })
})
