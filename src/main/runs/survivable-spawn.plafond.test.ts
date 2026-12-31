import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { NOM_DU_PROGRAMME, sousPlafond, spawnSurvivable } from './survivable-spawn'

/**
 * LE POSTE GARDE TOUJOURS DES CŒURS LIBRES (29/12/2026). Deux agents ont lancé 8 puis 16 processus de
 * calcul sur 16 cœurs, le second par un script improvisé : le PC s'est figé jusqu'à l'appui sur le bouton
 * d'alimentation. Priorité basse et file des tests n'y pouvaient rien. Le plafond vaut pour la SOMME.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 })

const dossiers: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const d of dossiers.splice(0)) await supprimerArbreAsync(d, { tentatives: 50 })
})

const DUREE_MS = 6_000
const AGENTS = 2
const CALCULS = 2

/** Un agent lance ses calculs jusqu'à une heure commune, et rend le temps de processeur obtenu par chacun. */
const AGENT = `const { spawn } = require('node:child_process')
const calcul = 'const f=Date.now()+${DUREE_MS};while(Date.now()<f);const c=process.cpuUsage();process.stdout.write(String((c.user+c.system)/1000))'
Promise.all(Array.from({ length: ${CALCULS} }, () => new Promise((ok) => {
  const p = spawn(process.execPath, ['-e', calcul], { windowsHide: true })
  let s = ''
  p.stdout.on('data', (d) => (s += d))
  p.on('close', () => ok(Number(s)))
}))).then((t) => process.stdout.write(JSON.stringify({ ms: t.reduce((a, b) => a + b, 0) }) + '\\n'))`

/** Combien de cœurs les agents ont occupés, tous ensemble. */
async function coeursObtenus(pourcent: number): Promise<number> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-plafond-'))
  dossiers.push(racine)
  const script = join(racine, 'agent.cjs')
  writeFileSync(script, AGENT)
  vi.stubEnv('AUTOWIN_PLAFOND_PROCESSEUR', `${pourcent}:test-${process.pid}-${pourcent}`)
  const mesures = await Promise.all(
    Array.from({ length: AGENTS }, async (_, n) => {
      const lignes: string[] = []
      const run = spawnSurvivable({
        bin: process.execPath,
        args: [script],
        journalRoot: racine,
        runId: `agent-${n}`
      })
      await run.tail((ligne) => lignes.push(ligne), {
        isComplete: () => run.child.exitCode !== null,
        pollMs: 50
      })
      run.release()
      await run.journalRange
      return (JSON.parse(lignes[0]) as { ms: number }).ms
    })
  )
  return mesures.reduce((somme, ms) => somme + ms, 0) / DUREE_MS
}

it.runIf(process.platform === 'win32')(
  'tous les agents ensemble restent sous le plafond, quoi qu’ils lancent',
  async () => {
    // Un seul cœur en tout pour quatre calculs : le test ne charge pas le poste qu'il protège.
    expect(await coeursObtenus(Math.floor(100 / availableParallelism()))).toBeLessThan(1.6)
  }
)

/** Joue une commande comme l'app lance ses contrôles, et rend sa sortie et son code. */
async function jouer(
  bin: string,
  args: string[]
): Promise<{ sortie: string; code: number | null }> {
  const lance = sousPlafond(bin, args)
  return await sortieDe(lance.bin, lance.args)
}

async function sortieDe(
  bin: string,
  args: string[]
): Promise<{ sortie: string; code: number | null }> {
  return await new Promise((ok, ko) => {
    const p = spawn(bin, args, { windowsHide: true })
    let sortie = ''
    p.stdout.on('data', (d) => (sortie += d))
    p.stderr.on('data', (d) => (sortie += d))
    p.once('error', ko)
    p.once('close', (code) => ok({ sortie, code }))
  })
}

it.runIf(process.platform === 'win32')(
  'une commande lancée par l’app elle-même passe aussi sous le plafond, sortie et code intacts',
  async () => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-plafond-'))
    dossiers.push(racine)
    const pourcent = Math.floor(100 / availableParallelism())
    vi.stubEnv('AUTOWIN_RUN_JOURNAL_ROOT', racine)
    vi.stubEnv('AUTOWIN_RELAIS_PROGRAMMES', racine)
    vi.stubEnv('AUTOWIN_PLAFOND_PROCESSEUR', `${pourcent}:test-${process.pid}-app`)

    // Programme absent : la commande part quand même, et le programme se fabrique pour la suite.
    expect(sousPlafond('cmd.exe', ['/c', 'ver']).bin).toBe('cmd.exe')
    await attendreQue(() => existsSync(join(racine, NOM_DU_PROGRAMME)))

    const script = join(racine, 'agent.cjs')
    writeFileSync(script, AGENT)
    const { sortie } = await jouer('cmd.exe', ['/c', process.execPath, script])
    expect((JSON.parse(sortie) as { ms: number }).ms / DUREE_MS).toBeLessThan(1.6)

    const dire =
      'process.stdout.write(process.argv[1]);process.stderr.write("|err");process.exit(7)'
    expect(await jouer(process.execPath, ['-e', dire, 'deux mots "cités"'])).toEqual({
      sortie: 'deux mots "cités"|err',
      code: 7
    })
  }
)

/**
 * FINIE, ELLE REND SA SORTIE, même si elle laisse un programme en fond. Ce programme héritait des sorties
 * du lanceur : la suite de nuit, terminée, a passé pour muette et a été coupée 15 min plus tard, verdict perdu.
 */
it.runIf(process.platform === 'win32')(
  'une commande finie rend la main sans attendre le programme qu’elle laisse en fond',
  async () => {
    const { racine, programme, script } = await preparer(`test-${process.pid}-fond`)
    const laisserEnFond = `require('node:child_process').spawn(process.execPath, ${JSON.stringify([script, 'fond'])}, { detached: true, stdio: 'ignore', windowsHide: true }).unref();process.stdout.write('fini')`
    let rendue = false
    const commande = sortieDe(programme, ['--plafond', process.execPath, '-e', laisserEnFond]).then(
      (issue) => {
        rendue = true
        return issue
      }
    )
    try {
      await attendreQue(() => existsSync(join(racine, 'fond.pid')))
      await attendreQue(() => rendue)
      expect(existsSync(join(racine, 'fond.fini'))).toBe(false)
      expect(await commande).toEqual({ sortie: 'fini', code: 0 })
    } finally {
      writeFileSync(join(racine, 'fin'), '')
      await commande
      await attendreQue(() => existsSync(join(racine, 'fond.fini')))
    }
  }
)

/**
 * CHAQUE LANCEMENT ENTRE DANS LE GROUPE, D'OÙ QU'IL VIENNE. Windows refuse (erreur 5) un processus tenu
 * par un autre job que ceux des membres présents. Or Node range ses enfants dans un job à lui, et
 * Windows ouvre un job (0x800, sortie permise) à chaque ouverture de l'app : les contrôles, puis les
 * agents d'une app rouverte pendant que d'anciens tournaient, restaient sans limite.
 */
const FENETRE = String.raw`param([string]$Groupe, [string]$Pids, [string]$Programme, [string]$Script, [string]$Nom)
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class Fenetre {
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenJobObject(uint a, bool i, string n);
  [DllImport("kernel32.dll")] static extern bool SetInformationJobObject(IntPtr j, int c, byte[] b, int l);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr j, int c, uint[] b, int l, IntPtr r);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern bool IsProcessInJob(IntPtr p, IntPtr j, out bool r);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, int p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static bool Ouvrir() {
    IntPtr j = CreateJobObject(IntPtr.Zero, null); var b = new byte[144]; b[17] = 0x08;
    return SetInformationJobObject(j, 9, b, 144) && AssignProcessToJobObject(j, GetCurrentProcess());
  }
  public static string Lire(string nom, string pids) {
    IntPtr j = OpenJobObject(4, false, nom); var b = new uint[2];
    if (j == IntPtr.Zero || !QueryInformationJobObject(j, 15, b, 8, IntPtr.Zero)) return "groupe illisible";
    string s = "limite " + b[1];
    foreach (string p in pids.Split(',')) { bool r; s += IsProcessInJob(OpenProcess(0x1000, false, int.Parse(p)), j, out r) && r ? " dedans" : " DEHORS"; }
    return s;
  }
}
'@
if ($Pids) { [Console]::Out.Write([Fenetre]::Lire("Local\autowin-plafond-$Groupe", $Pids)); exit 0 }
if (-not [Fenetre]::Ouvrir()) { throw 'job de la fenetre refuse' }
& $Programme --plafond $env:AUTOWIN_NODE_DU_TEST $Script $Nom
exit $LASTEXITCODE
`

const lireSortie = async (bin: string, args: string[]): Promise<string> =>
  (await sortieDe(bin, args)).sortie

/** Le programme fabriqué, le groupe d'essai choisi, et un script qui vit jusqu'au fichier `fin`. */
async function preparer(
  groupe: string
): Promise<{ racine: string; programme: string; script: string }> {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-plafond-'))
  dossiers.push(racine)
  vi.stubEnv('AUTOWIN_RUN_JOURNAL_ROOT', racine)
  vi.stubEnv('AUTOWIN_NODE_DU_TEST', process.execPath)
  vi.stubEnv('AUTOWIN_PLAFOND_PROCESSEUR', `50:${groupe}-fabrication`)
  // Le premier agent fabrique le programme s'il manque.
  await spawnSurvivable({ bin: process.execPath, args: ['-e', '0'], journalRoot: racine })
    .journalRange
  vi.stubEnv('AUTOWIN_PLAFOND_PROCESSEUR', `50:${groupe}`)
  const script = join(racine, 'membre.cjs')
  writeFileSync(
    script,
    `const fs = require('node:fs'), { join } = require('node:path')
const pid = join(__dirname, process.argv[2])
fs.writeFileSync(pid + '.brouillon', String(process.pid))
fs.renameSync(pid + '.brouillon', pid + '.pid')
setInterval(() => {
  // Dossier retiré par un test en échec : ne pas lui survivre.
  if (!fs.existsSync(__filename)) process.exit(1)
  if (!fs.existsSync(join(__dirname, 'fin'))) return
  fs.writeFileSync(pid + '.fini', '')
  process.exit(0)
}, 50)`
  )
  const programmes = process.env.AUTOWIN_RELAIS_PROGRAMMES || join(racine, '.runtime')
  return { racine, programme: join(programmes, NOM_DU_PROGRAMME), script }
}

type Origine = 'contrôle' | 'agent' | 'app rouverte'

it
  .runIf(process.platform === 'win32')
  .each<Origine[][]>([
    [['contrôle', 'agent']],
    [['agent', 'contrôle']],
    [['app rouverte', 'app rouverte', 'agent']]
  ])('entre dans le groupe commun, dans cet ordre : %j', async (ordre) => {
  const groupe = `test-${process.pid}-${ordre.join('-').replace(/[^a-z-]/g, '')}`
  const { racine, programme, script } = await preparer(groupe)
  const fenetre = join(racine, 'fenetre.ps1')
  writeFileSync(fenetre, FENETRE)
  // prettier-ignore
  const powershell = (...args: string[]): [string, string[]] => ['powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fenetre, ...args]]

  const fins: Promise<string>[] = []
  const pids: string[] = []
  try {
    // Chacun vit encore quand le suivant arrive : un groupe vide accepte n'importe qui.
    for (const [n, origine] of ordre.entries()) {
      const nom = `membre-${n}`
      if (origine === 'agent') {
        const run = spawnSurvivable({
          bin: process.execPath,
          args: [script, nom],
          journalRoot: racine,
          runId: nom
        })
        fins.push(
          run.journalRange!.then(() =>
            existsSync(run.diagnosticPath!) ? readFileSync(run.diagnosticPath!, 'utf8') : ''
          )
        )
      } else if (origine === 'contrôle') {
        fins.push(jouer(process.execPath, [script, nom]).then((r) => r.sortie))
      } else {
        // prettier-ignore
        fins.push(lireSortie(...powershell('-Programme', programme, '-Script', script, '-Nom', nom)))
      }
      await attendreQue(() => existsSync(join(racine, `${nom}.pid`)))
      pids.push(readFileSync(join(racine, `${nom}.pid`), 'utf8'))
    }
    expect(await lireSortie(...powershell('-Groupe', groupe, '-Pids', pids.join(',')))).toBe(
      `limite 5000${' dedans'.repeat(ordre.length)}`
    )
  } finally {
    writeFileSync(join(racine, 'fin'), '')
  }
  expect(await Promise.all(fins)).toEqual(ordre.map(() => ''))
})

it.runIf(process.platform === 'win32')(
  'un agent survit à la mort de l’app, même si un contrôle a ouvert le groupe avant lui',
  async () => {
    const { racine, programme, script } = await preparer(`test-${process.pid}-survie`)
    const pidDe = async (nom: string): Promise<number> => {
      await attendreQue(() => existsSync(join(racine, `${nom}.pid`)))
      return Number(readFileSync(join(racine, `${nom}.pid`), 'utf8'))
    }
    const args = JSON.stringify(['--plafond', process.execPath, script, 'controle'])
    const app = spawn(
      process.execPath,
      [
        '-e',
        `require('node:child_process').spawn(${JSON.stringify(programme)}, ${args}, { windowsHide: true });setInterval(() => {}, 1000)`
      ],
      { windowsHide: true, stdio: 'ignore' }
    )
    try {
      const controle = await pidDe('controle')
      const agent = spawnSurvivable({
        bin: process.execPath,
        args: [script, 'agent'],
        journalRoot: racine
      })
      await pidDe('agent')
      app.kill()
      // Le contrôle, lui, part avec l'app.
      await attendreQue(() => {
        try {
          return !process.kill(controle, 0)
        } catch {
          return true
        }
      })
      writeFileSync(join(racine, 'fin'), '')
      await agent.journalRange
      // Pas son code de sortie : tué par la fermeture d'un job, un processus rend 0 aussi.
      expect(existsSync(join(racine, 'agent.fini'))).toBe(true)
    } finally {
      app.kill()
      writeFileSync(join(racine, 'fin'), '')
    }
  }
)
