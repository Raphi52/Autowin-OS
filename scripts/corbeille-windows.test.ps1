# Test de corbeille-windows.ps1 : refuse ce qui ne tient pas dans la corbeille (rien n'est touche),
# simule sans rien envoyer, refuse joker et racine, et envoie VRAIMENT a la corbeille un element qui tient
# (retrouve dans $Recycle.Bin par son fichier $I, puis retire de la corbeille pour ne rien y laisser).
# Usage : powershell -NoProfile -ExecutionPolicy Bypass -File scripts/corbeille-windows.test.ps1 ; code 0 si tout passe.
$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'corbeille-windows.ps1'
$banc = Join-Path ([IO.Path]::GetTempPath()) ('corbeille-banc-' + [Guid]::NewGuid().ToString('N'))
$cible = Join-Path $banc 'a-jeter'
$echecs = @()

function Lancer([string[]]$arguments) {
  $sortie = & powershell -NoProfile -ExecutionPolicy Bypass -File $script @arguments
  return @{ code = $LASTEXITCODE; json = (($sortie -join "`n") | ConvertFrom-Json) }
}

try {
  New-Item -ItemType Directory -Path (Join-Path $cible 'sous') -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $cible 'sous\donnees.txt'), ('x' * 4096))

  # 1. Plus gros que la corbeille (capacite forcee a 1 Ko) : refuse, rien n'est touche.
  $r = Lancer @($cible, '-CapaciteMo', '0.001')
  if ($r.code -ne 1 -or @($r.json.refuses).Count -ne 1 -or -not (Test-Path -LiteralPath $cible)) {
    $echecs += "trop gros : attendu refus et element intact, obtenu code $($r.code)"
  } elseif ($r.json.refuses[0].motif -notmatch 'pour de bon') { $echecs += "trop gros : motif $($r.json.refuses[0].motif)" }

  # 2. Simulation : dit ce qui partirait, n'envoie rien.
  $r = Lancer @($cible, '-Simuler')
  if ($r.code -ne 0 -or @($r.json.envoyes).Count -ne 1 -or -not (Test-Path -LiteralPath $cible)) {
    $echecs += "simulation : attendu code 0, 1 prevu, element intact ; obtenu code $($r.code)"
  }

  # 3. Joker et racine de disque : refuses ; un absent est seulement signale.
  $r = Lancer @((Join-Path $banc '*'), 'C:\', (Join-Path $banc 'absent'), '-Simuler')
  if ($r.code -ne 1 -or @($r.json.refuses).Count -ne 2 -or @($r.json.absents).Count -ne 1) {
    $echecs += "joker/racine/absent : obtenu code $($r.code), $(@($r.json.refuses).Count) refus, $(@($r.json.absents).Count) absent"
  }

  # 4. Sans chemin : appel mal forme.
  $r = Lancer @('-Simuler')
  if ($r.code -ne 2) { $echecs += "sans chemin : attendu code 2, obtenu $($r.code)" }

  # 6. Deja dans la corbeille : SHFileOperation le detruirait pour de bon, il est refuse (relecture du 02/12).
  $sidBanc = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $dansCorbeille = Join-Path ([IO.Path]::GetPathRoot($banc)) "`$Recycle.Bin\$sidBanc"
  $r = Lancer @($dansCorbeille, '-Simuler')
  if ($r.code -ne 1 -or @($r.json.envoyes).Count -ne 0 -or ($r.json.refuses[0].motif -notmatch 'deja dans la corbeille')) {
    $echecs += "deja dans la corbeille : attendu refus ; obtenu code $($r.code), $(@($r.json.envoyes).Count) prevu(s), motif $($r.json.refuses[0].motif)"
  }

  # 7. Mesure a l'octet : 4500 octets ne tiennent pas dans 0,0042 Mo (4404 octets), meme si 4500 octets
  #    s'arrondissent a 0,004 Mo. Avant : accepte a la mesure d'element (refuse plus loin pour une autre raison).
  $juste = Join-Path $banc 'juste'
  New-Item -ItemType Directory -Path $juste -Force | Out-Null
  [IO.File]::WriteAllText((Join-Path $juste 'a.txt'), ('y' * 4500))
  $r = Lancer @($juste, '-CapaciteMo', '0.0042', '-Simuler')
  if ($r.code -ne 1 -or ($r.json.refuses[0].motif -notmatch 'pour de bon')) {
    $echecs += "mesure a l'octet : attendu refus 'pour de bon' ; obtenu code $($r.code), motif $($r.json.refuses[0].motif)"
  }

  # 5. Envoi reel : l'element quitte le disque et se retrouve dans la corbeille.
  $r = Lancer @($cible)
  if ($r.code -ne 0 -or @($r.json.envoyes).Count -ne 1 -or (Test-Path -LiteralPath $cible)) {
    $echecs += "envoi : attendu code 0 et element parti ; obtenu code $($r.code), echecs $($r.json.echecs | ConvertTo-Json -Compress)"
  } else {
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $bin = Join-Path ([IO.Path]::GetPathRoot($cible)) "`$Recycle.Bin\$sid"
    $trace = Get-ChildItem -LiteralPath $bin -Force -Filter '$I*' | Where-Object {
      [Text.Encoding]::Unicode.GetString([IO.File]::ReadAllBytes($_.FullName)).Contains($cible)
    } | Select-Object -First 1
    if (-not $trace) { $echecs += "envoi : aucun `$I de la corbeille ne nomme $cible" }
    else {
      # Retire l'element de banc de la corbeille : le test n'y laisse rien.
      $r2 = Join-Path $bin ('$R' + $trace.Name.Substring(2))
      Remove-Item -LiteralPath $r2 -Recurse -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $trace.FullName -Force
    }
  }
} finally {
  Remove-Item -LiteralPath $banc -Recurse -Force -ErrorAction SilentlyContinue
}

if ($echecs.Count) { $echecs | ForEach-Object { Write-Output "ECHEC $_" }; exit 1 }
Write-Output 'corbeille-windows : 7 cas OK'
exit 0
