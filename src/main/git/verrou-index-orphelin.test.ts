import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGE_MINIMAL_VERROU_ORPHELIN_MS, leverVerrouIndexOrphelin } from './verrou-index-orphelin'

describe('leverVerrouIndexOrphelin', () => {
  let dossierGit: string
  let verrou: string
  const maintenant = Date.parse('2026-12-24T19:00:00Z')

  /** Pose un index.lock daté de `ilYaMs` avant `maintenant`. */
  function poserVerrou(contenu: string, ilYaMs: number): void {
    writeFileSync(verrou, contenu)
    const date = new Date(maintenant - ilYaMs)
    utimesSync(verrou, date, date)
  }

  beforeEach(() => {
    // Préfixe hors `autowin*` : le nettoyage des autres suites efface ces dossiers-là.
    dossierGit = mkdtempSync(join(tmpdir(), 'verrou-index-orphelin-'))
    verrou = join(dossierGit, 'index.lock')
  })
  afterEach(() => rmSync(dossierGit, { recursive: true, force: true }))

  it('retire un verrou vide de trois jours, comme celui du 2026-12-21', () => {
    poserVerrou('', 3 * 24 * 3600_000)
    const leve = leverVerrouIndexOrphelin(dossierGit, maintenant)
    expect(leve?.chemin).toBe(verrou)
    expect(leve?.date.getTime()).toBe(maintenant - 3 * 24 * 3600_000)
    expect(existsSync(verrou)).toBe(false)
  })

  it('laisse un verrou vide récent : une commande git peut encore le tenir', () => {
    poserVerrou('', AGE_MINIMAL_VERROU_ORPHELIN_MS - 60_000)
    expect(leverVerrouIndexOrphelin(dossierGit, maintenant)).toBeUndefined()
    expect(existsSync(verrou)).toBe(true)
  })

  it('laisse un vieux verrou qui porte du contenu, comme celui que pose l’app', () => {
    poserVerrou('{"owner":"autowin-compensation"}', 3 * 24 * 3600_000)
    expect(leverVerrouIndexOrphelin(dossierGit, maintenant)).toBeUndefined()
    expect(existsSync(verrou)).toBe(true)
  })

  it('ne fait rien sans verrou', () => {
    expect(leverVerrouIndexOrphelin(dossierGit, maintenant)).toBeUndefined()
  })
})
