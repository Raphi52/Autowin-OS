<#
ATTENDRE LA FIN d'un travail lancé ailleurs et rendre la main AUSSITÔT, au lieu d'un `sleep` à durée fixe.

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/attendre-fin.ps1 <journal> [-Motif <regex>] [-EchecsVus <n>]
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts/attendre-fin.ps1 -Id <pid>

- <journal> : fini quand plus aucun processus ne tient le fichier ouvert (6 s de suite, pour ne pas
  confondre la fin avec un trou entre deux commandes d'une série).
- -Motif : fini dès que le journal contient ce texte. A préférer quand une série rouvre le même
  journal à chaque étape. Si plus personne ne tient le journal depuis 60 s, l'attente s'arrête (code 4).
- Un fichier .output (travail lancé en fond par un agent) : rend aussi la main dès qu'un AUTRE travail du même
  dossier, encore en cours au départ, finit. Un agent qui attend le plus long laisserait sinon dormir un échec
  déjà sorti, et ne lirait pas ses messages.
- -Id : fini quand ce processus Windows s'arrête.
- Un échec écrit dans le journal (RATÉ, ROUGE, FAIL, not ok, ×) rend la main TOUT DE SUITE (code 5) :
  il se corrige pendant que le reste tourne. -EchecsVus <n> : les n premiers sont déjà lus, attendre la suite.
- Jamais plus de 10 min d'un coup (code 3) : un agent bloqué ici n'écrit rien dans le fil, et ses messages
  en attente ne lui arrivent qu'au retour. conv-606 : 22 min muettes, un échec déjà écrit, puis tour coupé.

Codes : 0 fini · 2 journal ou processus introuvable, ou journal de la commande qui appelle ce script · 3 délai atteint, le travail tourne encore ·
4 plus personne n'écrit et le motif n'est jamais venu · 5 à traiter maintenant, le travail attendu tourne encore : échec écrit
dans son journal, ou un autre travail du même agent vient de finir.

« Qui tient ce fichier » vient du gestionnaire de redémarrage de Windows : il n'ouvre pas le fichier,
donc n'empêche jamais le travail attendu d'y écrire.
#>
param(
  [Parameter(Position = 0)][string]$Journal,
  [string]$Motif,
  [int]$Id,
  [double]$MaxMinutes = 10,
  [int]$EchecsVus = 0,
  [int]$Lignes = 15
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$depart = Get-Date
$limite = $depart.AddMinutes($MaxMinutes)
$TOUJOURS = "dis en une phrase à l'utilisateur où tu en es, puis relance cette attente"

function Rendre([int]$code, [string]$message) {
  $duree = [int]((Get-Date) - $depart).TotalSeconds
  if ($Lignes -gt 0 -and $Journal -and (Test-Path -LiteralPath $Journal)) {
    Get-Content -LiteralPath $Journal -Tail $Lignes -Encoding UTF8
  }
  Write-Output "[attendre-fin] $message (attente : $duree s)"
  exit $code
}

if ($Id) {
  $processus = Get-Process -Id $Id -ErrorAction SilentlyContinue
  if (-not $processus) { Rendre 2 "aucun processus $Id : déjà fini, ou mauvais numéro" }
  $reste = [Math]::Max(0, [int]($limite - (Get-Date)).TotalMilliseconds)
  if ($processus.WaitForExit($reste)) { Rendre 0 "processus $Id terminé" }
  Rendre 3 "délai atteint, le processus $Id tourne encore : $TOUJOURS"
}
if (-not $Journal) { Rendre 2 'donne un journal ou -Id <pid>' }
while (-not (Test-Path -LiteralPath $Journal)) {
  # Un travail tout juste lancé n'a pas encore créé son journal.
  if ((Get-Date) -gt $depart.AddSeconds(30) -or (Get-Date) -gt $limite) { Rendre 2 "journal introuvable : $Journal" }
  Start-Sleep -Milliseconds 500
}
$Journal = (Resolve-Path -LiteralPath $Journal).ProviderPath

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class QuiTient {
  const int PLUS_DE_DONNEES = 234;
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmStartSession(out uint session, int options, StringBuilder cle);
  [DllImport("rstrtmgr.dll")] static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)] static extern int RmRegisterResources(uint session, uint n, string[] fichiers, uint a, IntPtr b, uint c, IntPtr d);
  [DllImport("rstrtmgr.dll")] static extern int RmGetList(uint session, out uint besoin, ref uint n, [In, Out] Infos[] infos, ref uint raison);
  static void Verifier(int code, string geste) { if (code != 0) throw new Exception(geste + " : erreur " + code); }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct Infos {
    public int Pid; public uint DepartBas, DepartHaut;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string Nom;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string Service;
    public int Type; public uint Etat, Session; public int Relancable;
  }
  public static int[] Lesquels(string fichier) {
    uint session;
    Verifier(RmStartSession(out session, 0, new StringBuilder(64)), "RmStartSession");
    try {
      Verifier(RmRegisterResources(session, 1, new[] { fichier }, 0, IntPtr.Zero, 0, IntPtr.Zero), "RmRegisterResources");
      uint besoin, n = 0, raison = 0;
      Infos[] infos = null;
      int code;
      // La liste peut grandir entre deux lectures : on agrandit jusqu'à ce qu'elle tienne.
      while ((code = RmGetList(session, out besoin, ref n, infos, ref raison)) == PLUS_DE_DONNEES) {
        n = besoin + 4;
        infos = new Infos[n];
      }
      Verifier(code, "RmGetList");
      int[] pids = new int[n];
      for (int i = 0; i < n; i++) pids[i] = infos[i].Pid;
      return pids;
    } finally { RmEndSession(session); }
  }
}
'@

# Un terminal parent qui tient ce journal attend lui-même la fin de ce script : l'attente ne finirait jamais.
# On s'arrête au premier parent qui n'est pas un terminal : l'agent peut tenir le journal d'un autre travail.
$terminaux = 'bash.exe', 'sh.exe', 'cmd.exe', 'powershell.exe', 'pwsh.exe'
$lignee = @($PID)
$parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$PID").ParentProcessId
while ($parent -and $lignee -notcontains $parent) {
  $processus = Get-CimInstance Win32_Process -Filter "ProcessId=$parent"
  if (-not $processus -or $terminaux -notcontains $processus.Name) { break }
  $lignee += $parent
  $parent = $processus.ParentProcessId
}
if ([QuiTient]::Lesquels($Journal) | Where-Object { $lignee -contains $_ }) {
  # Ne pas en montrer la fin : chaque ligne lue s'y réécrirait, donc resterait toujours à lire.
  $Lignes = 0
  Rendre 2 'ce journal est celui de ta propre commande : donne le fichier annoncé au lancement du travail attendu'
}

# Lu au fil de l'eau, sans relire ce qui l'a déjà été : un journal peut dépasser le million de lignes.
$ECHEC = [regex]'^\s*(RATÉ|FAIL|FAILED|not ok|✗|×)\s|(^|\s)ROUGE\s*$|^\s*ROUGE\s'
$COULEURS = [regex]'\x1b\[[0-9;]*m'
$echecs = New-Object System.Collections.Generic.List[string]
$partage = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
$dejaLu = [long]0
function LireEchecs {
  # Refermé à chaque lecture : resté ouvert, ce script se compterait parmi ceux qui tiennent le journal.
  try { $flux = [IO.File]::Open($Journal, 'Open', 'Read', $partage) } catch [IO.IOException] { return }
  try {
    if ($flux.Length -lt $script:dejaLu) { $script:dejaLu = [long]0 }
    [void]$flux.Seek($script:dejaLu, 'Begin')
    $octets = New-Object byte[] ([Math]::Min($flux.Length - $script:dejaLu, 64MB))
    $n = $flux.Read($octets, 0, $octets.Length)
  } finally { $flux.Dispose() }
  # Jusqu'au dernier saut de ligne : une ligne à moitié écrite est relue entière au passage suivant.
  $fin = if ($n) { [Array]::LastIndexOf($octets, [byte]10, $n - 1) + 1 } else { 0 }
  if (-not $fin) { return }
  $script:dejaLu += $fin
  $lues = [Text.Encoding]::UTF8.GetString($octets, 0, $fin) -split "`r?`n"
  for ($i = 0; $i -lt $lues.Count - 1; $i++) {
    $ligne = $COULEURS.Replace($lues[$i], '')
    if ($ECHEC.IsMatch($ligne)) { $echecs.Add($ligne.Trim()) }
  }
}

# Les autres travaux en cours : les seuls dont la fin est une nouvelle. Fichier -> depuis quand plus personne ne le tient.
$autres = @{}
if ([IO.Path]::GetExtension($Journal) -eq '.output') {
  foreach ($f in Get-ChildItem -LiteralPath (Split-Path $Journal) -Filter '*.output' -File) {
    if ($f.FullName -eq $Journal) { continue }
    $tenants = [QuiTient]::Lesquels($f.FullName)
    if ($tenants.Count -and -not ($tenants | Where-Object { $lignee -contains $_ })) { $autres[$f.FullName] = $null }
  }
}

$libreDepuis = $null
while ($true) {
  # Lu AVANT le motif : ce qui s'écrit entre les deux est revu au tour suivant.
  if ([QuiTient]::Lesquels($Journal).Count) { $libreDepuis = $null } elseif (-not $libreDepuis) { $libreDepuis = Get-Date }
  if ($Motif -and (Select-String -LiteralPath $Journal -Pattern $Motif -Quiet -Encoding UTF8)) { Rendre 0 'motif trouvé' }
  if ($libreDepuis) {
    $libre = ((Get-Date) - $libreDepuis).TotalSeconds
    if (-not $Motif -and $libre -ge 6) { Rendre 0 'plus aucun processus ne tient le journal' }
    if ($Motif -and $libre -ge 60) { Rendre 4 "plus personne n'écrit, motif jamais venu" }
  }
  LireEchecs
  # Travail fini : la fin se dit plus bas, code 0, avec la queue du journal.
  if (-not $libreDepuis -and $echecs.Count -gt $EchecsVus) {
    $echecs | Select-Object -Skip $EchecsVus -First 20 | ForEach-Object { Write-Output $_ }
    Rendre 5 "échec écrit, le travail tourne encore : cherche sa cause maintenant ; pour attendre la suite, ajoute -EchecsVus $($echecs.Count)"
  }
  # Après le travail attendu : s'ils finissent ensemble, c'est lui qu'on annonce.
  foreach ($f in @($autres.Keys)) {
    if (-not (Test-Path -LiteralPath $f)) { $autres.Remove($f); continue }
    if ([QuiTient]::Lesquels($f).Count) { $autres[$f] = $null }
    elseif (-not $autres[$f]) { $autres[$f] = Get-Date }
    elseif (-not $libreDepuis -and ((Get-Date) - $autres[$f]).TotalSeconds -ge 6) {
      $attendu = $Journal
      $Journal = $f
      Rendre 5 "un autre de tes travaux vient de finir : $f. Traite son résultat, puis reprends l'attente de $attendu, qui tourne encore"
    }
  }
  if ((Get-Date) -gt $limite) { Rendre 3 "délai atteint, le travail tourne encore : $TOUJOURS" }
  Start-Sleep -Seconds 2
}
