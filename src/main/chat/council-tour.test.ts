import { describe, expect, it, vi } from 'vitest'
import { catalogueCouncil, extraitCouncil, lireDemandeCouncil, viseCouncil } from './council-tour'
import { MAX_CONTEXTE_COUNCIL } from './council'
import { buildContinuationProviderHistory } from './chat-continuation'
import type { ProviderRegistry } from '../providers/registry'

const trio = ['claude-a', 'claude-b', 'claude-c'].map((model) => ({ provider: 'claude', model }))
const demande = { role: 'user' as const, content: '/council Pourquoi ?', council: trio }

describe('Contrôles du conseil avant tout appel', () => {
  it('ne propose à Codex que les efforts que la voie sans outil transmet tels quels', () => {
    const modele = { provider: 'codex', model: 'gpt-test' }
    const catalogue = catalogueCouncil(
      [{ ...modele, reasoningEfforts: ['none', 'minimal', 'low', 'high', 'ultra'] }],
      [{ provider: 'codex', status: 'authenticated' }],
      {
        describePrompt: (provider, messages, opts) => ({
          provider,
          model: opts?.model,
          messages,
          limitation: '',
          transport: 'Codex Responses API test',
          options: {}
        })
      }
    )
    expect(catalogue).toEqual([{ ...modele, reasoningEfforts: ['low', 'high'] }])
  })

  it('ne propose que les voies utilisables sans outil et sans alias, même si les statuts changent', () => {
    const catalogue = [
      ...trio,
      { provider: 'claude', model: 'opus' },
      { provider: 'agy', model: 'gemini' },
      { provider: 'codex', model: 'gpt' },
      { provider: 'grok', model: 'grok' },
      { provider: 'http', model: 'service' }
    ]
    const describePrompt = vi.fn<ProviderRegistry['describePrompt']>(
      (provider, messages, opts) => ({
        provider,
        model: opts?.model,
        messages,
        limitation: '',
        transport: provider === 'agy' ? 'agy acp test' : 'CLI',
        options: { strictMcpConfig: true, toolsDisabled: true, toolProfile: opts?.toolProfile }
      })
    )
    expect(
      catalogueCouncil(
        catalogue,
        [
          { provider: 'claude', status: 'authenticated' },
          { provider: 'agy', status: 'installed-untested' },
          { provider: 'codex', status: 'authenticated' },
          { provider: 'grok', status: 'authenticated' },
          { provider: 'http', status: 'ready' }
        ],
        { describePrompt }
      )
    ).toEqual([...trio, { provider: 'agy', model: 'gemini' }])
    for (const status of ['absent', 'standby', 'unknown', 'expired'] as const)
      expect(
        catalogueCouncil(catalogue, [{ provider: 'claude', status }], { describePrompt })
      ).toEqual([])
    expect(describePrompt.mock.calls.every(([, , o]) => o?.toolProfile === 'sans-outil')).toBe(true)
  })

  it('ignore une ancienne sélection mais reconnaît et refuse la reprise du conseil', () => {
    const fil = [demande, { role: 'assistant' as const, content: 'Texte du conseil' }]
    expect(viseCouncil([...fil, { role: 'user', content: 'Autre question' }])).toBe(false)
    expect(viseCouncil(buildContinuationProviderHistory(fil), true)).toBe(true)
    expect(lireDemandeCouncil(demande, false)).toHaveProperty('erreur')
    expect(lireDemandeCouncil(demande, true)).toEqual({ question: 'Pourquoi ?', membres: trio })
    expect(
      lireDemandeCouncil(
        {
          ...demande,
          content: "/council Oui (Mode auto — aucune demande de l'utilisateur à citer."
        },
        true
      )
    ).toHaveProperty('erreur')
    expect(
      lireDemandeCouncil({ ...demande, attachments: [{ name: 'a' } as never] }, true)
    ).toHaveProperty('erreur')
    expect(lireDemandeCouncil({ ...demande, council: new Array(3) }, true)).toHaveProperty('erreur')
  })

  it('garde la fin du fil et laisse au moteur le signal de contexte tronqué', () => {
    const extrait = extraitCouncil([
      { role: 'user', content: 'a'.repeat(50000) },
      { role: 'assistant', content: 'Dernier avis' }
    ])
    expect(extrait).toHaveLength(MAX_CONTEXTE_COUNCIL + 1)
    expect(extrait.endsWith('Assistant — Dernier avis')).toBe(true)
    expect(extraitCouncil([])).toBe('')
  })

  it('borne la question extraite à 8 000 caractères, commande et espaces exclus', () => {
    const question = 'x'.repeat(8_000)
    const content = '/council  ' + question
    expect(lireDemandeCouncil({ ...demande, content: content + ' ' }, true)).toEqual({
      question,
      membres: trio
    })
    expect(lireDemandeCouncil({ ...demande, content: content + 'x' }, true)).toHaveProperty(
      'erreur'
    )
  })

  it('ne réserve pas deux sièges à un alias et sa version datée', () => {
    const alias = { provider: 'claude', model: 'claude-haiku-4-5' }
    const date = { ...alias, model: 'claude-haiku-4-5-20251001' }
    expect(
      lireDemandeCouncil({ ...demande, council: [alias, date, trio[0]] }, true)
    ).toHaveProperty('erreur')
  })
})
