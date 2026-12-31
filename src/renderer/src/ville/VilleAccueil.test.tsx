// @vitest-environment happy-dom
/**
 * LE MODE VILLE : un tanuki par demande du jour ; choisir un projet, un jour, une personne, une demande.
 * La 3D demande une carte graphique : sa scène est simulée ici, et se prouve par capture de l'app.
 */
import { act, createElement, StrictMode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemandeDeVille, VilleDuPoste } from '../../../shared/ville'

const scene = vi.hoisted(() => ({
  poser: vi.fn(),
  demandes: vi.fn(),
  marges: vi.fn(),
  cibleSous: vi.fn(),
  allumerTours: vi.fn(),
  rectDeLaTour: vi.fn(),
  approcher: vi.fn(),
  recadrer: vi.fn(),
  activer: vi.fn(),
  liberer: vi.fn()
}))
/** Libérer une scène détruit le contexte WebGL de sa toile : aucune autre ne peut plus s'y monter. */
const toiles = vi.hoisted(() => ({ perdues: new WeakSet<object>() }))
vi.mock('./ville-scene', () => ({
  creerSceneDeVille: (toile: HTMLCanvasElement) => {
    if (toiles.perdues.has(toile)) throw new Error('contexte WebGL perdu')
    return {
      ...scene,
      liberer: () => {
        toiles.perdues.add(toile)
        scene.liberer()
      }
    }
  }
}))

import { DECOR_VEILLE_MS } from '../components/decor-veille'
import { HomeView } from '../components/HomeView'
import { CLE_TUILES_SORTIES, oublierTuilesSorties } from '../quartier/quartier-tuiles'
import { reinitialiserModeAccueil } from './mode-accueil'
import VilleAccueil from './VilleAccueil'
import { noterEvenement, reinitialiserLeDirect } from './ville-en-direct'

const HIER = new Date()
HIER.setDate(HIER.getDate() - 1)
/** L'ordre des demandes d'un même jour, sans jamais passer minuit. */
const midi = (jour: Date, rang: number): number =>
  new Date(jour.getFullYear(), jour.getMonth(), jour.getDate(), 12, rang).getTime()
const aujourdhui = (rang: number): number => midi(new Date(), rang)

const demande = (id: string, d: Partial<DemandeDeVille> = {}): DemandeDeVille => ({
  cle: `${id}/m`,
  conversationId: id,
  titreDuFil: `Fil ${id}`,
  titre: `Demande ${id}`,
  statut: 'prouve',
  personne: { cle: 'moi', nom: 'Raph' },
  fichiers: ['src/a.ts'],
  ...d
})
const VILLE: VilleDuPoste = {
  projets: [
    {
      cle: 'boutique',
      nom: 'Boutique',
      demandes: [
        demande('vieille', { debut: midi(HIER, 0) }),
        demande('c1', { debut: aujourdhui(1), ecrites: { 'src/a.ts': [25] } }),
        demande('c9', {
          debut: aujourdhui(2),
          personne: { cle: 'collegue:pc2', nom: 'Léa' },
          collegue: 'PC2'
        }),
        demande('c2', { debut: aujourdhui(3), fichiers: [] })
      ],
      batiments: { 'src/a.ts': { lignes: 100, blocs: [{ nom: 'a', lignes: 100 }] } }
    },
    { cle: 'jeu', nom: 'Jeu', demandes: [demande('c3', { debut: midi(HIER, 1) })] }
  ],
  fils: { c1: { projet: 'boutique', dossier: 'C:/dev/boutique', titre: 'Fil c1' } }
}

let racine: Root | null = null
let hote: HTMLElement
const ouvrir = vi.fn()
const trouver = <T extends HTMLElement>(id: string): T =>
  hote.querySelector<T>(`[data-testid="${id}"]`) as T
const lignes = (): HTMLButtonElement[] => [
  ...hote.querySelectorAll<HTMLButtonElement>('.ville__demandes > li > button')
]
/** Ce que la scène montre : les demandes qui ont leur tanuki, et celle dont la ville s'allume. */
const enScene = (): { cle: string; titre: string }[] => scene.demandes.mock.lastCall?.[0] ?? []
const tanukis = (): string[] => enScene().map((d) => d.titre.replace('Demande ', ''))
const allumee = (): string | null => {
  const cle = scene.demandes.mock.lastCall?.[1]
  return (
    enScene()
      .find((d) => d.cle === cle)
      ?.titre.replace('Demande ', '') ?? null
  )
}
const jours = (): HTMLButtonElement[] => [
  ...hote.querySelectorAll<HTMLButtonElement>('.ville__jours button')
]
const cliquer = (cible: unknown): Promise<void> =>
  act(async () => {
    scene.cibleSous.mockReturnValue(cible)
    for (const type of ['pointerdown', 'pointerup'])
      trouver('ville-toile').dispatchEvent(new PointerEvent(type, { bubbles: true }))
  })
async function changer(id: string, valeur: string): Promise<void> {
  await act(async () => {
    const liste = trouver<HTMLSelectElement>(id)
    liste.value = valeur
    liste.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const laVille = (actif = true): React.JSX.Element =>
  createElement(VilleAccueil, {
    actif,
    ouvrirConversation: ouvrir,
    titreWidget: (id) => id,
    basculerTuile: vi.fn()
  })
async function monter(element: React.JSX.Element = laVille()): Promise<void> {
  hote = document.createElement('div')
  document.body.appendChild(hote)
  racine = createRoot(hote)
  await act(async () => racine?.render(element))
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  window.localStorage.clear()
  reinitialiserModeAccueil()
  Object.assign(window, { api: { ville: vi.fn(async () => VILLE) } })
})
afterEach(async () => {
  await act(async () => racine?.unmount())
  hote.remove()
  reinitialiserLeDirect()
  Reflect.deleteProperty(window, 'api')
  vi.clearAllMocks()
})

describe('le mode Ville', () => {
  it('garde sa vue 3D quand React la monte deux fois, comme dans l’app de développement', async () => {
    await monter(createElement(StrictMode, null, laVille()))
    expect(scene.liberer).toHaveBeenCalledTimes(1)
    expect(trouver('ville-toile').hidden).toBe(false)
    expect(trouver('ville-toile').querySelectorAll('canvas')).toHaveLength(1)
  })

  it('loin de l’Accueil, la 3D rend sa mémoire ; au retour elle revient, le projet choisi avec', async () => {
    await monter(laVille())
    await changer('ville-projet', 'jeu')
    vi.useFakeTimers()
    try {
      await act(async () => racine?.render(laVille(false)))
      await act(async () => vi.advanceTimersByTime(DECOR_VEILLE_MS - 1_000))
      expect(scene.liberer).not.toHaveBeenCalled()
      await act(async () => vi.advanceTimersByTime(2_000))
      expect(scene.liberer).toHaveBeenCalledTimes(1)
      expect(trouver('ville-toile').querySelector('canvas')).toBeNull()
      scene.poser.mockClear()
      await act(async () => racine?.render(laVille(true)))
      expect(trouver('ville-toile').querySelectorAll('canvas')).toHaveLength(1)
      expect(scene.poser).toHaveBeenCalled()
      expect(scene.activer).toHaveBeenLastCalledWith(true)
      expect(trouver<HTMLSelectElement>('ville-projet').value).toBe('jeu')
    } finally {
      vi.useRealTimers()
    }
  })

  it('un projet = une ville : on choisit laquelle, et le choix est retenu', async () => {
    await monter()
    expect(lignes().map((l) => l.querySelector('.ville__titre')?.textContent)).toEqual([
      'Demande c2',
      'Demande c9',
      'Demande c1'
    ])
    await changer('ville-projet', 'jeu')
    expect(lignes()).toHaveLength(0)
    await act(async () => racine?.unmount())
    hote.remove()
    await monter()
    expect(trouver<HTMLSelectElement>('ville-projet').value).toBe('jeu')
  })

  it('un tanuki par demande d’aujourd’hui, et un autre jour montre les siens', async () => {
    await monter()
    expect(tanukis()).toEqual(['c1', 'c9', 'c2'])
    expect(jours().map((j) => j.getAttribute('aria-pressed'))).toEqual(['false', 'true'])
    await act(async () => jours()[0].click())
    expect(tanukis()).toEqual(['vieille'])
    expect(lignes()).toHaveLength(1)
    await act(async () => jours()[1].click())
    expect(tanukis()).toHaveLength(3)
  })

  it('la frise des heures pose chaque demande à son dernier signe de vie, et un clic la choisit', async () => {
    const demandes = [
      // Commencée la première, elle a donné signe de vie la dernière.
      demande('longue', { debut: aujourdhui(1), dernierSigne: aujourdhui(50) }),
      demande('courte', { debut: aujourdhui(2), dernierSigne: aujourdhui(10) })
    ]
    const ville = { projets: [{ cle: 'p', nom: 'P', demandes }], fils: {} }
    Object.assign(window, { api: { ville: vi.fn(async () => ville) } })
    await monter()
    const reperes = [...trouver('ville-heures').querySelectorAll('button')]
    expect(reperes.map((r) => r.getAttribute('aria-label'))).toEqual([
      expect.stringMatching(/12.10.*Demande courte/),
      expect.stringMatching(/12.50.*Demande longue/)
    ])
    await act(async () => reperes[1].click())
    expect(allumee()).toBe('longue')
    expect(reperes[1].getAttribute('aria-pressed')).toBe('true')
    expect(hote.querySelector('.ville__fiche')).not.toBeNull()
  })

  it('sans demande aujourd’hui, le dernier jour bâti est à un clic', async () => {
    await monter()
    await changer('ville-projet', 'jeu')
    expect(tanukis()).toEqual([])
    await act(async () => hote.querySelector<HTMLButtonElement>('.ville__dernier')?.click())
    expect(tanukis()).toEqual(['c3'])
  })

  it('une personne filtre les tanukis, une demande allume ses bâtiments et ouvre son fil', async () => {
    await monter()
    await changer('ville-personne', 'collegue:pc2')
    expect(tanukis()).toEqual(['c9'])
    expect(lignes()).toHaveLength(1)
    await changer('ville-personne', '')
    await act(async () => lignes()[2].click())
    expect(allumee()).toBe('c1')
    expect(hote.querySelector('.ville__fiche')?.textContent).toMatch(/25\s?%/)
    await act(async () => trouver('ville-ouvrir-fil').click())
    expect(ouvrir).toHaveBeenCalledWith('c1')
  })

  it('une personne choisie : les jours et « au travail » comptent ses demandes, comme les tanukis', async () => {
    const lea = { personne: { cle: 'collegue:pc2', nom: 'Léa' }, collegue: 'PC2' }
    const demandes = [
      demande('hier', { debut: midi(HIER, 0), ...lea }),
      demande('moi', { debut: aujourdhui(1), statut: 'en-cours' })
    ]
    const ville = { projets: [{ cle: 'p', nom: 'P', demandes }], fils: {} }
    Object.assign(window, { api: { ville: vi.fn(async () => ville) } })
    await monter()
    const nombres = (): (string | undefined)[] =>
      jours().map((j) => /\d+$/.exec(j.textContent)?.[0])
    const bilan = (): string => hote.querySelector('.ville__bilan')?.textContent ?? ''
    expect(nombres()).toEqual(['1', '1'])
    expect(bilan()).toContain('1 au travail')
    await changer('ville-personne', 'collegue:pc2')
    expect(nombres()[0]).toBe('1')
    expect(nombres()[1]).not.toBe('1')
    expect(bilan()).not.toContain('au travail')
    // « Voir hier » mène à sa demande à elle, sans oublier qui est choisi.
    await act(async () => hote.querySelector<HTMLButtonElement>('.ville__dernier')?.click())
    expect(tanukis()).toEqual(['hier'])
    expect(trouver<HTMLSelectElement>('ville-personne').value).toBe('collegue:pc2')
    expect(bilan()).not.toContain('au travail')
  })

  it('dans la scène : un tanuki garde sa demande, le vide la lâche, une île change de ville', async () => {
    await monter()
    await cliquer({ demande: enScene()[0].cle })
    expect(allumee()).toBe('c1')
    await cliquer(null)
    expect(allumee()).toBeNull()
    // Un bâtiment mène à la demande qui y a mis le plus de lignes.
    await cliquer({ fichier: 'src/a.ts' })
    expect(allumee()).toBe('c1')
    await cliquer({ projet: 'jeu' })
    expect(trouver<HTMLSelectElement>('ville-projet').value).toBe('jeu')
  })

  it('un nuage ou un quartier s’approche ; choisir une demande ramène à toute la ville', async () => {
    await monter()
    await cliquer({ lieu: 'nuage', rang: 0 })
    expect(scene.approcher).toHaveBeenLastCalledWith({ lieu: 'nuage', rang: 0 })
    expect(allumee()).toBeNull()
    await cliquer({ demande: enScene()[0].cle })
    expect(scene.approcher).toHaveBeenLastCalledWith(null)
    expect(allumee()).toBe('c1')
  })

  it('le fil d’un collègue non partagé se dit, et n’ouvre jamais un des miens', async () => {
    await monter()
    await act(async () => lignes()[1].click())
    await act(async () => trouver('ville-ouvrir-fil').click())
    expect(ouvrir).not.toHaveBeenCalled()
    expect(hote.textContent).toContain('Léa ne partage pas ce fil')
  })

  it('un fichier écrit pendant un tour amène aussitôt son tanuki « En cours »', async () => {
    await monter()
    await act(async () =>
      noterEvenement({
        kind: 'provider-status',
        conversationId: 'c1',
        text: 'Write · C:/dev/boutique/src/neuf.ts'
      })
    )
    expect(lignes()).toHaveLength(4)
    expect(lignes()[0].textContent).toContain('En cours')
    expect(tanukis()).toHaveLength(4)
  })

  describe('un plan de lots', () => {
    const lot = (id: string, d: Partial<DemandeDeVille>): DemandeDeVille =>
      demande(id, { titreDuFil: `Lot ${id}`, ...d })
    beforeEach(() => {
      const projet = {
        ...VILLE.projets[0],
        demandes: [
          lot('veille', { debut: midi(HIER, 0), fichiers: ['src/veille.ts'] }),
          lot('l1', { debut: aujourdhui(1) }),
          demande('seule', { debut: aujourdhui(2) }),
          lot('l2', { debut: aujourdhui(3), fichiers: ['src/b.ts'], statut: 'en-cours' })
        ]
      }
      Object.assign(window.api, {
        ville: vi.fn(async () => ({ projets: [projet], fils: {} })),
        plansDeLots: vi.fn(async () => ({
          ok: true,
          plans: [
            {
              id: 'p1',
              chef: 'chef',
              titre: 'Refonte',
              total: 4,
              actuel: true,
              lots: ['veille', 'l1', 'l2'].map((fil, i) => ({ rang: i + 1, fil }))
            }
          ]
        }))
      })
    })

    it('a son gros panda, qui réunit ce que tous ses lots ont touché', async () => {
      await monter()
      const [panda, ...autres] = [...scene.demandes.mock.lastCall![0]].reverse()
      expect(panda).toMatchObject({ titre: 'Refonte', animal: 'panda', enCours: true })
      expect(panda.membres.size).toBe(3)
      expect([...panda.fichiers.keys()]).toEqual(['src/veille.ts', 'src/a.ts', 'src/b.ts'])
      expect(autres.map((d: { titre: string }) => d.titre)).toEqual([
        'Demande l2',
        'Demande seule',
        'Demande l1'
      ])
      expect(autres.every((d: object) => !('membres' in d))).toBe(true)
    })

    it('range ses lots sous lui, montre tous ses fichiers et ouvre le fil chef', async () => {
      await monter()
      expect(lignes().map((l) => l.querySelector('.ville__titre')?.textContent)).toEqual([
        'Refonte',
        'Lot l2',
        'Lot l1',
        'Demande seule'
      ])
      expect(lignes()[0].textContent).toContain('3 lots sur 4')
      await act(async () => lignes()[0].click())
      expect(allumee()).toBe('Refonte')
      expect(hote.querySelectorAll('.ville__fiche li')).toHaveLength(3)
      await act(async () => trouver('ville-ouvrir-fil').click())
      expect(ouvrir).toHaveBeenCalledWith('chef')
    })

    it('un clic sur lui l’allume, un clic sur l’un de ses lots n’allume que ce lot', async () => {
      await monter()
      await cliquer({ demande: 'plan/p1' })
      expect(allumee()).toBe('Refonte')
      await act(async () => lignes()[2].click())
      expect(allumee()).toBe('l1')
    })
  })

  it('« Revoir le jour » passe d’une demande à la suivante, puis s’arrête', async () => {
    await monter()
    vi.useFakeTimers()
    try {
      const vues: (string | null)[] = []
      await act(async () => trouver('ville-lire').click())
      vues.push(allumee())
      for (let i = 0; i < 3; i += 1) {
        await act(async () => vi.advanceTimersByTimeAsync(5_000))
        vues.push(allumee())
      }
      expect(vues).toEqual(['c1', 'c9', 'c2', null])
    } finally {
      vi.useRealTimers()
    }
  })

  it('la dernière ville gardée s’affiche pendant la mesure, puis la neuve la remplace', async () => {
    let livrer: (v: VilleDuPoste) => void = () => {}
    const neuve = new Promise<VilleDuPoste>((r) => (livrer = r))
    const gardee = { ...VILLE, projets: [VILLE.projets[1]] }
    Object.assign(window, { api: { ville: () => neuve, villeGardee: async () => gardee } })
    await monter()
    const projets = (): (string | null)[] =>
      [...trouver<HTMLSelectElement>('ville-projet').options].map((o) => o.textContent)
    expect(projets()).toEqual(['Jeu'])
    await act(async () => livrer(VILLE))
    expect(projets()).toEqual(['Boutique', 'Jeu'])
  })

  it('une ville gardée arrivée après la neuve, ou illisible, ne change rien', async () => {
    let livrer: (v: VilleDuPoste) => void = () => {}
    const tardive = new Promise<VilleDuPoste>((r) => (livrer = r))
    Object.assign(window, { api: { ville: async () => VILLE, villeGardee: () => tardive } })
    await monter()
    await act(async () => livrer({ projets: [], fils: {} }))
    expect(lignes()).toHaveLength(3)
    await act(async () => racine?.unmount())
    hote.remove()
    const villeGardee = async (): Promise<never> => Promise.reject(new Error('illisible'))
    Object.assign(window, { api: { ville: async () => VILLE, villeGardee } })
    await monter()
    expect(lignes()).toHaveLength(3)
  })

  it('un fichier écrit en direct survit à la ville gardée, qui le précède', async () => {
    let livrer: (v: VilleDuPoste) => void = () => {}
    const gardee = new Promise<VilleDuPoste>((r) => (livrer = r))
    Object.assign(window, {
      api: { ville: () => new Promise(() => undefined), villeGardee: () => gardee }
    })
    await monter()
    await act(async () =>
      noterEvenement({
        kind: 'provider-status',
        conversationId: 'c1',
        text: 'Write · C:/dev/boutique/src/neuf.ts'
      })
    )
    await act(async () => livrer(VILLE))
    expect(lignes()).toHaveLength(4)
    expect(lignes()[0].textContent).toContain('En cours')
  })

  it('un pont d’avant redémarrage le dit au lieu de charger sans fin', async () => {
    Object.assign(window, { api: {} })
    await monter()
    expect(hote.textContent).toContain('prochain redémarrage')
  })
})

describe('l’Accueil', () => {
  it('passe du village à la ville, retient le mode et libère la scène au retour', async () => {
    await monter(createElement(HomeView, { active: true }))
    expect(trouver('ville')).toBeNull()
    await act(async () => trouver('home-mode-ville').click())
    await vi.waitFor(() => expect(trouver('ville')).not.toBeNull())
    expect(window.localStorage.length).toBeGreaterThan(0)
    await act(async () => trouver('home-mode-village').click())
    expect(trouver('ville')).toBeNull()
    expect(scene.liberer).toHaveBeenCalled()
  })

  it('une tour au loin de la ville sort son widget sur place, puis l’y rentre', async () => {
    window.localStorage.setItem(CLE_TUILES_SORTIES, '[]')
    oublierTuilesSorties()
    await monter(createElement(HomeView, { active: true }))
    await act(async () => trouver('home-mode-ville').click())
    await vi.waitFor(() => expect(trouver('ville-toile')).not.toBeNull())
    expect(trouver('home-widget-agenda')).toBeNull()

    await cliquer({ widget: 'agenda' })
    expect(trouver('ville')).not.toBeNull()
    expect(trouver('home-widget-agenda')).not.toBeNull()
    expect([...(scene.allumerTours.mock.lastCall?.[0] ?? [])]).toEqual(['agenda'])

    await cliquer({ widget: 'agenda' })
    expect(trouver('home-widget-agenda')).toBeNull()
    expect([...(scene.allumerTours.mock.lastCall?.[0] ?? [])]).toEqual([])
  })

  it('la bulle nomme le widget de la tour survolée', async () => {
    await monter(createElement(HomeView, { active: true }))
    await act(async () => trouver('home-mode-ville').click())
    await vi.waitFor(() => expect(trouver('ville-toile')).not.toBeNull())
    scene.cibleSous.mockReturnValue({ widget: 'agenda' })
    await act(async () => {
      trouver('ville-toile').dispatchEvent(new PointerEvent('pointermove', { bubbles: true }))
    })
    const bulle = hote.querySelector('.ville__bulle')
    expect(bulle?.textContent).toBe('AgendaSortir le widget de sa tour')
  })
})
