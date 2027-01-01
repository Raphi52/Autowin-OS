import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  appels,
  appelUnique,
  auChargement,
  chercher,
  lireLeCode,
  nomDonneA,
  option,
  seJoue
} from '../app/structure-du-code.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  basculerClaudeCli,
  emplacementNpm,
  imageEnCours,
  maybeUpdateClaudeCli,
  versionInstallee,
  versionPubliee
} from './claude-cli-update'

/**
 * Banc de la mise a jour du CLI Claude — la SOURCE de la liste de modeles. Cas reel du 2026-09-09 :
 * `claude-fable-5-1` n'apparaissait nulle part parce que le binaire installe (2.1.251) ne le
 * contenait pas ; `claude update` (2.1.266) l'a fait apparaitre.
 */
describe('mise a jour automatique du CLI Claude', () => {
  const dirs: string[] = []
  const stamp = (): string => {
    const dir = mkdtempSync(join(tmpdir(), 'autowin-cli-update-'))
    dirs.push(dir)
    return join(dir, 'claude-cli-update.json')
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) supprimerArbre(dir)
  })

  it('lance la mise a jour la premiere fois et rend son dernier message', async () => {
    const run = vi.fn(async () => ({
      code: 0,
      output: 'Checking for updates...\nSuccessfully updated from 2.1.251 to version 2.1.266\n'
    }))
    const path = stamp()

    const result = await maybeUpdateClaudeCli(path, { run, bin: 'claude', now: 1_000 })

    expect(run).toHaveBeenCalledTimes(1)
    expect(result).toEqual({
      outcome: 'updated',
      detail: 'Successfully updated from 2.1.251 to version 2.1.266'
    })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ attemptedAt: 1_000 })
  })

  it('ne relance rien tant que la fenetre n’est pas ecoulee', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const path = stamp()

    await maybeUpdateClaudeCli(path, { run, now: 1_000, windowMs: 10_000 })
    const second = await maybeUpdateClaudeCli(path, { run, now: 5_000, windowMs: 10_000 })
    const third = await maybeUpdateClaudeCli(path, { run, now: 20_000, windowMs: 10_000 })

    expect(second).toEqual({ outcome: 'skipped' })
    expect(third.outcome).toBe('updated')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('une mise a jour impossible est un ECHEC NOMME, jamais une exception qui casse le demarrage', async () => {
    const run = vi.fn(async () => {
      throw new Error('CLI introuvable')
    })

    const result = await maybeUpdateClaudeCli(stamp(), { run, now: 1 })

    expect(result).toEqual({ outcome: 'failed', detail: 'CLI introuvable' })
  })

  /*
   * Vécu le 2026-10-01 au redémarrage de 11:40 : « Update failed because claude.exe is in use » —
   * des agents survivants tournaient. Le marqueur, écrit AVANT la tentative, bloquait ensuite toute
   * nouvelle tentative pendant 12 h.
   */
  it('REPORTE sans rien lancer ni marquer tant que le binaire est en cours d’utilisation', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const path = stamp()

    const result = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 5,
      binaireEnUsage: async () => true
    })

    expect(run).not.toHaveBeenCalled()
    expect(result.outcome).toBe('postponed')
    // Aucun marqueur : la tentative suivante n'attend pas 12 h.
    expect(() => readFileSync(path, 'utf8')).toThrow()
    const ensuite = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 6,
      binaireEnUsage: async () => false
    })
    expect(ensuite.outcome).toBe('updated')
  })

  it('lit la sortie de tasklist : une ligne CSV de l’image = en cours ; le message « aucune tâche » = libre', () => {
    expect(
      imageEnCours(
        '"claude.exe","23836","","2","77 520 Ko"\r\n"claude.exe","14896","","2","1 Ko"',
        'claude.exe'
      )
    ).toBe(true)
    expect(
      imageEnCours(
        'Information : aucune tâche en service ne correspond aux critères spécifiés.',
        'claude.exe'
      )
    ).toBe(false)
    expect(imageEnCours('"autre.exe","1","","2","1 Ko"', 'claude.exe')).toBe(false)
  })

  /*
   * `index.ts` démarre l'application dès qu'on l'importe : son branchement se lit par sa structure.
   */
  const index = lireLeCode('src/main/index.ts')
  const controle = appelUnique(index, 'maybeUpdateClaudeCli')
  const tentative = nomDonneA(controle)
  const reprises = appels(index, 'setTimeout').filter(
    (minuterie) => minuterie.arguments?.[0]?.getText() === tentative
  )

  it('le démarrage branche la détection du binaire occupé et la lecture des versions', () => {
    expect(option(controle, 'binaireEnUsage')?.getText()).toBe('claudeExeEnCours')
    const versions = option(controle, 'versions')
    // Donnée telle quelle ou enveloppée : c'est la même lecture.
    const nomme = versions && ts.isIdentifier(versions) && versions.text === 'versionsDuCliClaude'
    expect(nomme || (versions && appels(versions, 'versionsDuCliClaude').length === 1)).toBe(true)
  })

  it('seul un report est retenté plus tard', () => {
    expect(reprises).toHaveLength(1)
    const joue = (outcome: string): boolean =>
      seJoue(reprises[0]!, index, { resultat: { outcome } })
    expect(joue('postponed')).toBe(true)
    for (const issue of ['updated', 'failed', 'skipped']) expect(joue(issue)).toBe(false)
  })

  /*
   * Vécu le 2026-11-09 : Fable 5.2 arrive avec le CLI 2.1.321, publié à 20:02. L'app redémarre à
   * 20:47, moins de 12 h après sa dernière tentative (2.1.319, vers 11:47) : rien n'est lancé, et
   * plus rien n'était reprogrammé. Le CLI n'est passé en 2.1.321 qu'au redémarrage de 01:15.
   */
  it('une version publiée jamais tentée passe la fenêtre de 12 h : la mise à jour part tout de suite', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'Successfully updated' }))
    const path = stamp()
    await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 1_000,
      windowMs: 10_000,
      versions: async () => ({ installee: '2.1.318', publiee: '2.1.319' })
    })

    const nouvelle = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 5_000,
      windowMs: 10_000,
      versions: async () => ({ installee: '2.1.319', publiee: '2.1.321' })
    })

    expect(nouvelle.outcome).toBe('updated')
    expect(run).toHaveBeenCalledTimes(2)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({
      attemptedAt: 5_000,
      publiee: '2.1.321'
    })
  })

  it('la même publication déjà tentée retombe sous la fenêtre : pas de relance en boucle', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'Claude Code is up to date (2.1.319)' }))
    const path = stamp()
    // Canal « stable » ou installation qui n'avance pas : le CLI reste en 2.1.319.
    const versions = async (): Promise<{ installee: string; publiee: string }> => ({
      installee: '2.1.319',
      publiee: '2.1.321'
    })

    await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 1_000,
      windowMs: 10_000,
      versions
    })
    const encore = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 5_000,
      windowMs: 10_000,
      versions
    })

    expect(encore).toEqual({ outcome: 'skipped' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('CLI déjà à la version publiée : rien n’est lancé ni marqué, même fenêtre écoulée', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const path = stamp()

    const result = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 1_000,
      versions: async () => ({ installee: '2.1.321', publiee: '2.1.321' })
    })

    expect(result).toEqual({ outcome: 'skipped' })
    expect(run).not.toHaveBeenCalled()
    expect(() => readFileSync(path, 'utf8')).toThrow()
  })

  it('versions illisibles (hors ligne, autre installation) : la fenêtre de 12 h décide, comme avant', async () => {
    const run = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const path = stamp()
    const versions = async (): Promise<{ installee?: string; publiee?: string }> => ({
      installee: '2.1.319'
    })

    await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 1_000,
      windowMs: 10_000,
      versions
    })
    const second = await maybeUpdateClaudeCli(path, {
      run,
      bin: 'C:/x/claude.exe',
      now: 5_000,
      windowMs: 10_000,
      versions: async () => {
        throw new Error('hors ligne')
      }
    })

    expect(second).toEqual({ outcome: 'skipped' })
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('lit la version installée dans le paquet npm qui porte le binaire, et rien d’autre', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autowin-cli-paquet-'))
    dirs.push(dir)
    const paquet = join(dir, 'claude-code')
    mkdirSync(join(paquet, 'bin'), { recursive: true })
    writeFileSync(
      join(paquet, 'package.json'),
      JSON.stringify({ name: '@anthropic-ai/claude-code', version: '2.1.321' })
    )
    const autre = join(dir, 'autre')
    mkdirSync(join(autre, 'bin'), { recursive: true })
    writeFileSync(
      join(autre, 'package.json'),
      JSON.stringify({ name: 'autowin-os', version: '1.0.0' })
    )

    expect(versionInstallee(join(paquet, 'bin', 'claude.exe'))).toBe('2.1.321')
    expect(versionInstallee(join(autre, 'bin', 'claude.exe'))).toBeUndefined()
    expect(versionInstallee(join(dir, 'absent', 'bin', 'claude.exe'))).toBeUndefined()
  })

  it('lit la version publiée sur le registre npm ; une erreur réseau rend « inconnue »', async () => {
    const fetchOk = vi.fn(async () => new Response(JSON.stringify({ version: '2.1.322' })))
    expect(await versionPubliee(fetchOk as unknown as typeof fetch)).toBe('2.1.322')
    expect(String((fetchOk.mock.calls[0] as unknown[])[0])).toBe(
      'https://registry.npmjs.org/@anthropic-ai/claude-code/latest'
    )

    const fetchKo = vi.fn(async () => {
      throw new Error('ENOTFOUND')
    })
    expect(await versionPubliee(fetchKo as unknown as typeof fetch)).toBeUndefined()
    const fetch404 = vi.fn(async () => new Response('', { status: 404 }))
    expect(await versionPubliee(fetch404 as unknown as typeof fetch)).toBeUndefined()
  })

  // Choix de l'utilisateur : une app restée ouverte ne revérifie pas.
  it('le contrôle part une fois au démarrage, sans aucune minuterie de fond', () => {
    const departs = appels(index, tentative)
    expect(departs).toHaveLength(1)
    expect(auChargement(departs[0]!)).toBe(true)
    const repetees = appels(index, 'setInterval').filter((minuterie) =>
      chercher(minuterie, ts.isIdentifier).some((nom) => nom.text === tentative)
    )
    expect(repetees).toEqual([])
  })
})

/**
 * LA MISE À JOUR PASSE MÊME QUAND claude.exe TOURNE (2026-12-25). Vécu : Claude Code resté en
 * 2.1.314 du 30/10 au 25/12 alors que la 2.1.358 portait Opus 5.6 et Sonnet 5.6 — six claude.exe
 * tournaient en permanence (agents du chat), et chaque démarrage REPORTAIT la mise à jour. Mesuré le
 * même jour sur une copie : le dossier d'un claude.exe en marche se renomme, le processus continue.
 * Aucun test ne lance npm ni le vrai CLI : l'installation et la version sont simulées, les
 * renommages et suppressions sont réels, dans un dossier temporaire.
 */
describe('bascule du CLI Claude quand le binaire est occupé', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) supprimerArbre(dir)
  })

  /** Un préfixe npm global avec Claude Code installé, comme `%APPDATA%\npm`. */
  const prefixeNpm = (): { prefixe: string; scope: string; bin: string } => {
    const prefixe = mkdtempSync(join(tmpdir(), 'autowin-bascule-'))
    dirs.push(prefixe)
    const scope = join(prefixe, 'node_modules', '@anthropic-ai')
    mkdirSync(join(scope, 'claude-code', 'bin'), { recursive: true })
    const bin = join(scope, 'claude-code', 'bin', 'claude.exe')
    writeFileSync(bin, 'ancien')
    return { prefixe, scope, bin }
  }

  /** Installation simulée : pose le paquet neuf là où `npm install -g --prefix` le mettrait. */
  const installerNeuf = async (preparation: string): Promise<void> => {
    const bin = join(preparation, 'node_modules', '@anthropic-ai', 'claude-code', 'bin')
    mkdirSync(bin, { recursive: true })
    writeFileSync(join(bin, 'claude.exe'), 'neuf')
  }

  it('reconnaît une installation npm globale, et rien d’autre', () => {
    const racine = join('C:', 'npm')
    const scope = join(racine, 'node_modules', '@anthropic-ai')
    expect(emplacementNpm(join(scope, 'claude-code', 'bin', 'claude.exe'))).toEqual({
      prefixe: racine,
      scope,
      paquet: join(scope, 'claude-code')
    })
    expect(emplacementNpm(join('C:', 'Users', 'x', '.local', 'bin', 'claude.exe'))).toBeUndefined()
    expect(emplacementNpm('claude')).toBeUndefined()
  })

  it('installe à côté, vérifie que la version neuve répond, puis échange les dossiers', async () => {
    const { prefixe, scope, bin } = prefixeNpm()

    const resultat = await basculerClaudeCli(bin, '2.1.358', {
      installer: installerNeuf,
      versionLancee: async () => '2.1.358 (Claude Code)',
      maintenant: () => 1_000
    })

    expect(resultat.outcome).toBe('updated')
    expect(readFileSync(bin, 'utf8')).toBe('neuf')
    // L'ancien paquet reste à côté : les claude.exe lancés avant la bascule en vivent encore.
    expect(readFileSync(join(scope, '.claude-code-ancien-1000', 'bin', 'claude.exe'), 'utf8')).toBe(
      'ancien'
    )
    // Le dossier de préparation ne reste pas dans le préfixe npm.
    expect(readdirSync(prefixe)).toEqual(['node_modules'])
  })

  it('une version neuve qui ne répond pas la bonne version ne remplace RIEN', async () => {
    const { prefixe, scope, bin } = prefixeNpm()

    const resultat = await basculerClaudeCli(bin, '2.1.358', {
      installer: installerNeuf,
      versionLancee: async () => '2.1.35 (Claude Code)',
      maintenant: () => 1_000
    })

    expect(resultat.outcome).toBe('failed')
    expect(resultat.detail).toMatch(/2\.1\.35 .*2\.1\.358/)
    expect(readFileSync(bin, 'utf8')).toBe('ancien')
    expect(readdirSync(scope)).toEqual(['claude-code'])
    expect(readdirSync(prefixe)).toEqual(['node_modules'])
  })

  it('une installation à côté qui échoue ne remplace rien et ne laisse rien', async () => {
    const { prefixe, scope, bin } = prefixeNpm()

    const resultat = await basculerClaudeCli(bin, '2.1.358', {
      installer: async () => {
        throw new Error('npm ERR! network')
      },
      versionLancee: async () => '2.1.358 (Claude Code)',
      maintenant: () => 1_000
    })

    expect(resultat).toMatchObject({ outcome: 'failed', detail: expect.stringMatching(/network/) })
    expect(readFileSync(bin, 'utf8')).toBe('ancien')
    expect(readdirSync(scope)).toEqual(['claude-code'])
    expect(readdirSync(prefixe)).toEqual(['node_modules'])
  })

  it('un échange qui échoue à mi-chemin remet l’ancien paquet en place', async () => {
    const { scope, bin } = prefixeNpm()
    let appels = 0
    const renommer = (de: string, vers: string): void => {
      appels++
      if (appels === 2) throw Object.assign(new Error('EPERM simulé'), { code: 'EPERM' })
      renameSync(de, vers)
    }

    const resultat = await basculerClaudeCli(bin, '2.1.358', {
      installer: installerNeuf,
      versionLancee: async () => '2.1.358 (Claude Code)',
      renommer,
      maintenant: () => 1_000
    })

    expect(resultat.outcome).toBe('failed')
    expect(resultat.detail).toMatch(/EPERM simulé/)
    expect(readFileSync(bin, 'utf8')).toBe('ancien')
    expect(readdirSync(scope)).toEqual(['claude-code'])
  })

  it('purge les anciens paquets de plus d’un jour, garde les récents', async () => {
    const { scope, bin } = prefixeNpm()
    const jour = 24 * 60 * 60 * 1000
    mkdirSync(join(scope, '.claude-code-ancien-1000'))
    mkdirSync(join(scope, `.claude-code-ancien-${2 * jour}`))

    await basculerClaudeCli(bin, '2.1.358', {
      installer: installerNeuf,
      versionLancee: async () => '2.1.358 (Claude Code)',
      maintenant: () => 2 * jour + 1_000
    })

    expect(existsSync(join(scope, '.claude-code-ancien-1000'))).toBe(false)
    expect(existsSync(join(scope, `.claude-code-ancien-${2 * jour}`))).toBe(true)
    expect(existsSync(join(scope, `.claude-code-ancien-${2 * jour + 1_000}`))).toBe(true)
  })

  it('binaire occupé, version publiée connue, installation npm : bascule au lieu de reporter', async () => {
    const { bin } = prefixeNpm()
    const stampDir = mkdtempSync(join(tmpdir(), 'autowin-cli-update-'))
    dirs.push(stampDir)
    const stampPath = join(stampDir, 'claude-cli-update.json')
    const run = vi.fn(async () => ({ code: 0, output: 'ok' }))
    const basculer = vi.fn(async () => ({ outcome: 'updated' as const, detail: 'bascule' }))

    const resultat = await maybeUpdateClaudeCli(stampPath, {
      run,
      bin,
      now: 7,
      binaireEnUsage: async () => true,
      versions: async () => ({ installee: '2.1.314', publiee: '2.1.358' }),
      basculer
    })

    expect(resultat).toEqual({ outcome: 'updated', detail: 'bascule' })
    expect(basculer).toHaveBeenCalledWith(bin, '2.1.358')
    expect(run).not.toHaveBeenCalled()
    expect(JSON.parse(readFileSync(stampPath, 'utf8'))).toEqual({
      attemptedAt: 7,
      publiee: '2.1.358'
    })
  })
})
