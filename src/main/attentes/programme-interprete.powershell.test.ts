import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { lireLesProgrammes } from './programme-interprete'

/**
 * L'ANALYSEUR DE POWERSHELL JUGE LE NÔTRE. Une liste de cas ne contient que les écritures auxquelles on a
 * pensé, et chaque oubli arrêterait un travail vivant. Ici une commande qui délègue à un service est
 * glissée à CHAQUE endroit de scripts sûrs : si PowerShell l'y voit, nous devons rendre « illisible ».
 */
const SURS = [
  'foreach ($f in Get-ChildItem src -Filter *.ts) { $n += $f.Length }\nWrite-Output "n = $($n)"',
  '$n = Get-Content a.txt | Measure-Object; git log -1 2>&1 | Out-Null # fin',
  "if ($a -eq 1 -and -not $b) { [Console]::ReadLine() } else { return 'x' }",
  "function Go([string]$p) { $p.Split(',') | % { $_.Length } | Sort-Object -Descending }\nGo 'b' 1",
  "switch -Regex ($x) { 'a' { echo 1 } 2 { $y % 3; break } }",
  'do { $t = @{ $a = @(1, 2) }; <# bloc #> cd .. } until ($x[0].Foo)'
]
const GLISSES = [
  ...['Restart-Service x', '. Restart-Service', '$(Restart-Service)', '; Restart-Service;'],
  ...['\nRestart-Service\n', '`\nRestart-Service', '{Restart-Service}', '= Restart-Service'],
  ...[
    '"; Restart-Service "',
    "'; Restart-Service '",
    '#\nRestart-Service',
    '\rRestart-Service\r',
    'a#b; Restart-Service'
  ],
  ...['% Refresh', "% 'Refresh'", '| ForEach-Object Refresh', '.Refresh()', "[wmi]'x'"]
]

/** Rend, parmi les codes valides, le nombre lu et ceux où PowerShell voit ce que nous avons manqué. */
const ANALYSEUR = String.raw`
$ErrorActionPreference = 'Stop'
$lus = 0; $manques = @()
foreach ($code in (ConvertFrom-Json ([IO.File]::ReadAllText($env:CODES_A_JUGER)))) {
  $erreurs = $null; $jetons = $null
  $arbre = [Management.Automation.Language.Parser]::ParseInput($code, [ref]$jetons, [ref]$erreurs)
  if ($erreurs.Count) { continue }
  $lus++
  $vu = $arbre.Find({
    param($n)
    $type = $n.GetType().Name
    if ($type -eq 'CommandAst') {
      $e = $n.CommandElements
      return $n.InvocationOperator -ne 'Unknown' -or $n.GetCommandName() -match 'Restart-Service' -or
        ("$($e[0])" -match '^(%|foreach|foreach-object)$' -and "$($e[1])" -notmatch '^(\{|-)')
    }
    ($type -eq 'InvokeMemberExpressionAst' -and "$($n.Member)" -match 'Refresh') -or
      ($type -match '^Type(Expression|Constraint)Ast$' -and "$($n.TypeName)" -eq 'wmi')
  }, $true)
  if ($vu) { $manques += $code }
}
ConvertTo-Json -Compress @{ lus = $lus; manques = $manques }
`

it.runIf(process.platform === 'win32')(
  'aucune commande vue par PowerShell n’échappe à notre lecture',
  async () => {
    const codes = SURS.flatMap((sur) =>
      Array.from(sur + ' ').flatMap((_, i) =>
        GLISSES.flatMap((mot) =>
          ['', ' '].map((bord) => sur.slice(0, i) + bord + mot + bord + sur.slice(i))
        )
      )
    )
    const lus: string[] = []
    for (const code of [...SURS, ...codes]) {
      const commande = `powershell -enc ${Buffer.from(code, 'utf16le').toString('base64')}`
      const programmes = await lireLesProgrammes([{ pid: 7, nom: 'powershell.exe', commande }], {
        nom: ''
      })
      if (!programmes.get(7)?.illisible) lus.push(code)
    }
    // Tout déclarer illisible passerait la suite sans rien prouver.
    expect(lus.slice(0, SURS.length)).toEqual(SURS)

    const dossier = await mkdtemp(join(tmpdir(), 'analyseur-'))
    try {
      const fichier = join(dossier, 'codes.json')
      await writeFile(fichier, JSON.stringify(lus))
      const { stdout } = await promisify(execFile)(
        'powershell.exe',
        ['-NoProfile', '-Command', ANALYSEUR],
        { env: { ...process.env, CODES_A_JUGER: fichier }, windowsHide: true, timeout: 100_000 }
      )
      const juge = JSON.parse(stdout) as { lus: number; manques: string[] }
      expect(juge.manques).toEqual([])
      expect(juge.lus).toBeGreaterThan(100)
    } finally {
      await rm(dossier, { recursive: true, force: true })
    }
  },
  120_000
)
