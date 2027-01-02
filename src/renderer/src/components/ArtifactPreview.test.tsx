// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type { ChatArtifact } from '../../../shared/artifacts'
import { ArtifactPreview } from './ArtifactPreview'
import { validateModel3dBytes } from './artifact-model3d-validation'

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async () => ({
    svg: '<svg><g class="node"></g><g class="node"></g></svg>'
  }))
}))
vi.mock('mermaid', () => ({ default: mermaidMock }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function artifact(overrides: Partial<ChatArtifact>): ChatArtifact {
  return {
    id: `artifact-${overrides.name ?? 'test'}`,
    name: overrides.name ?? 'test.txt',
    mimeType: overrides.mimeType ?? 'text/plain',
    kind: overrides.kind ?? 'text',
    size: overrides.size ?? 4,
    createdAt: 1,
    source: { provider: 'claude', model: 'opus-test' },
    ...overrides
  }
}

describe('ArtifactPreview', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  function render(
    value: ChatArtifact,
    props: {
      conversationId?: string
      turnId?: string
      onOpenImage?: (image: { src: string; name: string }) => void
      provenanceLabel?: string
    } = {}
  ): void {
    act(() => root.render(<ArtifactPreview artifact={value} {...props} />))
  }

  it('renders image, markdown, table and structured data previews', () => {
    render(
      artifact({
        name: 'capture.png',
        mimeType: 'image/png',
        kind: 'image',
        encoding: 'base64',
        content: 'YWJj'
      })
    )
    act(() => container.querySelector<HTMLElement>('.artifact-capsule__entete')!.click())
    expect(container.querySelector('img.artifact-preview__image')).not.toBeNull()

    render(
      artifact({
        name: 'RUN.md',
        mimeType: 'text/markdown',
        kind: 'markdown',
        encoding: 'utf8',
        content: '## Besoin\n\n**Visible**'
      })
    )
    expect(container.querySelector('.brain-markdown h2')?.textContent).toBe('Besoin')

    render(
      artifact({
        name: 'data.csv',
        mimeType: 'text/csv',
        kind: 'table',
        encoding: 'utf8',
        content: 'nom,valeur\nalpha,42'
      })
    )
    expect(container.querySelector('table')?.textContent).toContain('alpha')

    render(
      artifact({
        name: 'result.json',
        mimeType: 'application/json',
        kind: 'structured-data',
        encoding: 'utf8',
        content: '{"ok":true}'
      })
    )
    expect(container.querySelector('pre')?.textContent).toContain('"ok": true')
  })

  it('sandboxes web output and provides native media/document viewers', () => {
    render(
      artifact({
        name: 'index.html',
        mimeType: 'text/html',
        kind: 'web',
        encoding: 'utf8',
        content: '<button>Démo</button>'
      })
    )
    const frame = container.querySelector('iframe')
    expect(frame?.getAttribute('sandbox')).toBe('')
    expect(frame?.getAttribute('sandbox')).not.toContain('allow-same-origin')

    render(
      artifact({
        name: 'large.html',
        mimeType: 'text/html',
        kind: 'web',
        encoding: 'utf8',
        content: `<main>${'a'.repeat(1_000_001)}</main>`
      })
    )
    expect(container.querySelector('[data-testid="html-render-too-large"]')).toBeNull()
    expect(container.querySelector('iframe')?.getAttribute('src')).toMatch(/^data:text\/html/)

    render(
      artifact({
        name: 'rapport.pdf',
        mimeType: 'application/pdf',
        kind: 'pdf',
        encoding: 'base64',
        content: 'JVBERg=='
      })
    )
    expect(container.querySelector('[data-artifact-viewer="pdf"]')).not.toBeNull()

    render(
      artifact({
        name: 'voix.mp3',
        mimeType: 'audio/mpeg',
        kind: 'audio',
        encoding: 'base64',
        content: 'YWJj'
      })
    )
    expect(container.querySelector('audio[controls]')).not.toBeNull()

    render(
      artifact({
        name: 'demo.mp4',
        mimeType: 'video/mp4',
        kind: 'video',
        encoding: 'base64',
        content: 'YWJj'
      })
    )
    expect(container.querySelector('video[controls]')).not.toBeNull()
  })

  it('never offers execution for executables or unknown binaries', () => {
    render(
      artifact({
        name: 'outil.exe',
        mimeType: 'application/x-msdownload',
        kind: 'executable',
        path: 'C:\\workspace\\outil.exe'
      })
    )
    expect(container.textContent).toContain('Exécution interdite')
    expect(container.querySelector('[data-action="execute"]')).toBeNull()
    expect(container.querySelector('iframe,object,embed')).toBeNull()

    render(
      artifact({
        name: 'payload.bin',
        mimeType: 'application/octet-stream',
        kind: 'binary',
        path: 'C:\\workspace\\payload.bin'
      })
    )
    expect(container.querySelector('[data-action="execute"]')).toBeNull()
    expect(container.querySelector('.artifact-preview__blocked')).not.toBeNull()
  })

  it('inspecte une archive et rend les formats Office OOXML sans les exécuter', () => {
    const archive = zipSync({
      'docs/readme.txt': strToU8('bonjour'),
      'images/logo.svg': strToU8('<svg/>')
    })
    render(
      artifact({
        name: 'livrables.zip',
        mimeType: 'application/zip',
        kind: 'archive',
        encoding: 'base64',
        content: Buffer.from(archive).toString('base64')
      })
    )
    expect(container.querySelector('.artifact-archive')?.textContent).toContain('docs/readme.txt')
    expect(container.querySelector('[data-action="extract"]')).toBeNull()

    const docx = zipSync({
      'word/document.xml': strToU8(
        '<?xml version="1.0"?><w:document xmlns:w="w"><w:body><w:p><w:r><w:t>Rapport généré</w:t></w:r></w:p></w:body></w:document>'
      )
    })
    render(
      artifact({
        name: 'rapport.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        kind: 'document',
        encoding: 'base64',
        content: Buffer.from(docx).toString('base64')
      })
    )
    expect(container.querySelector('.artifact-office-document')?.textContent).toContain(
      'Rapport généré'
    )

    const pptx = zipSync({
      'ppt/slides/slide1.xml': strToU8(
        '<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a"><a:t>Slide modèle</a:t></p:sld>'
      )
    })
    render(
      artifact({
        name: 'deck.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        kind: 'presentation',
        encoding: 'base64',
        content: Buffer.from(pptx).toString('base64')
      })
    )
    expect(container.querySelector('.artifact-slide')?.textContent).toContain('Slide modèle')
    const xlsx = zipSync({
      'xl/sharedStrings.xml': strToU8(
        '<?xml version="1.0"?><sst><si><t>Valeur modele</t></si></sst>'
      ),
      'xl/worksheets/sheet1.xml': strToU8(
        '<?xml version="1.0"?><worksheet><sheetData><row><c t="s"><v>0</v></c><c><v>42</v></c></row></sheetData></worksheet>'
      )
    })
    render(
      artifact({
        name: 'mesures.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        kind: 'spreadsheet',
        encoding: 'base64',
        content: Buffer.from(xlsx).toString('base64')
      })
    )
    expect(container.querySelector('table')?.textContent).toContain('Valeur modele')
  })

  it('rend texte, code, diff et notebook avec un repli lisible', () => {
    for (const kind of ['text', 'code', 'diff'] as const) {
      render(
        artifact({
          name: `preuve.${kind}`,
          kind,
          encoding: 'utf8',
          content: `${kind}-visible`
        })
      )
      expect(container.querySelector(`pre.is-${kind}`)?.textContent).toContain(`${kind}-visible`)
    }

    render(
      artifact({
        name: 'analyse.ipynb',
        mimeType: 'application/x-ipynb+json',
        kind: 'notebook',
        encoding: 'utf8',
        content: JSON.stringify({
          cells: [
            {
              cell_type: 'code',
              source: ['print(42)'],
              outputs: [{ output_type: 'stream', text: ['42\n'] }]
            }
          ]
        })
      })
    )
    expect(container.querySelector('.artifact-notebook')?.textContent).toContain('print(42)')
    expect(container.querySelector('.artifact-notebook')?.textContent).toContain('42')
  })

  it('rend un diagramme strict, une police et refuse un modele 3D amplificateur', async () => {
    render(
      artifact({
        name: 'flow.mmd',
        mimeType: 'text/vnd.mermaid',
        kind: 'diagram',
        encoding: 'utf8',
        content: 'flowchart LR\nA --> B'
      })
    )
    await act(async () => {})
    expect(
      container.querySelector('.artifact-diagram')?.getAttribute('data-diagram-security')
    ).toBe('strict')
    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: 'strict' })
    )

    const fontLoad = vi.fn(async function (this: unknown) {
      return this
    })
    class TestFontFace {
      load = fontLoad
      constructor(
        public family: string,
        public source: string
      ) {}
    }
    Object.defineProperty(globalThis, 'FontFace', { value: TestFontFace, configurable: true })
    Object.defineProperty(document, 'fonts', {
      value: { add: vi.fn(), delete: vi.fn() },
      configurable: true
    })
    render(
      artifact({
        name: 'modele.woff2',
        mimeType: 'font/woff2',
        kind: 'font',
        encoding: 'base64',
        content: 'YWJj'
      })
    )
    await act(async () => {})
    expect(container.querySelector('.artifact-preview__font')?.textContent).toContain('Aa Bb Cc')

    const maliciousGltf = JSON.stringify({
      asset: { version: '2.0' },
      accessors: [{ count: 1_000_000, componentType: 5126, type: 'VEC3' }]
    })
    expect(
      validateModel3dBytes('amplification.gltf', new TextEncoder().encode(maliciousGltf))
    ).toContain('hors limites')
    expect(
      validateModel3dBytes(
        'remote.gltf',
        new TextEncoder().encode(
          JSON.stringify({
            asset: { version: '2.0' },
            buffers: [{ byteLength: 4, uri: 'https://attacker.invalid/model.bin' }]
          })
        )
      )
    ).toContain('ressource externe')
    expect(
      validateModel3dBytes(
        'polygon-bomb.obj',
        new TextEncoder().encode(`v 0 0 0\nf ${'1 '.repeat(100_000)}`)
      )
    ).toContain('hors limites')
    expect(
      validateModel3dBytes(
        'triangle.obj',
        new TextEncoder().encode('v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3')
      )
    ).toBeUndefined()
    render(
      artifact({
        name: 'amplification.gltf',
        mimeType: 'model/gltf+json',
        kind: 'model3d',
        encoding: 'utf8',
        content: maliciousGltf
      })
    )
    // L'aperçu 3D se charge à la demande : son refus arrive un instant après.
    await act(async () => {
      await import('./ArtifactModel3dPreview')
    })
    await vi.waitFor(() =>
      expect(container.querySelector('.artifact-preview__blocked')).not.toBeNull()
    )
  })

  it('maintient le rendu Mermaid strict face à une tentative de CSS hors diagramme', async () => {
    const hostile = `---
config:
  themeCSS: |-
    & + * { position: fixed !important; inset: 0 !important; }
---
graph TD
A`
    render(
      artifact({
        name: 'hostile.mmd',
        mimeType: 'text/vnd.mermaid',
        kind: 'diagram',
        encoding: 'utf8',
        content: hostile
      })
    )

    await act(async () => {})

    expect(mermaidMock.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: 'strict' })
    )
    // 3e argument = la zone de dessin hors page (zone-dessin-diagramme.ts) : sans elle, mermaid
    // dessine dans <body> et rétrécit l'app (voir ArtifactDiagramPreview.hors-page.test.tsx).
    expect(mermaidMock.render).toHaveBeenCalledWith(
      expect.any(String),
      hostile,
      expect.any(HTMLElement)
    )
    // Le dessin reste SEUL dans son conteneur : un style `& + *` n'a aucun voisin à atteindre. Le
    // bouton Agrandir vit donc à côté de ce conteneur, jamais à côté du <svg>.
    const dessin = container.querySelector('.artifact-diagram__dessin')
    expect(dessin?.children).toHaveLength(1)
    expect(dessin?.firstElementChild?.tagName.toLowerCase()).toBe('svg')
  })

  it('agrandit une image et expose provenance, taille et revelation sure', () => {
    const onOpenImage = vi.fn()
    const reveal = vi.fn(async () => ({ ok: true }))
    Object.defineProperty(window, 'api', {
      value: { revealChatArtifact: reveal },
      configurable: true
    })
    render(
      artifact({
        id: 'svg-1',
        name: 'schema.svg',
        mimeType: 'image/svg+xml',
        kind: 'vector',
        size: 2048,
        encoding: 'base64',
        content: 'PHN2Zy8+',
        path: 'C:\\store\\schema.svg'
      }),
      {
        conversationId: 'conv-1',
        turnId: 'turn-1',
        onOpenImage
      }
    )
    // Les visuels sont repliés par défaut : il faut déplier avant de cliquer l'image.
    act(() => container.querySelector<HTMLElement>('.artifact-capsule__entete')!.click())
    act(() =>
      container.querySelector<HTMLButtonElement>('.artifact-preview__image-button')?.click()
    )
    expect(onOpenImage).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'schema.svg',
        src: expect.stringContaining('data:image/svg')
      })
    )
    expect(container.textContent).toContain('2.0 Ko')
    expect(container.textContent).toContain('claude')
    act(() => container.querySelector<HTMLButtonElement>('.artifact-preview__reveal')?.click())
    expect(reveal).toHaveBeenCalledWith('conv-1', 'turn-1', 'svg-1')
  })

  it('nomme la provenance reelle : image d outil differe d une image generee', () => {
    render(
      artifact({
        id: 'img-tool',
        name: 'capture.png',
        mimeType: 'image/png',
        kind: 'image',
        encoding: 'base64',
        content: 'aW1n',
        source: { provider: 'claude', tool: 'ui-capture' }
      })
    )
    expect(container.querySelector('.artifact-capsule__provenance')?.textContent).toBe(
      'Image · ui-capture'
    )
    act(() => root.unmount())
    root = createRoot(container)
    render(
      artifact({
        id: 'img-gen',
        name: 'render.png',
        mimeType: 'image/png',
        kind: 'image',
        encoding: 'base64',
        content: 'aW1n'
      })
    )
    expect(container.querySelector('.artifact-capsule__provenance')?.textContent).toBe(
      'Image générée'
    )
  })

  it('n annonce pas « générée » pour une image envoyée par l utilisateur', () => {
    render(
      artifact({
        id: 'img-sent',
        name: 'photo.png',
        mimeType: 'image/png',
        kind: 'image',
        encoding: 'base64',
        content: 'aW1n'
      }),
      { provenanceLabel: 'Image envoyée' }
    )
    expect(container.querySelector('.artifact-capsule__provenance')?.textContent).toBe(
      'Image envoyée'
    )
  })

  it('ne charge un fichier durable qu’à proximité du viewport', async () => {
    let intersect: IntersectionObserverCallback | undefined
    class TestIntersectionObserver {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback
      }
      observe(): void {
        return undefined
      }
      disconnect(): void {
        return undefined
      }
      unobserve(): void {
        return undefined
      }
      takeRecords(): IntersectionObserverEntry[] {
        return []
      }
      root = null
      rootMargin = '600px 0px'
      thresholds = [0]
    }
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: TestIntersectionObserver
    })
    const read = vi.fn(async () => ({
      ok: true,
      encoding: 'utf8' as const,
      content: 'contenu différé'
    }))
    Object.defineProperty(window, 'api', {
      configurable: true,
      value: { readChatArtifact: read }
    })
    render(
      artifact({
        id: 'lazy-1',
        name: 'lazy.txt',
        kind: 'text',
        content: undefined,
        encoding: undefined,
        path: 'C:\\store\\lazy.txt'
      }),
      { conversationId: 'conv-1', turnId: 'turn-1' }
    )
    expect(read).not.toHaveBeenCalled()

    await act(async () => {
      intersect?.(
        [{ isIntersecting: true } as IntersectionObserverEntry],
        {} as IntersectionObserver
      )
    })
    await act(async () => {})
    expect(read).toHaveBeenCalledTimes(1)
    expect(container.querySelector('pre.is-text')?.textContent).toBe('contenu différé')
  })

  /* Kaizen, tour 41ab69ad-0ff8-4a45-8ecd-efb9be30e4a2 : la pub livrée pesait 74,6 Mo.
     Par la copie base64 (plafond 16 Mo), sa carte n'aurait montré que « Aperçu limité à 16 Mo ». */
  it('vidéo conservée de plus de 16 Mo : un lecteur lu par plages, sans copie base64', async () => {
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      value: undefined
    })
    const read = vi.fn(async () => ({ ok: false, error: 'Aperçu limité à 16 Mo' }))
    Object.defineProperty(window, 'api', { configurable: true, value: { readChatArtifact: read } })
    render(
      artifact({
        id: 'pub-v2',
        name: 'autowin-os-pub-v2.mp4',
        mimeType: 'video/mp4',
        kind: 'video',
        size: 74_601_555,
        content: undefined,
        encoding: undefined,
        path: 'C:\\store\\conv-260\\tour\\pub-v2.mp4'
      }),
      { conversationId: 'conv-260', turnId: '41ab69ad' }
    )
    await act(async () => {})
    expect(read).not.toHaveBeenCalled()
    expect(container.querySelector('.artifact-preview__blocked')).toBeNull()
    const lecteur = container.querySelector('video')
    expect(lecteur?.getAttribute('src')).toBe('autowin-media://artefact/conv-260/41ab69ad/pub-v2')
  })

  it('jumeau : sans identité de tour, pas d’adresse inventée (le lecteur ne se monte pas)', async () => {
    const read = vi.fn()
    Object.defineProperty(window, 'api', { configurable: true, value: { readChatArtifact: read } })
    render(
      artifact({
        id: 'pub-v2',
        name: 'pub.mp4',
        mimeType: 'video/mp4',
        kind: 'video',
        content: undefined,
        encoding: undefined,
        path: 'C:\\store\\pub.mp4'
      })
    )
    await act(async () => {})
    expect(container.querySelector('video')).toBeNull()
  })
})

describe('ArtifactPreview — aperçus visuels repliés par défaut', () => {
  it('replie une image par défaut et la déplie au clic', () => {
    const artifact: ChatArtifact = {
      id: 'img-collapse',
      kind: 'image',
      name: 'capture-écran',
      mimeType: 'image/png',
      size: 12,
      encoding: 'base64',
      content: 'AAAA',
      source: { provider: 'claude' }
    } as ChatArtifact
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    act(() => root.render(<ArtifactPreview artifact={artifact} />))

    // MÊME GUEULE que Raisonnement / Actions, sur leur cadre à DEUX LIGNES (
    // « le titre de l'image dans la capsule dans une ligne en dessous ») : le rond et son icône,
    // libellé + poids en ligne 1, nom du fichier en ligne 2 — DANS le cadre, plus à côté.
    const card = container.querySelector<HTMLDetailsElement>(
      'details.thinking-block.cadre-anneau.artifact-capsule'
    )!
    expect(card.getAttribute('data-collapsed')).toBe('true')
    expect(card.open).toBe(false)
    expect(card.classList.contains('is-done')).toBe(true)
    const toggle = container.querySelector<HTMLElement>('summary.artifact-capsule__entete')!
    const tete = toggle.querySelector('.anneau-tete')!
    expect(tete.querySelector(':scope > .anneau-rond svg')).not.toBe(null)
    expect(tete.querySelector('.anneau-col > .anneau-l1 .thinking-label')?.textContent).toBe(
      'Image générée'
    )
    expect(tete.querySelector('.anneau-col > .anneau-l1 .thinking-duree')?.textContent).toBe('12 o')
    expect(tete.querySelector('.anneau-col > .anneau-l2 .thinking-status')?.textContent).toBe(
      'capture-écran'
    )
    expect(tete.querySelector(':scope > .anneau-chevron')).not.toBe(null)
    // Plus rien hors du cadre : le nom n'est plus un voisin de la capsule. La vague de l'anneau,
    // calque decoratif sans texte, est mise a part.
    expect(toggle.querySelectorAll(':scope > :not(.cadre-reflet)').length).toBe(1)
    // Replié : aucune image dans le DOM, ni corps ni pied — seule la capsule reste.
    expect(container.querySelector('.artifact-preview__body')).toBe(null)
    expect(container.querySelector('img')).toBe(null)
    expect(container.querySelector('.artifact-preview__footer')).toBe(null)

    act(() => toggle.click())
    expect(card.getAttribute('data-collapsed')).toBe(null)
    expect(card.open).toBe(true)
    expect(container.querySelector('img')).not.toBe(null)
    expect(container.querySelector('.artifact-preview__footer')?.textContent).toContain('image/png')

    act(() => toggle.click())
    expect(card.open).toBe(false)
    expect(container.querySelector('img')).toBe(null)

    act(() => root.unmount())
    container.remove()
  })

  it('n’écrit pas à côté de la capsule un nom qui redit son libellé (conv-195)', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    const imageLue = (name: string): ChatArtifact =>
      ({
        id: `img-${name}`,
        kind: 'image',
        name,
        mimeType: 'image/png',
        size: 12,
        encoding: 'base64',
        content: 'AAAA',
        source: { provider: 'claude', tool: 'Read' }
      }) as ChatArtifact

    // Ancien artefact enregistré avec un nom fabriqué : « image-Read » à côté de « Image · Read ».
    act(() => root.render(<ArtifactPreview artifact={imageLue('image-Read')} />))
    expect(container.querySelector('.thinking-label')?.textContent).toBe('Image · Read')
    expect(container.querySelector('.artifact-capsule__nom')).toBe(null)
    // … et aucune seconde ligne vide n'est ouverte pour lui.
    expect(container.querySelector('.anneau-l2')).toBe(null)

    // Un vrai nom de fichier, lui, reste affiché.
    act(() => root.render(<ArtifactPreview artifact={imageLue('1-image.png')} />))
    expect(container.querySelector('.artifact-capsule__nom')?.textContent).toBe('1-image.png')

    act(() => root.unmount())
    container.remove()
  })

  it('ne replie PAS un artefact texte', () => {
    const artifact: ChatArtifact = {
      id: 'txt-1',
      kind: 'text',
      name: 'note.txt',
      mimeType: 'text/plain',
      size: 4,
      encoding: 'utf8',
      content: 'abcd',
      source: { provider: 'claude' }
    } as ChatArtifact
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    act(() => root.render(<ArtifactPreview artifact={artifact} />))
    expect(container.querySelector('.artifact-preview')!.getAttribute('data-collapsed')).toBe(null)
    expect(container.querySelector('.artifact-capsule')).toBe(null)
    expect(container.querySelector('.artifact-preview__body')?.textContent).toBe('abcd')
    act(() => root.unmount())
    container.remove()
  })
})
