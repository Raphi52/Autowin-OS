// @vitest-environment happy-dom
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  apparenceReglageFile,
  ecrireApparenceReglee,
  lireApparenceReglee
} from '../../../main/profil/apparence-reglage'

/**
 * LE THÈME SURVIT À UN CHANGEMENT DE PORT : vrai fichier, vrai code des deux côtés ; seul le pont
 * Electron est remplacé. Changer d'adresse = un stockage local vide et une page neuve.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un choix gardé dans le seul stockage local, un démarrage
 * qui écrase le fichier par les valeurs par défaut, un fichier abîmé qui bloque l'ouverture.
 */
let racine: string

/** Ouvre l'interface comme `main.tsx` : page neuve, puis relecture du poste avant le premier rendu. */
async function ouvrir(
  adresse: 'meme-adresse' | 'autre-adresse'
): Promise<typeof import('./apparence')> {
  if (adresse === 'autre-adresse') localStorage.clear()
  vi.resetModules()
  const module = await import('./apparence')
  await module.restaurerApparence()
  return module
}

beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'apparence-poste-'))
  localStorage.clear()
  vi.stubGlobal('api', {
    lireApparence: async () => lireApparenceReglee({ racine }),
    ecrireApparence: async (a: unknown) => ecrireApparenceReglee(a, { racine })
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  rmSync(racine, { recursive: true, force: true })
})

const CHOIX = { panneaux: 'clair', icones: 'vitrail', taille: 85 } as const

describe('le thème et l’apparence passent de 5173 à 5174', () => {
  it('garde thème, fond, panneaux, icônes et taille', async () => {
    const sur5173 = await ouvrir('meme-adresse')
    sur5173.choisirApparence({ ...CHOIX, fond: 'quartier' })
    sur5173.choisirTheme('nier-automata')
    const avant = sur5173.etatApparence()

    const sur5174 = await ouvrir('autre-adresse')
    expect(sur5174.etatApparence()).toEqual(avant)
    expect(avant).toMatchObject({ ...CHOIX, fond: 'quartier', theme: 'nier-automata' })
  })

  it('le fichier l’emporte sur un ancien choix resté à cette adresse', async () => {
    ;(await ouvrir('meme-adresse')).choisirTheme('enseignes')
    localStorage.setItem('autowin-theme-mode.v1', 'clair')
    expect((await ouvrir('meme-adresse')).etatApparence().theme).toBe('enseignes')
  })

  it('reprend dans le fichier un choix fait avant qu’il existe', async () => {
    localStorage.setItem('autowin-theme-mode.v1', 'clair')
    await ouvrir('meme-adresse')
    expect((await ouvrir('autre-adresse')).etatApparence().theme).toBe('clair')
  })

  it('n’enregistre pas les valeurs par défaut que personne n’a choisies', async () => {
    await ouvrir('autre-adresse')
    expect(lireApparenceReglee({ racine })).toBeNull()
  })

  it('s’ouvre quand même avec un fichier abîmé, un moteur en panne ou sans pont', async () => {
    writeFileSync(apparenceReglageFile({ racine }), '{"theme":')
    expect((await ouvrir('autre-adresse')).etatApparence().theme).toBe('nebuleuse-verre')

    vi.spyOn(console, 'warn').mockImplementation(() => {})
    localStorage.setItem('autowin-theme-mode.v1', 'clair')
    vi.stubGlobal('api', { lireApparence: () => Promise.reject(new Error('panne')) })
    expect((await ouvrir('meme-adresse')).etatApparence().theme).toBe('clair')
    vi.stubGlobal('api', undefined)
    expect((await ouvrir('meme-adresse')).etatApparence().theme).toBe('clair')
  })

  it('refuse une donnée abîmée sans toucher au choix enregistré', () => {
    const bon = {
      theme: 'clair',
      fond: 'bouquet',
      panneaux: 'fond',
      icones: 'autowin',
      taille: 100
    }
    ecrireApparenceReglee(bon, { racine })
    expect(() => ecrireApparenceReglee({ ...bon, theme: '../x' }, { racine })).toThrow()
    expect(lireApparenceReglee({ racine })).toEqual(bon)
  })
})
