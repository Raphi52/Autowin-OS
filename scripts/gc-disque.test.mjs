import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, parse, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  balayer,
  corbeilleDuDisque,
  corbeillesConnues,
  depotEtDonnees,
  familleDe,
  ignoresParGit,
  inventorier,
  peser,
  protegeDuDepot,
  tempDesAgents
} from './gc-disque.mjs'

/*
 * Tout se joue dans un poste jetable : dépôt, données, temporaire et dossier personnel factices.
 * Les noms reprennent ce que la mesure du 07/11 a trouvé sur un vrai poste (`.autowin-tmp/conv-…`,
 * `Audit/headless-instances/…`, `Outlook Logging`, `artifacts/`, sessions `*.jsonl`).
 */
const SCRIPT = fileURLToPath(new URL('./gc-disque.mjs', import.meta.url))
const MAINTENANT = new Date(2026, 10, 7, 8, 0, 0).getTime()
const JOUR = 86_400_000

let poste
let ctx
let ignores

function fichier(chemin, ageJours, contenu = 'x') {
  mkdirSync(dirname(chemin), { recursive: true })
  writeFileSync(chemin, contenu)
  const quand = new Date(MAINTENANT - ageJours * JOUR)
  utimesSync(chemin, quand, quand)
}

const chemins = (liste) => liste.map((c) => c.chemin)

beforeEach(() => {
  poste = mkdtempSync(join(tmpdir(), 'autowin-gc-disque-'))
  const depot = join(poste, 'depot')
  const donnees = join(depot, '.autowin-data')
  mkdirSync(join(donnees, 'autowin-os'), { recursive: true })
  ignores = []
  ctx = {
    depot,
    donnees,
    temp: join(poste, 'Temp'),
    home: join(poste, 'home'),
    maintenant: MAINTENANT,
    ignoresGit: () => ignores,
    // Les fichiers de ces tests viennent d'être créés : seul leur mtime se vieillit (`fichier`).
    dateDArrivee: () => 0,
    seuilAVerifier: 0,
    seuilLourd: 1,
    seuilCroissance: 5
  }
})

describe('inventorier — ce qui est candidat', () => {
  it('prend un brouillon de fil calme depuis 7 jours, garde celui qui a un fichier récent', () => {
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1', 'rendu.png'), 10)
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-2', 'vieux.mp4'), 40)
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-2', 'script.py'), 2)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([join(ctx.depot, '.autowin-tmp', 'conv-1')])
    expect(bilan.candidats[0].familles).toEqual({ image: 1 })
  })

  it('pèse chaque reste une seule fois : la pesée de la zone sert aussi à le juger', () => {
    // Le 13/11, le budget de 3 min par zone a coupé 100 dossiers des brouillons et des instances de
    // capture : chacun était parcouru deux fois, une pour peser la zone, une pour le juger.
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1', 'rendu.png'), 10)
    fichier(join(ctx.depot, 'Audit', 'headless-instances', 'sonde-adf', 'Cookies'), 9)
    const pesees = []
    ctx.peser = (chemin, options) => {
      pesees.push(chemin)
      return peser(chemin, options)
    }

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual(
      expect.arrayContaining([
        join(ctx.depot, '.autowin-tmp', 'conv-1'),
        join(ctx.depot, 'Audit', 'headless-instances', 'sonde-adf')
      ])
    )
    for (const reste of chemins(bilan.candidats))
      expect(pesees.filter((c) => c === reste)).toHaveLength(1)
  })

  it('prend une instance de capture calme, et jamais un environnement Python ni un cache', () => {
    fichier(join(ctx.depot, 'Audit', 'headless-instances', 'sonde-adf', 'Cookies'), 9)
    fichier(join(ctx.depot, 'Audit', 'headless-instances', 'chat-conv-9', 'Cookies'), 1)
    fichier(join(ctx.temp, 'brainvenv', 'pyvenv.cfg'), 90)
    fichier(join(ctx.temp, 'fastembed_cache', 'modele.onnx'), 90)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([
      join(ctx.depot, 'Audit', 'headless-instances', 'sonde-adf')
    ])
    expect(bilan.aVerifier.map((v) => v.motif)).toEqual(
      expect.arrayContaining([
        'environnement Python : servi sans être modifié',
        'cache : servi sans être modifié, se retélécharge'
      ])
    )
  })

  it('dans le temporaire de Windows : 14 jours de calme, et jamais le dossier claude', () => {
    fichier(join(ctx.temp, 'Outlook Logging', 'OUTLOOK-1.etl'), 46)
    fichier(join(ctx.temp, 'installeur.msi'), 15)
    fichier(join(ctx.temp, 'recent.txt'), 13)
    fichier(join(ctx.temp, 'claude', 'session', 'vieux.json'), 90)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats).sort()).toEqual(
      [join(ctx.temp, 'Outlook Logging'), join(ctx.temp, 'installeur.msi')].sort()
    )
  })

  it('le temporaire des agents suit la même règle que celui de Windows', () => {
    // Le 24/12, 105 Go étaient dans `D:\Temp`, qu'aucune zone ne pesait.
    ctx.tempAgents = join(poste, 'disque-D', 'Temp')
    for (const temp of [ctx.temp, ctx.tempAgents]) {
      fichier(join(temp, 'reda-1', 'copie.bin'), 15, 'xxxx')
      fichier(join(temp, 'conv-2', 'du-jour.txt'), 1)
      fichier(join(temp, 'conv-2', 'vieux.log'), 14)
      fichier(join(temp, 'recent.txt'), 13)
      fichier(join(temp, 'claude', 'session', 'vieux.json'), 90)
      fichier(join(temp, 'clone', '.git', 'HEAD'), 40)
      fichier(join(temp, 'env', 'pyvenv.cfg'), 40)
      fichier(join(temp, 'swap.vhdx'), 40)
    }

    const bilan = inventorier(ctx)
    const de = (zone, liste) =>
      liste
        .filter((c) => c.zone === zone)
        .map((c) => [
          relative(zone === 'temp-agents' ? ctx.tempAgents : ctx.temp, c.chemin),
          c.motif
        ])
        .sort()

    expect(de('temp-agents', bilan.candidats).map(([chemin]) => chemin)).toEqual([
      join('conv-2', 'vieux.log'),
      'reda-1'
    ])
    expect(de('temp-agents', bilan.candidats)).toEqual(de('temp-windows', bilan.candidats))
    expect(de('temp-agents', bilan.aVerifier)).toEqual(de('temp-windows', bilan.aVerifier))
    expect(bilan.zones.find((z) => z.id === 'temp-agents')).toMatchObject({ fichiers: 8 })
  })

  it('un fichier copié hier avec sa vieille date n’est pas calme : il sert peut-être encore', () => {
    // Le 24/12 : `D:\Temp\lot12\VBCSCompiler`, copié la veille par un lot en cours, datait de 80 jours.
    const hier = MAINTENANT - JOUR
    fichier(join(ctx.temp, 'lot12', 'VBCSCompiler', 'compilateur.dll'), 80)
    fichier(join(ctx.temp, 'lot12', 'du-jour.txt'), 0)
    ctx.dateDArrivee = () => hier
    expect(inventorier(ctx).candidats).toEqual([])

    // Sans réglage, c'est la vraie date de création du fichier qui compte : aujourd'hui.
    delete ctx.dateDArrivee
    ctx.maintenant = Date.now()
    expect(inventorier(ctx).candidats).toEqual([])

    // Le jumeau : arrivé lui aussi il y a longtemps, il part.
    ctx.maintenant = Date.now() + 20 * JOUR
    fichier(join(ctx.temp, 'lot12', 'du-jour.txt'), 0)
    expect(chemins(inventorier(ctx).candidats)).toEqual([join(ctx.temp, 'lot12')])
  })

  it('le temporaire des agents a son propre temps de pesée : il ne coupe pas celui de Windows', () => {
    // 557 000 fichiers le 24/12 : 85 s de pesée à lui seul, sur les 180 s d'une zone.
    ctx.tempAgents = join(poste, 'disque-D', 'Temp')
    fichier(join(ctx.tempAgents, 'lourd', 'a.bin'), 20)
    fichier(join(ctx.temp, 'vieux.txt'), 20)
    ctx.dureeMaxParZoneMs = 40
    ctx.peser = (chemin, options) => {
      if (chemin.startsWith(ctx.tempAgents)) while (Date.now() <= options.echeance);
      return peser(chemin, options)
    }

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([join(ctx.temp, 'vieux.txt')])
    expect(bilan.sondesEnEchec.map((s) => s.zone)).toEqual(['temp-agents'])
  })

  it('jamais un disque virtuel du temporaire, même calme (swap de WSL)', () => {
    fichier(join(ctx.temp, 'A67C44B8-GUID', 'swap.vhdx'), 40)
    fichier(join(ctx.temp, 'vieux.vhdx'), 40)

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
    expect(bilan.aVerifier.map((v) => [v.chemin, v.motif]).sort()).toEqual(
      [
        [join(ctx.temp, 'A67C44B8-GUID'), 'disque virtuel : peut être monté (WSL, Docker)'],
        [join(ctx.temp, 'vieux.vhdx'), 'disque virtuel : peut être monté (WSL, Docker)']
      ].sort()
    )
  })

  it('les profils de bureaux cachés fermés depuis 30 jours, jamais un bureau ouvert ni un profil nommé', () => {
    ctx.localAppData = join(poste, 'Local')
    const hdesk = join(ctx.localAppData, 'autowin-hdesk')
    fichier(join(hdesk, 'webview2', 'capfiche-315', 'EBWebView', 'Local State'), 45)
    fichier(join(hdesk, 'profils', 'chat-conv-1019', 'Default', 'Cookies'), 31)
    fichier(join(hdesk, 'profils', 'chat-conv-2429', 'Default', 'Cookies'), 3)
    fichier(join(hdesk, 'webview2', 'ouvert-1', 'EBWebView', 'Local State'), 60)
    fichier(join(hdesk, 'ouvert-1.json'), 0, '{}')
    fichier(join(hdesk, 'edge-teams', 'Default', 'Cookies'), 90)

    const bilan = inventorier(ctx)
    const candidats = bilan.candidats.filter((c) => c.zone === 'bureaux-caches')

    expect(chemins(candidats).sort()).toEqual(
      [join(hdesk, 'webview2', 'capfiche-315'), join(hdesk, 'profils', 'chat-conv-1019')].sort()
    )
    expect(candidats[0].motif).toMatch(/bureau caché fermé$/u)
    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({
        chemin: join(hdesk, 'webview2', 'ouvert-1'),
        motif: 'bureau caché encore ouvert (fiche du registre présente)'
      })
    )
  })

  it('les vidages de plantage et rapports d’erreur de Windows de plus de 14 jours', () => {
    ctx.localAppData = join(poste, 'Local')
    const wer = join(ctx.localAppData, 'Microsoft', 'Windows', 'WER')
    fichier(join(ctx.localAppData, 'CrashDumps', 'electron.exe.1234.dmp'), 20)
    fichier(join(ctx.localAppData, 'CrashDumps', 'node.exe.99.dmp'), 2)
    fichier(join(wer, 'ReportArchive', 'AppCrash_x', 'Report.wer'), 15)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats.filter((c) => c.zone === 'diagnostics-windows')).sort()).toEqual(
      [
        join(ctx.localAppData, 'CrashDumps', 'electron.exe.1234.dmp'),
        join(wer, 'ReportArchive', 'AppCrash_x')
      ].sort()
    )
  })

  it('dans les Téléchargements, seuls les installeurs de plus de 30 jours partent', () => {
    const telechargements = join(ctx.home, 'Downloads')
    fichier(join(telechargements, 'Docker Desktop Installer.exe'), 40, 'x'.repeat(10))
    fichier(join(telechargements, 'Git-2.54.0-64-bit.exe'), 10)
    fichier(join(telechargements, 'contrat.pdf'), 400)
    fichier(join(telechargements, 'photos', 'vacances.jpg'), 400, 'x'.repeat(10))
    fichier(join(telechargements, 'outil.exe', 'lisezmoi.txt'), 400)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([
      join(telechargements, 'Docker Desktop Installer.exe')
    ])
    // Le reste n'a pas de règle : ce qui y est lourd se montre, comme avant.
    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({
        chemin: join(telechargements, 'photos'),
        motif: 'lourd, et aucune règle de restes ne juge cette zone'
      })
    )
    expect(chemins(bilan.aVerifier)).not.toContain(
      join(telechargements, 'Docker Desktop Installer.exe')
    )
  })

  it('un dossier temporaire encore actif rend quand même ses vieux fichiers', () => {
    fichier(join(ctx.temp, 'Outlook Logging', 'OUTLOOK-sept.etl'), 46)
    fichier(join(ctx.temp, 'Outlook Logging', 'OUTLOOK-hier.etl'), 1)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([
      join(ctx.temp, 'Outlook Logging', 'OUTLOOK-sept.etl')
    ])
  })

  it('garde un brouillon qui porte une copie git, même enfouie', () => {
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1332', 'preuve-note-845', '.git', 'HEAD'), 20)
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1332', 'preuve-note-845', 'note.md'), 20)

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({
        chemin: join(ctx.depot, '.autowin-tmp', 'conv-1332'),
        motif: 'copie git : son tri relève de /git'
      })
    )
  })

  it('un brouillon que git liste aussi n’est jugé qu’une fois, par sa propre zone', () => {
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-7', 'a.png'), 10)
    ignores = ['.autowin-tmp/', '.autowin-tmp/conv-7/']

    const bilan = inventorier(ctx)

    expect(bilan.candidats.map((c) => [c.zone, c.chemin])).toEqual([
      ['brouillons', join(ctx.depot, '.autowin-tmp', 'conv-7')]
    ])
  })

  it('les sessions Claude de plus de 30 jours, jamais les identités de claude-accounts', () => {
    const comptes = join(ctx.donnees, 'autowin-os', 'claude-accounts', 'compte-1')
    fichier(join(ctx.home, '.claude', 'projects', 'D--depot', 'a.jsonl'), 40)
    fichier(join(ctx.home, '.claude', 'projects', 'D--depot', 'b.jsonl'), 5)
    fichier(join(comptes, 'projects', 'D--depot', 'c.jsonl'), 31)
    fichier(join(comptes, '.credentials.json'), 200)

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats).sort()).toEqual(
      [
        join(ctx.home, '.claude', 'projects', 'D--depot', 'a.jsonl'),
        join(comptes, 'projects', 'D--depot', 'c.jsonl')
      ].sort()
    )
  })

  it('garde une vieille session qu’un fil du chat reprendra', () => {
    const projet = join(ctx.home, '.claude', 'projects', 'D--depot')
    fichier(join(projet, '6A71CBF9-f0ac-46a2-baa9-a0a4f7c56a55.jsonl'), 60)
    fichier(join(projet, '6a71cbf9-f0ac-46a2-baa9-a0a4f7c56a55', 'subagents', 'x.jsonl'), 60)
    fichier(join(projet, '4b287794-22b3-4a6d-9c60-5530171a35ce.jsonl'), 60)
    fichier(
      join(ctx.donnees, 'autowin-os', 'chat-sessions.json'),
      0,
      JSON.stringify({
        'conv-1': { key: 'claude:opus:default', sessionId: '6a71cbf9-f0ac-46a2-baa9-a0a4f7c56a55' }
      })
    )

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([
      join(projet, '4b287794-22b3-4a6d-9c60-5530171a35ce.jsonl')
    ])
  })

  it('index des sessions illisible : aucune session jugée, et la sonde le dit', () => {
    fichier(join(ctx.home, '.claude', 'projects', 'D--depot', 'a.jsonl'), 60)
    fichier(join(ctx.donnees, 'autowin-os', 'chat-sessions.json'), 0, '{ tronqué')

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
    expect(bilan.sondesEnEchec).toContainEqual(
      expect.objectContaining({
        zone: 'sessions-claude',
        motif: 'chat-sessions.json illisible : aucune session jugée'
      })
    )
  })

  it('dans le dépôt : les restes ignorés par git, sans les dossiers protégés ni les autres zones', () => {
    fichier(join(ctx.depot, 'electron.vite.config.1793474716496.mjs'), 20)
    fichier(join(ctx.depot, 'node_modules', 'paquet', 'index.js'), 400)
    fichier(join(ctx.depot, 'dist', 'Autowin.exe'), 400)
    fichier(join(ctx.depot, 'brain', 'tooling', 'index', 'x.bin'), 400)
    fichier(join(ctx.depot, 'Audit', 'draft-conv-1114', 'a.png'), 30)
    fichier(join(ctx.depot, 'Audit', 'headless-instances', 'vive', 'Cookies'), 1)
    fichier(join(ctx.depot, 'artifacts', 'vieille.png'), 30)
    fichier(join(ctx.depot, 'artifacts', 'du-jour.png'), 0)
    fichier(join(ctx.depot, 'bench', 'clone', '.git', 'HEAD'), 60)
    ignores = [
      '.autowin-data/',
      '.autowin-tmp/',
      'Audit/',
      'artifacts/',
      'bench/clone/',
      'brain/tooling/index/',
      'dist/',
      'electron.vite.config.1793474716496.mjs',
      'node_modules/',
      'tsconfig.node.tsbuildinfo'
    ]

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats).sort()).toEqual(
      [
        join(ctx.depot, 'electron.vite.config.1793474716496.mjs'),
        join(ctx.depot, 'Audit', 'draft-conv-1114'),
        join(ctx.depot, 'artifacts', 'vieille.png')
      ].sort()
    )
    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({
        chemin: join(ctx.depot, 'bench', 'clone'),
        motif: 'copie git : son tri relève de /git'
      })
    )
  })

  it('ne suit jamais une jonction, ni pour peser ni pour déplacer', () => {
    const cible = join(poste, 'ailleurs')
    fichier(join(cible, 'precieux.ts'), 90)
    mkdirSync(join(ctx.depot, '.autowin-tmp'), { recursive: true })
    symlinkSync(cible, join(ctx.depot, '.autowin-tmp', 'lien'), 'junction')

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
  })

  it('git illisible : aucun reste du dépôt jugé, et la sonde le dit', () => {
    fichier(join(ctx.depot, 'vieux.log'), 90)
    ctx.ignoresGit = () => null

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
    expect(bilan.sondesEnEchec).toContainEqual(
      expect.objectContaining({
        zone: 'restes-du-depot',
        motif: 'git illisible : aucun reste jugé'
      })
    )
  })
})

/*
 * Le cas réel du 08/12 : 89 restes de copies de travail sans `.git` (retraits coupés par un fichier
 * verrouillé avant le 27/11), au moins 22 Go. Leur dépôt n'est nommé que par une copie voisine encore liée.
 */
describe('inventorier — restes de copies de travail sans lien git', () => {
  const git = (cwd, ...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' })
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} : ${r.stderr}`)
    return r.stdout
  }
  let copies
  let projet

  beforeEach(() => {
    copies = join(ctx.donnees, 'autowin-os', 'copies-de-taches')
    // Chemin long : git écrit le `gitdir:` des copies sans le nom court 8.3 du temporaire Windows.
    mkdirSync(join(poste, 'projet'))
    projet = realpathSync.native(join(poste, 'projet'))
    git(projet, 'init', '-q')
    git(projet, 'config', 'user.email', 'test@example.invalid')
    git(projet, 'config', 'user.name', 'test')
    git(projet, 'config', 'core.autocrlf', 'false')
    fichier(join(projet, '.gitignore'), 0, 'bin/\n')
    fichier(join(projet, 'src', 'ecran.cs'), 0, 'class Ecran {}\n')
    fichier(join(projet, 'tests.ps1'), 0, 'Invoke-Pester\n')
    git(projet, 'add', '.')
    git(projet, 'commit', '-q', '-m', 'base')
    git(projet, 'worktree', 'add', '--detach', join(copies, 'run-lie-1'))
  })

  it('prend un reste calme dont le dépôt a tout, garde celui qui porte du travail', () => {
    // Retrait à moitié : plus de `.git` ni de `.gitignore`, un binaire verrouillé a survécu.
    fichier(join(copies, 'run-reste-1', 'src', 'ecran.cs'), 10, 'class Ecran {}\n')
    fichier(join(copies, 'run-reste-1', 'bin', 'Debug', 'Appli.dll'), 10, 'binaire')
    fichier(join(copies, 'run-inedit-1', 'src', 'ecran.cs'), 10, 'class Ecran {}\n')
    fichier(join(copies, 'run-inedit-1', 'src', 'nouveau.cs'), 10, 'class Nouveau {}\n')
    fichier(join(copies, 'run-recent-1', 'src', 'ecran.cs'), 2, 'class Ecran {}\n')

    const bilan = inventorier(ctx)

    expect(chemins(bilan.candidats)).toEqual([join(copies, 'run-reste-1')])
    expect(bilan.candidats[0].motif).toContain(`aucun fichier que ${projet} n’ait déjà`)
    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({
        chemin: join(copies, 'run-inedit-1'),
        motif: expect.stringContaining(`1 fichier(s) que ${projet} n’a pas`)
      })
    )
  })

  it('prend un reste réduit à sa jonction node_modules, sans toucher la cible', () => {
    const cible = join(poste, 'node_modules-du-depot')
    fichier(join(cible, 'paquet', 'index.js'), 90)
    mkdirSync(join(copies, 'conv-2002'), { recursive: true })
    symlinkSync(cible, join(copies, 'conv-2002', 'node_modules'), 'junction')
    const vieux = new Date(MAINTENANT - 10 * JOUR)
    utimesSync(join(copies, 'conv-2002'), vieux, vieux)

    const bilan = inventorier(ctx)
    const balayage = balayer(bilan.candidats, ctx)

    expect(bilan.candidats).toEqual([
      expect.objectContaining({
        chemin: join(copies, 'conv-2002'),
        taille: 0,
        motif: expect.stringContaining('aucun fichier : seulement des liens')
      })
    ])
    expect(balayage.echecs).toEqual([])
    expect(existsSync(join(copies, 'conv-2002'))).toBe(false)
    expect(existsSync(join(cible, 'paquet', 'index.js'))).toBe(true)
  })

  it('garde un run qui a encore son état, un reste sans dépôt connu, et laisse les noms posés par l’app', () => {
    fichier(join(copies, 'run-reprenable-1', 'src', 'ecran.cs'), 10, 'class Ecran {}\n')
    fichier(join(ctx.donnees, 'autowin-os', 'run-state', 'run-reprenable-1.json'), 10, '{}')
    fichier(join(copies, 'run-etranger-1', 'jeu', 'carte.luau'), 10, 'return {}\n')
    fichier(join(copies, 'a-supprimer__run-coupe-1', 'src', 'ecran.cs'), 10, 'class Ecran {}\n')

    const bilan = inventorier(ctx)

    expect(bilan.candidats).toEqual([])
    expect(bilan.aVerifier.map((v) => [parse(v.chemin).base, v.motif])).toEqual(
      expect.arrayContaining([
        ['run-reprenable-1', expect.stringContaining('run-state')],
        ['run-etranger-1', expect.stringContaining('aucun dépôt connu')]
      ])
    )
    expect(chemins(bilan.aVerifier)).not.toContain(join(copies, 'a-supprimer__run-coupe-1'))
  })
})

describe('inventorier — ce qui grossit et ce qui pèse', () => {
  it('signale un tas qui a grossi depuis la passe d’avant, même sans règle pour lui', () => {
    fichier(join(ctx.donnees, 'autowin-os', 'chat-artifacts', 'a.png'), 1, 'xx')
    inventorier(ctx)
    fichier(join(ctx.donnees, 'autowin-os', 'chat-artifacts', 'b.mp4'), 0, 'x'.repeat(10))

    const bilan = inventorier(ctx)

    expect(bilan.croissance).toEqual([
      expect.objectContaining({
        zone: 'donnees-autowin',
        chemin: join(ctx.donnees, 'autowin-os', 'chat-artifacts'),
        avant: 2,
        apres: 12
      })
    ])
    expect(existsSync(join(ctx.donnees, 'autowin-os', 'gc-inventaire.json'))).toBe(true)
  })

  it('pèse les corbeilles dans leur zone : une grosse corbeille ne coupe pas les données', () => {
    // Passe du 12/12 : la corbeille de 31 Gio du 13/11 a pris les 3 min de la zone des données
    // d'Autowin, et 123 de ses enfants, `autowin-os/` compris, n'ont pas été pesés.
    ctx.localAppData = join(poste, 'Local')
    const jour = join(ctx.donnees, 'gc-corbeille', '2026-11-07')
    fichier(join(jour, 'brouillon', 'a.png'), 30, 'x'.repeat(4))
    fichier(join(poste, 'Local', 'autowin-gc', 'gc-corbeille', '2026-11-07', 's.jsonl'), 30, 'xx')
    fichier(join(ctx.donnees, 'autowin-os', 'runs', 'RUN.md'), 1, 'x'.repeat(3))
    ctx.dureeMaxParZoneMs = 40
    ctx.peser = (chemin, options) => {
      // Une corbeille lourde : sa pesée dure plus que le budget de sa zone.
      if (chemin.includes('gc-corbeille')) while (Date.now() <= options.echeance);
      return peser(chemin, options)
    }

    const bilan = inventorier(ctx)
    const zone = (id) => bilan.zones.find((z) => z.id === id)

    expect(bilan.sondesEnEchec.filter((s) => s.zone === 'donnees-autowin')).toEqual([])
    expect(zone('donnees-autowin').familles).toEqual({ texte: 3 })
    expect(bilan.sondesEnEchec.map((s) => s.zone)).toContain('corbeilles')
  })

  it('pèse les corbeilles des deux disques, sans les montrer comme un tas lourd sans règle', () => {
    ctx.localAppData = join(poste, 'Local')
    const jourD = join(ctx.donnees, 'gc-corbeille', '2026-11-07')
    const jourC = join(poste, 'Local', 'autowin-gc', 'gc-corbeille', '2026-11-07')
    fichier(join(jourD, 'brouillon', 'a.png'), 30, 'x'.repeat(4))
    fichier(join(jourC, 's.jsonl'), 30, 'xx')

    const bilan = inventorier(ctx)

    expect(bilan.zones.find((z) => z.id === 'corbeilles').taille).toBe(6)
    expect(bilan.zones.find((z) => z.id === 'donnees-autowin').taille).toBe(0)
    expect(chemins(bilan.aVerifier)).not.toEqual(expect.arrayContaining([jourD]))
    expect(chemins(bilan.aVerifier)).not.toEqual(expect.arrayContaining([jourC]))
  })

  it('pèse par type, sans compter deux fois une zone logée dans une autre', () => {
    const comptes = join(ctx.donnees, 'autowin-os', 'claude-accounts', 'compte-1')
    fichier(join(comptes, 'projects', 'p', 's.jsonl'), 1, 'x'.repeat(7))
    fichier(join(ctx.donnees, 'autowin-os', 'runs', 'RUN.md'), 1, 'x'.repeat(3))

    const bilan = inventorier(ctx)
    const zone = (id) => bilan.zones.find((z) => z.id === id)

    expect(zone('sessions-claude').familles).toEqual({ journal: 7 })
    expect(zone('donnees-autowin').familles).toEqual({ texte: 3 })
  })

  it('signale la place qu’un disque perd hors de toute zone suivie', () => {
    // Passe du 15/11 : D: avait perdu 13 Go en un jour, dans des copies d'agents posées à la racine
    // du disque, que le ménage ne pesait pas.
    const disque = parse(resolve(ctx.donnees)).root.toUpperCase()
    const espace = (libre) => [{ disque, libre, total: 1000 }]
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1', 'a.txt'), 1, 'xxx')
    inventorier({ ...ctx, disques: espace(100) })
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1', 'b.txt'), 1, 'xxxx')

    const bilan = inventorier({ ...ctx, disques: espace(80), seuilPerteHorsZones: 10 })

    expect(bilan.aVerifier).toContainEqual(
      expect.objectContaining({ chemin: disque, taille: 16, perdu: 20, prisParLesZones: 4 })
    )
  })

  it('nomme les gros fichiers écrits hors des zones, puis dit de combien ils ont grossi', () => {
    // Passe du 20/11 : C: avait perdu 16,8 Go en un jour, dont 12,8 hors des zones. Le cache mail de
    // Kerio (12,5 Go) et le disque de Docker (6,5 Go), dans AppData\Local, ont été trouvés à la main.
    const disque = parse(resolve(ctx.home)).root.toUpperCase()
    const espace = (libre) => [{ disque, libre, total: 1000 }]
    fichier(join(ctx.home, 'AppData', 'Local', 'Ancien', 'archive.bin'), 10, 'x'.repeat(40))
    inventorier({ ...ctx, disques: espace(100) })
    const cache = join(ctx.home, 'AppData', 'Local', 'Kerio', 'cache.FDB')
    fichier(cache, 0, 'x'.repeat(30))
    fichier(join(ctx.home, 'AppData', 'Local', 'Kerio', 'debug.log'), 0, 'x')
    // Pesé par sa zone : ni compté hors des zones, ni suspect.
    fichier(join(ctx.home, 'Downloads', 'installeur.exe'), 0, 'x'.repeat(50))

    const bilan = inventorier({ ...ctx, disques: espace(20), seuilPerteHorsZones: 10 })

    expect(bilan.aVerifier.find((v) => v.chemin === disque)?.suspects).toEqual([
      expect.objectContaining({ chemin: cache, taille: 30 })
    ])
    fichier(cache, 0, 'x'.repeat(45))
    const lendemain = inventorier({ ...ctx, disques: espace(5), seuilPerteHorsZones: 10 })
    expect(lendemain.croissance).toContainEqual(
      expect.objectContaining({ zone: 'temoin', chemin: cache, avant: 30, apres: 45 })
    )
    // Sa croissance explique la place perdue : pas de nouvelle alerte, ni de nouvelle recherche.
    expect(lendemain.aVerifier.filter((v) => v.chemin === disque)).toEqual([])
  })

  it('ne signale rien quand les zones expliquent la place perdue, ni quand un balayage les vide', () => {
    const disque = parse(resolve(ctx.donnees)).root.toUpperCase()
    const espace = (libre) => [{ disque, libre, total: 1000 }]
    const gros = join(ctx.depot, '.autowin-tmp', 'conv-1', 'a.txt')
    fichier(gros, 1, 'x'.repeat(30))
    inventorier({ ...ctx, disques: espace(100) })
    fichier(join(ctx.depot, '.autowin-tmp', 'conv-1', 'b.txt'), 1, 'x'.repeat(20))
    const expliquee = inventorier({ ...ctx, disques: espace(80), seuilPerteHorsZones: 10 })
    // Un balayage déplace hors des zones sans rendre de place : la zone fond, le disque ne bouge pas.
    rmSync(gros)
    const balayee = inventorier({ ...ctx, disques: espace(80), seuilPerteHorsZones: 10 })

    for (const bilan of [expliquee, balayee])
      expect(bilan.aVerifier.filter((v) => v.chemin === disque)).toEqual([])
  })

  it('ne dit « sans règle » que d’un tas lourd qu’aucune autre passe du /gc ne juge', () => {
    // Passes du 11 au 13/11 : la corbeille, runs/ et chat-artifacts/ revenaient chaque jour à côté
    // du seul vrai tas sans règle (quartier-3d).
    fichier(join(ctx.donnees, 'gc-corbeille', '2026-11-01', 'MANIFEST.txt'), 1, 'xx')
    fichier(join(ctx.donnees, 'tmp', 'a.txt'), 1, 'xx')
    for (const dossier of ['runs', 'chat-artifacts', 'run-stdout', 'cause-en-cours'])
      fichier(join(ctx.donnees, 'autowin-os', dossier, 'a.txt'), 1, 'xx')
    fichier(join(ctx.donnees, 'quartier-3d', 'travail', 'rendu.png'), 1, 'xx')
    fichier(join(ctx.donnees, 'autowin-os', 'tmp', 'a.txt'), 1, 'xx')

    const bilan = inventorier(ctx)
    const sansRegle = bilan.aVerifier.filter((v) => v.motif.includes('aucune règle'))

    expect(chemins(sansRegle).sort()).toEqual(
      [join(ctx.donnees, 'autowin-os', 'tmp'), join(ctx.donnees, 'quartier-3d')].sort()
    )
  })
})

describe('inventorier — reprise d’une passe à l’autre quand le temps d’une zone est écoulé', () => {
  // 30/12 : 8 041 éléments du temporaire de Windows et 2 041 de celui des agents, toujours les
  // derniers de la liste, n'étaient examinés par aucune passe.
  const dansTemp = (...noms) => noms.map((nom) => join(ctx.temp, nom))

  /** Une passe dont le temps s'écoule pendant la pesée d'un élément choisi du temporaire. */
  function passe(estTropLong, options = {}) {
    let rang = 0
    return inventorier({
      ...ctx,
      avancer: true,
      dureeMaxParZoneMs: 300,
      peser: (chemin, reglages) => {
        if (dirname(chemin) === ctx.temp && estTropLong(parse(chemin).base, ++rang))
          while (Date.now() <= reglages.echeance);
        return peser(chemin, reglages)
      },
      ...options
    })
  }
  const auTroisieme = (_nom, rang) => rang === 3
  const candidats = (bilan) => chemins(bilan.candidats).sort()

  beforeEach(() => {
    for (const nom of ['a.txt', 'b.txt', 'c.txt', 'd.txt'])
      fichier(join(ctx.temp, nom), 20, 'xxxxxx')
  })

  it('reprend là où la passe d’avant s’est arrêtée, puis revient au début', () => {
    const premiere = passe(auTroisieme)

    expect(candidats(premiere)).toEqual(dansTemp('a.txt', 'b.txt'))
    expect(premiere.sondesEnEchec).toEqual([
      expect.objectContaining({ zone: 'temp-windows', chemin: join(ctx.temp, 'c.txt') }),
      expect.objectContaining({ zone: 'temp-windows', chemin: join(ctx.temp, 'd.txt'), remis: 1 })
    ])
    expect(candidats(passe(auTroisieme))).toEqual(dansTemp('c.txt', 'd.txt'))
    expect(candidats(passe(auTroisieme))).toEqual(dansTemp('a.txt', 'b.txt'))
  })

  it('reprend au suivant quand l’élément où elle s’était arrêtée a disparu', () => {
    passe(auTroisieme)
    rmSync(join(ctx.temp, 'c.txt'))

    expect(candidats(passe(auTroisieme))).toEqual(dansTemp('a.txt', 'd.txt'))
  })

  it('un élément trop long pour une passe entière ne bloque pas les suivants', () => {
    const b = (nom) => nom === 'b.txt'

    expect(candidats(passe(b))).toEqual(dansTemp('a.txt'))
    expect(candidats(passe(b))).toEqual([])
    expect(candidats(passe(b))).toEqual(dansTemp('a.txt', 'c.txt', 'd.txt'))
  })

  it('juge un dossier actif enfant par enfant avant de passer au suivant', () => {
    // Jugé après toute la pesée, il n'aurait plus de temps tant qu'une zone dépasse le sien.
    fichier(join(ctx.temp, 'a-actif', 'vieux.log'), 40)
    fichier(join(ctx.temp, 'a-actif', 'neuf.log'), 0)

    expect(candidats(passe((nom) => nom === 'b.txt'))).toContain(
      join(ctx.temp, 'a-actif', 'vieux.log')
    )
  })

  it('l’inventaire seul ne fait pas avancer la reprise : le balayage couvre ce qu’il a montré', () => {
    const inventaire = passe(auTroisieme, { avancer: false })

    expect(candidats(passe(auTroisieme))).toEqual(candidats(inventaire))
  })

  it('un élément remis garde son poids connu, et sa première pesée n’est pas une croissance', () => {
    const poids = (bilan) => bilan.zones.find((z) => z.id === 'temp-windows').taille
    passe(auTroisieme)
    const deuxieme = passe(auTroisieme)

    expect(deuxieme.croissance).toEqual([])
    expect(poids(deuxieme)).toBe(24)
    expect(passe(auTroisieme).croissance).toEqual([])
  })
})

describe('balayer', () => {
  it('déplace dans la corbeille du disque avec sa ligne de manifeste, et ne supprime rien', () => {
    const brouillon = join(ctx.depot, '.autowin-tmp', 'conv-1')
    fichier(join(brouillon, 'rendu.png'), 10, 'image')
    const { candidats } = inventorier(ctx)

    const balayage = balayer(candidats, ctx)

    expect(existsSync(brouillon)).toBe(false)
    expect(balayage.deplaces).toHaveLength(1)
    const arrivee = balayage.deplaces[0].vers
    expect(readFileSync(join(arrivee, 'rendu.png'), 'utf8')).toBe('image')
    expect(arrivee.startsWith(join(ctx.donnees, 'gc-corbeille', '2026-11-07'))).toBe(true)
    const manifeste = readFileSync(
      join(ctx.donnees, 'gc-corbeille', '2026-11-07', 'MANIFEST.txt'),
      'utf8'
    )
    expect(manifeste).toContain(brouillon)
    expect(manifeste).toContain('brouillons : rien de modifié depuis 10 j (seuil 7 j)')
  })

  it('dit pour chaque corbeille si la purge supprimera sans demander', () => {
    ctx.localAppData = join(poste, 'Local')
    fichier(join(ctx.donnees, 'autowin-os', 'gc-purge-auto.json'), 0, '\uFEFF{"enabled": true}')
    fichier(
      join(poste, 'Local', 'autowin-gc', 'autowin-os', 'gc-purge-auto.json'),
      0,
      '{"enabled": "oui"}'
    )

    expect(corbeillesConnues(ctx).map((c) => c.accordDonne)).toEqual([true, false])
  })

  it('laisse en place un reste dont le disque n’a pas de corbeille', () => {
    const ailleurs = { ...ctx, donnees: 'Q:\\donnees', localAppData: undefined }
    expect(corbeilleDuDisque('C:\\Temp\\x', ailleurs)).toBeNull()
    expect(
      corbeilleDuDisque('C:\\Temp\\x', {
        ...ailleurs,
        localAppData: 'C:\\Users\\u\\AppData\\Local'
      })
    ).toBe(join('C:\\Users\\u\\AppData\\Local', 'autowin-gc', 'gc-corbeille'))

    const balayage = balayer(
      [{ chemin: 'R:\\perdu', taille: 1, zone: 'temp-windows', motif: 'x' }],
      ailleurs
    )

    expect(balayage.echecs).toEqual([
      { chemin: 'R:\\perdu', motif: 'aucune corbeille sur ce disque : laissé en place' }
    ])
  })
})

/*
 * Le 24/12, git a dépassé ses 2 minutes en parcourant une corbeille de 43 Go : aucun fichier ignoré du
 * dépôt n'a été jugé ce jour-là. Un vrai dépôt, parce que c'est le comportement de git qui compte.
 */
describe('ignoresParGit', () => {
  const git = (...args) => {
    const sortie = spawnSync('git', ['-C', ctx.depot, ...args], { encoding: 'utf8' })
    expect(sortie.status, sortie.stderr).toBe(0)
  }
  beforeEach(() => {
    git('init', '-q')
    fichier(
      join(ctx.depot, '.gitignore'),
      1,
      '.autowin-data\n.autowin-tmp/\n*.log\n*.tmp\n/vide/\n'
    )
  })

  it('n’entre pas dans la corbeille : git la nomme sans savoir ce qu’elle contient', () => {
    // Seul un parcours complet apprend à git qu'un dossier ignoré ne porte aucun fichier ; il le tait
    // alors. `.autowin-data/` nommé ici prouve qu'il ne l'a pas ouvert.
    mkdirSync(join(ctx.depot, '.autowin-data', 'gc-corbeille', '2026-12-08', 'D', 'vide'), {
      recursive: true
    })

    expect(ignoresParGit(ctx.depot)).toEqual(['.autowin-data/'])
  })

  it('rend un dossier dont tout est ignoré en un seul reste, comme avant', () => {
    // `.pytest_cache/` porte son propre `.gitignore` (`*`) : jugé fichier par fichier, il pouvait partir
    // le premier, et le reste du dossier devenait du travail non suivi.
    fichier(join(ctx.depot, '.pytest_cache', '.gitignore'), 30, '*\n')
    fichier(join(ctx.depot, '.pytest_cache', 'README.md'), 30)
    fichier(join(ctx.depot, '.pytest_cache', 'v', 'cache', 'lastfailed'), 1)
    fichier(join(ctx.depot, 'sorties', 'a', 'passe.log'), 30)
    fichier(join(ctx.depot, 'sorties', 'b.tmp'), 30)
    // Un voisin non ignoré : le dossier reste ouvert, seul le fichier ignoré sort.
    fichier(join(ctx.depot, 'src', 'code.ts'), 30)
    fichier(join(ctx.depot, 'src', 'trace.log'), 30)
    fichier(join(ctx.depot, 'racine.log'), 30)
    mkdirSync(join(ctx.depot, 'vide'))

    expect(ignoresParGit(ctx.depot).sort()).toEqual([
      '.autowin-data/',
      '.pytest_cache/',
      'racine.log',
      'sorties/',
      'src/trace.log'
    ])
  })

  it('hors d’un dépôt : null, jamais une liste vide', () => {
    expect(ignoresParGit(join(poste, 'nulle-part'))).toBeNull()
  })
})

describe('outils', () => {
  it('range les fichiers par type', () => {
    expect(familleDe('a.PNG')).toBe('image')
    expect(familleDe('b.mp4')).toBe('video-son')
    expect(familleDe('c.md')).toBe('texte')
    expect(familleDe('d.ps1')).toBe('script')
    expect(familleDe('e.etl')).toBe('journal')
    expect(familleDe('Cookies')).toBe('cache-sans-extension')
  })

  it('situe le temporaire des agents : sur le disque des données, si Windows a le sien ailleurs', () => {
    const windows = 'C:\\Users\\x\\AppData\\Local\\Temp'
    expect(tempDesAgents({ donnees: 'D:\\AutoWinOS\\.autowin-data', temp: windows })).toBe(
      'D:\\Temp'
    )
    // Un seul disque : `C:\Temp` n'est pas un débord des agents, il est à l'utilisateur.
    expect(tempDesAgents({ donnees: 'c:\\Autowin\\.autowin-data', temp: windows })).toBeNull()
  })

  it('protège les dossiers construits ou propres du dépôt', () => {
    for (const rel of [
      'dist/',
      'out/',
      'node_modules/',
      'src/node_modules/',
      'entreprise/',
      'brain/x/',
      '.env.local',
      // La config locale du mod (13/11 : `tsconfig.json` étend `.claude-plugin/types/`), ignorée par
      // git parce que propre au poste, pas parce que jetable.
      'mods/autowin/tsconfig.json',
      'mods/autowin/.claude-plugin/types/'
    ])
      expect(protegeDuDepot(rel)).toBe(true)
    for (const rel of [
      'artifacts/',
      '.arena/banc-roblox/',
      'electron.vite.config.1.mjs',
      'scripts/__pycache__/'
    ])
      expect(protegeDuDepot(rel)).toBe(false)
  })

  it('depuis une copie de travail logée dans .autowin-data, vise le dépôt qui la porte', () => {
    const copie = join(
      'D:\\AutoWinOS',
      '.autowin-data',
      'autowin-os',
      'retours-de-tour',
      'essai',
      'scripts'
    )
    expect(depotEtDonnees(copie)).toEqual({
      depot: 'D:\\AutoWinOS',
      donnees: join('D:\\AutoWinOS', '.autowin-data')
    })
    expect(depotEtDonnees('D:\\AutoWinOS\\scripts').depot).toBe(join('D:\\AutoWinOS'))
  })

  it('refuse une option inconnue avec le code 2', () => {
    const sortie = spawnSync(process.execPath, ['--no-warnings', SCRIPT, '--supprimer'], {
      encoding: 'utf8'
    })
    expect(sortie.status).toBe(2)
  })
})
