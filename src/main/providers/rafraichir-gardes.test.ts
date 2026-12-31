import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import { appelUnique, lireLeCode, nomDe, option } from '../app/structure-du-code.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { NOM_SCRIPT_GARDE, rafraichirGardesDesAgents } from './rafraichir-gardes'

/**
 * Mesuré le 2026-10-01 : l'agent, lancé à 12:45 et vivant après le
 * redémarrage de 12:54, gardait l'ANCIENNE garde Python — son script de hook est écrit à son
 * lancement et jamais réécrit.
 */
const racines: string[] = []
afterEach(async () => {
  for (const r of racines.splice(0)) await supprimerArbre(r)
})
const racine = (): string => {
  const r = mkdtempSync(join(tmpdir(), 'autowin-rafraichir-'))
  racines.push(r)
  return r
}
const reglages = (r: string, nom: string, script?: string, ageMs = 0): string => {
  const d = join(r, nom)
  mkdirSync(d)
  if (script !== undefined) writeFileSync(join(d, NOM_SCRIPT_GARDE), script, 'utf8')
  if (ageMs) {
    const t = (Date.now() - ageMs) / 1000
    utimesSync(d, t, t)
  }
  return d
}

describe('rafraichirGardesDesAgents', () => {
  it('remplace le script d’un agent encore vivant par la garde courante', async () => {
    const r = racine()
    const d = reglages(r, 'autowin-os-settings-vivant', 'ancienne garde')
    const res = await rafraichirGardesDesAgents({ racine: r, script: 'garde courante' })
    expect(res.rafraichis).toEqual(['autowin-os-settings-vivant'])
    expect(readFileSync(join(d, NOM_SCRIPT_GARDE), 'utf8')).toBe('garde courante')
    // Aucun fichier provisoire ne reste derrière le renommage.
    expect(readdirSync(d)).toEqual([NOM_SCRIPT_GARDE])
  })

  it('ne touche ni un dossier de plus de 24 h, ni un dossier tiers, ni un dossier sans script', async () => {
    const r = racine()
    const vieux = reglages(r, 'autowin-os-settings-vieux', 'ancienne', 25 * 3_600_000)
    const tiers = reglages(r, 'autre-outil-settings-x', 'ancienne')
    reglages(r, 'autowin-os-settings-vide')
    const res = await rafraichirGardesDesAgents({ racine: r, script: 'courante' })
    expect(res).toEqual({ rafraichis: [], aJour: [], echecs: [] })
    expect(readFileSync(join(vieux, NOM_SCRIPT_GARDE), 'utf8')).toBe('ancienne')
    expect(readFileSync(join(tiers, NOM_SCRIPT_GARDE), 'utf8')).toBe('ancienne')
  })

  /*
   * Mesuré le 2026-10-01 : remplacer le script (fichier provisoire puis renommage) remet à l'heure la
   * date du DOSSIER. Or `balayerTemporairesOrphelins` ne supprime qu'un dossier de plus de 24 h, sur
   * cette même date : un dossier d'agent mort, rafraîchi à chaque redémarrage, ne vieillissait jamais.
   */
  it('garde la date du dossier : le nettoyage des dossiers de plus de 24 h n’est pas repoussé', async () => {
    const r = racine()
    const d = reglages(r, 'autowin-os-settings-age', 'ancienne', 2 * 3_600_000)
    const avant = statSync(d).mtimeMs
    await rafraichirGardesDesAgents({ racine: r, script: 'courante' })
    expect(readFileSync(join(d, NOM_SCRIPT_GARDE), 'utf8')).toBe('courante')
    expect(Math.abs(statSync(d).mtimeMs - avant)).toBeLessThan(2_000)
  })

  it('un script déjà à jour n’est pas réécrit', async () => {
    const r = racine()
    reglages(r, 'autowin-os-settings-ok', 'courante')
    expect((await rafraichirGardesDesAgents({ racine: r, script: 'courante' })).aJour).toEqual([
      'autowin-os-settings-ok'
    ])
  })

  it('une racine illisible ne casse rien', async () => {
    expect(
      await rafraichirGardesDesAgents({ racine: join(racine(), 'absente'), script: 'x' })
    ).toEqual({
      rafraichis: [],
      aJour: [],
      echecs: []
    })
  })

  // Le script écrit au lancement d'un agent : `src/main/providers/claude.controles-du-lancement.test.ts`.
  it('l’app redonne au démarrage la garde courante, dans le dossier où les agents ont leurs réglages', () => {
    const rafraichir = appelUnique(lireLeCode('src/main/index.ts'), 'rafraichirGardesDesAgents')
    const valeur = (nom: string): string => {
      const appel = option(rafraichir, nom)
      return appel && ts.isCallExpression(appel) ? nomDe(appel.expression) : 'aucun appel'
    }
    expect(valeur('script')).toBe('scriptDesGardesCourant')
    expect(valeur('racine')).toBe('tmpdir')
  })
})
