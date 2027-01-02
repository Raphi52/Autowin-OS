import { describe, expect, it } from 'vitest'
import { argumentsDuCamp, bilan, lireFlux } from './banc-autowin-vs-claude.mjs'

const base = { modele: 'm', effort: 'low', budget: 3, dossier: 'd', reglages: 'r' }

describe('banc-autowin-vs-claude', () => {
  it('joue les deux camps au même modèle et au même effort ; seul Autowin a sa consigne', () => {
    const claude = argumentsDuCamp('claude', base)
    const autowin = argumentsDuCamp('autowin', { ...base, outils: ['verify'] })
    for (const a of [claude, autowin]) {
      expect(a[a.indexOf('--model') + 1]).toBe('m')
      expect(a[a.indexOf('--effort') + 1]).toBe('low')
    }
    expect(claude).not.toContain('--system-prompt-file')
    expect(autowin).toContain('--system-prompt-file')
    expect(autowin).toContain('mcp__autowin__verify')
  })

  it('compte une fois deux outils ouverts en même temps', () => {
    const outil = (t, id) => ({
      t,
      e: { type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'Bash' }] } }
    })
    const rendu = (t, id) => ({
      t,
      e: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id }] } }
    })
    const r = lireFlux([outil(100, 'a'), outil(150, 'b'), rendu(300, 'a'), rendu(500, 'b')])
    expect(r.outilsMs).toBe(400)
    expect(r.outils).toEqual({ Bash: 2 })
  })

  it('dit où part ce que l’agent écrit, et compte les résultats trop gros', () => {
    const bloc = (type, b) => ({ t: 0, e: { type, message: { content: [b] } } })
    const { ecrit } = lireFlux([
      bloc('assistant', { type: 'text', text: 'abcd' }),
      bloc('assistant', { type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'ls' } }),
      bloc('user', {
        type: 'tool_result',
        tool_use_id: 'a',
        content: '<persisted-output>\nOutput too large (1.3MB).'
      })
    ])
    expect(ecrit).toEqual({ commandes: 16, texte: 4, gestes: 1, debordements: 1 })
    const essai = { defaut: 'd', camp: 'claude', jetonsSortie: 10, ecrit }
    const usage = { output_tokens_details: { thinking_tokens: 3 } }
    expect(bilan([{ ...essai, usage }]).camps.claude.ecrit).toEqual({
      jetons: 10,
      reflexion: 3,
      ...ecrit
    })
  })

  it('compare défaut par défaut : un seul défaut très long ne décide pas', () => {
    const e = (defaut, camp, dureeMs) => ({
      defaut,
      camp,
      dureeMs,
      outilsMs: 0,
      coutUsd: 1,
      atteint: true
    })
    const b = bilan([
      e('court', 'claude', 100),
      e('court', 'autowin', 200),
      e('long', 'claude', 10_000),
      e('long', 'autowin', 5_000)
    ])
    expect(b.autowinSurClaude.duree).toBeCloseTo(1)
    expect(b.camps.autowin.reussis).toBe(2)
  })
})
