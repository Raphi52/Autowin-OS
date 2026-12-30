import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { CostAggregator } from './cost'

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})
const base = { provider: 'claude', inputTokens: 1, outputTokens: 1 }

describe('CostAggregator : bornes et valeurs absentes', () => {
  it('un plafond de zéro ne divise pas par zéro et n’alerte pas', () => {
    const relevé = new CostAggregator(0)
    relevé.add({ ...base, costUsd: 3 })
    expect(relevé.budgetStatus()).toMatchObject({ budgetUsd: 0, ratio: 0, alert: false })
  })

  it('le même numéro de tour dans deux fils compte deux tours, sans fil il reste à part', () => {
    const relevé = new CostAggregator(10)
    relevé.add({ ...base, costUsd: 1, conversationId: 'conv-1', turnId: 't' })
    relevé.add({ ...base, costUsd: 1, conversationId: 'conv-1', turnId: 't' })
    relevé.add({ ...base, costUsd: 1, conversationId: 'conv-2', turnId: 't' })
    relevé.add({ ...base, costUsd: 1, turnId: 't' })
    expect(relevé.budgetStatus().turns).toBe(3)
  })

  it('une ligne relue au fournisseur ou au modèle vide est écartée, les voisines restent', () => {
    const dossier = mkdtempSync(join(tmpdir(), 'cost-trous-'))
    dossiers.push(dossier)
    const fichier = join(dossier, 'cost.jsonl')
    writeFileSync(
      fichier,
      [
        { ...base, costUsd: 1 },
        { ...base, costUsd: 10, provider: '' },
        { ...base, costUsd: 100, model: '' },
        { ...base, costUsd: 1000, model: 'opus' }
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n'
    )
    expect(new CostAggregator(undefined, fichier).totalUsd()).toBe(1001)
  })

  it('un appel repris dont une ligne n’a pas de prix garde un total chiffrable', () => {
    const relevé = new CostAggregator()
    relevé.add({ ...base, appelId: 'a' })
    expect(relevé.totalDeAppel('a')).toMatchObject({ inputTokens: 1, costUsd: 0 })
    relevé.add({ ...base, appelId: 'a', costUsd: 2 })
    expect(relevé.totalDeAppel('a')).toMatchObject({ inputTokens: 2, costUsd: 2 })
    expect(relevé.totalDeAppel('b')).toBeUndefined()
  })
})

describe('CostAggregator : le registre part de lui-même sur le disque', () => {
  it('un tour ajouté s’écrit sans que personne ne demande la vidange', async () => {
    const dossier = mkdtempSync(join(tmpdir(), 'cost-trous-'))
    dossiers.push(dossier)
    const fichier = join(dossier, 'cost.jsonl')
    new CostAggregator(undefined, fichier).add({ ...base, costUsd: 2 })
    await attendreQue(() => existsSync(fichier) && readFileSync(fichier, 'utf8').endsWith('\n'))
    expect(new CostAggregator(undefined, fichier).totalUsd()).toBe(2)
  })

  // L'écriture finit en plusieurs pas : un tour peut tomber entre « plus rien à écrire » et « finie ».
  it.each([0, 1, 2, 3, 4, 5, 6])(
    'un tour arrivé %i pas après le départ d’une écriture part aussi, sans attendre le suivant',
    async (pas) => {
      const dossier = mkdtempSync(join(tmpdir(), 'cost-trous-'))
      dossiers.push(dossier)
      const fichier = join(dossier, 'cost.jsonl')
      const relevé = new CostAggregator(undefined, fichier)
      relevé.add({ ...base, costUsd: 1 })
      relevé.flushPersistSync()
      for (let i = 0; i < pas; i += 1) await Promise.resolve()
      relevé.add({ ...base, costUsd: 2 })
      await attendreQue(() => readFileSync(fichier, 'utf8').split('\n').length === 3)
      expect(new CostAggregator(undefined, fichier).totalUsd()).toBe(3)
    }
  )
})
