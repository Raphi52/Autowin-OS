import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { VilleDuPoste } from '../../shared/ville'
import { creerVilleGardee, FICHIER_DE_LA_VILLE } from './ville-gardee'

let racine: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aw-ville-gardee-'))
})
afterEach(() => rmSync(racine, { recursive: true, force: true }))

const ville = (nom: string): VilleDuPoste => ({
  projets: [{ cle: 'p', nom, demandes: [] }],
  fils: {}
})
const fichier = (): string => join(racine, FICHIER_DE_LA_VILLE)

describe('la dernière ville gardée', () => {
  it('se relit après un redémarrage, la plus récente, sans fichier provisoire oublié', async () => {
    const gardee = creerVilleGardee({ racine })
    await Promise.all([gardee.retenir(ville('Un')), gardee.retenir(ville('Deux'))])
    expect(await creerVilleGardee({ racine }).lire()).toEqual(ville('Deux'))
    expect(readdirSync(racine)).toEqual([FICHIER_DE_LA_VILLE])
  })

  it('ne réécrit pas une ville inchangée', async () => {
    const gardee = creerVilleGardee({ racine })
    await gardee.retenir(ville('Un'))
    writeFileSync(fichier(), 'témoin')
    await gardee.retenir(ville('Un'))
    expect(readFileSync(fichier(), 'utf8')).toBe('témoin')
    await gardee.retenir(ville('Deux'))
    expect(await gardee.lire()).toEqual(ville('Deux'))
  })

  it('absente, coupée ou d’une autre forme : aucune, sans erreur', async () => {
    const { lire } = creerVilleGardee({ racine })
    expect(await lire()).toBeNull()
    for (const brut of [
      '{"forme":1,"vil',
      'null',
      JSON.stringify({ forme: 0, ville: ville('Un') }),
      JSON.stringify({ forme: 1, ville: { projets: [{ cle: 'p' }], fils: {} } })
    ]) {
      writeFileSync(fichier(), brut)
      expect(await lire()).toBeNull()
    }
  })

  it('un disque qui refuse n’empêche rien', async () => {
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await creerVilleGardee({ racine: join(racine, 'absent') }).retenir(ville('Un'))
    expect(avertir).toHaveBeenCalledOnce()
    avertir.mockRestore()
  })
})
