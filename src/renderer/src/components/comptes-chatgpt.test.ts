// @vitest-environment happy-dom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useComptesChatgpt, type ComptesChatgptPilotes } from './comptes-chatgpt'

/**
 * Le code qui lit et pilote les comptes ChatGPT (Codex) dans les pop-ups du chat : barre de quota
 * et sélecteur de modèle.
 */
describe('useComptesChatgpt', () => {
  beforeAll(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
  })

  let root: Root | null = null
  let pilotes: ComptesChatgptPilotes | null = null

  afterEach(async () => {
    if (root) await act(async () => root?.unmount())
    root = null
    pilotes = null
    Reflect.deleteProperty(window, 'api')
  })

  const charge = (actif: string) => ({
    activeId: actif,
    accounts: [
      {
        id: 'default',
        displayName: 'perso@exemple.fr',
        tier: 'plus',
        email: 'perso@exemple.fr',
        active: actif === 'default'
      },
      {
        id: 'compte-2',
        displayName: 'pro@exemple.fr',
        tier: 'pro',
        email: 'pro@exemple.fr',
        active: actif === 'compte-2'
      }
    ]
  })

  function Sonde(props: { actif?: boolean; apresGeste?: () => Promise<void> }): null {
    pilotes = useComptesChatgpt(props)
    return null
  }

  const monter = async (props: { actif?: boolean; apresGeste?: () => Promise<void> } = {}) => {
    root = createRoot(document.createElement('div'))
    await act(async () => root?.render(createElement(Sonde, props)))
  }

  const poserApi = (surcharges: Record<string, unknown> = {}) => {
    const api = {
      codexAccounts: vi.fn(async () => charge('default')),
      codexAccountSwitch: vi.fn(async (id: string) => charge(id)),
      codexAccountAdd: vi.fn(async () => charge('compte-2')),
      codexAccountRemove: vi.fn(async () => charge('default')),
      onAppEvent: vi.fn(() => () => undefined),
      ...surcharges
    }
    Object.defineProperty(window, 'api', { configurable: true, value: api })
    return api
  }

  it('sans les canaux ChatGPT (Autowin plus ancien) : indisponible, rien n’est lu', async () => {
    Object.defineProperty(window, 'api', { configurable: true, value: {} })
    await monter()
    expect(pilotes!.disponible).toBe(false)
    expect(pilotes!.lecture).toBe(false)
  })

  it('lit la liste à l’affichage : en lecture d’abord, puis la liste du principal', async () => {
    let rendre: (valeur: ReturnType<typeof charge>) => void = () => undefined
    poserApi({
      codexAccounts: vi.fn(
        () => new Promise<ReturnType<typeof charge>>((resolve) => (rendre = resolve))
      )
    })
    await monter()
    expect(pilotes!.lecture).toBe(true)
    await act(async () => rendre(charge('compte-2')))
    expect(pilotes!.lecture).toBe(false)
    expect(pilotes!.charge?.activeId).toBe('compte-2')
  })

  it('vue cachée (actif faux) : aucune lecture tant qu’elle ne s’affiche pas', async () => {
    const api = poserApi()
    await monter({ actif: false })
    expect(api.codexAccounts).not.toHaveBeenCalled()
    expect(pilotes!.lecture).toBe(false)
    await act(async () => root?.render(createElement(Sonde, { actif: true })))
    expect(api.codexAccounts).toHaveBeenCalledTimes(1)
  })

  it('bascule réussie : liste reprise, quota relu, puis ce que la vue doit relire', async () => {
    const api = poserApi()
    const apresGeste = vi.fn(async () => undefined)
    const quotas = vi.fn()
    window.addEventListener('autowin:quotas-stale', quotas)
    await monter({ apresGeste })

    await act(async () => pilotes!.basculer('compte-2'))
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.codexAccountSwitch).toHaveBeenCalledWith('compte-2')
    expect(pilotes!.charge?.activeId).toBe('compte-2')
    expect(quotas).toHaveBeenCalledTimes(1)
    expect(apresGeste).toHaveBeenCalledTimes(1)
    expect(pilotes!.erreur).toBeNull()
  })

  it('une lecture initiale lente ne réécrit pas le compte choisi entre-temps', async () => {
    let rendreLecture: (valeur: ReturnType<typeof charge>) => void = () => undefined
    poserApi({
      codexAccounts: vi.fn(
        () => new Promise<ReturnType<typeof charge>>((resolve) => (rendreLecture = resolve))
      )
    })
    await monter()
    await act(async () => pilotes!.basculer('compte-2'))
    expect(pilotes!.charge?.activeId).toBe('compte-2')

    await act(async () => rendreLecture(charge('default')))
    expect(pilotes!.charge?.activeId).toBe('compte-2')
  })

  it('bascule refusée : le refus en clair, la liste et la vue ne bougent pas', async () => {
    const refus = 'Compte introuvable : compte-9'
    poserApi({
      codexAccountSwitch: vi.fn(async () => {
        throw new Error(`Error invoking remote method 'os:codexAccounts:switch': Error: ${refus}`)
      })
    })
    const apresGeste = vi.fn(async () => undefined)
    await monter({ apresGeste })

    await act(async () => pilotes!.basculer('compte-9'))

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
    await act(async () => pilotes!.retirer('compte-2'))
    window.removeEventListener('autowin:quotas-stale', quotas)

    expect(api.codexAccountAdd).toHaveBeenCalledTimes(1)
    expect(api.codexAccountRemove).toHaveBeenCalledWith('compte-2')
    expect(quotas).not.toHaveBeenCalled()
  })

  it('relit la liste quand le principal annonce un changement de compte ChatGPT', async () => {
    const ecouteurs: Array<(e: { type: string; scope?: string }) => void> = []
    const api = poserApi({
      onAppEvent: vi.fn((cb: (e: { type: string; scope?: string }) => void) => {
        ecouteurs.push(cb)
        return () => undefined
      })
    })
    await monter()
    api.codexAccounts.mockResolvedValueOnce(charge('compte-2'))

    await act(async () => {
      for (const ecouteur of ecouteurs) ecouteur({ type: 'refresh', scope: 'roles' })
    })
    expect(api.codexAccounts).toHaveBeenCalledTimes(1)
    await act(async () => {
      for (const ecouteur of ecouteurs) ecouteur({ type: 'refresh', scope: 'codexAccounts' })
    })
    expect(api.codexAccounts).toHaveBeenCalledTimes(2)
    expect(pilotes!.charge?.activeId).toBe('compte-2')
  })
})
