import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { lireLesProgrammes, pausesDuProgramme } from './programme-interprete'

describe('pauses écrites dans un programme', () => {
  it.each([
    ['node.exe', 'await new Promise((r) => setTimeout(r, 300_000))', 300_000],
    ['node.exe', 'await new Promise((r) => setTimeout(r, 60 * 1000))', null],
    ['node.exe', 'while (!fini) await sleep(5000)', null],
    ['python.exe', 'time.sleep(60 * 5)', null],
    ['powershell.exe', '$p.WaitForExit()', null],
    ['node.exe', "node -e setTimeout(()=>console.log('fin'),170000)", 170_000],
    ['perl.exe', 'perl -e "sleep 170; print qq(fin)"', 170_000],
    ['perl.exe', 'perl -e "sleep($n)"', null]
  ])('%s : %s', (nom, code, dureeMs) => {
    expect(pausesDuProgramme(nom, code)).toMatchObject({ dureeMs })
  })

  it('un garde-fou n’est pas une pause', () => {
    expect(pausesDuProgramme('node.exe', 'setTimeout(() => process.exit(1), 9e5)')).toBeNull()
  })
})

describe('le script lancé', () => {
  let dossier: string
  beforeAll(async () => {
    dossier = await mkdtemp(join(tmpdir(), 'programme-'))
    await writeFile(join(dossier, 'a.mjs'), "import { dormir } from './b.mjs'\ndormir()")
    await writeFile(join(dossier, 'b.mjs'), 'export const dormir = () => sonner')
  })
  afterAll(() => rm(dossier, { recursive: true, force: true }))

  const lire = async (commande: string, nom = commande) =>
    (await lireLesProgrammes([{ pid: 7, nom: 'node.exe', commande }], { nom, dossier })).get(7)

  it('se lit avec ses modules voisins, depuis le dossier du tour', async () => {
    expect((await lire('node a.mjs'))?.texte).toContain('sonner')
  })
  it('introuvable : illisible, donc son silence ne prouve rien', async () => {
    expect(await lire('node absent.mjs')).toEqual({ illisible: true })
  })

  it('un script ordinaire (calcul, fichiers, clavier) est lu en entier', async () => {
    const texte = `import { readFileSync } from 'node:fs'
import { longueur } from './c.mjs'
const lignes = readFileSync(0, 'utf8').split('\\n').map((l) => l.trim())
for (const l of lignes) console.log(longueur(l))`
    await writeFile(join(dossier, 'c.mjs'), 'export const longueur = (l) => l.length')
    await writeFile(join(dossier, 'lit.mjs'), texte)
    const lu = await lire('node lit.mjs')
    expect(lu?.texte).toContain(texte)
    expect(lu).not.toHaveProperty('illisible')
    // Son jumeau : le même, dont le voisin guette un fichier.
    await writeFile(
      join(dossier, 'c.mjs'),
      "import { watch } from 'node:fs'\nexport const longueur = (l) => watch(l)"
    )
    expect(await lire('node lit.mjs')).toMatchObject({ illisible: true })
  })

  const python = 'python.exe'
  const powershell = 'powershell.exe'
  it.each([
    ['node.exe', 'node C:\\p\\node_modules\\eslint\\bin\\eslint.js a.mjs'],
    ['node.exe', 'node -e "x"'],
    ['node.exe', 'node -e "process.stdin.resume()"'],
    ['node.exe', `node -e "const {readFileSync}=require('fs'); console.log(readFileSync(0))"`],
    [python, 'python -c "import threading; l = threading.Lock(); l.acquire(); l.acquire()"'],
    [powershell, 'powershell -NoProfile -Command "[Console]::ReadLine()"'],
    [powershell, 'powershell -Command "$n = Get-Content a.txt | Measure-Object; git log -1"'],
    [
      powershell,
      'powershell -Command "foreach ($f in Get-ChildItem src -Filter *.ts) { $n += $f.Length }; Write-Output \\"n = $($n)\\""'
    ],
    [
      powershell,
      "powershell -Command \"<# Restart-Service #> foreach ($l in Get-Content 'a b.txt') { if ($l -match 'Restart-Service x') { $l.Trim() } } # fin\""
    ],
    [
      powershell,
      'powershell -Command "Get-ChildItem *.log | % { $_.Name } | Sort-Object; [Console]::ReadLine()"'
    ],
    // Le jumeau d'une fonction extraite puis donnée à une autre : celle-ci n'attend rien.
    ['node.exe', `node -e "const { promises: { stat } } = require('fs'); ['.'].forEach(stat)"`],
    [python, 'python -c "from os import (path, getcwd)\nprint(path.join(getcwd(), input()))"'],
    ['perl.exe', 'perl -ne "print"']
  ])('lu en entier, appels connus, il se juge sur ses mesures : %s, %s', async (nom, commande) => {
    expect((await lireLesProgrammes([{ pid: 7, nom, commande }], { nom: '', dossier })).size).toBe(
      0
    )
  })
  it.each([
    ['node.exe', 'node C:\\p\\node_modules\\vitest\\vitest.mjs run a.mjs'],
    ['node.exe', 'node -e "setTimeout(f, duree)"'],
    ['node.exe', 'node -e "setTimeout(() => process.exit(1), 9e5)"'],
    ['node.exe', 'node -e "require(\'colis\').go()"'],
    // `-p` est ici une option du script, qu'il faut donc lire.
    ['node.exe', 'node tiers.mjs -p 3000'],
    ['node.exe', 'node perdu.mjs'],
    [python, 'python -m paquet'],
    [python, 'python -c "import paquet; paquet.go()"'],
    [python, 'python -c "import threading; threading.Event().wait(170)"'],
    [powershell, 'powershell -NoProfile -Command -'],
    [powershell, 'powershell -Command "[Threading.Thread]::Sleep(170000)"'],
    ['perl.exe', 'perl -e "select(undef, undef, undef, 170)"']
  ])('non lu en entier, ou un minuteur cité, il dort peut-être : %s, %s', async (nom, commande) => {
    await writeFile(join(dossier, 'tiers.mjs'), "import x from 'colis'")
    await writeFile(join(dossier, 'perdu.mjs'), "import x from './absent.mjs'")
    const lus = await lireLesProgrammes([{ pid: 7, nom, commande }], { nom: '', dossier })
    expect(lus.get(7)).toMatchObject({ illisible: true })
  })
  /** Il attend un autre programme : service Windows, Excel, tuyau, fichier. Rien ne le montre chez lui. */
  it.each([
    [powershell, 'Get-CimInstance CIM_DataFile -Filter \\"FileSize > 9 and Version = \'zz\'\\"'],
    [powershell, '$n=@(Get-CimInstance CIM_DataFile).Count; $n'],
    [powershell, 'if ($x) { return Get-WmiObject Win32_Product }'],
    [powershell, "[wmi]'Win32_Service.Name=''x'''"],
    [powershell, '$e = New-Object -ComObject Excel.Application; $e.Workbooks.Open(1)'],
    [powershell, 'Restart-Service Spooler'],
    [powershell, 'Repair-WindowsImage -Online -RestoreHealth'],
    [powershell, 'Write-Output $(Get-WinEvent -LogName System)'],
    [powershell, "& 'C:\\outils\\x.exe'"],
    [powershell, 'Get-Content \\\\serveur\\partage\\a.txt'],
    [powershell, '[IO.Pipes.NamedPipeClientStream]::new(1)'],
    // Une commande se lit où qu'elle soit écrite, pas seulement en tête d'instruction.
    [powershell, "foreach ($f in Get-CimInstance CIM_DataFile -Filter 'x') { $f.Name }"],
    [powershell, 'foreach ($s in Restart-Service Spooler -PassThru) { $s.Name }'],
    [powershell, 'foreach ($s in\n  Restart-Service Spooler) { $s }'],
    [powershell, '$n += Get-CimInstance Win32_Product'],
    [powershell, 'git log && Restart-Service Spooler'],
    [powershell, 'switch -Regex (1) { 1 { Restart-Service Spooler } }'],
    [powershell, 'function Go { 1 } Restart-Service Spooler'],
    [powershell, '# function Restart-Service\nRestart-Service Spooler'],
    [powershell, 'echo a#b; Restart-Service Spooler'],
    [powershell, 'echo a `\n b; Restart-Service Spooler'],
    [powershell, 'Get-`CimInstance Win32_Product'],
    [powershell, 'foreach ($f in . $programme) { $f }'],
    [powershell, '\\"n = $(Get-CimInstance Win32_Product)\\"'],
    // Une méthode donnée par son nom.
    [powershell, '$services | ForEach-Object Refresh'],
    [powershell, "$services | % 'Refresh'"],
    [powershell, "$services.ForEach('Refresh')"],
    [powershell, "if ($s) { $s } % 'Refresh'"],
    [powershell, "do { $s } until ($x) % 'Refresh'"],
    [powershell, '3\\"; Restart-Service\\"'],
    [powershell, 'Sort-Object -D`\nRestart-Service Spooler'],
    [powershell, '$service.$methode()'],
    [powershell, '[ wmi ]$chemin'],
    [powershell, 'Get-ChildItem WSMan:\\localhost'],
    ['node.exe', "require('fs').watch('.', () => process.exit())"],
    ['node.exe', "const { watch } = require('fs'); [1].forEach(watch)"],
    ['node.exe', "const { watch: g } = require('fs'); const f = (x) => x; f(g)"],
    ['node.exe', "require('fs')['watch']('.')"],
    // Une fonction donnée à une autre, jamais appelée ici.
    ['node.exe', "const f = require('fs')['watch']; ['.'].forEach(f)"],
    ['node.exe', "const { promises: { watch } } = require('fs'); ['.'].forEach(watch)"],
    ['node.exe', "for (const { watch } of [require('fs')]) ['.'].forEach(watch)"],
    ['node.exe', "['http://x'].map(fetch)"],
    ['node.exe', "require('net').connect('\\\\.\\pipe\\x')"],
    ['node.exe', "require('net').createServer().listen(1)"],
    ['node.exe', "require('fs').readFileSync('\\\\.\\pipe\\x')"],
    ['node.exe', "new Function('go()')()"],
    ['node.exe', "process.on('message', console.log)"],
    [python, "import win32com.client; win32com.client.Dispatch('Excel.Application')"],
    [python, "open(r'\\\\.\\pipe\\x').read()"],
    [python, "import ctypes; ctypes.windll.user32.MessageBoxW(0, 'a', 'b', 0)"],
    [python, 'import platform; platform.uname()'],
    [python, 'from os import startfile as s; print(s)'],
    [python, "from os import (\n  startfile as s)\nlist(map(s, ['a.xls']))"],
    [python, "from os import \\\n  startfile as s\nlist(map(s, ['a.xls']))"],
    [python, "list(map(__import__, ['colis']))"],
    [python, 'import threading; l = threading.Lock(); l.acquire(True, 170)'],
    ['perl.exe', 'use Win32::OLE; Win32::OLE->new(1)']
  ])('ce qui attend un autre programme est inconnu : %s, %s', async (nom, code) => {
    const commande = `${nom} ${nom === powershell ? '-Command' : nom === python ? '-c' : '-e'} "${code}"`
    const lus = await lireLesProgrammes([{ pid: 7, nom, commande }], { nom: '', dossier })
    expect(lus.get(7)).toEqual({ illisible: true })
  })
  it.each(['tsc.js --noEmit -w', 'tsc.js --watch --noEmit'])(
    'un outil qui guette les fichiers : inconnu (%s)',
    async (suite) => {
      expect(await lire(`node C:\\p\\node_modules\\typescript\\lib\\${suite}`)).toEqual({
        illisible: true
      })
    }
  )
  it('npm n’attend que son enfant', async () => {
    const npm = 'node C:\\n\\node_modules\\npm\\bin\\npm-cli.js install'
    expect(await lire(npm)).toEqual({ lanceur: true })
  })
  it('un script encodé, un code dicté par l’entrée : mêmes règles', async () => {
    const encoder = (code: string): string =>
      `powershell -enc ${Buffer.from(code, 'utf16le').toString('base64')}`
    const lireEncode = async (code: string): Promise<unknown> =>
      (
        await lireLesProgrammes([{ pid: 7, nom: powershell, commande: encoder(code) }], {
          nom: '',
          dossier
        })
      ).get(7)
    expect(await lireEncode('Get-CimInstance Win32_Product')).toEqual({ illisible: true })
    expect(await lireEncode('[Console]::ReadLine()')).toBeUndefined()
    const dicte = async (code: string): Promise<unknown> =>
      (
        await lireLesProgrammes([{ pid: 7, nom: python, commande: 'python -' }], {
          nom: `cd /c/x && python - <<'E'\n${code}\nE`,
          dossier
        })
      ).get(7)
    expect(await dicte('import win32com')).toMatchObject({ illisible: true })
    expect(await dicte('print(input())')).not.toHaveProperty('illisible')
  })
  it('donné par l’entrée : c’est le texte de la commande', async () => {
    expect((await lire('node -', 'node - <<E\nawait sleep(5)\nE'))?.texte).toContain('sleep(5)')
  })
})
