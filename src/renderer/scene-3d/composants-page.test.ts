// @vitest-environment happy-dom
/*
 * COMPOSANTS TOUT FAITS DES PAGES REACT DU FIL (`composants-page.mjs`), joués par le MÊME chemin que
 * le fil : une source JSX écrite comme par le modèle passe par `afficher` (react-page.js), qui la
 * compile et la rend avec le vrai React, `autowin` garni des composants.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un composant absent de `autowin` ; un clic d'en-tête
 * qui ne trie pas (ou trie les nombres comme du texte : 9 avant 10) ; un filtre qui ne réduit pas
 * les lignes ; un onglet qui ne change pas le contenu ; des chiffres non formatés à la française ;
 * une page qui casse quand le modèle déclare son propre `Tableau` ou passe des données invalides.
 */
import { act } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CONSIGNE_UI_GENERATIVE } from '../../main/consignes/consigne-ui-generative'
import { COMPOSANTS_PAGE } from './composants-page.mjs'
import { afficher } from './react-page.js'

let element: HTMLDivElement
let erreurs: unknown[]

beforeAll(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  element = document.createElement('div')
  document.body.appendChild(element)
})

afterAll(() => element.remove())

beforeEach(() => {
  erreurs = []
  ;(globalThis as { autowin?: Record<string, unknown> }).autowin = { remplirSaisie: () => true }
})

function page(source: string): void {
  let issue: { erreur?: unknown } = {}
  act(() => {
    issue = afficher(element, source, true, (e: unknown) => erreurs.push(e))
  })
  expect(issue.erreur).toBeUndefined()
  expect(erreurs).toEqual([])
}

const espaces = (t: string | null | undefined): string => (t ?? '').replace(/\s+/gu, ' ').trim()

function colonne(rang: number): string[] {
  return [...element.querySelectorAll('tbody tr')].map((tr) =>
    espaces(tr.querySelectorAll('td')[rang]?.textContent)
  )
}

function cliquer(cible: Element | null | undefined): void {
  if (!cible) throw new Error('cible absente')
  act(() => {
    cible.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

const TABLEAU = `
function SectionTableau() {
  const lignes = [
    { nom: 'Bravo', cout: 10, etat: 'ok' },
    { nom: 'alpha', cout: 9, etat: 'ko' },
    { nom: 'Charlie', cout: 1234.5, etat: 'ok' }
  ]
  return (
    <autowin.Tableau
      colonnes={[{ cle: 'nom', titre: 'Nom' }, { cle: 'cout', titre: 'Coût', unite: '$' }, 'etat']}
      lignes={lignes}
      filtre
    />
  )
}

function App() {
  return <SectionTableau />
}
`

describe('autowin.Tableau', () => {
  it('rend en-têtes et cellules, nombres à la française avec leur unité', () => {
    page(TABLEAU)
    expect([...element.querySelectorAll('th')].map((th) => espaces(th.textContent))).toEqual([
      expect.stringContaining('Nom'),
      expect.stringContaining('Coût'),
      expect.stringContaining('etat')
    ])
    expect(colonne(0)).toEqual(['Bravo', 'alpha', 'Charlie'])
    expect(colonne(1)).toEqual(['10 $', '9 $', '1 234,5 $'])
  })

  it('trie au clic sur un en-tête : croissant, puis décroissant, nombres comme des nombres', () => {
    page(TABLEAU)
    const entete = element.querySelectorAll('th')[1]
    cliquer(entete?.querySelector('button'))
    expect(colonne(1)).toEqual(['9 $', '10 $', '1 234,5 $'])
    expect(entete?.getAttribute('aria-sort')).toBe('ascending')
    cliquer(entete?.querySelector('button'))
    expect(colonne(1)).toEqual(['1 234,5 $', '10 $', '9 $'])
    expect(entete?.getAttribute('aria-sort')).toBe('descending')
    // Texte : sans tenir compte de la casse.
    cliquer(element.querySelectorAll('th')[0]?.querySelector('button'))
    expect(colonne(0)).toEqual(['alpha', 'Bravo', 'Charlie'])
  })

  it('filtre les lignes sur toutes les colonnes, sans accents ni casse, et compte ce qui reste', () => {
    page(TABLEAU)
    const champ = element.querySelector('input[type=search]') as HTMLInputElement
    const poser = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      poser?.call(champ, 'KO')
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(colonne(0)).toEqual(['alpha'])
    expect(espaces(element.textContent)).toContain('1 / 3 lignes')
  })

  it('sans colonnes : les clés de la première ligne ; lignes invalides : un tableau vide, pas une erreur', () => {
    page(`function App() {
  return (
    <>
      <autowin.Tableau lignes={[{ a: 1, b: 'x' }]} />
      <autowin.Tableau lignes="pas un tableau" vide="Rien à montrer" />
    </>
  )
}
`)
    const tableaux = element.querySelectorAll('table')
    expect(
      [...(tableaux[0]?.querySelectorAll('th') ?? [])].map((th) => espaces(th.textContent))
    ).toEqual([expect.stringContaining('a'), expect.stringContaining('b')])
    expect(espaces(tableaux[1]?.textContent)).toContain('Rien à montrer')
  })

  it('le modèle peut déclarer son propre Tableau sans heurter celui de autowin', () => {
    page(`function Tableau() {
  return <p>maison</p>
}

function App() {
  return (
    <>
      <Tableau />
      <autowin.Tableau lignes={[{ x: 1 }]} />
    </>
  )
}
`)
    expect(element.querySelector('p')?.textContent).toBe('maison')
    expect(element.querySelectorAll('table')).toHaveLength(1)
  })
})

describe('autowin.Onglets', () => {
  const ONGLETS = `function Detail() {
  const [n, setN] = useState(0)
  return <button id="compteur" onClick={() => setN(n + 1)}>clics {n}</button>
}

function App() {
  return (
    <autowin.Onglets
      onglets={[
        { titre: 'Vue', contenu: <p id="vue">contenu vue</p> },
        { titre: 'Détail', contenu: Detail }
      ]}
    />
  )
}
`

  it("montre le premier onglet seul, puis l'onglet cliqué ; un composant y garde ses hooks", () => {
    page(ONGLETS)
    const onglets = element.querySelectorAll('[role=tab]')
    expect([...onglets].map((o) => o.textContent)).toEqual(['Vue', 'Détail'])
    expect(onglets[0]?.getAttribute('aria-selected')).toBe('true')
    expect(element.querySelector('#vue')).not.toBeNull()
    expect(element.querySelector('#compteur')).toBeNull()

    cliquer(onglets[1])
    expect(element.querySelector('#vue')).toBeNull()
    expect(onglets[1]?.getAttribute('aria-selected')).toBe('true')
    cliquer(element.querySelector('#compteur'))
    expect(element.querySelector('#compteur')?.textContent).toBe('clics 1')
  })

  it('se parcourt aux flèches du clavier, en boucle', () => {
    page(ONGLETS)
    const liste = element.querySelector('[role=tablist]')
    act(() => {
      liste?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    })
    expect(element.querySelectorAll('[role=tab]')[1]?.getAttribute('aria-selected')).toBe('true')
    act(() => {
      liste?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(element.querySelector('#vue')).not.toBeNull()
  })
})

describe('la consigne du tour et les composants', () => {
  it('chaque composant annoncé au modèle existe dans la page, et chacun est annoncé', () => {
    const annonces = new Set(
      [...CONSIGNE_UI_GENERATIVE.matchAll(/<autowin\.([A-Z]\w*)/gu)].map((m) => m[1])
    )
    const composants = Object.keys(COMPOSANTS_PAGE).filter((nom) => /^[A-Z]/u.test(nom))
    expect([...annonces].sort()).toEqual(composants.sort())
    for (const hook of Object.keys(COMPOSANTS_PAGE).filter((nom) => /^use/u.test(nom))) {
      expect(CONSIGNE_UI_GENERATIVE).toContain(`autowin.${hook}(`)
    }
  })
})

describe('autowin.useMemoire', () => {
  function taper(texte: string): void {
    const champ = element.querySelector('input[type=search]') as HTMLInputElement
    const poser = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    act(() => {
      poser?.call(champ, texte)
      champ.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  const AVEC_MEMOIRE = TABLEAU.replace('filtre\n', 'filtre\n      memoire="commandes"\n')

  it('le tableau avec memoire retrouve filtre et tri dans la page suivante', () => {
    localStorage.clear()
    page(AVEC_MEMOIRE)
    taper('ok')
    cliquer(element.querySelectorAll('th')[1]?.querySelector('button'))
    expect(localStorage.getItem('aw-memoire:commandes.filtre')).toBe('"ok"')
    expect(JSON.parse(localStorage.getItem('aw-memoire:commandes.tri') ?? 'null')).toEqual({
      cle: 'cout',
      sens: 'croissant'
    })
    // La page suivante : un autre code, la même mémoire.
    page(AVEC_MEMOIRE.replaceAll('SectionTableau', 'SectionSuivante'))
    expect((element.querySelector('input[type=search]') as HTMLInputElement).value).toBe('ok')
    expect(colonne(0)).toEqual(['Bravo', 'Charlie'])
  })

  it('un hook de la page, gardé d’une page à la suivante ; sans memoire, rien n’est écrit', () => {
    localStorage.clear()
    const source = (titre: string): string => `function App() {
  const [n, setN] = autowin.useMemoire('compteur', 0)
  return <button id="b" onClick={() => setN((x) => x + 1)}>${titre} {n}</button>
}
`
    page(source('a'))
    cliquer(element.querySelector('#b'))
    cliquer(element.querySelector('#b'))
    page(source('b'))
    expect(element.querySelector('#b')?.textContent).toBe('b 2')
    page(TABLEAU)
    taper('ko')
    expect(Object.keys(localStorage)).toEqual(['aw-memoire:compteur'])
  })
})

describe('autowin.Chiffres', () => {
  it('rend libellé, valeur à la française, unité et détail coloré selon son ton', () => {
    page(`function App() {
  return (
    <autowin.Chiffres
      chiffres={[
        { libelle: 'Dépense', valeur: 1234.567, unite: '$', detail: '+12 % sur 7 jours', ton: 'ko' },
        { libelle: 'Tours', valeur: 8137 },
        null
      ]}
    />
  )
}
`)
    const texte = espaces(element.textContent)
    expect(texte).toContain('Dépense')
    expect(texte).toContain('1 234,57')
    expect(texte).toContain('8 137')
    expect(element.querySelector('.aw-ko')?.textContent).toBe('+12 % sur 7 jours')
    expect(element.querySelectorAll('.aw-chiffre')).toHaveLength(2)
  })
})

/*
 * `autowin.Scene3D` (2026-12-03 : le mode dynamique fait aussi du three.js). La page se
 * remonte à chaque section complète pendant l'écriture : chaque remontage doit RENDRE son contexte
 * WebGL, sinon Chromium coupe les plus anciens au-delà de seize et la scène s'éteint. Un faux
 * moteur suffit à tenir ce contrat ; le vrai rendu se voit avec `scene-3d-apercu.mjs --react`.
 */
describe('autowin.Scene3D', () => {
  const journal: string[] = []
  const rien = (): void => undefined
  const vecteur = (): { set: (...v: number[]) => void } => ({ set: () => undefined })
  class Objet {
    position = vecteur()
  }
  const FAUX_THREE = {
    WebGLRenderer: class {
      domElement = document.createElement('canvas')
      constructor() {
        journal.push('contexte')
      }
      setPixelRatio = rien
      setClearColor = rien
      setSize(l: number, h: number): void {
        journal.push(`taille ${l}x${h}`)
      }
      render = rien
      dispose(): void {
        journal.push('dispose')
      }
      forceContextLoss(): void {
        journal.push('contexte rendu')
      }
    },
    Scene: class {
      enfants: unknown[] = []
      add(o: unknown): void {
        this.enfants.push(o)
      }
      traverse(f: (o: unknown) => void): void {
        f(this)
        this.enfants.forEach(f)
      }
    },
    PerspectiveCamera: class extends Objet {
      aspect = 1
      lookAt = rien
      updateProjectionMatrix = rien
    },
    HemisphereLight: Objet,
    DirectionalLight: Objet,
    OrbitControls: class {
      enableDamping = false
      update = rien
      dispose(): void {
        journal.push('controles rendus')
      }
    }
  }
  const SCENE = `
function SectionScene() {
  return (
    <autowin.Scene3D
      hauteur={240}
      construire={({ THREE, scene, camera, controles }) => {
        globalThis.__sceneBatie = Boolean(THREE && scene && camera && controles)
        return () => {}
      }}
    />
  )
}
function App() { return <SectionScene /> }
`

  afterAll(() => {
    delete (globalThis as { THREE?: unknown }).THREE
  })

  it('bâtit la scène avec le moteur de la page, puis rend son contexte WebGL au démontage', () => {
    journal.length = 0
    ;(globalThis as { THREE?: unknown }).THREE = FAUX_THREE
    page(SCENE)
    expect((globalThis as { __sceneBatie?: boolean }).__sceneBatie).toBe(true)
    expect(element.querySelector('canvas')).not.toBeNull()
    expect(journal).toContain('contexte')
    expect(journal.some((ligne) => ligne.endsWith('x240'))).toBe(true)

    page('function App() { return <p>sans scène</p> }')
    expect(element.querySelector('canvas')).toBeNull()
    expect(journal).toEqual(
      expect.arrayContaining(['dispose', 'contexte rendu', 'controles rendus'])
    )
  })

  it('dit que le moteur manque au lieu de casser la page', () => {
    delete (globalThis as { THREE?: unknown }).THREE
    page(SCENE)
    expect(espaces(element.textContent)).toContain('moteur three.js absent')
    expect(element.querySelector('canvas')).toBeNull()
  })
})
