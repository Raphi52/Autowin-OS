import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { appelUnique, auChargement, lireLeCode } from '../app/structure-du-code.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { couperMiseAJourSpontaneeAgy, mettreAJourAgyCli } from './agy-cli-update'

/**
 * Cas réel du 2026-12-16 : toutes les 15 min, `agy usage --json` (la jauge de quota) lançait de
 * lui-même `agy --bg-updater`, détaché donc sans console, qui lançait `agy --version` : Windows
 * ouvrait une fenêtre de terminal sur l'écran pendant 0,4 s.
 */
describe('mise à jour du CLI Gemini (agy) sans fenêtre', () => {
  const dossiers: string[] = []
  const marqueur = (): string => {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-agy-update-'))
    dossiers.push(dossier)
    return join(dossier, 'agy-cli-update.json')
  }
  afterEach(() => {
    for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
  })

  it('coupe la mise à jour spontanée avec la seule valeur qu’agy reconnaît, et les enfants en héritent', () => {
    // Sous l'exécutable de l'app, sans ce réglage, `-p` ouvrirait une fenêtre Electron.
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    couperMiseAJourSpontaneeAgy(env)

    // `1` est IGNORÉ par agy 1.5.32 (fenêtre revenue pendant la mesure) : seul `true` coupe.
    const vuParLEnfant = execFileSync(
      process.execPath,
      ['-p', 'process.env.AGY_CLI_DISABLE_AUTO_UPDATE'],
      { env, encoding: 'utf8', windowsHide: true }
    )
    expect(vuParLEnfant.trim()).toBe('true')
  })

  it('met agy à jour elle-même, console masquée, et rend son dernier message', async () => {
    const executer = vi.fn(async () => ({
      stdout: 'Checking for updates...\nYou are already on the latest version.\n',
      stderr: ''
    }))
    const chemin = marqueur()

    const resultat = await mettreAJourAgyCli(chemin, { executer, bin: () => 'agy.exe', now: 1_000 })

    expect(executer).toHaveBeenCalledWith(
      'agy.exe',
      ['update'],
      expect.objectContaining({ windowsHide: true })
    )
    expect(resultat).toEqual({
      outcome: 'updated',
      detail: 'You are already on the latest version.'
    })
    expect(JSON.parse(readFileSync(chemin, 'utf8'))).toEqual({ attemptedAt: 1_000 })
  })

  it('ne relance rien dans la fenêtre, ni sans agy installé', async () => {
    const executer = vi.fn(async () => ({ stdout: 'ok', stderr: '' }))
    const chemin = marqueur()
    const bin = (): string => 'agy.exe'

    await mettreAJourAgyCli(chemin, { executer, bin, now: 1_000, windowMs: 10_000 })
    const dansLaFenetre = await mettreAJourAgyCli(chemin, {
      executer,
      bin,
      now: 5_000,
      windowMs: 10_000
    })
    const sansAgy = await mettreAJourAgyCli(marqueur(), { executer, bin: () => undefined })

    expect(dansLaFenetre).toEqual({ outcome: 'skipped' })
    expect(sansAgy).toEqual({ outcome: 'skipped' })
    expect(executer).toHaveBeenCalledTimes(1)
  })

  it('un échec est nommé, jamais une exception au démarrage', async () => {
    const executer = vi.fn(async () => {
      throw new Error('hors ligne')
    })

    await expect(
      mettreAJourAgyCli(marqueur(), { executer, bin: () => 'agy.exe' })
    ).resolves.toEqual({ outcome: 'failed', detail: 'hors ligne' })
  })

  it('l’app la coupe au chargement, AVANT de construire ce qui lance agy, et la fait à sa place', () => {
    const index = lireLeCode('src/main/index.ts')
    const coupure = appelUnique(index, 'couperMiseAJourSpontaneeAgy')
    const app = appelUnique(index, 'AutowinOS')
    const relais = appelUnique(index, 'mettreAJourAgyCli')
    for (const appel of [coupure, app, relais]) expect(auChargement(appel)).toBe(true)
    expect(coupure.pos).toBeLessThan(app.pos)
  })
})
