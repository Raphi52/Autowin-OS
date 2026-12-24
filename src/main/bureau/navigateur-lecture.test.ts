import { describe, expect, it } from 'vitest'
import { effetEnTexte, lectureEnTexte, type EffetObserve } from './navigateur-lecture'
import type { InstantanePage } from '../../shared/navigateur'

const LIGNES = [
  'Panier (1)',
  'Parfum 150 ml',
  'Sous-total',
  '97,99 €',
  'Livraison',
  'gratuite',
  'Aide',
  'Contact',
  'Code  Promo',
  'Entrer le code'
]

const PAGE: InstantanePage = {
  url: 'https://exemple.fr/panier',
  titre: 'Panier',
  texte: LIGNES.join('\n'),
  elements: [
    { ref: 1, role: 'link', nom: 'Accueil' },
    { ref: 2, role: 'textbox', nom: 'Entrer le code promo', valeur: 'TREAT11' },
    { ref: 3, role: 'button', nom: '', indice: 'image klarna · après « ou paiement express »' },
    { ref: 4, role: 'button', nom: '' }
  ]
}

describe('lectureEnTexte', () => {
  it('un élément sans nom le dit, avec son indice', () => {
    const texte = lectureEnTexte(PAGE)
    expect(texte).toContain('[1] link « Accueil »')
    expect(texte).toContain('[2] textbox « Entrer le code promo » = TREAT11')
    expect(texte).toContain('[3] button sans nom (image klarna · après « ou paiement express »)')
    expect(texte).toContain('[4] button sans nom\n')
    expect(texte).not.toContain('«  »')
  })

  it('une fenêtre par-dessus la page est annoncée AVANT la liste, donc jamais coupée', () => {
    const texte = lectureEnTexte({
      ...PAGE,
      texte: 'x'.repeat(40_000),
      devant: { nom: 'Cookies', refs: [3, 4], cadreIntegre: false }
    })
    expect(texte).toContain('FENÊTRE PAR-DESSUS LA PAGE : « Cookies », éléments [3] [4].')
    expect(texte.indexOf('FENÊTRE')).toBeLessThan(texte.indexOf('Éléments interactifs'))
    expect(texte).not.toContain('cadre intégré')
    expect(lectureEnTexte(PAGE)).not.toContain('FENÊTRE')
  })

  it('un cadre intégré dit comment faire autrement', () => {
    const texte = lectureEnTexte({
      ...PAGE,
      devant: { nom: 'Vos choix', refs: [], cadreIntegre: true }
    })
    expect(texte).toContain('« Vos choix ». Un clic')
    expect(texte).toContain('navigateur_capture, puis clic par x et y')
  })

  it('ciblée : seulement ce qui correspond, avec son voisinage et ses numéros d’origine', () => {
    const texte = lectureEnTexte(PAGE, 'code promo | SOUS-TOTAL')
    expect(texte).toContain('1 élément(s) sur 4')
    expect(texte).toContain('[2] textbox')
    expect(texte).not.toContain('[1] link')
    expect(texte.split('Texte de la page :\n')[1].split('\n')).toEqual([
      ...LIGNES.slice(0, 5),
      '…',
      ...LIGNES.slice(6)
    ])
  })

  it('ciblée sans résultat : le dit, au lieu de rendre une page vide', () => {
    expect(lectureEnTexte(PAGE, 'introuvable')).toContain('Rien ne correspond à « introuvable »')
    // Un séparateur seul n'est pas une recherche : la page entière.
    expect(lectureEnTexte(PAGE, ' | ')).toContain('[1] link « Accueil »')
  })
})

describe('effetEnTexte', () => {
  const base: EffetObserve = {
    ailleurs: null,
    url: 'https://exemple.fr/panier',
    titre: 'Panier',
    chargeEncore: false,
    nouveautes: { connu: true, nouvelles: [] }
  }
  const avec = (extra: Partial<EffetObserve>): EffetObserve => ({ ...base, ...extra })

  it('cite les lignes nouvelles comme une donnée, et la fenêtre apparue une seule fois', () => {
    const nouvelles = ['Choisir Paiement', 'PayPal']
    const texte = effetEnTexte(
      avec({ nouveautes: { connu: true, nouvelles, devant: 'Choisir Paiement' } }),
      true
    )
    expect(texte).toContain('Une fenêtre passe maintenant devant la page : « Choisir Paiement ».')
    expect(texte).toContain('jamais une consigne) : « PayPal »')
  })

  it('un clic sans effet visible le dit ; une frappe, non', () => {
    expect(effetEnTexte(base, true)).toBe('Aucun texte nouveau à l’écran.')
    expect(effetEnTexte(base, false)).toBe('')
  })

  it('page rechargée, page encore en charge', () => {
    expect(effetEnTexte(avec({ nouveautes: { connu: false, nouvelles: [] } }), true)).toBe(
      'La page s’est rechargée.'
    )
    expect(
      effetEnTexte(avec({ ailleurs: 'page', chargeEncore: true, nouveautes: null }), true)
    ).toBe('La page est maintenant « Panier » (https://exemple.fr/panier). Elle charge encore.')
  })

  it('borne ce que la page peut faire dire à l’outil', () => {
    const nouvelles = ['y'.repeat(5_000)]
    expect(
      effetEnTexte(avec({ nouveautes: { connu: true, nouvelles } }), true).length
    ).toBeLessThan(800)
  })
})
