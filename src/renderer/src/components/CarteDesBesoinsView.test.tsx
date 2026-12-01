// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { CarteDesBesoinsView } from './CarteDesBesoinsView'
import { reclamerOuvertureConversation } from './pending-conversation-open'
import { CLE_PROJETS_MASQUES_DU_POSTE } from '../../../shared/board-projets-masques'
import type {
  CarteDesBesoins,
  DemandeDeLaCarte,
  ProjetDeLaCarte,
  StatutDemande
} from '../../../shared/carte-des-besoins'

/**
 * VUE « CARTE DU PROJET » (2026-10-22 ; réduite à la rivière le 23/10, « il
 * doit y avoir que ce board dans la view, supprime tout ce qui est en dessous »). ENTRÉES QUI
 * DOIVENT FAIRE ÉCHOUER : la fiche d'un dépôt, la liste des demandes, ses filtres ou son pied encore
 * rendus sous la rivière ; un fil qui ne s'ouvre pas quand le chat n'est pas encore monté ; un
 * compte mal accordé ; une panne du calcul rendue comme une carte vide.
 */

const demande = (
  conversationId: string,
  rang: number,
  statut: StatutDemande,
  titre = `demande ${conversationId}-${rang}`
): DemandeDeLaCarte => ({
  conversationId,
  conversationTitre: `Fil ${conversationId}`,
  rang,
  titre,
  statut,
  constat: statut === 'prouve' ? 'npm test → exit 0' : 'fini sans vérification',
  debut: 1_790_000_000_000 - rang
})

function comptes(demandes: DemandeDeLaCarte[]): Record<StatutDemande, number> {
  const c = { prouve: 0, refuse: 0, 'en-cours': 0, 'sans-preuve': 0 }
  for (const d of demandes) c[d.statut] += 1
  return c
}

const projet = (cle: string, demandes: DemandeDeLaCarte[], extra: Partial<ProjetDeLaCarte> = {}) =>
  ({
    cle,
    libelle: cle,
    nature: 'dossier',
    conversations: new Set(demandes.map((d) => d.conversationId)).size,
    demandes,
    runsBloques: [],
    comptes: comptes(demandes),
    derniereActivite: 1_790_000_000_000,
    ...extra
  }) as ProjetDeLaCarte

function carte(projets: ProjetDeLaCarte[], extra: Partial<CarteDesBesoins> = {}): CarteDesBesoins {
  const toutes = projets.flatMap((p) => p.demandes)
  return {
    projets,
    comptes: comptes(toutes),
    demandes: toutes.length,
    runsBloques: projets.reduce((n, p) => n + p.runsBloques.length, 0),
    conversationsLues: 12,
    demandeurs: [],
    demandesJournalisees: 0,
    calculeeA: 1_790_000_000_000,
    dureeMs: 7,
    ...extra
  }
}

describe('CarteDesBesoinsView', () => {
  beforeAll(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  const montes: Array<{ root: ReturnType<typeof createRoot>; el: HTMLDivElement }> = []
  afterEach(async () => {
    for (const m of montes.splice(0)) {
      await act(async () => m.root.unmount())
      m.el.remove()
    }
    reclamerOuvertureConversation()
  })

  async function monter(
    source: () => Promise<CarteDesBesoins>,
    onOpenConversation = vi.fn()
  ): Promise<{ el: HTMLDivElement; onOpenConversation: typeof onOpenConversation }> {
    ;(window as unknown as { api: unknown }).api = { carteDesBesoins: vi.fn(source) }
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    montes.push({ root, el })
    await act(async () =>
      root.render(createElement(CarteDesBesoinsView, { active: true, onOpenConversation }))
    )
    return { el, onOpenConversation }
  }

  it('ne montre que la rivière : ni fiche du dépôt, ni liste des demandes, ni filtres, ni pied', async () => {
    const { el } = await monter(async () =>
      carte([projet('P1', [demande('a', 0, 'prouve'), demande('b', 0, 'refuse')])])
    )
    const vue = el.querySelector('[data-testid="besoins-view"]')!
    expect(vue.querySelector('[data-testid="riviere"]')).not.toBeNull()
    expect(el.querySelectorAll('[data-testid="riviere-postit"]')).toHaveLength(2)
    for (const parti of [
      'besoins-projet',
      'besoins-demande',
      'besoins-filtre-refuse',
      'besoins-filtre-demandeur',
      'besoins-pied',
      'besoins-dessin',
      'besoins-menu-depot'
    ])
      expect(el.querySelector(`[data-testid="${parti}"]`)).toBeNull()
    expect(vue.textContent).not.toContain('Toutes les demandes')
    // Sous la rivière, plus rien : elle est le dernier enfant de son onglet, et cet
    // onglet le dernier de la vue tant que les tickets n'ont pas été ouverts.
    const onglet = vue.querySelector('[data-testid="besoins-onglet-demandes"]')!
    expect(onglet.lastElementChild?.getAttribute('data-testid')).toBe('riviere')
    expect(vue.lastElementChild).toBe(onglet)
  })

  // L'ancien écran Tickets, devenu onglet du Board (2026-10-31 : « la partie ticket azure
  // faut trouver comment la mettre dans board de manière élégante »). ENTRÉES QUI DOIVENT FAIRE
  // ÉCHOUER : des tickets rendus sous la rivière, une rivière démontée en allant sur les tickets, ou
  // les compteurs des post-it laissés au-dessus des tickets.
  it('l’onglet Tickets montre les tickets externes à la place de la rivière, sans la démonter', async () => {
    const { el } = await monter(async () => carte([projet('P1', [demande('a', 0, 'prouve')])]))
    const onglets = [...el.querySelectorAll('.view-topbar .domain-tabs button')]
    expect(onglets.map((b) => b.textContent)).toEqual(['Demandes', 'Tickets', 'Recherche'])
    expect(el.querySelector('[data-testid="tickets-view"]')).toBeNull()

    await act(async () => (onglets[1] as HTMLButtonElement).click())
    const demandes = el.querySelector<HTMLElement>('[data-testid="besoins-onglet-demandes"]')!
    const tickets = el.querySelector<HTMLElement>('[data-testid="besoins-onglet-tickets"]')!
    expect(tickets.hidden).toBe(false)
    expect(tickets.querySelector('[data-testid="tickets-view"]')).not.toBeNull()
    expect(demandes.hidden).toBe(true)
    expect(demandes.querySelector('[data-testid="riviere"]')).not.toBeNull()
    expect(el.querySelector('[data-testid="besoins-stats"]')).toBeNull()

    await act(async () => (onglets[0] as HTMLButtonElement).click())
    expect(demandes.hidden).toBe(false)
    expect(el.querySelector('[data-testid="besoins-stats"]')).not.toBeNull()
    // Les tickets restent montés, masqués : leurs filtres et leur mode auto survivent.
    expect(tickets.hidden).toBe(true)
    expect(tickets.querySelector('[data-testid="tickets-view"]')).not.toBeNull()
  })

  // L'onglet Recherche (2026-12-01 : « un onglet recherche pour pouvoir chercher des demandes sur un
  // sujet »). ENTRÉES QUI DOIVENT FAIRE ÉCHOUER : un mot du TEXTE entier d'une demande (absent de son
  // titre) qui ne la retrouve pas, une demande hors sujet listée, un résultat qui n'ouvre pas son fil,
  // une rivière démontée en allant chercher.
  it('l’onglet Recherche retrouve les demandes d’un sujet dans leur texte et ouvre leur fil', async () => {
    const coffre = {
      ...demande('conv-coffre', 0, 'sans-preuve', 'Saisie dans le navigateur'),
      texte: 'Saisie dans le navigateur : prendre le mot de passe du coffre à clés'
    }
    const { el, onOpenConversation } = await monter(async () =>
      carte([projet('P1', [coffre, demande('conv-tri', 0, 'prouve', 'Tri par date')])])
    )
    const onglets = [...el.querySelectorAll('.view-topbar .domain-tabs button')]
    await act(async () => (onglets[2] as HTMLButtonElement).click())
    const recherche = el.querySelector<HTMLElement>('[data-testid="besoins-onglet-recherche"]')!
    expect(recherche.hidden).toBe(false)
    expect(el.querySelector<HTMLElement>('[data-testid="besoins-onglet-demandes"]')!.hidden).toBe(
      true
    )
    expect(el.querySelector('[data-testid="riviere"]')).not.toBeNull()

    const champ = el.querySelector<HTMLInputElement>('[data-testid="recherche-champ"]')!
    const ecrire = async (texte: string): Promise<void> =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
          champ,
          texte
        )
        champ.dispatchEvent(new Event('input', { bubbles: true }))
      })
    await ecrire('CLES')
    const resultats = [...el.querySelectorAll('[data-testid="recherche-resultat"]')]
    expect(resultats).toHaveLength(1)
    // Le titre du post-it, celui de la rivière (le fil, faute de fiche), puis le passage trouvé.
    expect(resultats[0].querySelector('.recherche-titre')?.textContent).toBe('Fil conv-coffre')
    expect(resultats[0].querySelector('.recherche-extrait')?.textContent).toContain(
      'mot de passe du coffre à clés'
    )
    expect(resultats[0].querySelector('mark')?.textContent).toBe('clés')
    expect(el.querySelector('[data-testid="recherche-compte"]')?.textContent).toBe(
      '1 post-it trouvé'
    )

    await act(async () =>
      resultats[0].querySelector<HTMLButtonElement>('.recherche-titre')!.click()
    )
    expect(onOpenConversation).toHaveBeenCalledWith({ conversationId: 'conv-coffre' })

    await ecrire('kubernetes')
    expect(el.querySelectorAll('[data-testid="recherche-resultat"]')).toHaveLength(0)
    expect(el.querySelector('[data-testid="recherche-aucun"]')?.textContent).toContain('kubernetes')
  })

  it('arrive directement sur les tickets quand l’app y navigue (« va sur les tickets »)', async () => {
    ;(window as unknown as { api: unknown }).api = {
      carteDesBesoins: vi.fn(async () => carte([projet('P1', [demande('a', 0, 'prouve')])]))
    }
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    montes.push({ root, el })
    await act(async () =>
      root.render(
        createElement(CarteDesBesoinsView, {
          active: true,
          onOpenConversation: vi.fn(),
          section: 'tickets'
        })
      )
    )
    expect(el.querySelector('[data-testid="tickets-view"]')).not.toBeNull()
    expect(el.querySelector<HTMLElement>('[data-testid="besoins-onglet-demandes"]')!.hidden).toBe(
      true
    )
  })

  it('ouvre le fil depuis la fiche de la rivière, même si le chat n’est pas encore monté', async () => {
    const { el, onOpenConversation } = await monter(async () =>
      carte([projet('P1', [demande('conv-7', 0, 'prouve')])])
    )
    await act(async () => el.querySelector<HTMLElement>('[data-conversation="conv-7"]')!.click())
    await act(async () =>
      el.querySelector<HTMLElement>('[data-testid="riviere-fiche-ouvrir"]')!.click()
    )
    expect(onOpenConversation).toHaveBeenCalledWith({ conversationId: 'conv-7' })
    expect(reclamerOuvertureConversation()).toBe('conv-7')
  })

  it('accorde chaque compte de l’en-tête : « 1 prouvée », « 2 refusées », « 1 run bloqué »', async () => {
    const { el } = await monter(async () =>
      carte([
        projet(
          'P1',
          [demande('a', 0, 'prouve'), demande('a', 1, 'refuse'), demande('a', 2, 'refuse')],
          {
            runsBloques: [
              {
                sujet: 'x',
                statut: 'red',
                chemin: 'C:/runs/x/RUN.md',
                mtime: 1,
                conversationId: 'a'
              }
            ]
          }
        )
      ])
    )
    const stats = el.querySelector('[data-testid="besoins-stats"]')?.textContent ?? ''
    expect(stats).toContain('3 demandes')
    expect(stats).toContain('1 prouvée')
    expect(stats).not.toContain('1 prouvées')
    expect(stats).toContain('2 refusées')
    expect(stats).toContain('1 run bloqué')
    expect(stats).not.toContain('1 runs')
  })

  // Contrôle final : un run qui attend une décision disparaissait du Board. Le jumeau
  // à zéro prouve que la mention ne s'affiche pas toujours ; `is-alerte` serait le rouge d'une
  // panne, ce que ce run n'est pas.
  it('affiche à part les runs en attente de votre décision, sans alerte', async () => {
    const { el } = await monter(async () =>
      carte([projet('P1', [demande('a', 0, 'prouve')])], { runsEnAttenteDeDecision: 2 })
    )
    const compte = el.querySelector('[data-testid="besoins-runs-en-attente"]')
    expect(compte?.textContent).toBe('2 en attente de votre décision')
    expect(compte?.classList.contains('is-alerte')).toBe(false)
    expect(el.querySelector('[data-testid="besoins-stats"]')?.textContent).not.toContain('bloqué')
  })

  it('sans run en attente de décision, l’en-tête n’en parle pas', async () => {
    const { el } = await monter(async () =>
      carte([projet('P1', [demande('a', 0, 'prouve')])], { runsEnAttenteDeDecision: 0 })
    )
    expect(el.querySelector('[data-testid="besoins-runs-en-attente"]')).toBeNull()
  })

  it('une panne du calcul est dite, pas rendue comme une carte vide', async () => {
    const { el } = await monter(async () => {
      throw new Error('store illisible')
    })
    expect(el.querySelector('[data-testid="besoins-erreur"]')?.textContent).toBe(
      'Carte impossible à calculer : store illisible'
    )
    expect(el.querySelector('[data-testid="besoins-stats"]')).toBeNull()
    expect(el.querySelector('[data-testid="riviere"]')).toBeNull()
  })

  // « Masquer sur ce poste » : l'écran seulement. Le projet quitte la rivière, reste dans le menu
  // (pour être revu), et ne passe jamais par le processus principal : la copie partagée ne bouge pas.
  it('masquer sur ce poste retire le projet de la rivière, le garde dans le menu, sans toucher à la copie partagée', async () => {
    window.localStorage.clear()
    const dossier = { dossier: 'D:\\Board', cible: 'D:\\Board\\poste', enCours: false }
    const boardDossierProjets = vi.fn(async () => dossier)
    ;(window as unknown as { api: unknown }).api = {
      carteDesBesoins: vi.fn(async () =>
        carte([
          projet('P1', [demande('masque-a', 0, 'prouve')]),
          projet('P2', [demande('visible-b', 0, 'prouve')])
        ])
      ),
      boardDossier: vi.fn(async () => dossier),
      boardDossierProjets,
      fichesDesDemandes: vi.fn(async () => ({}))
    }
    const el = document.createElement('div')
    document.body.append(el)
    const root = createRoot(el)
    montes.push({ root, el })
    await act(async () =>
      root.render(createElement(CarteDesBesoinsView, { active: true, onOpenConversation: vi.fn() }))
    )
    // La rivière montre le fil de chaque demande (« Fil masque-a ») : c'est ce texte qui quitte l'écran.
    expect(el.textContent).toContain('Fil masque-a')
    // La ligne du menu garde la clé de la carte (« P1 ») : c'est elle que la case porte.
    const caseDuMasque = (): HTMLInputElement =>
      el.querySelector('[data-testid="besoins-projet-masque-P1"]') as HTMLInputElement
    await act(async () => caseDuMasque().click())
    expect(el.textContent).not.toContain('Fil masque-a')
    expect(el.textContent).toContain('Fil visible-b')
    expect(caseDuMasque().checked).toBe(true)
    expect(boardDossierProjets).not.toHaveBeenCalled()
    expect(window.localStorage.getItem(CLE_PROJETS_MASQUES_DU_POSTE)).toContain('P1')
  })
})
