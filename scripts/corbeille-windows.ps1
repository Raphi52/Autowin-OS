# CORBEILLE WINDOWS SANS PERTE : envoie fichiers et dossiers a la corbeille de leur disque, et REFUSE au lieu de supprimer pour de bon (element plus gros que la corbeille, corbeille trop pleine, disque sans corbeille).
# Usage : powershell -NoProfile -File scripts/corbeille-windows.ps1 [<chemin> <chemin>...] [-Liste <fichier.txt>] [-Simuler]
#   Les chemins se donnent a la suite, sans nom de parametre (-File ne decoupe pas « a,b »). -Liste : un chemin par ligne (UTF-8). -Simuler : mesure et dit ce qui partirait, sans rien envoyer.
#   Sortie JSON { envoyes, refuses, echecs, absents, volumes } ; code 0 si tout est parti (ou partirait),
#   1 si un element est refuse ou en echec, 2 si l'appel est mal forme.
#
# POURQUOI CE SCRIPT (conv-2290, 02/12/2026) : l'appel courant, Microsoft.VisualBasic FileSystem.DeleteDirectory
# avec SendToRecycleBin et OnlyErrorDialogs, passe FOF_NOCONFIRMATION sans FOF_WANTNUKEWARNING : ce qui ne tient pas
# dans la corbeille est SUPPRIME DEFINITIVEMENT, sans un mot. Et une corbeille pleine se vide de ses plus vieux
# elements, eux aussi perdus. Ici chaque disque est mesure d'abord : capacite de la corbeille de l'utilisateur
# (HKCU\...\BitBucket\Volume\{guid}\MaxCapacity, en Mo) et ce qu'elle contient deja. Ce qui depasserait est refuse.
# Aucun dialogue (FOF_NOERRORUI) : un element verrouille finit en echec, jamais en fenetre qui attend un clic.
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Chemins = @(),
  [string]$Liste,
  [switch]$Simuler,
  # Pour les tests : remplace la capacite lue au registre (en Mo).
  [double]$CapaciteMo = -1
)

$ErrorActionPreference = 'Stop'

function Sortir($resultat, [int]$code) {
  $resultat | ConvertTo-Json -Depth 5
  exit $code
}

$demandes = @($Chemins | Where-Object { $_ })
if ($Liste) {
  if (-not (Test-Path -LiteralPath $Liste -PathType Leaf)) { Sortir @{ erreur = "liste introuvable : $Liste" } 2 }
  $demandes += @(Get-Content -LiteralPath $Liste -Encoding UTF8 | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
if (-not $demandes.Count) { Sortir @{ erreur = 'aucun chemin : chemins a la suite, ou -Liste' } 2 }

$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$volumesWmi = @(Get-CimInstance Win32_Volume | Where-Object DriveLetter)

function TailleOctets([string]$chemin) {
  $item = Get-Item -LiteralPath $chemin -Force
  if (-not $item.PSIsContainer) { return [double]$item.Length }
  $s = (Get-ChildItem -LiteralPath $chemin -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
  if ($s) { [double]$s } else { 0 }
}

# La corbeille d'un disque : capacite, deja occupe, ou le motif qui interdit d'y envoyer quoi que ce soit.
$corbeilles = @{}
function CorbeilleDe([string]$racine) {
  if ($corbeilles.ContainsKey($racine)) { return $corbeilles[$racine] }
  $lettre = $racine.Substring(0, 2).ToUpper()
  $vol = $volumesWmi | Where-Object { $_.DriveLetter -eq $lettre } | Select-Object -First 1
  # Tout se compare a l'octet ; les Mo ne servent qu'a l'affichage (relecture du 02/12 : un arrondi
  # a 0,1 Mo de l'occupation et a 0,001 Mo des elements laissait passer un debordement reel).
  $c = @{ racine = $racine; motif = $null; capaciteMo = 0; occupeOctets = 0; envoiOctets = 0 }
  $guid = if ($vol) { [regex]::Match($vol.DeviceID, '\{[0-9a-fA-F-]+\}').Value }
  $cle = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\$guid"
  if (-not $guid -or -not (Test-Path -LiteralPath $cle)) {
    $c.motif = "le disque $lettre n'a pas de corbeille reglee pour cet utilisateur"
  } else {
    $p = Get-ItemProperty -LiteralPath $cle
    if ($p.NukeOnDelete -eq 1) { $c.motif = "la corbeille de $lettre supprime directement (NukeOnDelete=1)" }
    $c.capaciteMo = if ($CapaciteMo -ge 0) { $CapaciteMo } else { [double]$p.MaxCapacity }
    $dossier = Join-Path $racine "`$Recycle.Bin\$sid"
    $occupe = (Get-ChildItem -LiteralPath $dossier -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum
    $c.occupeOctets = [double]$occupe
  }
  $corbeilles[$racine] = $c
  return $c
}

$prevus = New-Object System.Collections.ArrayList
$refuses = New-Object System.Collections.ArrayList
$absents = New-Object System.Collections.ArrayList
foreach ($d in $demandes) {
  if ($d -match '[*?]') { [void]$refuses.Add(@{ chemin = $d; motif = 'joker refuse : un chemin exact par element' }); continue }
  $plein = [IO.Path]::GetFullPath($d).TrimEnd('\')
  $racine = [IO.Path]::GetPathRoot($plein)
  if (-not $racine -or $plein.Length -le 3 -or $racine.StartsWith('\\')) {
    [void]$refuses.Add(@{ chemin = $d; motif = 'racine de disque ou chemin reseau refuses' }); continue
  }
  # Ce qui est deja dans la corbeille ne peut pas y retourner : SHFileOperation le detruirait pour de bon.
  if ($plein -match '\\\$Recycle\.Bin(\\|$)') {
    [void]$refuses.Add(@{ chemin = $plein; motif = 'deja dans la corbeille : Windows le supprimerait pour de bon' }); continue
  }
  if (-not (Test-Path -LiteralPath $plein)) { [void]$absents.Add($plein); continue }
  $c = CorbeilleDe $racine
  if ($c.motif) { [void]$refuses.Add(@{ chemin = $plein; motif = $c.motif }); continue }
  $octets = TailleOctets $plein
  $mo = [math]::Round($octets / 1MB, 3)
  if ($octets -gt $c.capaciteMo * 1MB) {
    [void]$refuses.Add(@{ chemin = $plein; motif = "$mo Mo ($octets octets), plus que la corbeille de $($racine.Substring(0,2)) ($($c.capaciteMo) Mo) : Windows le supprimerait pour de bon" })
    continue
  }
  [void]$prevus.Add(@{ chemin = $plein; mo = $mo; racine = $racine })
  $c.envoiOctets += $octets
}

# Une corbeille qui deborderait se viderait de ses plus vieux elements : tout le disque est refuse.
foreach ($c in $corbeilles.Values) {
  if ($c.motif -or ($c.occupeOctets + $c.envoiOctets) -le $c.capaciteMo * 1MB) { continue }
  $manque = [math]::Ceiling(($c.occupeOctets + $c.envoiOctets) / 1MB - $c.capaciteMo)
  foreach ($p in @($prevus | Where-Object { $_.racine -eq $c.racine })) {
    [void]$refuses.Add(@{ chemin = $p.chemin; motif = "la corbeille de $($c.racine.Substring(0,2)) deborderait de $manque Mo et perdrait ses plus vieux elements : la vider d'abord" })
    [void]$prevus.Remove($p)
  }
}

$volumes = @($corbeilles.Values | ForEach-Object {
    @{ disque = $_.racine.Substring(0, 2); capaciteMo = $_.capaciteMo; occupeAvantMo = [math]::Round($_.occupeOctets / 1MB, 1); envoiMo = [math]::Round($_.envoiOctets / 1MB, 1); motif = $_.motif }
  })
$resultat = [ordered]@{
  simulation = [bool]$Simuler
  envoyes    = @()
  refuses    = @($refuses)
  echecs     = @()
  absents    = @($absents)
  volumes    = $volumes
}
if ($Simuler) {
  $resultat.envoyes = @($prevus | ForEach-Object { @{ chemin = $_.chemin; mo = $_.mo } })
  Sortir $resultat ([int]($refuses.Count -gt 0))
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class CorbeilleShell {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct SHFILEOPSTRUCT {
    public IntPtr hwnd; public uint wFunc; public string pFrom; public string pTo; public ushort fFlags;
    [MarshalAs(UnmanagedType.Bool)] public bool fAnyOperationsAborted; public IntPtr hNameMappings; public string lpszProgressTitle;
  }
  [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
  // FO_DELETE ; FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI : aucun dialogue.
  public static int Envoyer(string chemin) {
    var op = new SHFILEOPSTRUCT { wFunc = 3, pFrom = chemin + "\0", fFlags = 0x40 | 0x10 | 0x04 | 0x400 };
    int r = SHFileOperation(ref op);
    return r != 0 ? r : (op.fAnyOperationsAborted ? -1 : 0);
  }
}
'@

$envoyes = New-Object System.Collections.ArrayList
$echecs = New-Object System.Collections.ArrayList
foreach ($p in $prevus) {
  $code = [CorbeilleShell]::Envoyer($p.chemin)
  if ($code -eq 0 -and -not (Test-Path -LiteralPath $p.chemin)) { [void]$envoyes.Add(@{ chemin = $p.chemin; mo = $p.mo }) }
  else { [void]$echecs.Add(@{ chemin = $p.chemin; motif = "SHFileOperation code $code ; toujours present : $(Test-Path -LiteralPath $p.chemin)" }) }
}
foreach ($v in $volumes) {
  if ($v.motif) { continue }
  $dossier = Join-Path "$($v.disque)\" "`$Recycle.Bin\$sid"
  $v.occupeApresMo = [math]::Round([double]((Get-ChildItem -LiteralPath $dossier -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum) / 1MB, 1)
}
$resultat.envoyes = @($envoyes)
$resultat.echecs = @($echecs)
Sortir $resultat ([int](($refuses.Count + $echecs.Count) -gt 0))
