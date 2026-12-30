import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  BRAIN_LAUNCH_COOLDOWN_MS,
  MAX_BRAIN_LAUNCH_ATTEMPTS,
  buildBrainLaunchCommand,
  ensureBrainServerStarted,
  resetBrainLaunchAttempt,
  resolveBrainRuntime,
  windowlessPython
} from './brain-server-launch'
import { avecProfilAcme } from '../profil/identite-entreprise.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'

let tooling: string

beforeEach(() => {
  resetBrainLaunchAttempt()
  tooling = mkdtempSync(join(tmpdir(), 'brain-tooling-'))
})
afterEach(async () => {
  // Le serveur de test peut encore avoir son dossier courant ouvert à la fin de l'écriture.
  await supprimerArbre(tooling)
})

const makeValidTooling = (): void => {
  mkdirSync(join(tooling, '.venv', 'Scripts'), { recursive: true })
  writeFileSync(join(tooling, '.venv', 'Scripts', 'python.exe'), '')
  writeFileSync(join(tooling, 'brain_server.py'), '')
}

describe('ensureBrainServerStarted', () => {
  it('no-op si le serveur répond déjà (aucun spawn)', async () => {
    const spawnFn = vi.fn()
    const r = await ensureBrainServerStarted(async () => true, {}, spawnFn as never)
    expect(r.status).toBe('already-up')
    expect(spawnFn).not.toHaveBeenCalled()
  })

  it('unavailable si le venv/script est absent (aucun spawn)', async () => {
    const spawnFn = vi.fn()
    const r = await ensureBrainServerStarted(
      async () => false,
      { AUTOWIN_BRAIN_TOOLING: join(tooling, 'nexiste-pas') },
      spawnFn as never
    )
    expect(r.status).toBe('unavailable')
    expect(spawnFn).not.toHaveBeenCalled()
  })

  it('spawn détaché, PYTHONPATH retiré, script en chemin ABSOLU', async () => {
    makeValidTooling()
    const child = { unref: vi.fn() }
    const spawnFn = vi.fn().mockReturnValue(child)
    const r = await ensureBrainServerStarted(
      async () => false,
      { AUTOWIN_BRAIN_TOOLING: tooling, PYTHONPATH: '/fuite/hermes' },
      spawnFn as never
    )
    expect(r.status).toBe('starting')
    expect(spawnFn).toHaveBeenCalledOnce()
    const [bin, args, opts] = spawnFn.mock.calls[0]
    const python = join(tooling, '.venv', 'Scripts', 'python.exe')
    const script = join(tooling, 'brain_server.py')
    expect(bin).toBe(python)
    expect(args.at(-1)).toBe(script)
    expect(opts.windowsHide).toBe(true)
    if (process.platform === 'win32') expect(args[3]).toContain('close_fds=True')
    else expect(args).toEqual([script])
    // Le script étant absolu, aucun cwd n'est nécessaire ; un tooling local reste passé tel quel.
    expect(opts.cwd).toBe(tooling)
    expect(opts.detached).toBe(true)
    expect('PYTHONPATH' in opts.env).toBe(false)
    expect(child.unref).toHaveBeenCalled()
  })

  /*
   * UN SERVEUR DEJA INSTALLE NE LIT QUE LES ANCIENS NOMS. Sans leur recopie, il retombe sur ses
   * defauts (port 8765, racine heritee) — le defaut vecu le 2026-09-03. Avec un profil
   * d'entreprise, l'enfant recoit les DEUX noms ; sans profil (version publique), les seuls neutres.
   */
  it('passe au serveur les noms neutres, et les anciens noms du profil d entreprise', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    await ensureBrainServerStarted(
      async () => false,
      avecProfilAcme({ AUTOWIN_BRAIN_TOOLING: tooling, AUTOWIN_BRAIN_ORIGIN: 'http://127.0.0.1:8766' }),
      spawnFn as never
    )
    const env = spawnFn.mock.calls[0][2].env as NodeJS.ProcessEnv
    expect(env.AUTOWIN_BRAIN_PORT).toBe('8766')
    expect(env.ACME_BRAIN_PORT).toBe('8766')
    expect(env.ACME_BRAIN_CODE_ROOT).toBe(tooling)
    expect(env.ACME_BRAIN_ROOT).toBe(env.AUTOWIN_BRAIN_ROOT)
    expect(env.ACME_BRAIN_PYTHON).toBe(env.AUTOWIN_BRAIN_PYTHON)

    resetBrainLaunchAttempt()
    const neutre = vi.fn().mockReturnValue({ unref: vi.fn() })
    await ensureBrainServerStarted(
      async () => false,
      { AUTOWIN_BRAIN_TOOLING: tooling, AUTOWIN_BRAIN_ORIGIN: 'http://127.0.0.1:8766' },
      neutre as never
    )
    const envNeutre = neutre.mock.calls[0][2].env as NodeJS.ProcessEnv
    expect(envNeutre.AUTOWIN_BRAIN_PORT).toBe('8766')
    expect(Object.keys(envNeutre).filter((nom) => nom.startsWith('ACME_'))).toEqual([])
  })

  it('réserve pythonw au lanceur et donne au serveur un python console invisible', async () => {
    makeValidTooling()
    const pythonw = join(tooling, '.venv', 'Scripts', 'pythonw.exe')
    writeFileSync(pythonw, '')
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const r = await ensureBrainServerStarted(
      async () => false,
      { AUTOWIN_BRAIN_TOOLING: tooling },
      spawnFn as never
    )
    expect(r.status).toBe('starting')
    const [bin, args] = spawnFn.mock.calls[0]
    expect(bin).toBe(pythonw)
    if (process.platform === 'win32') {
      expect(args.slice(-2)).toEqual([
        join(tooling, '.venv', 'Scripts', 'python.exe'),
        join(tooling, 'brain_server.py')
      ])
    }
  })

  it.runIf(process.platform === 'win32' && existsSync(resolveBrainRuntime().python))(
    'sous Windows, le serveur partage avec son enfant une console sans fenêtre',
    async () => {
      const marque = join(tooling, 'console.json')
      // Ne pas lancer l'enfant si la régression ferait apparaître une fenêtre sur le poste.
      writeFileSync(
        join(tooling, 'brain_server.py'),
        `import ctypes, json, os, subprocess, sys
from pathlib import Path
k = ctypes.windll.kernel32
partage = False
if k.GetConsoleCP() and not k.GetConsoleWindow():
    code = """import ctypes, sys
pids = (ctypes.c_ulong * 32)()
k = ctypes.windll.kernel32
n = k.GetConsoleProcessList(pids, len(pids))
sys.exit(0 if int(sys.argv[1]) in pids[:n] and not k.GetConsoleWindow() else 1)"""
    partage = subprocess.run([sys.executable, "-c", code, str(os.getpid())], capture_output=True).returncode == 0
Path(__file__).with_name("console.json").write_text(json.dumps(partage))
`
      )
      const r = await ensureBrainServerStarted(async () => false, {
        SystemRoot: process.env.SystemRoot,
        AUTOWIN_BRAIN_TOOLING: tooling,
        AUTOWIN_BRAIN_PYTHON: resolveBrainRuntime().python
      })
      expect(r.status).toBe('starting')
      await attendreQue(() => existsSync(marque) && readFileSync(marque, 'utf8'))
      expect(readFileSync(marque, 'utf8')).toBe('true')
    }
  )

  it('retombe sur python.exe si pythonw.exe est absent', () => {
    const python = join(tooling, 'python.exe')
    expect(windowlessPython(python, () => false)).toBe(python)
    expect(windowlessPython(python, () => true)).toBe(join(tooling, 'pythonw.exe'))
  })

  it('ne tente qu’UNE fois par session (garde anti-spam)', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const first = await ensureBrainServerStarted(async () => false, { AUTOWIN_BRAIN_TOOLING: tooling }, spawnFn as never)
    const second = await ensureBrainServerStarted(async () => false, { AUTOWIN_BRAIN_TOOLING: tooling }, spawnFn as never)
    expect(first.status).toBe('starting')
    expect(second.status).toBe('unavailable')
    expect(spawnFn).toHaveBeenCalledOnce()
  })

  it('conserve le refus des métacaractères sur Windows (aucun lancement)', async () => {
    const piege = join(tooling, 'Brain & calc')
    mkdirSync(join(piege, '.venv', 'Scripts'), { recursive: true })
    writeFileSync(join(piege, '.venv', 'Scripts', 'python.exe'), '')
    writeFileSync(join(piege, 'brain_server.py'), '')
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const r = await ensureBrainServerStarted(
      async () => false,
      { AUTOWIN_BRAIN_TOOLING: piege },
      spawnFn as never
    )
    if (process.platform === 'win32') {
      expect(r.status).toBe('unavailable')
      expect(spawnFn).not.toHaveBeenCalled()
    } else {
      // Hors Windows il n'y a pas de shell dans la chaîne : le `&` est un caractère de chemin banal.
      expect(r.status).toBe('starting')
    }
  })

  it('isole le lanceur du dossier du script et attend seulement la curation', () => {
    const dossier = 'C:\\Brain local'
    const python = dossier + '\\pythonw.exe'
    const script = dossier + '\\s.py'
    for (const attendre of [true, false]) {
      const commande = buildBrainLaunchCommand(dossier, python, script, 'win32', attendre)
      expect(commande?.bin).toBe(python)
      expect(commande?.args).toEqual([
        '-I',
        '-S',
        '-c',
        expect.stringContaining('creationflags=subprocess.CREATE_NO_WINDOW'),
        attendre ? 'attendre' : 'serveur',
        dossier + '\\python.exe',
        script
      ])
    }
  })

  it('buildBrainLaunchCommand : fail-closed sur métacaractère, cwd UNC non imposé', () => {
    expect(buildBrainLaunchCommand('C:\\t & x', 'C:\\t & x\\python.exe', 'C:\\t & x\\s.py', 'win32')).toBeNull()
    const unc = buildBrainLaunchCommand(
      '\\\\nas1\\partage\\tooling',
      '\\\\nas1\\partage\\tooling\\python.exe',
      '\\\\nas1\\partage\\tooling\\brain_server.py',
      'win32'
    )
    expect(unc).not.toBeNull()
    expect(unc?.cwd).toBeUndefined()
    expect(unc?.args.at(-1)).toBe('\\\\nas1\\partage\\tooling\\brain_server.py')
    expect(unc?.bin).toBe('\\\\nas1\\partage\\tooling\\python.exe')
  })

  // Defaut mesure le 2026-09-03 (dev-app-stdout.log) : l'app tente UNE fois a 08:43, le service meurt
  // pendant son warm-up, et les 7 re-sondes suivantes rendent « demarrage deja tente cette session ».
  // Le Brain est reste injoignable toute la session, reparable seulement a la main. Ces trois tests
  // figent la garde CORRIGEE : un delai entre essais, un plafond d'essais, mais jamais un essai unique.
  it('un service mort apres le premier essai est RE-DEMARRE quand le delai est passe', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const env = { AUTOWIN_BRAIN_TOOLING: tooling }
    let horloge = 1_000_000

    const premier = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
    expect(premier.status).toBe('starting')

    horloge += BRAIN_LAUNCH_COOLDOWN_MS + 1
    const second = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
    expect(second.status).toBe('starting')
    expect(spawnFn).toHaveBeenCalledTimes(2)
  })

  it('pendant le warm-up, aucun second spawn (anti-doublon par DELAI, pas par verrou)', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const env = { AUTOWIN_BRAIN_TOOLING: tooling }
    let horloge = 1_000_000

    await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
    horloge += 5_000
    const pendant = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)

    expect(pendant.status).toBe('unavailable')
    expect(pendant.detail).toContain('warm-up')
    expect(spawnFn).toHaveBeenCalledTimes(1)
  })

  it('au-dela du plafond, on arrete et on NOMME ou lire la cause', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const env = { AUTOWIN_BRAIN_TOOLING: tooling }
    let horloge = 1_000_000

    for (let essai = 0; essai < MAX_BRAIN_LAUNCH_ATTEMPTS; essai += 1) {
      const r = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
      expect(r.status).toBe('starting')
      horloge += BRAIN_LAUNCH_COOLDOWN_MS + 1
    }
    const apres = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)

    expect(apres.status).toBe('unavailable')
    expect(apres.detail).toContain('server-err.log')
    expect(spawnFn).toHaveBeenCalledTimes(MAX_BRAIN_LAUNCH_ATTEMPTS)
  })

  it('un service redevenu joignable REARME le compteur d essais', async () => {
    makeValidTooling()
    const spawnFn = vi.fn().mockReturnValue({ unref: vi.fn() })
    const env = { AUTOWIN_BRAIN_TOOLING: tooling }
    let horloge = 1_000_000

    for (let essai = 0; essai < MAX_BRAIN_LAUNCH_ATTEMPTS; essai += 1) {
      await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
      horloge += BRAIN_LAUNCH_COOLDOWN_MS + 1
    }
    expect(
      (await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)).status
    ).toBe('unavailable')

    expect(
      (await ensureBrainServerStarted(async () => true, env, spawnFn as never, () => horloge)).status
    ).toBe('already-up')

    const apresChute = await ensureBrainServerStarted(async () => false, env, spawnFn as never, () => horloge)
    expect(apresChute.status).toBe('starting')
  })

  it('resolveBrainRuntime : env tooling prioritaire sinon vide', () => {
    expect(resolveBrainRuntime({ AUTOWIN_BRAIN_TOOLING: 'X:/t' }).tooling).toBe('X:/t')
    expect(resolveBrainRuntime({}).tooling).toBe('')
  })

  it('le serveur lance par Autowin sert SON Brain, pas la racine heritee d un Brain personnel', () => {
    // Constate le 2026-09-25 : `ACME_BRAIN_ROOT`, pose par l'installateur du Brain
    // personnel, primait et le serveur d'Autowin servait (et recevait les lecons de) ce Brain-la.
    const localAppData = mkdtempSync(join(tmpdir(), 'brain-autowin-launch-'))
    // L'installation partagee du Brain personnel, dont l'installateur a pose ACME_BRAIN_ROOT.
    mkdirSync(join(localAppData, 'AcmeBrain'), { recursive: true })
    writeFileSync(
      join(localAppData, 'AcmeBrain', 'config.json'),
      JSON.stringify({ brain_root: 'C:\\Perso\\Hermes-Brain' })
    )
    mkdirSync(join(localAppData, 'AutowinBrain'), { recursive: true })
    writeFileSync(
      join(localAppData, 'AutowinBrain', 'config.json'),
      JSON.stringify({
        brain_root: 'C:\\Perso\\Autowin-Brain',
        code_root: 'C:\\rt\\tooling',
        python: 'C:\\rt\\python.exe',
        port: 8766
      })
    )
    try {
      const runtime = resolveBrainRuntime(
        avecProfilAcme({
          LOCALAPPDATA: localAppData,
          ACME_BRAIN_ROOT: 'C:\\Perso\\Hermes-Brain'
        })
      )
      expect(runtime).toMatchObject({
        brainRoot: 'C:\\Perso\\Autowin-Brain',
        tooling: 'C:\\rt\\tooling',
        python: 'C:\\rt\\python.exe'
      })
    } finally {
      rmSync(localAppData, { recursive: true, force: true })
    }
  })

  it('resout le runtime INSTALLE localement sans jamais executer le tooling du partage GED', () => {
    const localAppData = mkdtempSync(join(tmpdir(), 'brain-localappdata-'))
    const stateRoot = join(localAppData, 'AcmeBrain')
    const codeRoot = join(stateRoot, 'tooling')
    const python = join(stateRoot, '.venv', 'Scripts', 'python.exe')
    mkdirSync(stateRoot, { recursive: true })
    writeFileSync(
      join(stateRoot, 'config.json'),
      JSON.stringify({
        brain_root: '\\\\nas1\\partage\\Projets IA\\Team Brain',
        code_root: codeRoot,
        python
      })
    )
    try {
      const runtime = resolveBrainRuntime(avecProfilAcme({ LOCALAPPDATA: localAppData }))
      expect(runtime).toMatchObject({ tooling: codeRoot, python })
      expect(runtime.brainRoot).toContain('Team Brain')
      expect(runtime.tooling.startsWith('\\\\')).toBe(false)
      expect(runtime.python.startsWith('\\\\')).toBe(false)
    } finally {
      rmSync(localAppData, { recursive: true, force: true })
    }
  })
})
