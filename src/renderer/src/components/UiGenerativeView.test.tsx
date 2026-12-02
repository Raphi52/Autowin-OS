// @vitest-environment happy-dom
/**
 * La vue « UI générative » : une demande fait écrire une page, un lien de la page fait écrire la
 * suivante, et Retour réaffiche la précédente sans payer une nouvelle page.
 *
 * Le cadre isolé (`BlocHtmlInteractif`) est remplacé par un double qui affiche le HTML reçu et un
 * bouton jouant le clic d'un lien `#autowin-prompt` : son vrai comportement est couvert par ses
 * propres tests. Ce qui est prouvé ici, c'est le branchement de la vue.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un clic de lien envoyé sans la page d'où il part ;
 * Retour qui redemande la page au modèle ; un double envoi pendant qu'une page s'écrit ; des pages
 * perdues quand l'app se relance (la vue est alors remontée de zéro).
 */
import { act, useContext } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DemandeUiGenerative, IssueUiGenerative } from '../../../shared/ui-generative'
import { RemplirSaisieDuFil } from './saisie-du-fil'

vi.mock('./BlocHtmlInteractif', () => ({
  BlocHtmlInteractif: ({ html }: { html: string }) => {
    const suivre = useContext(RemplirSaisieDuFil)
    return (
      <div data-testid="page">
        <span data-testid="html">{html}</span>
        <button type="button" data-testid="lien" onClick={() => suivre?.('Détail de Lyon')}>
          lien
        </button>
      </div>
    )
  }
}))

// Dit à React que ce fichier joue ses rendus sous `act` : sans lui, chaque rendu avertit.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const { UiGenerativeView } = await import('./UiGenerativeView')

let conteneur: HTMLDivElement
let racine: Root
let generer: ReturnType<typeof vi.fn<(d: DemandeUiGenerative) => Promise<IssueUiGenerative>>>

function taper(texte: string): void {
  const champ = conteneur.querySelector('input') as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(champ, texte)
  champ.dispatchEvent(new Event('input', { bubbles: true }))
}

async function cliquer(element: Element | null): Promise<void> {
  await act(async () => {
    ;(element as HTMLElement).click()
  })
}

const htmlAffiche = (): string | null | undefined =>
  conteneur.querySelector('[data-testid="html"]')?.textContent

beforeEach(async () => {
  generer = vi.fn(async (d: DemandeUiGenerative) => ({
    ok: true as const,
    html: `<h1>${d.demande}</h1>`,
    modele: 'haiku'
  }))
  ;(window as unknown as { api: unknown }).api = { uiGenerative: { generer } }
  window.localStorage.clear()
  await monter()
})

async function monter(): Promise<void> {
  conteneur = document.createElement('div')
  document.body.appendChild(conteneur)
  racine = createRoot(conteneur)
  await act(async () => racine.render(<UiGenerativeView active />))
}

/** Une relance de l'app : la vue disparaît puis repart de zéro, seul le stockage local reste. */
async function relancerLaVue(): Promise<void> {
  act(() => racine.unmount())
  conteneur.remove()
  await monter()
}

const boutonNomme = (texte: string): Element | null =>
  [...conteneur.querySelectorAll('button')].find((b) => b.textContent?.includes(texte)) ?? null

afterEach(() => {
  act(() => racine.unmount())
  conteneur.remove()
})

describe('UiGenerativeView', () => {
  it('une demande tapée fait écrire une page, affichée avec son modèle', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))

    expect(generer).toHaveBeenCalledWith({ demande: 'les ventes par ville' })
    expect(htmlAffiche()).toBe('<h1>les ventes par ville</h1>')
    expect(conteneur.textContent).toContain('haiku')
  })

  it('un lien de la page fait écrire la suivante, avec la page d’où il part', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    await cliquer(conteneur.querySelector('[data-testid="lien"]'))

    expect(generer).toHaveBeenLastCalledWith({
      demande: 'Détail de Lyon',
      chemin: ['les ventes par ville'],
      pagePrecedente: '<h1>les ventes par ville</h1>'
    })
    expect(htmlAffiche()).toBe('<h1>Détail de Lyon</h1>')
  })

  it('Retour réaffiche la page précédente sans la redemander', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    await cliquer(conteneur.querySelector('[data-testid="lien"]'))
    const retour = [...conteneur.querySelectorAll('nav button')].find((b) =>
      b.textContent?.includes('Retour')
    )
    await cliquer(retour ?? null)

    expect(htmlAffiche()).toBe('<h1>les ventes par ville</h1>')
    expect(generer).toHaveBeenCalledTimes(2)
  })

  it('un second clic pendant l’écriture ne paie pas une seconde page', async () => {
    let finir: (issue: IssueUiGenerative) => void = () => undefined
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    generer.mockImplementationOnce(
      () => new Promise<IssueUiGenerative>((resolve) => (finir = resolve))
    )
    const lien = conteneur.querySelector('[data-testid="lien"]')
    await cliquer(lien)
    await cliquer(lien)
    expect(generer).toHaveBeenCalledTimes(2)
    expect(conteneur.querySelector('[role="status"]')?.textContent).toContain('Détail de Lyon')

    await act(async () => finir({ ok: true, html: '<p>fin</p>', modele: 'haiku' }))
    expect(htmlAffiche()).toBe('<p>fin</p>')
  })

  it('une panne du modèle s’affiche, la page en place reste', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    generer.mockResolvedValueOnce({ ok: false, erreur: 'quota épuisé' })
    await cliquer(conteneur.querySelector('[data-testid="lien"]'))

    expect(conteneur.querySelector('[role="alert"]')?.textContent).toContain('quota épuisé')
    expect(htmlAffiche()).toBe('<h1>les ventes par ville</h1>')
  })

  it('les pages déjà écrites survivent à une relance de l’app, sans être redemandées', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    await cliquer(conteneur.querySelector('[data-testid="lien"]'))
    await relancerLaVue()

    expect(htmlAffiche()).toBe('<h1>Détail de Lyon</h1>')
    expect(conteneur.querySelectorAll('nav li')).toHaveLength(2)
    await cliquer(boutonNomme('Retour'))
    expect(htmlAffiche()).toBe('<h1>les ventes par ville</h1>')
    expect(generer).toHaveBeenCalledTimes(2)
  })

  it('une page coupée par une relance se propose à la reprise, avec la page d’où partait le clic', async () => {
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    generer.mockImplementationOnce(() => new Promise<IssueUiGenerative>(() => undefined))
    await cliquer(conteneur.querySelector('[data-testid="lien"]'))
    await relancerLaVue()

    expect(conteneur.querySelector('[role="status"]')?.textContent).toContain('Détail de Lyon')
    expect(htmlAffiche()).toBe('<h1>les ventes par ville</h1>')
    await cliquer(boutonNomme('Relancer'))

    expect(generer).toHaveBeenLastCalledWith({
      demande: 'Détail de Lyon',
      chemin: ['les ventes par ville'],
      pagePrecedente: '<h1>les ventes par ville</h1>'
    })
    expect(htmlAffiche()).toBe('<h1>Détail de Lyon</h1>')
    await relancerLaVue()
    expect(boutonNomme('Relancer')).toBeNull()
  })

  it('Ignorer retire la page coupée sans rien demander au modèle', async () => {
    generer.mockImplementationOnce(() => new Promise<IssueUiGenerative>(() => undefined))
    await act(async () => taper('les ventes par ville'))
    await cliquer(conteneur.querySelector('button[type="submit"]'))
    await relancerLaVue()
    await cliquer(boutonNomme('Ignorer'))
    await relancerLaVue()

    expect(boutonNomme('Relancer')).toBeNull()
    expect(generer).toHaveBeenCalledTimes(1)
  })
})
