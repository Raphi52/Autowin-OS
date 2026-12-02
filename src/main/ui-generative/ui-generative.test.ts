import { describe, expect, it, vi } from 'vitest'
import type { CostSink } from '../dashboards/cost'
import { extraireCode } from '../../shared/ui-generative'
import { genererPageUi, messageDeLaDemande } from './ui-generative'

/**
 * Le moteur de la vue « UI générative » : une demande entre, une page sort.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : envoyer la demande sans la page d'où part le clic
 * (le modèle ne saurait plus de quoi parle « voir le détail ») ; rendre le texte brut du modèle,
 * clôture ```jsx comprise, au lieu du code ; perdre un morceau de la réponse en route vers la vue ;
 * avaler une panne du modèle au lieu de la rendre.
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

describe('extraireCode', () => {
  it('garde le contenu du bloc ```jsx, sans le texte autour', () => {
    expect(extraireCode('Voici :\n```jsx\nfunction App() {}\n```\nBonne lecture')).toBe(
      'function App() {}'
    )
  })

  it('garde une page coupée avant la clôture du bloc', () => {
    expect(extraireCode('```jsx\nfunction SectionA() {', false)).toBe('function SectionA() {')
  })

  it('en cours d’écriture, rien tant que le bloc n’est pas ouvert ; complète, la réponse nue', () => {
    expect(extraireCode('``', false)).toBe('')
    expect(extraireCode('  function App() {} ')).toBe('function App() {}')
  })
})

describe('messageDeLaDemande', () => {
  it('une première page : la demande seule', () => {
    expect(messageDeLaDemande({ id: 'g1', demande: 'les ventes de 2026' })).toBe(
      'Demande : les ventes de 2026'
    )
  })

  it('après un clic : le chemin, la page affichée, puis le libellé cliqué', () => {
    const message = messageDeLaDemande({
      id: 'g2',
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
      text: '```jsx\nfunction App() { return <h1>Ventes</h1> }\n```',
      provider: 'claude',
      model: 'claude-haiku'
    })
    const deps = dependances(send)
    const issue = await genererPageUi(deps, { id: 'g', demande: 'les ventes' })

    expect(issue).toEqual({
      ok: true,
      code: 'function App() { return <h1>Ventes</h1> }',
      modele: 'claude-haiku'
    })
    const [provider, messages, options] = send.mock.calls[0]
    expect(provider).toBe('claude')
    expect(messages).toEqual([{ role: 'user', content: 'Demande : les ventes' }])
    expect(options).toMatchObject({ model: 'haiku', toolProfile: 'sans-outil' })
    expect(options.system).toContain('#autowin-prompt')
    expect(options.system).toContain('```jsx')
    expect(deps.cost.add).toHaveBeenCalledWith(expect.objectContaining({ appel: 'uiGenerative' }))
  })

  it('rend la panne du modèle à la vue, nommée', async () => {
    const issue = await genererPageUi(dependances(vi.fn().mockRejectedValue(new Error('quota'))), {
      id: 'g',
      demande: 'x'
    })
    expect(issue).toEqual({ ok: false, erreur: 'quota' })
  })

  it('relaie chaque morceau de la réponse, dans l’ordre, sans les morceaux vides', async () => {
    const send = vi.fn(async (_p, _m, _o, surMorceau: (c: { delta: string }) => void) => {
      for (const delta of ['```jsx\n', '', 'function App() {}', '\n```']) surMorceau({ delta })
      return { text: '```jsx\nfunction App() {}\n```', model: 'm' }
    })
    const recus: string[] = []
    const issue = await genererPageUi(dependances(send), { id: 'g', demande: 'x' }, (t) =>
      recus.push(t)
    )
    expect(recus).toEqual(['```jsx\n', 'function App() {}', '\n```'])
    expect(issue).toMatchObject({ ok: true, code: 'function App() {}' })
  })

  it('demande le texte en direct et relaie l’aperçu, sans la réponse en bloc qui le répète', async () => {
    const send = vi.fn(
      async (_p, _m, _o, surMorceau: (c: { delta: string; apercu?: string }) => void) => {
        surMorceau({ delta: '', apercu: '```jsx\n' })
        surMorceau({ delta: '', apercu: 'function App() {}' })
        surMorceau({ delta: '```jsx\nfunction App() {}' })
        return { text: '```jsx\nfunction App() {}', model: 'm' }
      }
    )
    const recus: string[] = []
    await genererPageUi(dependances(send), { id: 'g', demande: 'x' }, (t) => recus.push(t))
    expect(send.mock.calls[0]![2]).toMatchObject({ texteEnDirect: true })
    expect(recus).toEqual(['```jsx\n', 'function App() {}'])
  })

  it('refuse une page vide', async () => {
    const issue = await genererPageUi(dependances(vi.fn().mockResolvedValue({ text: '' })), {
      id: 'g',
      demande: 'x'
    })
    expect(issue.ok).toBe(false)
  })
})
