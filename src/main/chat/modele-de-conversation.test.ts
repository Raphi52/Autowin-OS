import { describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ImportedModel } from '../modeles/models'
import { ConversationStore } from '../store/conversations'
import {
  attendreEcrituresConversations,
  loadConversations,
  persistConversations
} from '../store/conversations-disk'
import {
  modeleDuTour,
  modeleSousAgentsDuTour,
  validerModeleDeConversation
} from './modele-de-conversation'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

/**
 * LE MODÈLE APPARTIENT À LA CONVERSATION (2026-10-11).
 *
 * Trois exigences : le store le MÉMORISE (et l'oublie proprement), le choix est VALIDÉ contre le
 * catalogue, et le lancement d'un tour l'APPLIQUE — sans ce dernier point le choix serait un décor.
 */
const catalogue: ImportedModel[] = [
  {
    id: 'claude/claude-opus-5-5',
    provider: 'claude',
    model: 'claude-opus-5-5',
    label: 'Opus 5.5',
    reasoningEfforts: ['low', 'medium', 'high'],
    defaultReasoningEffort: 'high'
  },
  {
    id: 'codex/gpt-5.6-terra',
    provider: 'codex',
    model: 'gpt-5.6-terra',
    label: 'GPT-5.6 Terra',
    reasoningEfforts: ['low', 'high'],
    defaultReasoningEffort: 'high'
  }
]

describe('ConversationStore — modèle par conversation', () => {
  const clock = (): (() => number) => {
    let t = 1000
    return () => t++
  }

  it('mémorise le modèle choisi, et l’efface sur null', () => {
    const store = new ConversationStore(clock())
    const conv = store.create({ title: 'A', provider: 'claude' })
    const avant = store.get(conv.id)?.updatedAt

    const retenu = store.choisirModele(conv.id, {
      provider: 'codex',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'low'
    })
    expect(retenu?.modeleChoisi).toEqual({
      provider: 'codex',
      model: 'gpt-5.6-terra',
      reasoningEffort: 'low'
    })
    // Choisir un modèle n'est pas travailler : l'ordre de la liste ne bouge pas.
    expect(store.get(conv.id)?.updatedAt).toBe(avant)
    expect(store.choisirModele(conv.id, null)?.modeleChoisi).toBeUndefined()
    expect('modeleChoisi' in (store.get(conv.id) as object)).toBe(false)
  })

  it('persiste les deux choix dès la création, puis la modification et l’effacement séparés', async () => {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-modeles-'))
    try {
      const chemin = join(dossier, 'conversations.json')
      const store = new ConversationStore(clock())
      persistConversations(store, chemin)
      const modeleChoisi = { provider: 'codex', model: 'gpt-5.6-terra' }
      const modeleSousAgents = { provider: 'agy', model: 'gemini', reasoningEffort: 'high' }
      const { id, updatedAt } = store.create({
        title: 'Fil',
        provider: 'codex',
        modeleChoisi,
        modeleSousAgents
      })
      const relire = async () => {
        await attendreEcrituresConversations()
        return loadConversations(chemin).find((c) => c.id === id)
      }
      expect(await relire()).toMatchObject({ modeleChoisi, modeleSousAgents, updatedAt })
      expect(store.listSummaries()[0]).toMatchObject({ modeleChoisi, modeleSousAgents })
      store.choisirModeleSousAgents(id, { provider: ' claude ', model: ' opus ' })
      expect(await relire()).toMatchObject({
        modeleChoisi,
        modeleSousAgents: { provider: 'claude', model: 'opus' },
        updatedAt
      })
      store.choisirModeleSousAgents(id, null)
      const sansChoix = await relire()
      expect(sansChoix).toMatchObject({ modeleChoisi, updatedAt })
      expect(sansChoix).not.toHaveProperty('modeleSousAgents')
      expect(store.choisirModeleSousAgents('inconnu', modeleSousAgents)).toBeUndefined()
    } finally {
      await attendreEcrituresConversations()
      rmSync(dossier, { recursive: true })
    }
  })

  it('ne touche que la conversation nommée', () => {
    const store = new ConversationStore(clock())
    const a = store.create({ title: 'A', provider: 'claude' })
    const b = store.create({ title: 'B', provider: 'claude' })
    store.choisirModele(a.id, { provider: 'codex', model: 'gpt-5.6-terra' })
    expect(store.get(b.id)?.modeleChoisi).toBeUndefined()
  })

  it('rend undefined sur un id inconnu plutôt que de jeter', () => {
    const store = new ConversationStore(clock())
    expect(store.choisirModele('conv-inconnue', { provider: 'codex' })).toBeUndefined()
  })
})

describe('modeleDuTour', () => {
  it('sans choix propre, le tour suit le modèle par défaut', () => {
    expect(modeleDuTour(undefined, catalogue)).toEqual({ kind: 'defaut' })
  })

  it('un choix disponible part tel quel, effort compris', () => {
    expect(
      modeleDuTour({ provider: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'low' }, catalogue)
    ).toEqual({
      kind: 'choisi',
      binding: { provider: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'low' }
    })
  })

  it('un modèle retiré du catalogue est SIGNALÉ, pas avalé', () => {
    const verdict = modeleDuTour({ provider: 'codex', model: 'gpt-disparu' }, catalogue)
    expect(verdict.kind).toBe('indisponible')
    expect(verdict.kind === 'indisponible' && verdict.motif).toMatch(/gpt-disparu/)
  })

  it('un effort que le modèle ne sert pas est refusé', () => {
    expect(() =>
      validerModeleDeConversation(
        { provider: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'medium' },
        catalogue
      )
    ).toThrow(/Effort indisponible/)
  })
})

describe('modeleSousAgentsDuTour', () => {
  const modeleChoisi = { provider: 'codex', model: 'gpt-5.6-terra', reasoningEffort: 'low' }
  const modeleSousAgents = { provider: 'claude', model: 'claude-opus-5-5' }

  it('préfère le choix propre, puis le chat avec son effort, puis le réglage global', () => {
    expect(modeleSousAgentsDuTour({ modeleChoisi, modeleSousAgents }, catalogue)).toEqual({
      kind: 'choisi',
      binding: modeleSousAgents
    })
    expect(modeleSousAgentsDuTour({ modeleChoisi }, catalogue)).toEqual({
      kind: 'choisi',
      binding: modeleChoisi
    })
    expect(modeleSousAgentsDuTour({}, catalogue)).toEqual({ kind: 'defaut' })
    expect(modeleSousAgentsDuTour(undefined, catalogue)).toEqual({ kind: 'defaut' })
  })

  it('signale un modèle retiré même si le modèle du chat reste disponible', () => {
    const retire = { ...modeleSousAgents, model: 'retiré' }
    expect(modeleSousAgentsDuTour({ modeleChoisi, modeleSousAgents: retire }, catalogue))
      .toMatchObject({ kind: 'indisponible', voulu: retire, motif: expect.stringContaining('retiré') })
  })
})

describe('câblage', () => {
  const index = sourceProcessPrincipal()

  it('le lancement d’un tour applique le modèle de la conversation', () => {
    const wrapper = index.slice(index.indexOf('const tourCompteDesReception: typeof lancerTour'))
    // Jusqu'au VRAI départ du tour (le premier `lancerTour(...args)` est le cas sans conversation).
    const corps = wrapper.slice(0, wrapper.indexOf('await lancerTour(...args)'))
    expect(corps).toContain('modeleDuTour(')
    // Un modèle imposé par l'appelant (reprise d'un tour) prime sur le choix du fil.
    expect(corps).toMatch(/args\[3\] === undefined/)
  })
})
