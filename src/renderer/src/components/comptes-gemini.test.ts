// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { messageDuRefus, useComptesGemini, type ComptesGeminiPilotes } from './comptes-gemini'

/**
 * Le seul code qui lit et pilote les comptes Gemini (Réglages et pop-ups du chat), et le seul
 * nettoyage de l'enveloppe IPC d'Electron, partagé avec les comptes Claude.
 */
describe('messageDuRefus', () => {
  const refus = 'Changement de compte Gemini refusé : Gemini (agy) travaille encore.'

  it('retire l’enveloppe d’un rejet d’ipcMain.handle, quel que soit le type d’erreur', () => {
    expect(
      messageDuRefus(
        new Error(`Error invoking remote method 'os:agyAccounts:switch': Error: ${refus}`)
      )
    ).toBe(refus)
    expect(
      messageDuRefus(
        new Error("Error invoking remote method 'os:claudeAccounts:add': TypeError: x")
      )
    ).toBe('x')
  })

  it('laisse intact un message sans enveloppe, et lit une valeur qui n’est pas une Error', () => {
    expect(messageDuRefus(new Error(refus))).toBe(refus)
    expect(messageDuRefus('coffre illisible')).toBe('coffre illisible')
    // L'enveloppe n'est retirée qu'en tête : citée au milieu d'un message, elle reste.
    const cite = `Echec : Error invoking remote method 'os:x': Error: y`
    expect(messageDuRefus(new Error(cite))).toBe(cite)
  })
})

describe('useComptesGemini', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  let root: Root | null = null
  let pilotes: ComptesGeminiPilotes | null = null

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    root = null
    pilotes = null
    Reflect.deleteProperty(window, 'api')
  })

  const charge = (actif: string) => ({
    activeId: actif,
    addPending: false,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'gratuit',
        active: actif === 'default'
      },
      { id: 'agy-2', displayName: 'pro@exemple.fr', tier: 'payant', active: actif === 'agy-2' }
    ]
  })

  function Sonde(props: { actif?: boolean; apresGeste?: () => Promise<void> }): null {
    pilotes = useComptesGemini(props)
    return null
  }

  const monter = async (props: { actif?: boolean; apresGeste?: () => Promise<void> } = {}) => {
    root = createRoot(document.createElement('div'))
    await act(async () => root?.render(createElement(Sonde, props)))
  }

  const poserApi = (surcharges: Record<string, unknown> = {}) => {
    const api = {
      agyAccounts: vi.fn(async () => charge('default')),
      agyAccountSwitch: vi.fn(async (id: string) => charge(id)),
      agyAccountAdd: vi.fn(async () => ({ ...charge('default'), addPending: true })),
      agyAccountRemove: vi.fn(async () => charge('default')),
      onAppEvent: vi.fn(() => () => undefined),
      ...surcharges
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    return api
  }

  it('sans les canaux Gemini (Autowin plus ancien) : indisponible, rien n’est lu', async () => {
    Object.defineProperty(window, 'api', { configurable: true, value: {} })
    await monter()
    expect(pilotes!.disponible).toBe(false)
    expect(pilotes!.lecture).toBe(false)
  })

  it('lit la liste à l’affichage : en lecture d’abord, puis la liste du principal', async () => {
    let rendre: (valeur: ReturnType<typeof charge>) => void = () => undefined
    poserApi({
      agyAccounts: vi.fn(
        () => new Promise<ReturnType<typeof charge>>((resolve) => (rendre = resolve))
      )
    })
    await monter()
    expect(pilotes!.lecture).toBe(true)
    await act(async () => rendre(charge('agy-2')))
    expect(pilotes!.lecture).toBe(false)
    expect(pilotes!.charge?.activeId).toBe('agy-2')
  })

  it('vue cachée (actif faux) : aucune lecture tant qu’elle ne s’affiche pas', async () => {
    const api = poserApi()
    await monter({ actif: false })
    expect(api.agyAccounts).not.toHaveBeenCalled()
    expect(pilotes!.lecture).toBe(false)
    await act(async () => root?.render(createElement(Sonde, { actif: true })))
    expect(api.agyAccounts).toHaveBeenCalledTimes(1)
  })

  it('bascule réussie : liste reprise, quota relu, puis ce que la vue doit relire', async () => {
    const api = poserApi()
    const apresGeste = vi.fn(async () => undefined)
    const quotas = vi.fn()
    window.addEventListener('autowin:quotas-stale', quotas)
    await monter({ apresGeste })

    await act(async () => pilotes!.basculer('agy-2'))
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.agyAccountSwitch).toHaveBeenCalledWith('agy-2')
    expect(pilotes!.charge?.activeId).toBe('agy-2')
    expect(quotas).toHaveBeenCalledTimes(1)
    expect(apresGeste).toHaveBeenCalledTimes(1)
    expect(pilotes!.erreur).toBeNull()
  })

  it('bascule refusée : le refus en clair, la liste et la vue ne bougent pas', async () => {
    const refus = 'Changement de compte Gemini refusé : Gemini (agy) travaille encore.'
    poserApi({
      agyAccountSwitch: vi.fn(async () => {
        throw new Error(`Error invoking remote method 'os:agyAccounts:switch': Error: ${refus}`)
      })
    })
    const apresGeste = vi.fn(async () => undefined)
    await monter({ apresGeste })

    await act(async () => pilotes!.basculer('agy-2'))

    expect(pilotes!.erreur).toBe(refus)
    expect(pilotes!.charge?.activeId).toBe('default')
    expect(apresGeste).not.toHaveBeenCalled()
    expect(pilotes!.occupe).toBe(false)
  })

  it('ajout et retrait passent par leurs canaux, sans relire le quota', async () => {
    const api = poserApi()
    const quotas = vi.fn()
    window.addEventListener('autowin:quotas-stale', quotas)
    await monter()

    await act(async () => pilotes!.ajouter())
    expect(pilotes!.charge?.addPending).toBe(true)
    await act(async () => pilotes!.retirer('agy-2'))
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.agyAccountAdd).toHaveBeenCalledTimes(1)
    expect(api.agyAccountRemove).toHaveBeenCalledWith('agy-2')
    expect(quotas).not.toHaveBeenCalled()
  })

  it('relit la liste quand le principal annonce un changement de compte Gemini', async () => {
    const ecouteurs: Array<(e: { type: string; scope?: string }) => void> = []
    const api = poserApi({
      onAppEvent: vi.fn((cb: (e: { type: string; scope?: string }) => void) => {
        ecouteurs.push(cb)
        return () => undefined
      })
    })
    await monter()
    api.agyAccounts.mockResolvedValueOnce(charge('agy-2'))

    await act(async () => {
      for (const ecouteur of ecouteurs) ecouteur({ type: 'refresh', scope: 'roles' })
    })
    expect(api.agyAccounts).toHaveBeenCalledTimes(1)
    await act(async () => {
      for (const ecouteur of ecouteurs) ecouteur({ type: 'refresh', scope: 'agyAccounts' })
    })
    expect(api.agyAccounts).toHaveBeenCalledTimes(2)
    expect(pilotes!.charge?.activeId).toBe('agy-2')
  })
})
