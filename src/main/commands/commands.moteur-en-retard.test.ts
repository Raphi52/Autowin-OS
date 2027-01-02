import { describe, expect, it } from 'vitest'
import { AppCommandBus } from './commands'

/*
 * 02/01/2027 : l'app, ouverte depuis 24 h sans un seul repos, tournait sans 36 corrections déjà dans
 * `main`. Les agents rouvraient l'enquête sur des défauts corrigés, et promettaient « au prochain repos ».
 */
const HEURE = 60 * 60_000

function busAvec(attente: { demarreLe: number; attendDepuis: number } | null): AppCommandBus {
  const bus = new AppCommandBus(
    {
      executionWorkspace: process.cwd(),
      conversations: { listResumes: () => [] },
      registry: { ids: () => ['claude'] },
      roles: { all: () => ({}), getBinding: () => undefined },
      runsWithGate: async () => [],
      budget: () => ({ pricedSpendUsd: 0 }),
      getWorktreeActivity: () => [],
      travauxNonPubliesBornes: () => []
    } as unknown as ConstructorParameters<typeof AppCommandBus>[0],
    () => undefined
  )
  bus.relanceEnAttente = () => attente
  return bus
}

describe('état du tour — app en retard sur son code', () => {
  it('une relance retenue depuis des heures se dit à l’agent, avec la date à donner à git', async () => {
    const demarreLe = Date.now() - 24 * HEURE
    const etat = await busAvec({
      demarreLe,
      attendDepuis: Date.now() - 23.2 * HEURE
    }).snapshotForPrompt()
    expect(etat.appEnRetard?.demarreeLe).toBe(new Date(demarreLe).toISOString())
    expect(etat.appEnRetard?.attendDepuisHeures).toBe(23)
    expect(etat.appEnRetard?.consigne).toContain('git log --since')
  })

  it('se tait sans relance en attente, ou tant qu’elle attend depuis moins d’une heure', async () => {
    const recente = { demarreLe: Date.now() - 24 * HEURE, attendDepuis: Date.now() - HEURE / 2 }
    expect('appEnRetard' in (await busAvec(null).snapshotForPrompt())).toBe(false)
    expect('appEnRetard' in (await busAvec(recente).snapshotForPrompt())).toBe(false)
  })
})
