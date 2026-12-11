import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ModeleAgy } from '../providers/agy-modeles'

let agyListing: ModeleAgy[] = []
vi.mock('../providers/agy-modeles', () => ({
  catalogueAgy: async () => agyListing
}))
vi.mock('../providers/codex-model-source', () => ({
  listCodexAppServerModels: async () => []
}))
vi.mock('../providers/grok-model-source', () => ({}))
vi.mock('../providers/grok-modeles', () => ({
  catalogueGrok: async () => []
}))

import { discoverImportedModels, loadCachedImportedModels } from './models'
import { resoudreSelectionAgy } from '../providers/agy'

const HYDROGEN: ModeleAgy = {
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

const DEFAUT: ModeleAgy = {
  id: 'agy/default',
  provider: 'agy',
  model: 'default',
  label: 'Gemini (agy, abonnement Google)',
  reasoningEfforts: ['none'],
  defaultReasoningEffort: 'none',
  dynamicallyLoaded: true
}

const dossiers: string[] = []
const cachePath = (): string => {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-catalogue-agy-'))
  dossiers.push(dossier)
  return join(dossier, 'model-catalog.json')
}
const sansService = (async () => {
  throw new Error('service local absent')
}) as unknown as typeof fetch
const claudeDuCli = (): string[] => ['claude-opus-5']

afterEach(() => {
  agyListing = []
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
})

describe('catalogue Google (agy) — mise en cache', () => {
  it('écrit le catalogue agy sur disque puis le relit si agy models échoue au tour suivant', async () => {
    const chemin = cachePath()
    agyListing = [HYDROGEN]

    const live = await discoverImportedModels(sansService, chemin, claudeDuCli, async () => [])
    expect(live.filter((m) => m.provider === 'agy').map((m) => m.id)).toEqual([
      'agy/gemini-4-hydrogen'
    ])
    expect(JSON.parse(readFileSync(chemin, 'utf8')).agy).toHaveLength(1)

    // `agy models` en panne → catalogueAgy retombe sur [default] ; le cache restitue Gemini 4 Hydrogen.
    agyListing = [DEFAUT]
    const repli = await discoverImportedModels(sansService, chemin, claudeDuCli, async () => [])
    expect(repli.filter((m) => m.provider === 'agy').map((m) => m.model)).toEqual([
      'gemini-4-hydrogen'
    ])
  })

  it('binaire agy absent : aucun modèle agy, même si un ancien cache en contient', async () => {
    const chemin = cachePath()
    agyListing = [HYDROGEN]
    await discoverImportedModels(sansService, chemin, claudeDuCli, async () => [])

    agyListing = []
    const sansCli = await discoverImportedModels(sansService, chemin, claudeDuCli, async () => [])
    expect(sansCli.filter((m) => m.provider === 'agy')).toEqual([])
  })

  it('démarrage : loadCachedImportedModels relit les modèles agy et leur table de transport', async () => {
    const chemin = cachePath()
    agyListing = [HYDROGEN]
    await discoverImportedModels(sansService, chemin, claudeDuCli, async () => [])

    const relus = loadCachedImportedModels(chemin)
    const google = relus.find((m) => m.id === 'agy/gemini-4-hydrogen')
    expect(google).toMatchObject({
      provider: 'agy',
      model: 'gemini-4-hydrogen',
      label: 'Gemini 4 Hydrogen',
      reasoningEfforts: ['low', 'medium', 'high', 'xhigh']
    })
    expect(resoudreSelectionAgy('gemini-4-hydrogen', 'xhigh')).toEqual({
      model: 'gemini-4-hydrogen-xhigh',
      effort: undefined
    })
  })
})
