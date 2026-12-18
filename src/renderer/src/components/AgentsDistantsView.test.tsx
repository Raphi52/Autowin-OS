// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentsDistantsView } from './AgentsDistantsView'

vi.mock('./NavigateurIntegre', () => ({
  NavigateurIntegre: ({ conversationId }: { conversationId: string }) => (
    <aside data-session={conversationId} />
  )
}))

const ouvrir = vi.fn<(fil: string, url: string) => Promise<string>>(async () => 'onglet-1')
const etat = vi.fn(async () => ({ onglets: [] as { id: string }[] }))
const fermerOnglet = vi.fn()
let root: Root
let page: HTMLDivElement

async function clic(nom: string): Promise<void> {
  const b = Array.from(page.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent).trim() === nom
  )
  if (!b) throw new Error('Bouton manquant : ' + nom)
  await act(async () => b.click())
}
async function saisir(nom: string, valeur: string): Promise<void> {
  const champ = page.querySelector<HTMLInputElement>('input[name="' + nom + '"]')!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(champ, valeur)
    champ.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('Agents distants', () => {
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('api', { navigateur: { ouvrir, etat, fermerOnglet } })
    page = document.createElement('div')
    document.body.append(page)
    root = createRoot(page)
    await act(async () => root.render(<AgentsDistantsView active />))
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    page.remove()
    localStorage.clear()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('ouvre le vrai Dot à la demande sans présumer la connexion ni promettre des crédits', async () => {
    expect(ouvrir).not.toHaveBeenCalled()
    expect(page.textContent).toContain('Codex')
    expect(page.textContent).toContain('limite')
    expect(page.textContent).not.toMatch(/connecté|illimité/i)
    await clic('Ouvrir Dot')
    expect(ouvrir).toHaveBeenCalledWith('agent-distant-dot', 'https://chatgpt.com/dots')
    expect(page.querySelector('aside')?.dataset.session).toBe('agent-distant-dot')
    await act(async () => root.render(<AgentsDistantsView active={false} />))
    expect(page.querySelector('aside')).toBeNull()
  })

  it('retrouve la session ouverte sans dupliquer ses onglets', async () => {
    etat.mockResolvedValueOnce({ onglets: [{ id: 'ouvert' }] })
    await clic('Ouvrir Dot')
    expect(ouvrir).not.toHaveBeenCalled()
    expect(page.querySelector('aside')?.dataset.session).toBe('agent-distant-dot')
    await clic('Ouvrir l’accueil dans un nouvel onglet')
    expect(ouvrir).toHaveBeenCalledExactlyOnceWith('agent-distant-dot', 'https://chatgpt.com/dots')
    expect(fermerOnglet).not.toHaveBeenCalled()
  })

  it('ajoute un agent, le retrouve après remontage et le retire localement', async () => {
    await clic('Ajouter un agent')
    await saisir('nom', 'Atelier')
    await saisir('url', 'https://agent.example.org/tableau')
    await clic('Enregistrer')
    await act(async () => root.render(null))
    await act(async () => root.render(<AgentsDistantsView active />))
    await clic('Ouvrir Atelier')
    expect(ouvrir).toHaveBeenCalledWith(
      expect.stringMatching(/^agent-distant-/),
      'https://agent.example.org/tableau'
    )
    await clic('Modifier Atelier')
    await saisir('nom', 'Studio')
    await clic('Enregistrer')
    await clic('Modifier Studio')
    await clic('Retirer de la liste')
    expect(page.textContent).not.toContain('Studio')
    expect(page.textContent).toContain('Dot')
  })

  it('change d’adresse sans réutiliser les anciens onglets ni fermer ceux de Dot', async () => {
    await clic('Ajouter un agent')
    await saisir('nom', 'Atelier')
    await saisir('url', 'https://ancien.example')
    await clic('Enregistrer')
    await clic('Ouvrir Atelier')
    const [fil] = ouvrir.mock.calls[0]
    await clic('Modifier Atelier')
    await saisir('url', 'https://nouveau.example')
    etat.mockResolvedValueOnce({ onglets: [{ id: 'ancien-1' }, { id: 'ancien-2' }] })
    await clic('Enregistrer')
    expect(etat).toHaveBeenLastCalledWith(fil)
    expect(fermerOnglet.mock.calls).toEqual([['ancien-1'], ['ancien-2']])
    expect(page.querySelector('aside')).toBeNull()
    await clic('Ouvrir Atelier')
    expect(ouvrir.mock.calls.at(-1)?.[0]).not.toBe(fil)
    expect(ouvrir).toHaveBeenLastCalledWith(
      expect.stringMatching(/^agent-distant-/),
      'https://nouveau.example/'
    )
  })

  it('conserve les onglets et la liste si le stockage refuse un retrait', async () => {
    await clic('Ajouter un agent')
    await saisir('nom', 'Atelier')
    await saisir('url', 'https://atelier.example')
    await clic('Enregistrer')
    await clic('Ouvrir Atelier')
    await clic('Modifier Atelier')
    etat.mockResolvedValueOnce({ onglets: [{ id: 'brouillon' }] })
    vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => {
      throw new Error('stockage indisponible')
    })
    await clic('Retirer de la liste')
    expect(page.querySelector('[role=alert]')?.textContent).toContain('Impossible')
    expect(fermerOnglet).not.toHaveBeenCalled()
    await clic('Annuler')
    expect(page.textContent).toContain('Atelier')
    expect(page.querySelector('aside')).not.toBeNull()
    await clic('Modifier Atelier')
    fermerOnglet.mockRejectedValueOnce(new Error('fermeture refusée'))
    await clic('Retirer de la liste')
    expect(fermerOnglet).toHaveBeenCalledWith('brouillon')
    expect(page.querySelector('[role=alert]')?.textContent).toContain('Liste enregistrée')
    expect(page.textContent).not.toContain('Atelier')
  })

  it.each([
    'javascript:alert(1)',
    'http://site.example',
    'https://a:b@site.example',
    'https://site.example/?token=privé',
    'https://site.example/#clé'
  ])('refuse une adresse risquée %s sans la conserver', async (url) => {
    await clic('Ajouter un agent')
    await saisir('nom', 'Essai')
    await saisir('url', url)
    await clic('Enregistrer')
    expect(page.querySelector('[role=alert]')?.textContent).toContain('HTTPS')
    expect(ouvrir).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })

  it('explique une ouverture en échec et permet de réessayer', async () => {
    ouvrir.mockRejectedValueOnce(new Error('indisponible'))
    await clic('Ouvrir Dot')
    expect(page.querySelector('[role=alert]')).not.toBeNull()
    await clic('Ouvrir Dot')
    expect(page.querySelector('aside')).not.toBeNull()
  })
})
