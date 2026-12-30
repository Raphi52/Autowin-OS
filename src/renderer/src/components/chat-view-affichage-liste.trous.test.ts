// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAffichageDeLaListe } from './chat-view-affichage-liste'
import { monterCrochet } from './chat-view-ctx.test-helpers'

const CLE = 'autowin.chat.mosaicOpenIds'
const LARGEUR = 'autowin.chat.conversationsPaneWidth'

describe('useAffichageDeLaListe : ce qui se retrouve au lancement suivant', () => {
  let demonter = (): void => undefined
  const ouvrir = (
    repeindreLesFenetresVides = vi.fn()
  ): (() => ReturnType<typeof useAffichageDeLaListe>) => {
    const monte = monterCrochet(() => useAffichageDeLaListe({ repeindreLesFenetresVides }))
    demonter = monte.demonter
    return monte.lire
  }
  beforeEach(() => window.localStorage.clear())
  afterEach(() => demonter())

  it.each([
    ['rien d’enregistré', null, []],
    ['une mémoire abîmée', '["conv-1"', []],
    ['autre chose qu’une liste', '{"a":1}', []],
    ['des entrées qui ne sont pas des fils', '["conv-1",3,null,"conv-2"]', ['conv-1', 'conv-2']]
  ])('fenêtres ouvertes, %s', (_cas, enregistre, attendu) => {
    if (enregistre !== null) window.localStorage.setItem(CLE, enregistre)
    expect(ouvrir()().mosaicIds).toEqual(attendu)
  })

  it('une fenêtre ouverte est gardée, et les fenêtres vides sont repeintes avec elle', () => {
    const repeindre = vi.fn()
    const lire = ouvrir(repeindre)
    act(() => lire().setMosaicIds(['conv-7']))
    expect(JSON.parse(window.localStorage.getItem(CLE) ?? 'null')).toEqual(['conv-7'])
    expect(lire().mosaicIdsRef.current).toEqual(['conv-7'])
    expect(repeindre).toHaveBeenLastCalledWith(['conv-7'], {})
  })

  it('le mode mosaïque choisi se garde ; sans choix, c’est la liste', () => {
    const lire = ouvrir()
    expect(lire().convViewMode).toBe('list')
    act(() => lire().setConvViewMode('mosaic'))
    expect(lire().convViewModeRef.current).toBe('mosaic')
    demonter()
    expect(ouvrir()().convViewMode).toBe('mosaic')
  })

  it.each([
    [null, 280],
    ['0', 280],
    ['-5', 280],
    ['large', 280],
    ['300', 300]
  ])('largeur enregistrée %s → %i px', (enregistree, attendue) => {
    if (enregistree !== null) window.localStorage.setItem(LARGEUR, enregistree)
    expect(ouvrir()().conversationsPaneWidth).toBe(attendue)
  })
})
