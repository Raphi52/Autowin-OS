// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
// Chargés ici, hors du délai d'un essai : `main.tsx`, réimporté à chaque fois, les trouve déjà transformés.
import './racine-selon-le-pont'
import './components/BarriereErreur'
import './components/rendu-long'
import './theme-mode'
import './apparence/apparence'
import './langue'

/**
 * LE VRAI `main.tsx`, avec une fausse interface à la place d'`App`. Entrées qui doivent faire échouer ce
 * fichier : monter `<App />` sans passer par `racineSelonLePont` (écran noir dans un navigateur
 * ordinaire), ou retirer la barrière `racine` (une panne du menu laisse la fenêtre noire).
 */
const etat = vi.hoisted(() => ({
  panne: false,
  racines: [] as Array<{ unmount: () => void }>
}))

vi.mock('./App', () => ({
  default: () => {
    if (etat.panne) throw new Error('menu illisible')
    return <p data-testid="interface">interface</p>
  }
}))
// La vraie racine React, retenue pour la démonter après chaque essai.
vi.mock('react-dom/client', async (original) => {
  const reel = await original<typeof import('react-dom/client')>()
  return {
    ...reel,
    createRoot: (cible: Element) => {
      const racine = reel.createRoot(cible)
      etat.racines.push(racine)
      return racine
    }
  }
})
// Les services de fond n'ont pas de sujet ici, et survivraient au test.
vi.mock('./gel-renderer', () => ({ surveillerGelsRenderer: vi.fn() }))
vi.mock('./mesures-react', () => ({ installerMesuresReactSansRetenue: vi.fn() }))
vi.mock('./animations-par-crans', () => ({ installerAnimationsParCrans: vi.fn() }))
vi.mock('./animations-hors-champ', () => ({ installerPauseHorsChamp: vi.fn() }))
vi.mock('./repos-fenetre', () => ({ installerReposFenetre: vi.fn() }))
vi.mock('./modalite-saisie', () => ({ installerModaliteSaisie: vi.fn() }))
vi.mock('./copie-propre', () => ({ installerCopiePropre: vi.fn() }))
vi.mock('./quartier/agents-quartier', () => ({ demarrerAgentsQuartier: vi.fn() }))

const present = (repere: string): Element | null =>
  document.querySelector(`[data-testid="${repere}"]`)

async function demarrer(api: object | undefined): Promise<void> {
  Object.defineProperty(window, 'api', { configurable: true, value: api })
  vi.resetModules()
  await act(async () => {
    await import('./main')
  })
}

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  // React écrit chaque erreur attrapée dans la console : voulu, mais ce n'est pas le sujet.
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
  etat.panne = false
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  act(() => etat.racines.splice(0).forEach((racine) => racine.unmount()))
  vi.restoreAllMocks()
})

describe('main.tsx', () => {
  it('monte l’interface quand le pont d’Electron est là', async () => {
    await demarrer({})
    expect(present('interface')).not.toBeNull()
    expect(present('hors-electron')).toBeNull()
  })

  it('sans le pont, explique pourquoi au lieu de monter l’interface', async () => {
    await demarrer(undefined)
    expect(present('interface')).toBeNull()
    expect(present('hors-electron')).not.toBeNull()
  })

  it('une panne de toute l’interface laisse un message et un bouton, pas une fenêtre noire', async () => {
    etat.panne = true
    await demarrer({})
    const bloc = present('barriere-erreur')
    expect(bloc?.getAttribute('data-niveau')).toBe('racine')
    expect(bloc?.textContent).toContain('menu illisible')
    expect(present('barriere-reessayer')).not.toBeNull()
  })
})
