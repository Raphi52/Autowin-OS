// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EtatDuMoteurAffiche } from '../../../shared/moteur-perime'
import { AvertissementMoteur, RELECTURE_DU_MOTEUR_MS } from './AvertissementMoteur'

const PERIME = { perime: true, fichier: 'src/main/index.ts', retardMs: 12 * 60_000 }
const attente = (
  ecart: Partial<NonNullable<EtatDuMoteurAffiche['redemarrage']>> = {}
): EtatDuMoteurAffiche['redemarrage'] => ({
  enFile: true,
  departsRetenus: false,
  filsEnCours: 3,
  filsEnAttente: 0,
  ...ecart
})

describe('avertissement « moteur périmé »', () => {
  let etat: EtatDuMoteurAffiche
  let racine: Root
  let hote: HTMLElement
  const redemarrerLeMoteur = vi.fn(async () => ({ ok: true }))

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    vi.useFakeTimers()
    etat = { perime: false }
    redemarrerLeMoteur.mockReset().mockResolvedValue({ ok: true })
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { etatDuMoteur: vi.fn(async () => etat), redemarrerLeMoteur }
    })
    hote = document.createElement('div')
    document.body.append(hote)
    racine = createRoot(hote)
    await act(async () => racine.render(createElement(AvertissementMoteur)))
  })
  afterEach(async () => {
    await act(async () => racine.unmount())
    hote.remove()
    vi.useRealTimers()
  })
  const relire = (): Promise<void> =>
    act(async () => void (await vi.advanceTimersByTimeAsync(RELECTURE_DU_MOTEUR_MS)))

  it('une correction arrivée après l’ouverture le fait apparaître, puis il s’efface', async () => {
    expect(hote.innerHTML).toBe('')
    etat = PERIME
    await relire()
    expect(hote.textContent).toContain('src/main/index.ts')
    // Cette instance n'a pas de file de redémarrage : aucun bouton qui ne ferait rien.
    expect(hote.querySelector('button')).toBeNull()
    etat = { perime: false }
    await relire()
    expect(hote.innerHTML).toBe('')
  })

  it('dit combien de fils tournent et attendent, et demande le redémarrage', async () => {
    etat = { ...PERIME, redemarrage: attente() }
    await relire()
    expect(hote.textContent).toContain('Fils en cours : 3 · en attente : 0')
    etat = { ...PERIME, redemarrage: attente({ departsRetenus: true, filsEnAttente: 2 }) }
    await act(async () => hote.querySelector('button')!.click())
    expect(redemarrerLeMoteur).toHaveBeenLastCalledWith('redemarrer')
    expect(hote.querySelector('.rail-perime-nombre')?.textContent).toContain('2')
    await act(async () => hote.querySelector('button')!.click())
    expect(redemarrerLeMoteur).toHaveBeenLastCalledWith('laisser-repartir')
  })

  it('un redémarrage impossible se dit', async () => {
    etat = { ...PERIME, redemarrage: attente() }
    await relire()
    redemarrerLeMoteur.mockResolvedValue({ ok: false })
    await act(async () => hote.querySelector('button')!.click())
    expect(hote.textContent).toContain('ne compile pas')
  })
})
