// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useSkillsEtDepot, useSuggestionsDAccueil } from './chat-view-suggestions'
import type { Msg } from './chat-view-types'
import { monterCrochet, poserPont, suites } from './chat-view-ctx.test-helpers'

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).api
})
const humain = (content: string): Msg => ({ role: 'user', content }) as Msg

describe('les commandes et le dépôt', () => {
  async function lire(api?: Record<string, unknown>): Promise<ReturnType<typeof useSkillsEtDepot>> {
    if (api) poserPont(api)
    const messages: Msg[] = []
    const { lire: rendu, demonter } = monterCrochet(() => useSkillsEtDepot({ messages }))
    await act(suites)
    const vu = rendu()
    demonter()
    return vu
  }

  it('un dossier sans git le dit, avec son chemin', async () => {
    const vu = await lire({
      executionWorkspace: async () => ({ isGitRepo: false, path: 'D:/notes' })
    })
    expect([vu.depotPresent, vu.dossierParDefaut]).toEqual([false, 'D:/notes'])
  })

  it.each([
    ['illisible', { executionWorkspace: () => Promise.reject(new Error('disque')) }],
    ['sans chemin', { executionWorkspace: async () => ({ isGitRepo: true }) }],
    ['sans pont', undefined]
  ])('un dossier %s garde le comportement habituel', async (_cas, api) => {
    const vu = await lire(api)
    expect([vu.depotPresent, vu.dossierParDefaut]).toEqual([true, ''])
    expect(vu.skillCommands).toEqual([])
  })
})

describe('les mentions et l’accueil', () => {
  const lire = (
    messages: Msg[],
    brouillonPresent = false
  ): ReturnType<typeof useSuggestionsDAccueil> => {
    const ctx = { attachments: [], brouillonPresent, langue: 'fr' as const, messages, runs: [] }
    const { lire: rendu, demonter } = monterCrochet(() => useSuggestionsDAccueil(ctx))
    const vu = rendu()
    demonter()
    return vu
  }

  it('propose les fichiers cités par l’utilisateur dans ses six derniers messages', () => {
    const fil = [1, 2, 3, 4, 5, 6, 7].map((n) => humain(`regarde src/f${n}.ts`))
    fil.push({ role: 'assistant', content: 'lu src/agent.ts' } as unknown as Msg)
    const vu = lire(fil)
    expect(vu.mentionSources.files.map((f) => f.id).sort()).toEqual(
      [2, 3, 4, 5, 6, 7].map((n) => `src/f${n}.ts`)
    )
    expect(vu.mentionSourcesRef.current).toBe(vu.mentionSources)
  })

  it('un brouillon laissé change les phrases proposées', () => {
    const sans = lire([]).phrasesAccueil
    const avec = lire([], true).phrasesAccueil
    expect(sans.length).toBeGreaterThan(0)
    expect(avec).not.toEqual(sans)
  })
})
