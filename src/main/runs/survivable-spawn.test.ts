import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync
} from 'node:fs'
import { constants, getPriority, setPriority, tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { stdoutJournalPath, survivableExitCode } from './stdout-journal'
import { NOM_DU_PROGRAMME, spawnSurvivable, usesWindowsSurvivalRelay } from './survivable-spawn'

/** Vrais processus : c'est la SURVIE qu'on veut prouver, pas notre idée de la survie. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 })

/** Le relais ferme ses journaux après la fin de l'agent : son dossier part dès qu'il les a lâchés. */
const ranger = (dossier: string): Promise<void> => supprimerArbreAsync(dossier, { tentatives: 50 })

// Le tout premier lancement fabrique le programme du relais : une fois par poste, hors des délais que
// ces tests mesurent, comme dans l'app où un seul agent le paie.
beforeAll(async () => {
  if (process.platform !== 'win32') return
  const racine = mkdtempSync(join(tmpdir(), 'autowin-survivable-'))
  const run = spawnSurvivable({ bin: process.execPath, args: ['-e', ''], journalRoot: racine })
  await waitForClose(run.child)
  run.release()
  await run.journalRange
  await ranger(racine)
}, 120_000)

const dirs: string[] = []
afterEach(async () => {
  for (const d of dirs.splice(0)) await ranger(d)
})

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'autowin-survivable-'))
  dirs.push(dir)
  return dir
}

/** Un script qui écrit N lignes espacées — assez lent pour qu'on puisse tuer le parent au milieu. */
function slowWriter(dir: string, lines: number, delayMs: number): string {
  const path = join(dir, 'writer.mjs')
  writeFileSync(
    path,
    `let i = 0
const timer = setInterval(() => {
  i += 1
  process.stdout.write(JSON.stringify({ n: i }) + '\\n')
  if (i >= ${lines}) { clearInterval(timer) }
}, ${delayMs})
`
  )
  return path
}

async function waitUntil(predicate: () => boolean, limitMs: number): Promise<boolean> {
  const deadline = Date.now() + limitMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return predicate()
}

function waitForClose(child: ReturnType<typeof spawn>): Promise<number | null> {
  if (child.exitCode !== null) return Promise.resolve(child.exitCode)
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
}

describe('lancement survivable — la sortie n’est pas perdue avec l’app', () => {
  it('isole les runs Windows dans le relais sans console', () => {
    expect(usesWindowsSurvivalRelay('win32')).toBe(true)
    expect(usesWindowsSurvivalRelay('linux')).toBe(false)
  })

  it('transmet l’environnement demandé au VRAI processus, relais Windows compris (conv-528)', async () => {
    // Le relais Windows repartait de process.env et jetait input.env : un agent Codex orchestré ne
    // recevait donc jamais AUTOWIN_CONVERSATION_ID, et son bureau caché n'était relié à aucun fil.
    const root = tempRoot()
    const lecteur = join(root, 'lecteur.mjs')
    writeFileSync(
      lecteur,
      `process.stdout.write(JSON.stringify({ fil: process.env.AUTOWIN_CONVERSATION_ID ?? null, relais: process.env.ELECTRON_RUN_AS_NODE ?? null }) + '\\n')\n`
    )
    const envSansRunAsNode: NodeJS.ProcessEnv = {
      ...process.env,
      AUTOWIN_CONVERSATION_ID: 'conv-88'
    }
    delete envSansRunAsNode.ELECTRON_RUN_AS_NODE
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [lecteur],
      journalRoot: root,
      runId: 'run-env',
      env: envSansRunAsNode
    })
    const lines: string[] = []
    await run.tail((line) => lines.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()
    expect(JSON.parse(lines[0])).toEqual({ fil: 'conv-88', relais: null })
  })

  it.runIf(process.platform === 'win32')(
    'l’agent et ce qu’il lance passent derrière la fenêtre de l’app',
    async () => {
      const root = tempRoot()
      const lecteur = join(root, 'priorite.cjs')
      writeFileSync(
        lecteur,
        [
          "const { getPriority } = require('node:os')",
          "const { execFileSync } = require('node:child_process')",
          'const lire = \'process.stdout.write(String(require("node:os").getPriority()))\'',
          "const enfant = Number(execFileSync(process.execPath, ['-e', lire], { windowsHide: true }))",
          "process.stdout.write(JSON.stringify({ agent: getPriority(), enfant }) + '\\n')"
        ].join('\n')
      )
      // Suite lancée par un agent : sa priorité réduite s'hériterait, et le test passerait à vide.
      const avant = getPriority()
      setPriority(constants.priority.PRIORITY_NORMAL)
      const lines: string[] = []
      try {
        const run = spawnSurvivable({
          bin: process.execPath,
          args: [lecteur],
          journalRoot: root,
          runId: 'run-priorite'
        })
        await run.tail((line) => lines.push(line), {
          isComplete: () => run.child.exitCode !== null,
          pollMs: 20
        })
        run.release()
      } finally {
        setPriority(avant)
      }
      const reduite = constants.priority.PRIORITY_BELOW_NORMAL
      expect(JSON.parse(lines[0])).toEqual({ agent: reduite, enfant: reduite })
    }
  )

  describe.runIf(process.platform === 'win32')('le programme du relais', () => {
    /**
     * Chaque agent ouvrait PowerShell, qui recompilait ce programme : les deux étapes les plus
     * longues du lancement sur un poste chargé (mesure du 22/12/2026).
     */
    const lancer = async (root: string, env: NodeJS.ProcessEnv = process.env): Promise<string> => {
      const lignes: string[] = []
      const run = spawnSurvivable({
        bin: process.execPath,
        args: ['-e', "process.stdout.write(JSON.stringify({ lance: true }) + '\\n')"],
        journalRoot: root,
        env
      })
      await run.tail((ligne) => lignes.push(ligne), {
        isComplete: () => run.child.exitCode !== null,
        pollMs: 20
      })
      run.release()
      return lignes.join('')
    }

    afterEach(() => vi.unstubAllEnvs())

    it('est fabriqué une fois : le lancement suivant n’ouvre plus PowerShell', async () => {
      const root = tempRoot()
      vi.stubEnv('AUTOWIN_RELAIS_PROGRAMMES', join(root, 'programmes'))
      expect(await lancer(root)).toBe('{"lance":true}')
      expect(readdirSync(join(root, 'programmes'))).toEqual([NOM_DU_PROGRAMME])
      // PowerShell ne se trouve que par le PATH : sans lui, seul le programme gardé peut lancer l'agent.
      const sansPowershell: NodeJS.ProcessEnv = Object.fromEntries(
        Object.entries(process.env).filter(([nom]) => nom.toUpperCase() !== 'PATH')
      )
      sansPowershell.PATH = join(root, 'dossier-absent')
      expect(await lancer(root, sansPowershell)).toBe('{"lance":true}')
    })

    it('abîmé, il n’empêche pas l’agent de partir et se refait tout seul', async () => {
      const root = tempRoot()
      const dossier = join(root, 'programmes')
      mkdirSync(dossier)
      const fichier = join(dossier, NOM_DU_PROGRAMME)
      writeFileSync(fichier, 'illisible')
      vi.stubEnv('AUTOWIN_RELAIS_PROGRAMMES', dossier)
      const refait = (): boolean => existsSync(fichier) && readFileSync(fichier).length > 1000
      // L'antivirus peut tenir le fichier abîmé le temps d'un lancement : l'agent part, et c'est le
      // lancement suivant qui le remplace.
      for (let essai = 0; essai < 3 && !refait(); essai += 1)
        expect(await lancer(root)).toBe('{"lance":true}')
      expect(refait()).toBe(true)
    })
  })

  it('conserve ELECTRON_RUN_AS_NODE et stdin quand l’appelant le demande explicitement', async () => {
    // Le relais Windows pose ELECTRON_RUN_AS_NODE=1 pour lui-même mais ne doit retirer que SON
    // drapeau : un processus cible qui demande explicitement ce mode (ex. relais ACP lancé par
    // l'exécutable Electron) doit le recevoir, sinon Electron démarre en mode fenêtre sans stdin.
    const root = tempRoot()
    const lecteur = join(root, 'lecteur-run-as-node.cjs')
    writeFileSync(
      lecteur,
      [
        "const fs = require('node:fs')",
        "const entree = fs.readFileSync(0, 'utf8').trim()",
        'process.stdout.write(JSON.stringify({ runAsNode: process.env.ELECTRON_RUN_AS_NODE ?? null, entree }) + "\\n")'
      ].join('\n')
    )
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [lecteur],
      journalRoot: root,
      runId: 'run-env-run-as-node',
      stdin: '{"ping":"acp"}\n',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    const lines: string[] = []
    await run.tail((line) => lines.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()
    expect(JSON.parse(lines[0])).toEqual({ runAsNode: '1', entree: '{"ping":"acp"}' })
  })

  it('écrit dans un journal fichier plutôt que dans un pipe', async () => {
    const root = tempRoot()
    const writer = slowWriter(root, 3, 10)
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: root,
      runId: 'run-journal'
    })

    expect(run.survivable).toBe(true)
    expect(run.journalPath).toBeDefined()

    const lines: string[] = []
    await run.tail((line) => lines.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()

    expect(lines.length).toBe(3)
    // Le journal existe VRAIMENT sur disque : c'est lui qui rend la reprise possible.
    expect(readFileSync(run.journalPath!, 'utf8')).toContain('"n":3')
    expect(survivableExitCode(run.journalPath!)).toBe(0)
  })

  it('persiste le point de rattachement avant que le provider puisse démarrer', async () => {
    const root = tempRoot()
    const marker = join(root, 'provider-a-demarre')
    const writer = join(root, 'writer-immediat.mjs')
    writeFileSync(writer, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'oui')`)

    expect(() =>
      spawnSurvivable({
        bin: process.execPath,
        args: [writer],
        journalRoot: root,
        runId: 'journal-avant-spawn',
        onJournalPrepared: (journalPath) => {
          expect(existsSync(journalPath)).toBe(true)
          throw new Error('persistance checkpoint impossible')
        }
      })
    ).toThrow('persistance checkpoint impossible')

    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(existsSync(marker)).toBe(false)
  })

  it('sépare stderr de la sortie récupérable du provider', async () => {
    const root = tempRoot()
    const writer = join(root, 'stdout-stderr.mjs')
    writeFileSync(
      writer,
      `process.stderr.write('warning diagnostic seulement\\n')
process.stdout.write('RESULTAT PROVIDER\\n')
`
    )
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: root,
      runId: 'run-streams-separes'
    })
    const lines: string[] = []
    await run.tail((line) => lines.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()

    expect(lines).toContain('RESULTAT PROVIDER')
    expect(lines).not.toContain('warning diagnostic seulement')
    expect(readFileSync(run.journalPath!, 'utf8')).not.toContain('warning diagnostic seulement')
    expect(run.diagnosticPath).toBeDefined()
    expect(readFileSync(run.diagnosticPath!, 'utf8')).toContain('warning diagnostic seulement')
  })

  it('reprend la lecture depuis un offset — rien n’est rejoué deux fois', async () => {
    const root = tempRoot()
    const writer = slowWriter(root, 4, 10)
    const run = spawnSurvivable({ bin: process.execPath, args: [writer], journalRoot: root })

    const premier: string[] = []
    const { offset } = await run.tail((line) => premier.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()

    // Une instance ULTÉRIEURE repart de l'offset : elle ne revoit pas ce qui a déjà été affiché.
    const second: string[] = []
    await run.tail((line) => second.push(line), { from: offset, isComplete: () => true })
    expect(premier.length).toBe(4)
    expect(second).toEqual([])
  })

  it('LE CAS QUI COMPTE : le parent est TUÉ, l’enfant continue d’écrire', async () => {
    const root = tempRoot()
    // L'agent écrit une ligne, puis ATTEND la mort du parent pour écrire les autres. Un agent qui
    // écrit à son rythme finissait parfois avant que le test, freiné par un poste chargé, tue le parent.
    const parentMort = join(root, 'parent-mort')
    const writer = join(root, 'writer.mjs')
    writeFileSync(
      writer,
      `import { existsSync } from 'node:fs'
const ecrire = (n) => process.stdout.write(JSON.stringify({ n }) + '\\n')
ecrire(1)
const attente = setInterval(() => {
  if (!existsSync(process.argv[2])) return
  clearInterval(attente)
  for (let n = 2; n <= 8; n += 1) ecrire(n)
}, 50)
`
    )

    // Un parent JETABLE, exécutant le VRAI code, lance l'enfant puis se fait tuer net. Sans
    // `detached` + journal, l'enfant partirait avec lui (ou écrirait dans un pipe mort) et le
    // journal resterait tronqué. C'est la seule mise en scène qui prouve la survie.
    const parentTs = join(root, 'parent.ts')
    writeFileSync(
      parentTs,
      `import { spawnSurvivable } from ${JSON.stringify(
        join(process.cwd(), 'src/main/runs/survivable-spawn').split('\\').join('/')
      )}
const run = spawnSurvivable({
  bin: process.argv[2],
  args: [process.argv[3], process.argv[5]],
  journalRoot: process.argv[4],
  runId: 'run-orphelin'
})
run.release()
setInterval(() => {}, 1000) // reste vivant jusqu'a ce qu'on le tue
`
    )
    const parentJs = join(root, 'parent.mjs')
    await build({
      entryPoints: [parentTs],
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile: parentJs,
      logLevel: 'silent'
    })

    // Le chemin du journal est DETERMINISTE (racine + runId) : inutile de dependre de la sortie du
    // parent, qu'on va justement tuer.
    const path = stdoutJournalPath(root, 'run-orphelin')

    const parent = spawn(process.execPath, [parentJs, process.execPath, writer, root, parentMort], {
      stdio: 'ignore'
    })

    /** Attente ASYNCHRONE : une boucle synchrone bloquerait l'event loop et ne verrait rien venir. */
    const waitUntil = async (predicate: () => boolean, limitMs: number): Promise<boolean> => {
      const deadline = Date.now() + limitMs
      while (Date.now() < deadline) {
        if (predicate()) return true
        await new Promise((resolve) => setTimeout(resolve, 100)) // sleep-ok: poll borne 100ms
      }
      return predicate()
    }
    const lu = (): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')

    // L'enfant a demarre et produit ses premieres lignes.
    const started = await waitUntil(() => lu().includes('"n":1'), 40_000)
    expect(started, lu()).toBe(true)

    parent.kill('SIGKILL')
    expect(
      await waitUntil(() => parent.exitCode !== null || parent.signalCode !== null, 10_000)
    ).toBe(true)
    expect(lu().trim()).toBe('{"n":1}') // il restait du travail a faire
    writeFileSync(parentMort, '')

    // Parent mort. L'enfant doit AVOIR CONTINUE jusqu'au bout, dans le journal.
    expect(await waitUntil(() => lu().includes('"n":8'), 40_000)).toBe(true)
    if (process.platform === 'win32') {
      // Le relais survit lui aussi et certifie la fermeture réelle HORS de stdout : le provider ne
      // peut pas usurper cette preuve en imprimant une ligne ressemblante dans sa réponse.
      expect(await waitUntil(() => survivableExitCode(path) === 0, 10_000), lu()).toBe(true)
      expect(lu()).not.toContain('autowin.survivable-exit')
    }
  })

  it('tuer le relais arrête son CLI et efface le prompt matérialisé', async () => {
    if (process.platform !== 'win32') return
    const root = tempRoot()
    const writer = slowWriter(root, 30, 100)
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: root,
      runId: 'run-annule',
      stdin: 'prompt sensible'
    })
    const read = (): string => readFileSync(run.journalPath!, 'utf8')
    expect(await waitUntil(() => read().includes('"n":1'), 10_000)).toBe(true)
    expect(readdirSync(root).some((name) => name.endsWith('.stdin'))).toBe(true)
    run.child.kill('SIGKILL')
    expect(
      await waitUntil(() => run.child.exitCode !== null || run.child.signalCode !== null, 5_000)
    ).toBe(true)
    expect(
      await waitUntil(() => !readdirSync(root).some((name) => name.endsWith('.stdin')), 5_000)
    ).toBe(true)
    const journalAtStop = read()
    // Le writer met 3 s à finir. Attendre au-delà rend la preuve falsifiable : si le Job Object ne
    // tuait pas le vrai CLI, le journal aurait nécessairement continué à grossir jusqu'à n=30.
    await new Promise((resolve) => setTimeout(resolve, 3_500))
    expect(read()).toBe(journalAtStop)
    run.release()
  })

  it('garde invisible un descendant console lancé par un CLI Kimi/Gemini-like', async () => {
    if (process.platform !== 'win32') return
    const root = tempRoot()
    const marker = `AUTOWIN_AGENT_CLI_HIDDEN_${Date.now()}`
    const readyPath = join(root, 'monitor.ready')
    const observedPath = join(root, 'observed.json')
    const monitorPath = join(root, 'monitor.ps1')
    const fixturePath = join(root, 'kimi-like.cjs')

    writeFileSync(
      monitorPath,
      String.raw`param([string]$Marker, [string]$ReadyPath, [string]$ObservedPath)
$source = @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class AutowinVisibleWindowProbe {
  delegate bool EnumWindowsProc(IntPtr handle, IntPtr state);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr state);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr handle);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr handle, StringBuilder title, int max);
  public static string[] Find(string marker) {
    var found = new List<string>();
    EnumWindows((handle, state) => {
      if (!IsWindowVisible(handle)) return true;
      var title = new StringBuilder(512);
      GetWindowText(handle, title, title.Capacity);
      if (title.ToString().IndexOf(marker, StringComparison.Ordinal) >= 0) found.Add(title.ToString());
      return true;
    }, IntPtr.Zero);
    return found.ToArray();
  }
}
'@
Add-Type -TypeDefinition $source
[System.IO.File]::WriteAllText($ReadyPath, 'ready')
$hits = @()
$deadline = (Get-Date).AddSeconds(4)
while ((Get-Date) -lt $deadline) {
  $hits += [AutowinVisibleWindowProbe]::Find($Marker)
  Start-Sleep -Milliseconds 20
}
$json = ConvertTo-Json -InputObject @($hits | Sort-Object -Unique) -Compress
[System.IO.File]::WriteAllText($ObservedPath, $json)
`
    )
    writeFileSync(
      fixturePath,
      `const { spawn } = require('node:child_process')
const command = ${JSON.stringify(`try { $Host.UI.RawUI.WindowTitle = '${marker}' } catch {}; Start-Sleep -Milliseconds 1500`)}
const child = spawn('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', command], {
  shell: false,
  windowsHide: false,
  stdio: 'ignore'
})
child.once('error', (error) => { console.error(error); process.exit(1) })
child.once('close', (code) => {
  process.stdout.write(JSON.stringify({ probe: 'done', code }) + '\\n')
  process.exit(code == null ? 1 : code)
})
`
    )

    const monitor = spawn(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-File',
        monitorPath,
        '-Marker',
        marker,
        '-ReadyPath',
        readyPath,
        '-ObservedPath',
        observedPath
      ],
      { shell: false, windowsHide: true, stdio: 'ignore' }
    )
    expect(await waitUntil(() => existsSync(readyPath), 10_000)).toBe(true)

    const run = spawnSurvivable({
      bin: process.execPath,
      args: [fixturePath],
      journalRoot: root,
      runId: 'run-kimi-like'
    })
    const lines: string[] = []
    await run.tail((line) => lines.push(line), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()
    expect(await waitForClose(monitor)).toBe(0)

    expect(lines.some((line) => line.includes('"probe":"done"'))).toBe(true)
    expect(JSON.parse(readFileSync(observedPath, 'utf8'))).toEqual([])
  })

  it('sans racine de journal : dégradation annoncée, jamais un lancement refusé', async () => {
    const root = tempRoot()
    const writer = slowWriter(root, 2, 10)
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: undefined,
      detachedEnabled: false
    })

    expect(run.survivable).toBe(false) // l'app peut le DIRE à l'utilisateur
    const lines: string[] = []
    await run.tail((line) => lines.push(line))
    expect(lines.length).toBe(2) // et la sortie reste lisible tant que l'app vit
  })

  it('sans journal : un caractère UTF-8 coupé entre deux morceaux du pipe reste intact', async () => {
    // Le CLI écrit du JSON en UTF-8. « é » (C3 A9) envoyé en DEUX écritures espacées arrive en deux
    // morceaux : décodé morceau par morceau, il devenait deux U+FFFD, et l'offset comptait 6 octets.
    const root = tempRoot()
    const writer = join(root, 'coupe.mjs')
    writeFileSync(
      writer,
      `process.stdout.write(Buffer.from([0x7b, 0x22, 0x74, 0x22, 0x3a, 0x22, 0xc3]))
setTimeout(() => process.stdout.write(Buffer.from([0xa9, 0x22, 0x7d, 0x0a])), 150)
`
    )
    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: undefined,
      detachedEnabled: false
    })

    const lines: string[] = []
    const { offset } = await run.tail((line) => lines.push(line))
    expect(lines).toEqual(['{"t":"é"}'])
    expect(offset).toBe(11) // octets réellement lus, pas la longueur d'un texte réencodé
  })
})

/**
 * UN JOURNAL VIDE EST INDISCERNABLE D'UN SOUS-AGENT BLOQUÉ.
 *
 * Le journal est ouvert AVANT le spawn (il faut son descripteur pour les stdio de l'enfant). Quand le
 * CLI n'écrit finalement rien — sortie immédiate, lancement en échec, signal déjà annulé — le fichier
 * reste à 0 octet et rien ne le supprime.
 *
 * Mesuré le 2026-08-06 sur l'état réel : **18 journaux vides sur 242 (7,4 %)**, dont les UUID
 * n'apparaissaient dans AUCUNE trace (`activity`, `causal-trace`, `run-state`,
 * `prompt-observability`). Le coût n'est pas le disque, ce sont des fichiers minuscules : c'est
 * l'observabilité. Un 0 octet ressemble trait pour trait à un agent figé — ce défaut a fait partir son
 * propre diagnostic sur une fausse piste pendant dix minutes.
 */
describe('journal de run — pas de trace vide laissée derrière', () => {
  it('un CLI qui sort sans rien écrire ne laisse AUCUN journal vide', async () => {
    const root = tempRoot()
    const muet = join(root, 'muet.mjs')
    writeFileSync(muet, 'process.exit(0)\n')

    const run = spawnSurvivable({
      bin: process.execPath,
      args: [muet],
      journalRoot: root,
      runId: 'run-muet'
    })
    const chemin = run.journalPath!
    expect(chemin).toBeDefined()

    await new Promise<void>((resolve) => run.child.once('close', () => resolve()))
    run.release()

    // Laisser au nettoyage le temps de suivre la fermeture, sans dormir en aveugle.
    await waitUntil(() => !existsSync(chemin), 10_000)
    expect(existsSync(chemin)).toBe(false)
  })

  it('un journal qui a REÇU des lignes est conservé — discriminant', async () => {
    const root = tempRoot()
    const writer = slowWriter(root, 2, 10)

    const run = spawnSurvivable({
      bin: process.execPath,
      args: [writer],
      journalRoot: root,
      runId: 'run-bavard'
    })
    const chemin = run.journalPath!

    const lignes: string[] = []
    await run.tail((l) => lignes.push(l), {
      isComplete: () => run.child.exitCode !== null,
      pollMs: 20
    })
    run.release()

    // Si ce test devient rouge, le nettoyage détruit la reprise : c'est ce fichier qui la porte.
    expect(lignes.length).toBe(2)
    expect(existsSync(chemin)).toBe(true)
    expect(readFileSync(chemin, 'utf8')).toContain('"n":2')
  })

  it('un binaire introuvable GARDE son journal : il porte la raison de son échec', async () => {
    const root = tempRoot()
    const run = spawnSurvivable({
      bin: join(root, 'binaire-qui-nexiste-pas.exe'),
      args: [],
      journalRoot: root,
      runId: 'run-introuvable'
    })
    const diagnostic = run.diagnosticPath!

    await waitUntil(() => run.child.exitCode !== null, 10_000)
    run.release()

    // Stdout vide peut disparaître ; la raison d'échec reste dans le canal diagnostic séparé.
    // Ainsi une erreur CLI demeure observable sans pouvoir être prise pour un résultat provider.
    expect(existsSync(diagnostic)).toBe(true)
    expect(readFileSync(diagnostic, 'utf8').length).toBeGreaterThan(0)
  })
})
