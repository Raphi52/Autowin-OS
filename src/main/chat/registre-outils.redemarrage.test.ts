import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AppCommandBus } from '../commands/commands'
import { listNativeRegistry, setNativeEnablement } from '../app/native-registry'
import { amorcerRegistreOutils } from './registre-outils'
import {
  appels,
  appelUnique,
  auChargement,
  lireLeCode
} from '../app/structure-du-code.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * UN OUTIL COUPÉ À L'ÉCRAN DOIT LE RESTER APRÈS UN REDÉMARRAGE.
 *
 * L'interrupteur vit dans l'écran « Skills · Hooks · Gates · Mods · Tools » (CapabilitiesView) et
 * s'enregistre dans le registre natif. Au démarrage, `index.ts` construit le bus avec un filtre qui
 * LIT ce registre, puis ré-amorce le registre. Ce fichier rejoue ce démarrage sur un registre jetable.
 */
function demarrer(base: string): AppCommandBus {
  // Même lecture que `capabilityEnabled('tools', name)` (capability-controls.ts), registre jetable.
  const interrupteur = (name: string): boolean | undefined =>
    listNativeRegistry('tools', base).find((item) => item.id === name)?.enabled
  // Même filtre que index.ts : seul un interrupteur explicitement coupé retire l'outil.
  const bus = new AppCommandBus(
    {} as never,
    () => {},
    undefined,
    (name) => interrupteur(name) !== false
  )
  // Amorçage : la MÊME fonction que index.ts (le garde en bas de fichier le tient).
  amorcerRegistreOutils(base)
  return bus
}

describe('registre des outils : un interrupteur survit au redémarrage', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'registre-outils-'))
  })
  afterEach(() => supprimerArbre(base))

  it('un outil coupé reste coupé ET listé à chaque redémarrage', () => {
    demarrer(base)
    // L'utilisateur coupe `verify` à l'écran.
    setNativeEnablement('tools', 'verify', false, base)

    const etats = [1, 2, 3].map((demarrage) => {
      const bus = demarrer(base)
      const ligne = listNativeRegistry('tools', base).find((item) => item.id === 'verify')
      return {
        demarrage,
        listeALEcran: ligne !== undefined,
        coupe: ligne?.enabled === false,
        offertAuxAgents: bus.catalog().some((command) => command.name === 'verify')
      }
    })
    expect(etats).toEqual(
      [1, 2, 3].map((demarrage) => ({
        demarrage,
        listeALEcran: true,
        coupe: true,
        offertAuxAgents: false
      }))
    )
  })

  it('un outil coupé puis rallumé est de nouveau offert au démarrage suivant', () => {
    demarrer(base)
    setNativeEnablement('tools', 'verify', false, base)
    demarrer(base)
    // L'écran rallume par `setCapabilityEnabled`, qui REFUSE un id absent du registre
    // (« Capacité inconnue », capability-controls.ts) : la ligne doit donc encore exister.
    expect(listNativeRegistry('tools', base).map((item) => item.id)).toContain('verify')
    setNativeEnablement('tools', 'verify', true, base)
    const offerts = demarrer(base)
      .catalog()
      .map((command) => command.name)
    expect(offerts).toContain('verify')
  })

  it('index.ts amorce par amorcerRegistreOutils, jamais depuis bus.catalog() filtré', () => {
    const index = lireLeCode('src/main/index.ts')
    const amorce = appelUnique(index, 'amorcerRegistreOutils')
    expect(auChargement(amorce)).toBe(true)
    // Un dossier en argument amorcerait un autre registre que celui de l'écran.
    expect(amorce.arguments).toHaveLength(0)
    expect(appels(index, 'seedRegistrySnapshot')).toEqual([])
  })
})
