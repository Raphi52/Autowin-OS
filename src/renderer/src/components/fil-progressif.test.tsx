// @vitest-environment happy-dom
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AmorceDuFil } from './AmorceDuFil'
import { ATTRIBUT_NON_RENDUS, mesurerMessagesRendus } from './chat-mesure-messages'
import { SAUT_DE_RECHARGE, TRANCHE_FIL, useDebutProgressif } from './fil-progressif'
import {
  CLE_POSITION_LECTURE,
  memoriserPositionLecture,
  positionLectureMemorisee
} from './position-lecture'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

type Sondage = {
  rendus: number[]
  remonter: () => void
  noter: (rendus: number, remonter: () => void) => void
}

/** Chaque rendu ÉCRIT (commit) note combien de messages il porte. */
function Sonde({
  cle,
  total,
  toutRendre = false,
  sondage
}: {
  cle: string
  total: number
  toutRendre?: boolean
  sondage: Sondage
}): null {
  const { debut, remonter } = useDebutProgressif(cle, total, toutRendre)
  useEffect(() => sondage.noter(total - debut, remonter))
  return null
}

/** Laisse passer `taches` tâches : une remontée automatique y aurait eu toute sa place. */
async function laisserPasser(taches = 40): Promise<void> {
  for (let i = 0; i < taches; i += 1) {
    await act(async () => new Promise((fin) => setTimeout(fin, 0)))
  }
}

let root: Root
const sondage = (): Sondage => {
  const s: Sondage = {
    rendus: [],
    remonter: () => undefined,
    noter: (rendus, remonter) => {
      s.rendus.push(rendus)
      s.remonter = remonter
    }
  }
  return s
}
const rendre = (props: Parameters<typeof Sonde>[0]): Promise<void> =>
  act(async () => root.render(createElement(Sonde, props)))

beforeEach(() => {
  window.localStorage.removeItem(CLE_POSITION_LECTURE)
  root = createRoot(document.createElement('div'))
})
afterEach(() => {
  act(() => root.unmount())
})

describe('useDebutProgressif — un long fil se charge à la demande', () => {
  it('ouvre par la fin et ne remonte PAS seul : l’historique attend le lecteur', async () => {
    const s = sondage()
    await rendre({ cle: 'A', total: 164, sondage: s })
    await laisserPasser()
    expect(s.rendus[0]).toBe(TRANCHE_FIL)
    expect(s.rendus.at(-1)).toBe(TRANCHE_FIL)
  })

  it('chaque remontée du lecteur ajoute UNE tranche, jusqu’au premier message', async () => {
    const s = sondage()
    await rendre({ cle: 'A', total: 20, sondage: s })
    await act(async () => s.remonter())
    expect(s.rendus.at(-1)).toBe(2 * TRANCHE_FIL)
    for (let i = 0; i < 10; i += 1) await act(async () => s.remonter())
    expect(s.rendus.at(-1)).toBe(20)
  })

  it('recherche ouverte (Ctrl+F) : remonte seule, une tranche au plus par rendu', async () => {
    const s = sondage()
    await rendre({ cle: 'A', total: 164, sondage: s })
    await rendre({ cle: 'A', total: 164, toutRendre: true, sondage: s })
    await laisserPasser(60)
    expect(s.rendus.at(-1)).toBe(164)
    for (let i = 1; i < s.rendus.length; i += 1) {
      expect(s.rendus[i] - s.rendus[i - 1]).toBeLessThanOrEqual(TRANCHE_FIL)
    }
  })

  it('fil chargé d’un bloc : repart de sa fin ; le streaming garde tout ; autre fil : sa fin', async () => {
    const s = sondage()
    await rendre({ cle: 'A', total: 0, sondage: s })
    await rendre({ cle: 'A', total: 80, sondage: s })
    expect(s.rendus.at(-1)).toBe(TRANCHE_FIL)
    await act(async () => s.remonter())
    await rendre({ cle: 'A', total: 81, sondage: s })
    expect(s.rendus.at(-1)).toBe(2 * TRANCHE_FIL + 1)
    await rendre({ cle: 'A', total: 81 + SAUT_DE_RECHARGE + 1, sondage: s })
    expect(s.rendus.at(-1)).toBe(TRANCHE_FIL)
    await rendre({ cle: 'B', total: 164, sondage: s })
    expect(s.rendus.at(-1)).toBe(TRANCHE_FIL)
  })

  it('fil raccourci (retour à un tour) : sa fin reste rendue', async () => {
    const s = sondage()
    await rendre({ cle: 'A', total: 40, sondage: s })
    await rendre({ cle: 'A', total: 30, sondage: s })
    expect(s.rendus.at(-1)).toBe(TRANCHE_FIL)
  })

  it('reprise de lecture : le message d’ancre est rendu dès l’ouverture', async () => {
    // Lecteur retenu au milieu d'un fil de 60 messages de 300 px.
    const hauts = Array.from({ length: 60 }, (_, i) => ({ offsetTop: i * 300 }))
    memoriserPositionLecture(
      'A',
      { scrollTop: 6000, clientHeight: 600, scrollHeight: 18000 },
      hauts
    )
    const ancre = positionLectureMemorisee('A')?.ancre?.index
    expect(ancre).toBe(20)
    const s = sondage()
    await rendre({ cle: 'A', total: 60, sondage: s })
    await laisserPasser()
    expect(60 - s.rendus[0]).toBeLessThanOrEqual(ancre! - TRANCHE_FIL)
    // Pas de remontée de plus : le reste attend le lecteur, comme à l'ouverture par la fin.
    expect(s.rendus.at(-1)).toBe(s.rendus[0])
  })

  it('position retenue sans ancre (px seul) : le fil se rend en entier, seul', async () => {
    window.localStorage.setItem(
      CLE_POSITION_LECTURE,
      JSON.stringify({ A: { top: 4000, hauteur: 18000 } })
    )
    const s = sondage()
    await rendre({ cle: 'A', total: 60, sondage: s })
    await laisserPasser(30)
    expect(s.rendus.at(-1)).toBe(60)
  })
})

describe('AmorceDuFil — le lecteur qui remonte déclenche la tranche suivante', () => {
  it('porte le nombre de messages non rendus et appelle onApproche une fois à portée', async () => {
    const observes: Element[] = []
    let rappel: IntersectionObserverCallback = () => undefined
    const Observateur = vi.fn(function (this: unknown, cb: IntersectionObserverCallback) {
      rappel = cb
      return { observe: (e: Element) => observes.push(e), disconnect: () => undefined }
    })
    vi.stubGlobal('IntersectionObserver', Observateur)
    const onApproche = vi.fn()
    const hote = document.createElement('div')
    document.body.append(hote)
    const r = createRoot(hote)
    await act(async () => r.render(createElement(AmorceDuFil, { nonRendus: 42, onApproche })))
    expect(observes[0]?.getAttribute(ATTRIBUT_NON_RENDUS)).toBe('42')
    rappel([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(onApproche).not.toHaveBeenCalled()
    rappel([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver)
    expect(onApproche).toHaveBeenCalledTimes(1)
    act(() => r.unmount())
    hote.remove()
    vi.unstubAllGlobals()
  })

  it('la mesure de reprise compte les messages non rendus : l’ancre reste un rang du fil entier', () => {
    const conteneur = document.createElement('div')
    const amorce = document.createElement('div')
    amorce.setAttribute(ATTRIBUT_NON_RENDUS, '3')
    conteneur.append(amorce)
    for (let i = 0; i < 2; i += 1) {
      const message = document.createElement('div')
      message.className = 'msg'
      conteneur.append(message)
    }
    expect(mesurerMessagesRendus(conteneur)).toHaveLength(5)
  })
})
