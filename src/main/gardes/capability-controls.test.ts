import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seedRegistrySnapshot } from '../app/native-registry'

// On teste la couche capability-controls contre un registre natif LOCAL (aucun sous-processus).

describe('capability-controls (source locale générique, sans Native)', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'capctl-'))
    // Le fixture passe par le même writer versionné que l'application : écrire à la main l'ancien
    // format partiel transformerait ce test de diff en test involontaire de migration legacy.
    seedRegistrySnapshot(
      {
        tools: [
          { id: 'alpha', label: 'alpha', description: '', enabled: true, mutable: true },
          { id: 'beta', label: 'beta', description: '', enabled: false, mutable: true },
          { id: 'gamma', label: 'gamma', description: '', enabled: false, mutable: true }
        ]
      },
      base
    )
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('le registre natif applique une sélection cible par diff', async () => {
    const { setNativeEnablement, listNativeRegistry } = await import('../app/native-registry')
    const target = new Set(['beta', 'gamma'])
    for (const item of listNativeRegistry('tools', base)) {
      if (item.enabled !== target.has(item.id))
        setNativeEnablement('tools', item.id, target.has(item.id), base)
    }
    const after = listNativeRegistry('tools', base)
    expect(after.find((i) => i.id === 'alpha')?.enabled).toBe(false)
    expect(after.find((i) => i.id === 'beta')?.enabled).toBe(true)
    expect(after.find((i) => i.id === 'gamma')?.enabled).toBe(true)
  })

  it.each([
    ['inconnu', 'outil-que-personne-n-a-declare', /inconnue.*outil-que-personne/],
    ['au nom invalide', 'nom avec espaces', /invalide.*nom avec espaces/]
  ])('refuse un élément %s : il le dit et n’enregistre rien', async (_cas, id, motif) => {
    const { capabilityEnabled, setCapabilityEnabled } = await import('./capability-controls')
    await expect(setCapabilityEnabled('tools', id, true)).rejects.toThrow(motif)
    expect(capabilityEnabled('tools', id)).toBeUndefined()
  })

  it('listCapabilities délègue au registre natif (skills scannés du disque)', async () => {
    const { listCapabilities } = await import('./capability-controls')
    const skills = await listCapabilities('skills')
    expect(Array.isArray(skills)).toBe(true) // pas de throw, source locale
  })
})
