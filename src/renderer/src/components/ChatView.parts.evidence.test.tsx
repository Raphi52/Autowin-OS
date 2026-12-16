// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StepThread } from './ChatView.parts'
import type { OrchStep } from './chat-view-model'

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
})

function render(steps: OrchStep[]): void {
  act(() => root.render(createElement(StepThread, { steps })))
}

describe('StepThread — preuves d’exécution inline', () => {
  it('affiche la commande, le exit-code et le stdout d’une command_execution', () => {
    render([
      {
        step: 'exec',
        evidence: [
          {
            type: 'command_execution',
            kind: 'verification',
            ok: true,
            summary: 'x',
            command: 'npx vitest run',
            exitCode: 0,
            stdout: '12 passed'
          }
        ]
      }
    ])
    const txt = container.textContent ?? ''
    expect(txt).toContain('npx vitest run')
    expect(txt).toContain('exit 0')
    expect(txt).toContain('12 passed')
  })

  it('affiche le chemin et le diff d’un file_change, avec lignes +/- classées', () => {
    render([
      {
        step: 'exec',
        evidence: [
          {
            type: 'file_change',
            kind: 'mutation',
            ok: true,
            summary: 'x',
            path: 'src/a.ts',
            diff: '+ ligne ajoutée\n- ligne retirée'
          }
        ]
      }
    ])
    const txt = container.textContent ?? ''
    expect(txt).toContain('src/a.ts')
    expect(txt).toContain('ligne ajoutée')
    // Les lignes + / - portent bien les classes de coloration diff.
    expect(container.querySelector('.diff-add')).not.toBeNull()
    expect(container.querySelector('.diff-del')).not.toBeNull()
  })

  it.each([
    { paths: ['src/a, bis.ts', 'src/b.ts'], attendu: 'src/a, bis.ts, src/b.ts' },
    { paths: 'src/a.ts', attendu: 'fichier modifié' },
    { paths: ['src/a.ts', null], attendu: 'fichier modifié' }
  ])('relit un correctif sans chemin unique avec paths = $paths', ({ paths, attendu }) => {
    const preuve = { type: 'file_change', kind: 'mutation', ok: true, summary: 'x', paths }
    render([{ step: 'exec', evidence: [preuve] }])
    expect(container.querySelector('.evidence-item summary')?.textContent).toContain(attendu)
  })

  it('un step sans evidence ne rend aucun bloc de preuve (rétrocompat)', () => {
    render([{ step: 'exec', text: 'juste du texte' }])
    expect(container.querySelector('.evidence-list')).toBeNull()
  })

  it('un step en ÉCHEC est rendu distinctement (classe failed + pill + cause)', () => {
    render([{ step: 'exec', status: 'failed', error: 'timeout du sous-agent' }])
    expect(container.querySelector('.subagent-step.failed')).not.toBeNull()
    expect(container.querySelector('.subagent-failed-pill')).not.toBeNull()
    expect(container.textContent ?? '').toContain('timeout du sous-agent')
  })

  it('un step réussi n’a NI classe failed NI cause (rétrocompat)', () => {
    render([{ step: 'exec', status: 'completed', text: 'ok' }])
    expect(container.querySelector('.subagent-step.failed')).toBeNull()
    expect(container.querySelector('.subagent-error')).toBeNull()
  })

  it('le raisonnement (thinking) est consultable en details, pas jeté', () => {
    render([{ step: 'exec', thinking: 'je pèse A contre B', text: 'réponse' }])
    const details = container.querySelector('.subagent-thinking')
    expect(details).not.toBeNull()
    expect(container.textContent ?? '').toContain('je pèse A contre B')
  })

  it('les membres d’un fan-out sont rendus en grille côte à côte (N colonnes)', () => {
    render([
      {
        step: 'exec',
        role: 'subagent',
        model: 'opus',
        detail: 'phase frame · modèle opus',
        text: 'idée A'
      },
      {
        step: 'exec',
        role: 'subagent',
        model: 'codex',
        detail: 'phase frame · modèle codex',
        text: 'idée B'
      }
    ])
    const grid = container.querySelector('.fanout-grid')
    expect(grid).not.toBeNull()
    expect(grid?.getAttribute('data-count')).toBe('2')
    expect(grid?.querySelectorAll('.subagent-step').length).toBe(2)
    const txt = container.textContent ?? ''
    expect(txt).toContain('idée A')
    expect(txt).toContain('idée B')
  })

  it('un step mono n’est PAS mis en grille (rétrocompat)', () => {
    render([{ step: 'exec', role: 'subagent', detail: 'phase build', text: 'seul' }])
    expect(container.querySelector('.fanout-grid')).toBeNull()
    expect(container.querySelector('.subagent-step')).not.toBeNull()
  })

  it('en-tête : le modèle prime sur le provider quand les deux sont présents (précédence figée)', () => {
    render([
      { step: 'exec', role: 'subagent', model: 'claude-opus-4-8', provider: 'claude', text: 'x' }
    ])
    const header = container.querySelector('.subagent-step .mono')
    expect(header?.textContent).toBe('claude-opus-4-8')
  })

  it('en-tête : sans modèle, on retombe sur le provider (mono inchangé)', () => {
    render([{ step: 'exec', role: 'subagent', provider: 'codex', text: 'x' }])
    const header = container.querySelector('.subagent-step .mono')
    expect(header?.textContent).toBe('codex')
  })

  it('récap coût par modèle affiché quand ≥2 modèles', () => {
    render([
      { step: 'exec', model: 'opus', costUsd: 0.02, detail: 'phase frame · modèle opus' },
      { step: 'exec', model: 'codex', costUsd: 0.05, detail: 'phase frame · modèle codex' }
    ])
    const recap = container.querySelector('[data-testid="run-cost-recap"]')
    expect(recap).not.toBeNull()
    const txt = recap?.textContent ?? ''
    expect(txt).toContain('opus')
    expect(txt).toContain('codex')
    expect(txt).toContain('0.0500') // codex, coût le plus élevé en premier
  })

  it('pas de récap coût pour un run mono-modèle (rétrocompat)', () => {
    render([{ step: 'exec', role: 'subagent', provider: 'codex', text: 'x' }])
    expect(container.querySelector('[data-testid="run-cost-recap"]')).toBeNull()
  })
})

describe('StepThread — prompt système rendu en Markdown', () => {
  const step: OrchStep = {
    step: 'exec',
    prompt: {
      provider: 'claude',
      transport: 'sdk',
      limitation: 'Reconstitution fidèle',
      system: '# Titre\n\n- item **gras**\n\n```ts\nconst a = 1\n```',
      messages: [{ role: 'user', content: '# pas un titre' }],
      options: {}
    }
  } as unknown as OrchStep

  it('rend titres, gras et listes en HTML (plus de dump brut monospace)', () => {
    render([step])
    const zone = container.querySelector('[data-testid="prompt-system-md"]')
    expect(zone).not.toBeNull()
    expect(zone?.querySelector('h1')?.textContent).toBe('Titre')
    expect(zone?.querySelector('li strong')?.textContent).toBe('gras')
    expect(zone?.textContent ?? '').not.toContain('# Titre')
  })

  it('conserve les blocs de code en monospace (pre > code) et le conteneur scrollable', () => {
    render([step])
    const zone = container.querySelector('[data-testid="prompt-system-md"]')
    expect(zone?.querySelector('pre code')?.textContent).toContain('const a = 1')
    expect(zone?.className).toContain('prompt-envelope-system')
  })

  it('les messages transmis restent en texte brut (aucun autre panneau modifié)', () => {
    render([step])
    const pres = Array.from(container.querySelectorAll('.prompt-envelope > section pre'))
    expect(pres.some((p) => p.textContent === '# pas un titre')).toBe(true)
  })

  it('le comportement dépliable est inchangé : la zone reste dans le <details> replié', () => {
    render([step])
    const details = container.querySelector('details.prompt-envelope') as HTMLDetailsElement | null
    expect(details).not.toBeNull()
    expect(details?.open).toBe(false) // replié par défaut, comme avant
    expect(details?.querySelector('summary')?.textContent).toContain('Voir le prompt envoyé')
    expect(details?.querySelector('[data-testid="prompt-system-md"]')).not.toBeNull()
  })

  it('scroll et largeur conservés : la zone garde les bornes de l’ancien <pre>', () => {
    // happy-dom : import.meta.url n'est pas de schéma file → chemin depuis la racine du repo
    const css = readFileSync('src/renderer/src/components/ChatView.css', 'utf8')
    const block = css.slice(css.indexOf('.prompt-envelope-system {'))
    const rule = block.slice(0, block.indexOf('}'))
    expect(rule).toContain('max-height: 320px')
    expect(rule).toContain('overflow: auto')
    expect(rule).toContain('margin: 0 10px')
  })
})
