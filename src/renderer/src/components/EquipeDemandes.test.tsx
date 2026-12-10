// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  DemandeRecue,
  EnvoiSuivi,
  EtatDesDemandesRecues
} from '../../../main/board/demandes-entre-postes'
import type { CibleDeLaDemande } from '../../../shared/fils-partages'
import { traduireEquipe } from '../textes-ecrans/equipe'
import { DemandesRecues, EcrireChezUnCollegue, PastilleDemandesEquipe } from './EquipeDemandes'
import { useDemandesRecues, type Traduire } from './equipe-demandes'

/**
 * Les demandes entre postes dans la vue Équipe (plan « Vue Équipe », lot 4). Entrées qui doivent
 * faire échouer ce fichier :
 *  - un envoi parti vers le mauvais compte, ou avec la mauvaise cible (fil ouvert ↔ fil neuf, projet) ;
 *  - un texte vide envoyé, ou un champ qui se vide alors que le partage a refusé l'envoi ;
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

/** Tape dans un champ contrôlé par React : la valeur passe par le setter natif, puis `input`. */
function taper(el: Element | null, valeur: string): void {
  expect(el).not.toBeNull()
  const champ = el as HTMLTextAreaElement
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(champ), 'value')?.set
  act(() => {
    setter?.call(champ, valeur)
    champ.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function choisir(el: Element | null, valeur: string): void {
  expect(el).not.toBeNull()
  const liste = el as HTMLSelectElement
  act(() => {
    liste.value = valeur
    liste.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

afterEach(() => {
  act(() => racine?.unmount())
  hote?.remove()
  racine = null
  hote = null
  delete (window as unknown as { api?: Api }).api
})

describe('écrire chez un collègue', () => {
  const projets = [
    { cle: 'D:\\Compta', libelle: 'Compta' },
    { cle: 'D:\\Factures', libelle: 'Factures' }
  ]

  function ecrire(
    conversationId: string | null,
    envois: EnvoiSuivi[] = [],
    surplus: Partial<Parameters<typeof EcrireChezUnCollegue>[0]> = {}
  ): ReactElement {
    return createElement(EcrireChezUnCollegue, {
      compte: 'alice',
      nom: 'Alice Martin',
      conversationId,
      projets: conversationId ? [] : projets,
      envois,
      erreurDesEnvois: null,
      onEnvoye: vi.fn(),
      onVoirFil: vi.fn(),
      t,
      ...surplus
    })
  }

  it('dans le fil ouvert : part vers CE compte et CE fil, puis vide le champ', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-1' }))
    poserApi({ envoyerDemandeAUnPoste })
    const onEnvoye = vi.fn()
    const vue = await monter(ecrire('conv-10', [], { onEnvoye }))
    const bouton = parId(vue, 'equipe-ecrire-envoyer') as HTMLButtonElement
    // Rien à envoyer : le bouton reste grisé.
    expect(bouton.disabled).toBe(true)
    taper(parId(vue, 'equipe-ecrire-texte'), '  Ajoute un test  ')
    expect(bouton.disabled).toBe(false)
    await cliquer(bouton)
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Ajoute un test', {
      conversationId: 'conv-10'
    })
    expect((parId(vue, 'equipe-ecrire-texte') as HTMLTextAreaElement).value).toBe('')
    expect(onEnvoye).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'e-1', a: 'alice', statut: 'envoyee' })
    )
  })

  it('fil neuf : part vers le projet CHOISI parmi ceux du collègue', async () => {
    const envoyerDemandeAUnPoste = vi.fn(async () => ({ ok: true as const, id: 'e-2' }))
    poserApi({ envoyerDemandeAUnPoste })
    const vue = await monter(ecrire(null))
    const liste = parId(vue, 'equipe-ecrire-projet') as HTMLSelectElement
    expect([...liste.options].map((o) => o.textContent)).toEqual(['Compta', 'Factures'])
    choisir(liste, 'D:\\Factures')
    taper(parId(vue, 'equipe-ecrire-texte'), 'Prépare la relance')
    await cliquer(parId(vue, 'equipe-ecrire-envoyer'))
    const cible: CibleDeLaDemande = { nouveauFil: { projet: 'D:\\Factures' } }
    expect(envoyerDemandeAUnPoste).toHaveBeenCalledWith('alice', 'Prépare la relance', cible)
  })

  it('un envoi refusé par le partage le dit et GARDE le texte', async () => {
    poserApi({
      envoyerDemandeAUnPoste: vi.fn(async () => ({ ok: false as const, erreur: 'Trop d’envois' }))
    })
    const onEnvoye = vi.fn()
    const vue = await monter(ecrire('conv-10', [], { onEnvoye }))
    taper(parId(vue, 'equipe-ecrire-texte'), 'Mon message')
    await cliquer(parId(vue, 'equipe-ecrire-envoyer'))
    expect(parId(vue, 'equipe-ecrire-erreur')?.textContent).toContain('Trop d’envois')
    // « de » s'élide devant une voyelle : « l’Autowin d’Alice », jamais « de Alice ».
    expect(vue.textContent).toContain('l’Autowin d’Alice Martin')
    expect((parId(vue, 'equipe-ecrire-texte') as HTMLTextAreaElement).value).toBe('Mon message')
    expect(onEnvoye).not.toHaveBeenCalled()
  })

  it('preload d’avant redémarrage : aucun champ, demande de redémarrer', async () => {
    poserApi({})
    const vue = await monter(ecrire('conv-10'))
    expect(parId(vue, 'equipe-ecrire-texte')).toBeNull()
    expect(parId(vue, 'equipe-ecrire-indisponible')?.textContent).toContain('Redémarrez')
  })

  it('montre l’état de chaque envoi : en attente, accepté avec son fil, refusé', async () => {
    poserApi({ envoyerDemandeAUnPoste: vi.fn() })
    const base = { a: 'alice', cible: { nouveauFil: { projet: 'D:\\Compta' } } }
    const envois: EnvoiSuivi[] = [
      { ...base, id: 'e-1', texte: 'Un', creeA: '2026-12-10T08:00:00.000Z', statut: 'envoyee' },
      {
        ...base,
        id: 'e-2',
        texte: 'Deux',
        creeA: '2026-12-10T08:10:00.000Z',
        statut: 'acceptee',
        conversationId: 'conv-77',
        reponduA: '2026-12-10T08:20:00.000Z'
      },
      {
        ...base,
        id: 'e-3',
        texte: 'Trois',
        creeA: '2026-12-10T08:30:00.000Z',
        statut: 'refusee',
        reponduA: '2026-12-10T08:40:00.000Z'
      }
    ]
    const onVoirFil = vi.fn()
    const vue = await monter(ecrire(null, envois, { onVoirFil }))
    expect(parId(vue, 'equipe-envoi-e-1')?.textContent).toContain('En attente de son accord')
    expect(parId(vue, 'equipe-envoi-e-2')?.textContent).toContain('Acceptée le')
    expect(parId(vue, 'equipe-envoi-e-3')?.textContent).toContain('Refusée le')
    // Seul l'envoi accepté mène à un fil ; le lien ouvre CE fil.
    expect(parId(vue, 'equipe-envoi-voir-e-1')).toBeNull()
    expect(parId(vue, 'equipe-envoi-voir-e-3')).toBeNull()
    await cliquer(parId(vue, 'equipe-envoi-voir-e-2'))
    expect(onVoirFil).toHaveBeenCalledWith('conv-77')
  })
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
