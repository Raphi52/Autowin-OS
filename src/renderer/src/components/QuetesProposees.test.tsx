// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjetAQuetes } from '../../../shared/quetes-proposees'
import { QuetesProposees } from './QuetesProposees'
import { masquerLeGuide } from './guide-masque'

/**
 * LES QUÊTES PROPOSÉES À L'ÉCRAN. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : un bouton qui n'étudie
 * pas le projet affiché, une quête lancée dont le fil ne s'ouvre pas, un message dont l'effet
 * n'apparaît qu'en rouvrant le panneau, une avancée qui n'arrive jamais à l'écran.
 */
const projet = (cle: string, surplus: Partial<ProjetAQuetes> = {}): ProjetAQuetes => ({
  cle,
  libelle: cle,
  ideal: `Idéal de ${cle}`,
  finies: 0,
  enchaine: false,
  abouti: false,
  etude: 'faite',
  etudieLe: 1_800_000_000_000,
  quetes: [
    {
      id: `q-${cle}`,
      titre: `Quête de ${cle}`,
      moment: 'coeur',
      pourquoi: 'Parce que.',
      etapes: ['Premier pas'],
      effort: 'moyen',
      preuve: { fichier: 'prix.js', citation: 'const prix' }
    }
  ],
  ...surplus
})

const api = {
  quetesProposees: vi.fn(),
  quetesProposeesEtudier: vi.fn(),
  quetesProposeesEcarter: vi.fn(),
  quetesProposeesLancer: vi.fn(),
  quetesProposeesEnchainer: vi.fn(),
  onAppEvent: vi.fn()
}
let hote: HTMLDivElement
let racine: Root
const ouvrir = async (visible = true): Promise<void> => {
  // Deux temps : l'effet qui programme la lecture ne part qu'une fois le premier rendu rendu.
  await act(async () => racine.render(createElement(QuetesProposees, { visible })))
  await act(async () => void (await vi.advanceTimersByTimeAsync(1)))
}
const cliquer = async (texte: string): Promise<void> => {
  const bouton = [...hote.querySelectorAll('button')].find((b) => b.textContent?.includes(texte))
  expect(bouton, texte).toBeTruthy()
  await act(async () => {
    bouton!.click()
    await vi.advanceTimersByTimeAsync(1)
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  for (const f of Object.values(api)) f.mockReset()
  api.quetesProposees.mockResolvedValue([projet('A'), projet('B')])
  api.quetesProposeesEtudier.mockResolvedValue([projet('A'), projet('B', { etude: 'en-cours' })])
  api.quetesProposeesEcarter.mockResolvedValue([projet('A', { quetes: [] })])
  ;(window as unknown as { api: unknown }).api = api
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  hote = document.createElement('div')
  document.body.append(hote)
  racine = createRoot(hote)
})
afterEach(() => {
  act(() => racine.unmount())
  hote.remove()
  delete (window as unknown as { api?: unknown }).api
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('les quêtes proposées', () => {
  it('actualiser étudie le projet affiché, puis guette la fin de l’étude', async () => {
    await ouvrir()
    expect(hote.textContent).toContain('Quête de A')
    expect(hote.querySelector('.chemin-pas')?.getAttribute('aria-label')).toContain('3 sur 6')
    const choix = hote.querySelector('select')!
    await act(async () => {
      choix.value = 'B'
      choix.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(hote.textContent).toContain('Quête de B')
    // L'étude reste en cours tant que la lecture le dit.
    api.quetesProposees.mockResolvedValue([projet('A'), projet('B', { etude: 'en-cours' })])
    await cliquer('Actualiser')
    expect(api.quetesProposeesEtudier).toHaveBeenCalledWith('B')
    expect(hote.textContent).toContain('en cours')
    expect(hote.querySelector<HTMLButtonElement>('.proposees-actualiser')!.disabled).toBe(true)
    api.quetesProposees.mockResolvedValue([projet('A'), projet('B', { ideal: 'Idéal neuf' })])
    await act(async () => void (await vi.advanceTimersByTimeAsync(5_001)))
    expect(hote.textContent).toContain('Idéal neuf')
    const lectures = api.quetesProposees.mock.calls.length
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
    expect(api.quetesProposees.mock.calls.length).toBeLessThanOrEqual(lectures + 1)
  })

  it('une étape s’ouvre sur son propre détail ; sans lui, elle dit que le pourquoi est celui de la quête', async () => {
    const p = projet('A')
    const details = [
      { pourquoi: 'Sans lui, rien ne démarre.', comment: 'Dans prix.js.' },
      { pourquoi: '', comment: '' }
    ]
    const etapes = ['Premier pas', 'Second pas']
    api.quetesProposees.mockResolvedValue([{ ...p, quetes: [{ ...p.quetes[0], etapes, details }] }])
    await ouvrir()
    const detail = (): (string | null)[] =>
      [...hote.querySelectorAll('.quete-detail dd')].map((d) => d.textContent)
    await cliquer('Premier pas')
    expect(detail()).toEqual(['Premier pas', 'Sans lui, rien ne démarre.', 'Dans prix.js.'])
    await cliquer('Premier pas')
    await cliquer('Second pas')
    expect(detail().slice(0, 2)).toEqual(['Second pas', 'Parce que.'])
    expect(detail()[2]).toContain('ce pourquoi est celui de la quête')
  })

  it('dit ce qui reste à essayer, et non que tout est fini', async () => {
    api.quetesProposees.mockResolvedValue([projet('A', { abouti: true, aEssayer: 2, quetes: [] })])
    await ouvrir()
    expect(hote.textContent).toContain('À essayer toi-même : 2')
    expect(hote.textContent).not.toContain('Chemin parcouru')
  })

  it('un guide retiré des fils se remet d’ici', async () => {
    masquerLeGuide('A', true)
    await ouvrir()
    await cliquer('Remettre le guide')
    expect(hote.textContent).not.toContain('Remettre le guide')
  })

  const filsOuverts = (): { vus: unknown[]; fin: () => void } => {
    const vus: unknown[] = []
    const entendre = (e: Event): void => void vus.push((e as CustomEvent).detail)
    window.addEventListener('autowin:prefill-conversation', entendre)
    return { vus, fin: () => window.removeEventListener('autowin:prefill-conversation', entendre) }
  }
  const lancee = (cle: string, etat: 'en-cours' | 'a-toi'): ProjetAQuetes => {
    const p = projet(cle)
    return { ...p, quetes: [{ ...p.quetes[0], suivi: { fil: 'conv-9', etat } }] }
  }

  it('lancer une quête affiche son fil, sans rien y écrire', async () => {
    api.quetesProposeesLancer.mockResolvedValue([lancee('A', 'en-cours')])
    const { vus, fin } = filsOuverts()
    await ouvrir()
    await cliquer('Lancer')
    fin()
    expect(api.quetesProposeesLancer).toHaveBeenCalledWith('A', 'q-A')
    expect(vus).toEqual([{ conversationId: 'conv-9' }])
    expect(hote.textContent).toContain('en cours')
  })

  it('un lancement raté laisse la quête, et se dit', async () => {
    api.quetesProposeesLancer.mockRejectedValue(new Error('non'))
    await ouvrir()
    await cliquer('Lancer')
    expect(hote.textContent).toContain('Quête de A')
    expect(hote.querySelector('[role="alert"]')).toBeTruthy()
  })

  it('une quête qui attend l’utilisateur le dit, et ne se déclare pas finie sans preuve', async () => {
    api.quetesProposees.mockResolvedValue([lancee('A', 'a-toi')])
    await ouvrir()
    expect(hote.textContent).toContain('elle t’attend')
    const gestes = [...hote.querySelectorAll('.chemin-moment .quete-gestes button')]
    expect(gestes.map((b) => b.textContent)).toEqual(['voir le fil', 'écarter'])
  })

  it('l’enchaînement s’allume pour le projet affiché', async () => {
    api.quetesProposeesEnchainer.mockResolvedValue([projet('A', { enchaine: true })])
    await ouvrir()
    const coche = hote.querySelector<HTMLInputElement>('input[type="checkbox"]')!
    await act(async () => coche.click())
    expect(api.quetesProposeesEnchainer).toHaveBeenCalledWith('A', true)
    expect(hote.querySelector<HTMLInputElement>('input[type="checkbox"]')!.checked).toBe(true)
  })

  it('un message a changé le chemin : l’écran le relit, sans qu’on y touche', async () => {
    let annoncer: (e: object) => void = () => undefined
    api.onAppEvent.mockImplementation((entendre: typeof annoncer) => {
      annoncer = entendre
      return () => undefined
    })
    await ouvrir()
    const p = projet('A')
    api.quetesProposees.mockResolvedValue([
      {
        ...p,
        quetes: [{ ...p.quetes[0], demande: { fil: 'conv-3', extrait: 'je veux les bacs' } }]
      }
    ])
    await act(async () => {
      annoncer({ type: 'refresh', scope: 'quetes' })
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(hote.textContent).toContain('je veux les bacs')
    expect(hote.querySelector('textarea')).toBeNull()
  })

  it('écarter la retire', async () => {
    await ouvrir()
    await cliquer('écarter')
    expect(api.quetesProposeesEcarter).toHaveBeenCalledWith('A', 'q-A')
  })

  it('panneau caché ou pont absent : rien ne part, rien ne casse', async () => {
    await ouvrir(false)
    expect(api.quetesProposees).not.toHaveBeenCalled()
    delete (window as unknown as { api?: unknown }).api
    await ouvrir()
    expect(hote.textContent).toBe('')
  })
})
