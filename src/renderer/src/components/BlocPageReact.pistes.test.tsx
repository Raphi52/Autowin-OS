// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
/*
 * CE QUE LE BLOC ```page-react AJOUTE AUTOUR DE LA PAGE (BlocPageReact.tsx), joué par le Markdown du
 * fil, la page isolée remplacée par un faux cadre qui reçoit et envoie les messages de l'amorce.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une barre sans « Code », « Relancer », « Copier »,
 * « Agrandir » ou « Enregistrer » ; un fichier enregistré sans le moteur React ou sans le code ; une
 * erreur sans « Corriger », ou un « Corriger » qui n'envoie rien ; une page précédente qui coûte un
 * message à l'agent ; une ```page-react suite affichée seule au lieu de la page précédente complétée ;
 * une mémoire de la page qui ne suit ni le message du clic ni la page suivante du fil.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown'
import { EnvoyerDepuisLaPage, RemplirSaisieDuFil } from './saisie-du-fil'
import { PagesReactDuFil, type PageReactDuFil } from './page-react-fil'
import { TYPE_MESSAGE_SCENE_3D } from '../../../shared/scene-3d'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const PAGE_A = `function SectionEntete() {
  return <h1>Commandes</h1>
}

function SectionDetail() {
  return <p>liste</p>
}

function App() {
  return (
    <>
      <SectionEntete />
      <SectionDetail />
    </>
  )
}`
const SUITE_B = `function SectionDetail() {
  return <p>détail de la commande 1042</p>
}`

const bloc = (code: string, suite = false): string =>
  'Voici la page.\n\n```page-react' + (suite ? ' suite' : '') + '\n' + code + '\n```'

interface Envoi {
  texte: string
  etat: string | undefined
}

function rendre(
  text: string,
  {
    pages = [],
    fil = 'fil-essai',
    envoyes
  }: { pages?: PageReactDuFil[]; fil?: string; envoyes?: Envoi[] } = {}
): void {
  let arbre: ReactNode = createElement(Markdown, { text })
  arbre = createElement(PagesReactDuFil.Provider, { value: { fil, pages } }, arbre)
  if (envoyes)
    arbre = createElement(
      EnvoyerDepuisLaPage.Provider,
      { value: (texte: string, etat?: string) => envoyes.push({ texte, etat }) },
      arbre
    )
  arbre = createElement(RemplirSaisieDuFil.Provider, { value: () => undefined }, arbre)
  act(() => root.render(arbre))
}

const cadre = (): HTMLIFrameElement =>
  container.querySelector<HTMLIFrameElement>(
    '[data-testid="page-react-cadre"]'
  ) as HTMLIFrameElement

/** Branche un faux cadre et joue « pret » : la page est lancée, le code lui part. */
function lancer(): { postMessage: ReturnType<typeof vi.fn> } {
  const faux = { postMessage: vi.fn() }
  Object.defineProperty(cadre(), 'contentWindow', { configurable: true, get: () => faux })
  message(faux, { etat: 'pret' })
  return faux
}

function message(source: unknown, data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: { type: TYPE_MESSAGE_SCENE_3D, ...data },
        source: source as Window
      })
    )
  })
}

/** Ce que le bloc envoie à la page : le code, une demande du moteur, le lancement de la page. */
interface EnvoiAuCadre {
  react?: { code: string }
  ressources?: number
  page?: { stockage?: Record<string, string> }
}

const envois = (faux: { postMessage: ReturnType<typeof vi.fn> }): EnvoiAuCadre[] =>
  faux.postMessage.mock.calls.map((appel) => appel[0] as EnvoiAuCadre)
const dernierCode = (faux: { postMessage: ReturnType<typeof vi.fn> }): string | undefined =>
  envois(faux)
    .filter((m) => m.react)
    .at(-1)?.react?.code

const bouton = (action: string): HTMLButtonElement =>
  container.querySelector<HTMLButtonElement>(`[data-action="${action}"]`) as HTMLButtonElement

function cliquer(element: Element | null): void {
  if (!element) throw new Error('élément absent')
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  })
}

function vraiClic(): void {
  vi.stubGlobal('navigator', { ...navigator, userActivation: { isActive: true } })
}

describe('barre de la page React', () => {
  it('voir le code, relancer, copier, agrandir et enregistrer', () => {
    rendre(bloc(PAGE_A))
    const barre = container.querySelector('[role="toolbar"]')
    expect([...(barre?.querySelectorAll('button') ?? [])].map((b) => b.textContent)).toEqual([
      'Code',
      'Relancer',
      'Copier le code',
      'Agrandir',
      'Enregistrer en .html'
    ])

    cliquer(bouton('page-react-code'))
    expect(container.querySelector('[data-testid="page-react-code"]')?.textContent).toBe(PAGE_A)
    expect(container.querySelector('.page-react-cadre')?.hasAttribute('hidden')).toBe(true)
    cliquer(bouton('page-react-code'))

    const avant = cadre()
    cliquer(bouton('page-react-relancer'))
    expect(cadre()).not.toBe(avant)
  })

  it('enregistre un fichier autonome : moteur React de la page et code de la page', async () => {
    rendre(bloc(PAGE_A))
    const faux = lancer()
    const fichiers: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      fichiers.push(blob as Blob)
      return 'blob:essai'
    })
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
    cliquer(bouton('page-react-enregistrer'))
    const demande = envois(faux).find((m) => typeof m.ressources === 'number')?.ressources
    expect(demande).toBe(1)
    message(faux, {
      etat: 'ressources',
      demande,
      moteur: '',
      graphiques: '(() => () => null)()',
      react: 'var autowinPageReact = { afficher() {} };'
    })
    expect(fichiers).toHaveLength(1)
    const html = await (fichiers[0] as Blob).text()
    expect(html).toContain('var autowinPageReact = { afficher() {} };')
    expect(html).toContain('autowinPageReact.afficher(racine, ')
    expect(html).toContain('function SectionDetail()')
    // Le code part en chaîne JSON, `<` échappé : il ne ferme jamais la balise de script.
    expect(html).toContain('\\u003cp>liste\\u003c/p>')
    expect(html).not.toContain('<p>liste</p>')
  })
})

describe('Corriger', () => {
  it('sous une erreur de la page finie, renvoie l’erreur à l’agent', () => {
    const envoyes: Envoi[] = []
    rendre(bloc(PAGE_A), { envoyes })
    const faux = lancer()
    message(faux, { etat: 'erreur', message: 'ReferenceError: Detail is not defined' })
    cliquer(bouton('page-react-corriger'))
    expect(envoyes.map((e) => e.texte)).toEqual([
      'Corrige la page React affichée : ReferenceError: Detail is not defined'
    ])
  })
})

describe('pages déjà écrites du fil', () => {
  const PAGE_B = PAGE_A.replace('Commandes', 'Factures')

  it('réaffiche la page précédente dans ce cadre, sans rien envoyer à l’agent', () => {
    const envoyes: Envoi[] = []
    const pages = [
      { code: PAGE_A, suite: false },
      { code: PAGE_B, suite: false }
    ]
    rendre(bloc(PAGE_B), { pages, envoyes })
    const faux = lancer()
    const position = (): string =>
      container.querySelector('[data-testid="page-react-position"]')?.textContent ?? ''
    expect(position()).toBe('Page 2 / 2')
    expect(dernierCode(faux)).toBe(PAGE_B)

    cliquer(bouton('page-react-precedente'))
    expect(dernierCode(faux)).toBe(PAGE_A)
    expect(position()).toContain('Page 1 / 2')
    expect(position()).toContain('sans IA')
    expect(bouton('page-react-precedente').disabled).toBe(true)

    cliquer(bouton('page-react-revenir'))
    expect(dernierCode(faux)).toBe(PAGE_B)
    expect(envoyes).toEqual([])
  })

  it('une page seule dans le fil n’a pas de navigation', () => {
    rendre(bloc(PAGE_A), { pages: [{ code: PAGE_A, suite: false }] })
    expect(container.querySelector('[data-testid="page-react-position"]')).toBeNull()
  })
})

describe('```page-react suite', () => {
  it('se lit par-dessus la page précédente du fil', () => {
    rendre(bloc(SUITE_B, true), {
      pages: [
        { code: PAGE_A, suite: false },
        { code: SUITE_B, suite: true }
      ]
    })
    const code = dernierCode(lancer()) ?? ''
    expect(code).toContain('<h1>Commandes</h1>')
    expect(code).toContain('détail de la commande 1042')
    expect(code).not.toContain('<p>liste</p>')
    expect(code.indexOf('function SectionDetail')).toBeLessThan(code.indexOf('function App'))
  })
})

describe('mémoire de la page', () => {
  it('suit le message du clic et la page suivante du fil', () => {
    vraiClic()
    const envoyes: Envoi[] = []
    rendre(bloc(PAGE_A), { envoyes, fil: 'fil-memoire' })
    const faux = lancer()
    message(faux, {
      etat: 'stockage',
      donnees: { 'aw-memoire:filtre': '"fini"', autre: 'pas pour l’agent' }
    })
    message(faux, { etat: 'prompt', texte: 'Détail de la commande 1042' })
    expect(envoyes).toEqual([{ texte: 'Détail de la commande 1042', etat: 'filtre = "fini"' }])

    // La page suivante du même fil reçoit le stockage du fil au lancement.
    act(() => root.unmount())
    root = createRoot(container)
    rendre(bloc(PAGE_A.replace('Commandes', 'Suite')), { fil: 'fil-memoire' })
    const page = envois(lancer()).find((m) => m.page)?.page
    expect(page?.stockage).toEqual({ 'aw-memoire:filtre': '"fini"', autre: 'pas pour l’agent' })
  })
})

/*
 * Mode dynamique en 3D (2026-12-03, conv-2337) : le code qui se met à nommer three.js en cours
 * d'écriture passe dans `page-react-3d.html`, un cadre neuf qui attend son « prêt » avant de
 * recevoir le code ; sans 3D, la page légère, sans moteur.
 */
describe('page isolée de la page React', () => {
  const SCENE = `function SectionScene() {
  return <autowin.Scene3D construire={({ THREE, scene }) => scene.add(new THREE.Mesh())} />
}

function App() {
  return <SectionScene />
}`

  it('passe dans la page 3D quand le code nomme three.js, et lui renvoie le code une fois prête', () => {
    rendre(bloc(PAGE_A))
    expect(cadre().getAttribute('src')).toBe('page-react.html')
    const leger = lancer()
    expect(dernierCode(leger)).toContain('Commandes')

    rendre(bloc(SCENE))
    expect(cadre().getAttribute('src')).toBe('page-react-3d.html')
    // Le cadre léger est remplacé : il ne reçoit pas le code 3D.
    expect(dernierCode(leger)).not.toContain('Scene3D')
    const avecMoteur = lancer()
    expect(envois(avecMoteur).some((m) => m.page)).toBe(true)
    expect(dernierCode(avecMoteur)).toContain('autowin.Scene3D')
  })
})
