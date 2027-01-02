import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { AGE_MAX_D_UN_VERT_MS } from '../verify/passages-de-controle'
import type { AppCommandBus } from './commands'
import { verifierAvantPublication } from './verification-avant-publication'

const arbre = vi.hoisted(() => ({ lire: vi.fn<(copie: string) => Promise<string>>() }))
vi.mock('../orchestration/garder-un-essai', async (original) => ({
  ...(await original<object>()),
  arbreDeLaCopie: arbre.lire
}))
vi.mock('../git/git-read-main', () => ({ readTestsCitant: async () => [] }))

const dossiers: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const d of dossiers.splice(0)) supprimerArbre(d)
})

/** Un projet sans vitest : sa suite entière est son seul contrôle. */
function copie(): string {
  const repo = mkdtempSync(join(tmpdir(), 'autowin-deja-verte-'))
  dossiers.push(repo)
  mkdirSync(join(repo, 'scripts'))
  writeFileSync(join(repo, 'package.json'), '{"scripts":{"test":"node lancer-tests.js"}}')
  writeFileSync(join(repo, 'scripts', 'jeu.gd'), 'extends Node\n')
  return repo
}

function banc(exitCode = 0) {
  const mesurerAvecRapport = vi.fn(async () => ({
    allowed: true,
    ok: exitCode === 0,
    exitCode,
    command: 'npm test',
    output: ''
  }))
  const bus = { mesurerAvecRapport } as unknown as AppCommandBus
  return {
    joues: () => mesurerAvecRapport.mock.calls.length,
    controler: () => verifierAvantPublication(bus, copie(), ['scripts/jeu.gd'])
  }
}

describe('la suite entière d’un projet, déjà verte sur le même contenu', () => {
  it('l’envoi qui suit l’entrée ne la rejoue pas, et rend le même vert', async () => {
    arbre.lire.mockResolvedValue('arbre-entre')
    const { joues, controler } = banc()
    const entree = await controler()
    const envoi = await controler()
    expect(entree).toMatchObject({ statut: 'vert', suiteDuProjet: true })
    expect(envoi).toEqual(entree)
    expect(joues()).toBe(1)
  })

  it('un autre contenu la rejoue', async () => {
    const { joues, controler } = banc()
    arbre.lire.mockResolvedValue('arbre-a')
    await controler()
    arbre.lire.mockResolvedValue('arbre-b')
    await controler()
    expect(joues()).toBe(2)
  })

  it('un rouge se rejoue toujours', async () => {
    arbre.lire.mockResolvedValue('arbre-rouge')
    const { joues, controler } = banc(1)
    await controler()
    expect(await controler()).toMatchObject({ statut: 'echec' })
    expect(joues()).toBe(2)
  })

  it('un contenu changé pendant la suite, ou illisible, n’est pas retenu', async () => {
    const { joues, controler } = banc()
    arbre.lire.mockResolvedValueOnce('avant').mockResolvedValueOnce('apres')
    await controler()
    arbre.lire.mockResolvedValue('avant')
    await controler()
    expect(joues()).toBe(2)
    arbre.lire.mockRejectedValue(new Error('pas un dépôt'))
    await controler()
    await controler()
    expect(joues()).toBe(4)
  })

  it('un vert trop ancien ne compte plus', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    arbre.lire.mockResolvedValue('arbre-ancien')
    const { joues, controler } = banc()
    await controler()
    vi.setSystemTime(Date.now() + AGE_MAX_D_UN_VERT_MS + 1)
    await controler()
    expect(joues()).toBe(2)
  })
})
