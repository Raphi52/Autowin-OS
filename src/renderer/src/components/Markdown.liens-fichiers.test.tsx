// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ArtifactVideoPlayer } from './ArtifactVideoPlayer'
import { Markdown } from './Markdown'

let container: HTMLDivElement
let root: Root
let ouvertures: Array<{ path: string; line: number | undefined }>

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  ouvertures = []
  ;(window as unknown as { api: Record<string, unknown> }).api = {
    revealFile: (path: string, line?: number) => {
      ouvertures.push({ path, line })
      return Promise.resolve({ ok: true })
    }
  }
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  act(() => root.unmount())
  container.remove()
})

function render(text: string): void {
  act(() => root.render(createElement(Markdown, { text })))
}

describe('Markdown — les liens vers des fichiers sont cliquables', () => {
  const chemin = 'C:/Users/test/Documents/Autowin/Projet/PROJET.mp4'
  const texte = `🎬 **[Regarder PROJET](${chemin})**`

  it('lance le lecteur de la réponse, même si le chemin Windows emploie des barres inverses', async () => {
    const lecteur = (originalPath: string) =>
      createElement(ArtifactVideoPlayer, {
        src: 'blob:film',
        artifact: {
          id: 'film',
          kind: 'video',
          name: 'PROJET.mp4',
          createdAt: 1,
          size: 15,
          mimeType: 'video/mp4',
          source: { provider: 'autowin', originalPath }
        }
      })
    act(() =>
      root.render(
        createElement(
          'div',
          { 'data-turn-id': 'tour' },
          createElement(Markdown, { text: texte }),
          lecteur('D:\\autre\\PROJET.mp4'),
          lecteur(chemin.replaceAll('/', '\\'))
        )
      )
    )
    const [autre, bon] = container.querySelectorAll('video')
    const ignorer = vi.spyOn(autre, 'play').mockResolvedValue()
    const lire = vi.spyOn(bon, 'play').mockResolvedValue()
    await act(async () => container.querySelector<HTMLAnchorElement>('a.md-ref')!.click())
    expect(lire).toHaveBeenCalledOnce()
    expect(ignorer).not.toHaveBeenCalled()
    expect(ouvertures).toEqual([])
  })

  it('sans lecteur, un refus indique pourquoi et laisse le chemin récupérable', async () => {
    render(texte)
    vi.spyOn(window.api, 'revealFile').mockResolvedValueOnce({ ok: false, reason: 'hors-racine' })
    const lien = container.querySelector<HTMLAnchorElement>('a.md-ref')!
    await act(async () => lien.click())
    const erreur = container.querySelector('[role="alert"]')
    expect(erreur?.textContent).toContain('hors du dossier')
    expect(erreur?.textContent).toContain(chemin)
    await act(async () => lien.click())
    expect(container.querySelector('[role="alert"]')).toBeNull()
  })

  it('signale aussi une ouverture en échec au lieu de perdre la promesse rejetée', async () => {
    render('[preuve](preuve.pdf)')
    vi.spyOn(window.api, 'revealFile').mockRejectedValueOnce(new Error('IPC'))
    await act(async () => container.querySelector<HTMLAnchorElement>('a.md-ref')!.click())
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('preuve.pdf')
  })

  it('rend un lien fichier en <a> et l’ouvre au clic avec sa ligne', () => {
    render('preuve : [orchestrator.ts:80](src/main/orchestration/orchestrator.ts:80)')
    const lien = container.querySelector('a.md-ref') as HTMLAnchorElement | null
    expect(lien).not.toBeNull()
    expect(lien?.textContent).toBe('orchestrator.ts:80')
    expect(lien?.dataset.path).toBe('src/main/orchestration/orchestrator.ts')
    expect(lien?.dataset.line).toBe('80')
    act(() => {
      lien?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(ouvertures).toEqual([{ path: 'src/main/orchestration/orchestrator.ts', line: 80 }])
  })

  it('rend un lien fichier sans ligne', () => {
    render('[README](README.md)')
    const lien = container.querySelector('a.md-ref') as HTMLAnchorElement | null
    expect(lien?.dataset.path).toBe('README.md')
    act(() => {
      lien?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(ouvertures).toEqual([{ path: 'README.md', line: undefined }])
  })

  // Entrées qui doivent faire ÉCHOUER une correction trop permissive : elles restent du `code`,
  // jamais un `<a>` cliquable.
  it.each(['[x](javascript:alert(1))', '[x](#ancre)', '[x](mailto:a@b.fr)', '[x](notes/dossier/)'])(
    'ne rend pas %s cliquable',
    (texte) => {
      render(texte)
      expect(container.querySelector('a.md-ref')).toBeNull()
      expect(container.querySelector('code.md-ref')).not.toBeNull()
    }
  )

  it('garde les liens http en <a href> externe', () => {
    render('[site](https://exemple.fr)')
    const lien = container.querySelector('a') as HTMLAnchorElement
    expect(lien.getAttribute('href')).toBe('https://exemple.fr')
    expect(lien.classList.contains('md-ref')).toBe(false)
  })
})
