import { describe, expect, it, vi } from 'vitest'
import type { CostSink } from '../dashboards/cost'
import { extraireHtml, genererPageUi, messageDeLaDemande } from './ui-generative'

/**
 * Le moteur de la vue « UI générative » : une demande entre, une page sort.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : envoyer la demande sans la page d'où part le clic
 * (le modèle ne saurait plus de quoi parle « voir le détail ») ; rendre le texte brut du modèle,
 * clôture ```html comprise, au lieu du HTML ; avaler une panne du modèle au lieu de la rendre.
 */

function dependances(send: ReturnType<typeof vi.fn>): {
  registry: { send: typeof send }
  roles: { bindingDesPetitesTaches: () => { provider: string; model: string } }
  cost: CostSink & { add: ReturnType<typeof vi.fn> }
} {
  return {
    registry: { send },
    roles: { bindingDesPetitesTaches: () => ({ provider: 'claude', model: 'haiku' }) },
    cost: { add: vi.fn() } as unknown as CostSink & { add: ReturnType<typeof vi.fn> }
  }
}

describe('extraireHtml', () => {
  it('garde le contenu du bloc ```html, sans le texte autour', () => {
    expect(extraireHtml('Voici :\n```html\n<h1>Ventes</h1>\n```\nBonne lecture')).toBe(
      '<h1>Ventes</h1>'
    )
  })

  it('garde une page coupée avant la clôture du bloc', () => {
    expect(extraireHtml('```html\n<div>début')).toBe('<div>début')
  })

  it('prend une réponse sans bloc telle quelle', () => {
    expect(extraireHtml('  <p>nu</p> ')).toBe('<p>nu</p>')
  })
})

describe('messageDeLaDemande', () => {
  it('une première page : la demande seule', () => {
    expect(messageDeLaDemande({ demande: 'les ventes de 2026' })).toBe(
      'Demande : les ventes de 2026'
    )
  })

  it('après un clic : le chemin, la page affichée, puis le libellé cliqué', () => {
    const message = messageDeLaDemande({
      demande: 'Détail de la commande 1042',
      chemin: ['les ventes de 2026'],
      pagePrecedente: '<a href="#autowin-prompt">Détail de la commande 1042</a>'
    })
    expect(message).toContain('1. les ventes de 2026')
    expect(message).toContain('<a href="#autowin-prompt">Détail de la commande 1042</a>')
    expect(message.indexOf('page affichée')).toBeLessThan(message.indexOf('Clic de'))
    expect(message).toContain("Clic de l'utilisateur : Détail de la commande 1042")
  })
})

describe('genererPageUi', () => {
  it('appelle le modèle des petites tâches sans outil et rend la page', async () => {
    const send = vi.fn().mockResolvedValue({
      text: '```html\n<h1>Ventes</h1>\n```',
      provider: 'claude',
      model: 'claude-haiku'
    })
    const deps = dependances(send)
    const issue = await genererPageUi(deps, { demande: 'les ventes' })

    expect(issue).toEqual({ ok: true, html: '<h1>Ventes</h1>', modele: 'claude-haiku' })
    const [provider, messages, options] = send.mock.calls[0]
    expect(provider).toBe('claude')
    expect(messages).toEqual([{ role: 'user', content: 'Demande : les ventes' }])
    expect(options).toMatchObject({ model: 'haiku', toolProfile: 'sans-outil' })
    expect(options.system).toContain('#autowin-prompt')
    expect(deps.cost.add).toHaveBeenCalledWith(expect.objectContaining({ appel: 'uiGenerative' }))
  })

  it('rend la panne du modèle à la vue, nommée', async () => {
    const issue = await genererPageUi(dependances(vi.fn().mockRejectedValue(new Error('quota'))), {
      demande: 'x'
    })
    expect(issue).toEqual({ ok: false, erreur: 'quota' })
  })

  it('refuse une page vide', async () => {
    const issue = await genererPageUi(dependances(vi.fn().mockResolvedValue({ text: '' })), {
      demande: 'x'
    })
    expect(issue.ok).toBe(false)
  })
})
