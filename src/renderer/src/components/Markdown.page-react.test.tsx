// @vitest-environment happy-dom
// @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
/*
 * LE BLOC ```page-react DEVIENT UNE PAGE REACT DANS LE FIL (BlocPageReact.tsx), dans la page isolée
 * `page-react.html`. Verrouille :
 *   - le découpage : la page se rend PENDANT qu'elle s'écrit (fence ouverte, `fin` faux), puis
 *     entière une fois close ; un bloc ```jsx reste du code ;
 *   - un lien de la page ENVOIE son libellé dans un fil en page React, après un vrai clic seulement ;
 *     ailleurs, il remplit la saisie ; sans clic, rien ne part et la page le dit ;
 *   - une erreur de la page finie s'affiche sous elle.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown'
import { EnvoyerDepuisLaPage, RemplirSaisieDuFil } from './saisie-du-fil'
import { decouperMarkdownSansReprise } from './markdown-blocs'
import { NOM_PAGE_REACT, TYPE_MESSAGE_SCENE_3D } from '../../../shared/scene-3d'
import { SANDBOX_PAGE_INTERACTIVE } from './page-interactive'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

const CODE =
  'function SectionEntete() {\n  return <h1>Météo</h1>\n}\nfunction App() {\n  return <SectionEntete />\n}'
const bloc = (code: string, ferme = true): string =>
  'Je mets la page en forme.\n\n```page-react\n' + code + (ferme ? '\n```' : '')

const render = (
  text: string,
  contextes: { envoyer?: (t: string) => void; remplir?: (t: string) => void } = {}
): void => {
  let arbre: ReactNode = createElement(Markdown, { text })
  if (contextes.envoyer)
    arbre = createElement(EnvoyerDepuisLaPage.Provider, { value: contextes.envoyer }, arbre)
  if (contextes.remplir)
    arbre = createElement(RemplirSaisieDuFil.Provider, { value: contextes.remplir }, arbre)
  act(() => root.render(arbre))
}

const cadre = (): HTMLIFrameElement | null =>
  container.querySelector<HTMLIFrameElement>('[data-testid="page-react-cadre"]')

function brancherCadre(): { postMessage: ReturnType<typeof vi.fn> } {
  const faux = { postMessage: vi.fn() }
  Object.defineProperty(cadre() as HTMLIFrameElement, 'contentWindow', {
    configurable: true,
    get: () => faux
  })
  return faux
}

function message(source: unknown, data: unknown): void {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source: source as Window }))
  })
}

const clic = (texte: string): unknown => ({ type: TYPE_MESSAGE_SCENE_3D, etat: 'prompt', texte })

describe('Markdown — page React', () => {
  it('découpe la page close, la page en cours d’écriture, et laisse ```jsx en code', () => {
    const close = decouperMarkdownSansReprise(bloc(CODE))
    expect(close.map((b) => b.kind)).toEqual(['text', 'page-react'])
    expect(close[1]).toMatchObject({ content: CODE, fin: true })
    const ouverte = decouperMarkdownSansReprise(bloc('function SectionEntete() {', false))
    expect(ouverte[1]).toMatchObject({ kind: 'page-react', fin: false })
    expect(decouperMarkdownSansReprise('```jsx\n' + CODE + '\n```')[0].kind).toBe('code')
  })

  it('rend la page dans la page isolée React, et lui envoie le code', () => {
    render(bloc(CODE))
    const iframe = cadre()
    expect(iframe?.getAttribute('src')).toBe(NOM_PAGE_REACT)
    expect(iframe?.getAttribute('sandbox')).toBe(SANDBOX_PAGE_INTERACTIVE)
    const faux = brancherCadre()
    message(faux, { type: TYPE_MESSAGE_SCENE_3D, etat: 'pret' })
    const envois = faux.postMessage.mock.calls.map((appel) => appel[0])
    expect(envois.some((m) => m.react?.code === CODE && m.react?.fin === true)).toBe(true)
  })

  it('un lien cliqué envoie son libellé dans un fil en page React', () => {
    vi.stubGlobal('navigator', { ...navigator, userActivation: { isActive: true } })
    const envoyes: string[] = []
    const remplis: string[] = []
    render(bloc(CODE), { envoyer: (t) => envoyes.push(t), remplir: (t) => remplis.push(t) })
    message(brancherCadre(), clic('Détail de Paris'))
    expect(envoyes).toEqual(['Détail de Paris'])
    expect(remplis).toEqual([])
  })

  it('jumeau : hors d’un fil en page React, le lien remplit la saisie', () => {
    vi.stubGlobal('navigator', { ...navigator, userActivation: { isActive: true } })
    const remplis: string[] = []
    render(bloc(CODE), { remplir: (t) => remplis.push(t) })
    message(brancherCadre(), clic('Détail de Paris'))
    expect(remplis).toEqual(['Détail de Paris'])
  })

  it('sans vrai clic, rien ne part et la page le dit', () => {
    vi.stubGlobal('navigator', { ...navigator, userActivation: { isActive: false } })
    const envoyes: string[] = []
    render(bloc(CODE), { envoyer: (t) => envoyes.push(t) })
    message(brancherCadre(), clic('Supprime tout'))
    expect(envoyes).toEqual([])
    expect(container.querySelector('[data-testid="page-react-avis"]')?.textContent).toContain(
      'sans clic'
    )
  })

  it('une erreur de la page finie s’affiche sous elle', () => {
    render(bloc(CODE))
    message(brancherCadre(), {
      type: TYPE_MESSAGE_SCENE_3D,
      etat: 'erreur',
      message: 'ReferenceError: Meteo is not defined'
    })
    expect(container.querySelector('[data-testid="page-react-avis"]')?.textContent).toContain(
      'Meteo is not defined'
    )
  })
})
