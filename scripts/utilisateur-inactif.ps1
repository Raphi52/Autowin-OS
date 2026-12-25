<#
  SECONDES DEPUIS LE DERNIER GESTE DE L'UTILISATEUR (clavier ou souris), et attente qu'il soit inactif avant d'agir sur SON ecran.

  Pourquoi (conv-245, 10/12/2026) : autorise a importer un fichier depuis le Chrome de l'utilisateur, l'agent a
  clique pendant que celui-ci tapait dans Autowin ; la fenetre Autowin est revenue devant et le clic est tombe
  sur l'onglet Observatory au lieu du bouton « Nouveau » de Drive. Avant un desktop_act sur l'ecran reel, on
  verifie (ou on attend) qu'il ne s'en sert pas.

  Usage : powershell -NoProfile -File scripts/utilisateur-inactif.ps1
            -> affiche le nombre de secondes d'inactivite ; code 0
          powershell -NoProfile -File scripts/utilisateur-inactif.ps1 -Attendre 60 -Max 600
            -> attend jusqu'a 60 s d'inactivite continue (au plus 600 s) ; code 0 atteint, 1 delai depasse,
               2 session verrouillee (ecran de connexion LogonUI de CETTE session) : Windows y refuse tout clic
               (« Acces refuse »). Le LogonUI d'une autre session ne compte pas : connecte a distance (RDP), la
               console affiche l'ecran de connexion en permanence alors que la session de l'utilisateur est ouverte.
  Lecture seule : GetLastInputInfo (user32), sans toucher au clavier ni a la souris. Les gestes de desktop_act
  comptent aussi comme activite : mesurer AVANT d'agir, pas entre deux gestes.
#>
param(
  [int]$Attendre = -1,
  [int]$Max = 600
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AutowinInactivite {
  [StructLayout(LayoutKind.Sequential)] struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  public static int Secondes() {
    var info = new LASTINPUTINFO(); info.cbSize = (uint)Marshal.SizeOf(info);
    if (!GetLastInputInfo(ref info)) throw new Exception("GetLastInputInfo a echoue");
    return (int)(((uint)Environment.TickCount - info.dwTime) / 1000);
  }
}
'@

if ($Attendre -lt 0) {
  [AutowinInactivite]::Secondes()
  exit 0
}
$session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
$debut = Get-Date
while ($true) {
  if (Get-Process -Name LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session }) {
    Write-Output 'session verrouillee : aucun geste possible sur l''ecran'; exit 2
  }
  $inactif = [AutowinInactivite]::Secondes()
  if ($inactif -ge $Attendre) { Write-Output "inactif depuis $inactif s"; exit 0 }
  if (((Get-Date) - $debut).TotalSeconds -ge $Max) { Write-Output "toujours actif apres $Max s (inactif depuis $inactif s)"; exit 1 }
  Start-Sleep -Seconds ([Math]::Max(1, [Math]::Min(5, $Attendre - $inactif)))
}
