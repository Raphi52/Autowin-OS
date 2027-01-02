// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { lireLaFiche } from '../../../shared/fiche-projet'
import type { EtatDeLEssai, EtatDuChemin, LectureDuGuide } from '../../../shared/guide-du-projet'
import { GuideDuProjet } from './GuideDuProjet'

/** ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une ligne sans chemin, « rien à faire » quand une question
 * attend, une commande lancée sans être montrée, une page qui s'ouvre sans que l'utilisateur l'ait demandé. */
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ARRETE: EtatDeLEssai = { statut: 'arrete', tourne: false, lignes: [] }
const PAGE = 'http://localhost:5173/'
const FICHE = lireLaFiche(
  "# Recettes\n\n## Réussi quand\n\n- R1 (prouvé) : J'ajoute une recette → elle est dans la liste — preuve : test\n- R2 : Je cherche → je la trouve\n\n## Pour l’essayer\n\nDémarrage : npm run dev\n"
)
const chemin = (etat: 'en-cours' | 'a-toi', fil = 'conv-1'): EtatDuChemin => ({
  cle: 'C:\\Recettes',
  quetes: [{ titre: 'La page d’accueil', moment: 'bases', suivi: { fil, etat } }],
  finies: 1,
  enchaine: true,
  abouti: false,
  etude: 'faite'
})

let hote: HTMLDivElement
let racine: Root
let lecture: LectureDuGuide
let reponses: EtatDeLEssai[]
let pousser: (essai: EtatDeLEssai) => void
let recharger: ReturnType<typeof vi.fn>
const essayer = vi.fn(async (_fil: string, _accord?: string) => reponses.shift() ?? ARRETE)
const envoyer = vi.fn()
const montrer = vi.fn(async () => {})
const quetes = vi.fn()

beforeEach(() => {
  window.localStorage.clear()
  for (const espion of [essayer, envoyer, montrer, quetes]) espion.mockClear()
  recharger = vi.fn(async () => {})
  reponses = []
  lecture = { fiche: FICHE, chemin: chemin('en-cours'), essai: ARRETE }
  ;(window as unknown as { api: unknown }).api = {
    guideLire: async () => lecture,
    guideEssayer: essayer,
    guideArreter: async () => ARRETE,
    onGuideEssai: (cb: (maj: { conversationId: string; essai: EtatDeLEssai }) => void) => {
      pousser = (essai) => cb({ conversationId: 'conv-1', essai })
      return () => {}
    },
    navigateur: { etat: async () => ({ onglets: [{ id: 'o1', url: PAGE }] }), recharger }
  }
  hote = document.body.appendChild(document.createElement('div'))
  racine = createRoot(hote)
})
afterEach(() => {
  act(() => racine.unmount())
  hote.remove()
})

const rendre = (occupe = false): Promise<void> =>
  act(async () =>
    racine.render(
      createElement(GuideDuProjet, {
        fil: 'conv-1',
        occupe,
        onEnvoyer: envoyer,
        onMontrer: montrer,
        onQuetes: quetes
      })
    )
  )
const bouton = (nom: string): HTMLButtonElement => {
  const trouve = [...hote.querySelectorAll('button')].find(
    (b) => b.textContent === nom || b.getAttribute('aria-label') === nom
  )
  if (!trouve) throw new Error(`bouton « ${nom} » absent : ${hote.textContent}`)
  return trouve
}
const cliquer = (nom: string): Promise<void> => act(async () => bouton(nom).click())

describe('la ligne du guide', () => {
  it('sans chemin, rien', async () => {
    lecture = { ...lecture, chemin: null }
    await rendre()
    expect(hote.innerHTML).toBe('')
  })

  it('dit le moment, ce qui se passe, et « rien à faire »', async () => {
    await rendre()
    expect(hote.textContent).toContain('2 sur 6 · Les bases')
    expect(hote.textContent).toContain('Autowin s’en occupe : La page d’accueil')
    expect(hote.querySelector('[data-testid="guide-main"]')?.textContent).toBe('rien à faire')
  })

  it('dit « à toi » quand une question attend, et mène à son fil s’il est ailleurs', async () => {
    lecture = { ...lecture, chemin: chemin('a-toi') }
    await rendre()
    const main = (): Element | null => hote.querySelector('[data-testid="guide-main"]')
    expect(main()?.textContent).toBe('à toi : réponds à la question')
    expect(main()?.tagName).toBe('SPAN')

    lecture = { ...lecture, chemin: chemin('a-toi', 'conv-2') }
    await rendre(true)
    const vers = vi.fn()
    window.addEventListener('autowin:prefill-conversation', vers, { once: true })
    await cliquer('à toi : réponds à la question')
    expect((vers.mock.calls[0][0] as CustomEvent).detail).toEqual({ conversationId: 'conv-2' })
  })

  it('s’ouvre d’un clic : étapes, promesses et leur état, lien vers les quêtes', async () => {
    await rendre()
    expect(hote.querySelector('[data-testid="guide-detail"]')).toBeNull()
    await act(async () => hote.querySelector<HTMLButtonElement>('.guide-ouvrir')?.click())
    const detail = hote.querySelector('[data-testid="guide-detail"]')
    expect(detail?.querySelectorAll('ol li')).toHaveLength(6)
    expect([...(detail?.querySelectorAll('ul small') ?? [])].map((e) => e.textContent)).toEqual([
      'prouvé',
      'à faire'
    ])
    await cliquer('Ouvrir l’onglet Quêtes')
    expect(quetes).toHaveBeenCalledOnce()
  })

  it('se masque d’un clic pour ce projet, se rattrape sur place, et reste masquée ensuite', async () => {
    await rendre()
    await cliquer('Masquer pour ce projet')
    expect(hote.querySelector('[data-testid="guide-du-projet"]')).toBeNull()
    await cliquer('remettre')
    expect(hote.querySelector('[data-testid="guide-du-projet"]')).not.toBeNull()
    await cliquer('Masquer pour ce projet')
    act(() => racine.unmount())
    racine = createRoot(hote)
    await rendre()
    expect(hote.innerHTML).toBe('')
    lecture = { ...lecture, chemin: { ...chemin('en-cours'), cle: 'C:\\Autre' } }
    await rendre(true)
    expect(hote.textContent).toContain('2 sur 6')
  })
})

describe('Essayer', () => {
  it('absent tant que la fiche ne dit pas comment ouvrir le projet', async () => {
    lecture = { ...lecture, fiche: lireLaFiche('# Recettes') }
    await rendre()
    expect(hote.querySelector('[data-testid="guide-essayer"]')).toBeNull()
  })

  it('montre la commande, et ne part qu’acceptée, avec le texte montré', async () => {
    reponses = [
      {
        statut: 'accord',
        aAccepter: 'npm run dev',
        dossier: 'C:\\Recettes',
        tourne: false,
        lignes: []
      },
      { statut: 'demarre', tourne: true, lignes: [] }
    ]
    await rendre()
    await cliquer('Essayer')
    expect(essayer.mock.calls).toEqual([['conv-1', undefined]])
    const accord = hote.querySelector('[data-testid="guide-accord"]')
    expect(accord?.textContent).toContain('C:\\Recettes')
    expect(accord?.querySelector('code')?.textContent).toBe('npm run dev')
    await cliquer('D’accord, lancer')
    expect(essayer.mock.calls[1]).toEqual(['conv-1', 'npm run dev'])
    expect(hote.textContent).toContain('Le projet démarre…')
  })

  it('montre la page une seule fois par essai, et recharge l’onglet déjà ouvert', async () => {
    reponses = [{ statut: 'demarre', tourne: true, lignes: [] }]
    await rendre()
    await cliquer('Essayer')
    const pret: EtatDeLEssai = { statut: 'ouvert', adresse: PAGE, tourne: true, lignes: [] }
    await act(async () => pousser(pret))
    await act(async () => pousser(pret))
    expect(montrer.mock.calls).toEqual([['conv-1', PAGE]])
    expect(recharger).toHaveBeenCalledWith('o1')
    expect(hote.textContent).toContain('écris ici ce qui ne va pas')
    expect(bouton('Arrêter')).toBeTruthy()
  })

  it('un essai déjà ouvert n’ouvre rien tout seul en revenant sur le fil', async () => {
    lecture = {
      ...lecture,
      essai: { statut: 'ouvert', adresse: PAGE, tourne: true, lignes: [] }
    }
    await rendre()
    expect(montrer).not.toHaveBeenCalled()
    await cliquer('Voir')
    expect(montrer).toHaveBeenCalledOnce()
  })

  it('un échec se dit simplement et se confie au fil, sauf pendant un tour', async () => {
    const echec: EtatDeLEssai = {
      statut: 'echec',
      raison: 'commande',
      commande: 'npm run dev',
      code: 1,
      tourne: false,
      lignes: ['module absent']
    }
    lecture = { ...lecture, essai: echec }
    await rendre(true)
    expect(hote.textContent).toContain('Le projet n’a pas démarré')
    expect(bouton('Faire réparer').disabled).toBe(true)
    await rendre(false)
    await cliquer('Faire réparer')
    expect(envoyer).toHaveBeenCalledOnce()
    expect(envoyer.mock.calls[0][0]).toContain('npm run dev')
    expect(envoyer.mock.calls[0][0]).toContain('module absent')
  })
})
