import { describe, expect, it } from 'vitest'
import { catalogueAgy, lireModelesAgy, niveauDuCompteAgy } from './agy-modeles'

// Sorties RÉELLES de `agy models` (agy 1.5.0 et 1.5.25, compte connecté).
const SORTIE_REELLE = [
  'Fetching available models...',
  'gemini-3.8-flash-high\tGemini 3.8 Flash (High)',
  'gemini-3.8-flash-medium\tGemini 3.8 Flash (Medium)',
  'gemini-3.8-flash-low\tGemini 3.8 Flash (Low)',
  'claude-sonnet-4-6\tClaude Sonnet 4.6 (Thinking)',
  'claude-opus-4-6-thinking\tClaude Opus 4.6 (Thinking)',
  'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)',
  ''
].join('\r\n')

const SORTIE_REELLE_HYDROGEN = [
  'Fetching available models...',
  'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
  'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
  'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
  'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
  ''
].join('\r\n')

describe('modèles agy', () => {
  it('regroupe les variantes d’effort d’un même modèle Gemini avec ses crans', () => {
    const modeles = lireModelesAgy(SORTIE_REELLE)
    expect(modeles).toEqual([
      {
        id: 'agy/gemini-3.8-flash',
        provider: 'agy',
        model: 'gemini-3.8-flash',
        label: 'Gemini 3.8 Flash',
        reasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'high',
        transportByEffort: {
          high: 'gemini-3.8-flash-high',
          medium: 'gemini-3.8-flash-medium',
          low: 'gemini-3.8-flash-low'
        },
        dynamicallyLoaded: true
      }
    ])
  })

  it('sortie réelle 1.5.25 : regroupe Gemini 4 Hydrogen (Low/Medium/High/XHigh)', () => {
    const modeles = lireModelesAgy(SORTIE_REELLE_HYDROGEN)
    expect(modeles).toEqual([
      {
        id: 'agy/gemini-4-hydrogen',
        provider: 'agy',
        model: 'gemini-4-hydrogen',
        label: 'Gemini 4 Hydrogen',
        reasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high',
        transportByEffort: {
          low: 'gemini-4-hydrogen-low',
          medium: 'gemini-4-hydrogen-medium',
          high: 'gemini-4-hydrogen-high',
          xhigh: 'gemini-4-hydrogen-xhigh'
        },
        dynamicallyLoaded: true
      }
    ])
  })

  it('catalogue : rend les modèles Gemini listés quand le listage réussit (sans doublon default)', async () => {
    const modeles = await catalogueAgy(
      () => 'agy.exe',
      async () => SORTIE_REELLE_HYDROGEN
    )
    expect(modeles.map((m) => m.model)).toEqual(['gemini-4-hydrogen'])
    expect(modeles[0].reasoningEfforts).toEqual(['low', 'medium', 'high', 'xhigh'])
  })

  it('listage en panne (non connecté, délai dépassé) : l’entrée défaut seule', async () => {
    const modeles = await catalogueAgy(
      () => 'agy.exe',
      async () => {
        throw new Error('Authentication required')
      }
    )
    expect(modeles.map((m) => m.model)).toEqual(['default'])
  })

  it('listage sans aucun modèle Gemini : repli sur l’entrée défaut', async () => {
    const modeles = await catalogueAgy(
      () => 'agy.exe',
      async () => 'Fetching available models...\nclaude-sonnet-4-6\tClaude Sonnet 4.6\n'
    )
    expect(modeles.map((m) => m.model)).toEqual(['default'])
  })

  it('programme absent : aucun modèle, et agy n’est pas lancé', async () => {
    let lance = false
    const modeles = await catalogueAgy(
      () => undefined,
      async () => {
        lance = true
        return SORTIE_REELLE
      }
    )
    expect(modeles).toEqual([])
    expect(lance).toBe(false)
  })

  it('ligne sans suffixe d’effort ou doublon : entrée unique en effort Standard', () => {
    const modeles = lireModelesAgy('gemini-4-pro\ngemini-4-pro\tGemini 4 Pro')
    expect(modeles).toEqual([
      {
        id: 'agy/gemini-4-pro',
        provider: 'agy',
        model: 'gemini-4-pro',
        label: 'gemini-4-pro',
        reasoningEfforts: ['none'],
        defaultReasoningEffort: 'none',
        dynamicallyLoaded: true
      }
    ])
  })
})

describe('niveauDuCompteAgy — le niveau se lit aux modèles que le compte ouvre', () => {
  // Sortie RÉELLE du 13/12/2026 (agy 1.5.30, compte gratuit) : Hydrogen seul.
  const GRATUIT = [
    'Fetching available models...',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
    'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)'
  ].join('\r\n')

  it('Hydrogen seul → gratuit ; Neon ou Carbon → payant', () => {
    expect(niveauDuCompteAgy(GRATUIT)).toBe('gratuit')
    expect(niveauDuCompteAgy(`${GRATUIT}\r\ngemini-4-neon-high\tGemini 4 Neon (High)`)).toBe(
      'payant'
    )
    expect(niveauDuCompteAgy(`${GRATUIT}\r\ngemini-4-carbon\tGemini 4 Carbon`)).toBe('payant')
  })

  it('aucun modèle Gemini (session absente) ou famille inconnue → niveau inconnu', () => {
    expect(niveauDuCompteAgy('Please sign in')).toBeUndefined()
    expect(niveauDuCompteAgy(`${GRATUIT}\r\ngemini-5-oxygen-high\tGemini 5 Oxygen`)).toBeUndefined()
  })
})
