// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DemandeRecue, EtatDesDemandesRecues } from '../../../main/board/demandes-entre-postes'
import { traduireEquipe } from '../textes-ecrans/equipe'
import { DemandesRecues, PastilleDemandesEquipe } from './EquipeDemandes'
import { useDemandesRecues, type Traduire } from './equipe-demandes'

/**
 * Les demandes reçues dans la vue Équipe (plan « Vue Équipe », lot 4) ; écrire chez un collègue est
 * couvert par `FilDUnCollegue.test.tsx`. Entrées qui doivent faire échouer ce fichier :
 *  - Accepter ou Refuser qui part sur une autre demande, ou une demande partie sans clic ;
 *  - « Toujours accepter » qui ne passe pas par la liste locale du poste ;
 *  - une pastille qui reste figée quand l'événement du processus principal change le nombre.
 */

const t: Traduire = (cle, valeurs) => traduireEquipe(cle, 'fr', valeurs)

const DEMANDE: DemandeRecue = {
  compte: 'alice',
  nom: 'Alice Martin',
  id: 'd-1',
  texte: 'Peux-tu relancer **les tests** ?\n<img src=x onerror=alert(1)>',
  cible: { conversationId: 'conv-42' },
  creeA: '2026-12-10T09:00:00.000Z',
  recueA: Date.parse('2026-12-10T09:00:05.000Z')
}
const DEMANDE_PROJET: DemandeRecue = {
  compte: 'bruno',
  nom: 'Bruno',
  id: 'd-2',
  texte: 'Ouvre un fil sur la facturation.',
  cible: { nouveauFil: { projet: 'D:\\Factures' } },
  creeA: '2026-12-10T09:10:00.000Z',
  recueA: Date.parse('2026-12-10T09:10:05.000Z')
}
const ETAT: EtatDesDemandesRecues = { demandes: [DEMANDE, DEMANDE_PROJET], autorises: [] }

type Api = Partial<NonNullable<Window['api']>>

let racine: Root | null = null
let hote: HTMLElement | null = null

function poserApi(api: Record<string, unknown>): void {
  ;(window as unknown as { api: Api }).api = api as Api
}

async function attendre(): Promise<void> {
  for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve())
}

async function monter(element: ReactElement): Promise<HTMLElement> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  act(() => racine?.render(element))
  await attendre()
  return hote
}

const parId = (vue: HTMLElement, id: string): HTMLElement | null =>
  vue.querySelector(`[data-testid="${id}"]`)

const cliquer = async (el: Element | null): Promise<void> => {
  expect(el).not.toBeNull()
  act(() => (el as HTMLElement).click())
  await attendre()
}

afterEach(() => {
  act(() => racine?.unmount())
  hote?.remove()
  racine = null
  hote = null
  delete (window as unknown as { api?: Api }).api
})

describe('demandes reçues', () => {
  /** Monte la section avec l'état que la vue lui donne, tenu par `useDemandesRecues`. */
  function Section(): ReactElement {
    const { etat, poser } = useDemandesRecues()
    return createElement(DemandesRecues, { etat, poser, t })
  }

  it('dit de quel DOSSIER vient la demande, son texte en brut et sa cible', async () => {
    poserApi({ demandesRecues: vi.fn(async () => ETAT), onDemandesRecues: vi.fn(() => () => {}) })
    const vue = await monter(createElement(Section))
    const une = parId(vue, 'equipe-demande-d-1')
    expect(une?.textContent).toContain('Alice Martin · de la part du dossier alice')
    expect(une?.textContent).toContain('Dans votre fil conv-42')
    // Une donnée d'un autre poste : ni Markdown interprété, ni HTML rendu.
    expect(une?.querySelector('strong, img')).toBeNull()
    expect(une?.textContent).toContain('**les tests**')
    expect(parId(vue, 'equipe-demande-d-2')?.textContent).toContain(
      'Dans un fil neuf du projet D:\\Factures'
    )
  })

  it('Accepter part sur CETTE demande, la retire et dit où le tour est parti', async () => {
    const accepterDemande = vi.fn(async () => ({ ok: true as const, conversationId: 'conv-42' }))
    const refuserDemande = vi.fn()
    poserApi({
      demandesRecues: vi.fn(async () => ETAT),
      onDemandesRecues: vi.fn(() => () => {}),
      accepterDemande,
      refuserDemande
    })
    const vue = await monter(createElement(Section))
    await cliquer(parId(vue, 'equipe-demande-accepter-d-1'))
    expect(accepterDemande).toHaveBeenCalledWith('alice', 'd-1')
    expect(refuserDemande).not.toHaveBeenCalled()
    expect(parId(vue, 'equipe-demande-d-1')).toBeNull()
    expect(parId(vue, 'equipe-demande-d-2')).not.toBeNull()
    expect(parId(vue, 'equipe-demandes-retour')?.textContent).toContain('conv-42')
    expect(parId(vue, 'equipe-demandes-retour')?.textContent).toContain(
      'Demande d’Alice Martin acceptée'
    )
  })

  it('Refuser part sur CETTE demande, rien n’est accepté', async () => {
    const accepterDemande = vi.fn()
    const refuserDemande = vi.fn(async () => ({ ok: true as const }))
    poserApi({
      demandesRecues: vi.fn(async () => ETAT),
      onDemandesRecues: vi.fn(() => () => {}),
      accepterDemande,
      refuserDemande
    })
    const vue = await monter(createElement(Section))
    await cliquer(parId(vue, 'equipe-demande-refuser-d-2'))
    expect(refuserDemande).toHaveBeenCalledWith('bruno', 'd-2')
    expect(accepterDemande).not.toHaveBeenCalled()
    expect(parId(vue, 'equipe-demande-d-2')).toBeNull()
    expect(parId(vue, 'equipe-demandes-retour')?.textContent).toContain('Demande de Bruno refusée')
  })

  it('un lancement refusé (fil occupé) GARDE la demande et dit pourquoi', async () => {
    poserApi({
      demandesRecues: vi.fn(async () => ETAT),
      onDemandesRecues: vi.fn(() => () => {}),
      accepterDemande: vi.fn(async () => ({ ok: false as const, erreur: 'Fil occupé' }))
    })
    const vue = await monter(createElement(Section))
    await cliquer(parId(vue, 'equipe-demande-accepter-d-1'))
    expect(parId(vue, 'equipe-demande-d-1')).not.toBeNull()
    expect(parId(vue, 'equipe-demandes-retour')?.textContent).toContain('Fil occupé')
  })

  it('« Toujours accepter d’Alice » passe par la liste locale, et se retire de même', async () => {
    const autoriserSansDemander = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, autorises: ['alice'] })
      .mockResolvedValueOnce({ ok: true, autorises: [] })
    poserApi({
      demandesRecues: vi.fn(async () => ETAT),
      onDemandesRecues: vi.fn(() => () => {}),
      autoriserSansDemander
    })
    const vue = await monter(createElement(Section))
    const caseAlice = parId(vue, 'equipe-demande-toujours-d-1') as HTMLInputElement
    // Élision devant une voyelle ; « de » devant une consonne.
    expect(caseAlice.parentElement?.textContent).toBe('Toujours accepter d’Alice Martin')
    expect(parId(vue, 'equipe-demande-toujours-d-2')?.parentElement?.textContent).toBe(
      'Toujours accepter de Bruno'
    )
    expect(caseAlice.checked).toBe(false)
    await cliquer(caseAlice)
    expect(autoriserSansDemander).toHaveBeenLastCalledWith('alice', true)
    expect((parId(vue, 'equipe-demande-toujours-d-1') as HTMLInputElement).checked).toBe(true)
    // La liste se reprend d'ici, même sans demande en attente.
    await cliquer(parId(vue, 'equipe-autorise-retirer-alice'))
    expect(autoriserSansDemander).toHaveBeenLastCalledWith('alice', false)
    expect(parId(vue, 'equipe-autorises')).toBeNull()
  })

  it('rien en attente, aucun autorisé : aucune section', async () => {
    poserApi({
      demandesRecues: vi.fn(async () => ({ demandes: [], autorises: [] })),
      onDemandesRecues: vi.fn(() => () => {})
    })
    const vue = await monter(createElement(Section))
    expect(parId(vue, 'equipe-demandes')).toBeNull()
  })
})

describe('pastille de l’entrée Équipe', () => {
  it('montre le nombre en attente et suit l’événement du processus principal', async () => {
    let pousser: ((etat: EtatDesDemandesRecues) => void) | null = null
    const desabonner = vi.fn()
    poserApi({
      demandesRecues: vi.fn(async () => ETAT),
      onDemandesRecues: vi.fn((cb: (etat: EtatDesDemandesRecues) => void) => {
        pousser = cb
        return desabonner
      })
    })
    const vue = await monter(createElement(PastilleDemandesEquipe))
    const pastille = (): HTMLElement | null => parId(vue, 'nav-equipe-demandes')
    expect(pastille()?.textContent).toBe('2')
    expect(pastille()?.getAttribute('title')).toBe(
      '2 demandes de collègues en attente de votre accord'
    )
    act(() => pousser?.({ demandes: [DEMANDE], autorises: [] }))
    expect(pastille()?.textContent).toBe('1')
    expect(pastille()?.getAttribute('title')).toBe(
      '1 demande d’un collègue en attente de votre accord'
    )
    // Plus rien en attente : plus de pastille.
    act(() => pousser?.({ demandes: [], autorises: [] }))
    expect(pastille()).toBeNull()
    act(() => racine?.unmount())
    racine = null
    expect(desabonner).toHaveBeenCalled()
  })

  it('un événement arrivé avant la première lecture n’est pas écrasé par elle', async () => {
    let pousser: ((etat: EtatDesDemandesRecues) => void) | null = null
    let rendre: ((etat: EtatDesDemandesRecues) => void) | null = null
    poserApi({
      demandesRecues: vi.fn(
        () => new Promise<EtatDesDemandesRecues>((resolve) => (rendre = resolve))
      ),
      onDemandesRecues: vi.fn((cb: (etat: EtatDesDemandesRecues) => void) => {
        pousser = cb
        return () => {}
      })
    })
    const vue = await monter(createElement(PastilleDemandesEquipe))
    act(() => pousser?.({ demandes: [DEMANDE], autorises: [] }))
    // La lecture partie au montage revient APRÈS, avec un état plus ancien.
    await act(async () => rendre?.(ETAT))
    await attendre()
    expect(parId(vue, 'nav-equipe-demandes')?.textContent).toBe('1')
  })

  it('preload d’avant redémarrage : aucune pastille, aucune erreur', async () => {
    poserApi({})
    const vue = await monter(createElement(PastilleDemandesEquipe))
    expect(parId(vue, 'nav-equipe-demandes')).toBeNull()
  })
})
