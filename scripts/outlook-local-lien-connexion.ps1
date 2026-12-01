# LIEN OU CODE DE CONNEXION recu par mail (connexion sans mot de passe) : lu dans Outlook local, ecrit dans un fichier, jamais affiche.
#
# Pourquoi ce script existe : un site qui connecte par mail (claude.ai, et tout "lien magique" ou
# "code a usage unique") renvoyait l'agent vers l'utilisateur -- "connecte-toi avec le compte qui
# l'a recu" (conv-2257, 01/12/2026). Or le mail arrive dans l'Outlook de ce poste, que les scripts
# outlook-local-* lisent deja. L'agent demande la connexion dans un navigateur du bureau cache, ce
# script recupere le lien ou le code, l'agent l'ouvre ou le tape lui-meme.
#
# Lecture SEULE : ni envoi, ni marquage lu, ni deplacement. Seuls les messages de l'expediteur vise,
# recus depuis -Depuis, sont lus.
#
# SECRET : le lien et le code connectent le compte de l'utilisateur. Ils vont dans le FICHIER -Out
# (UTF-8 sans BOM), jamais sur la sortie standard ; la sortie ne dit que "trouve / pas trouve".
# L'appelant supprime le fichier apres usage.
#
# Une page de lien qui affiche un test anti-robot (captcha) reste a l'utilisateur : ne le resous pas.
#
# Ecrit en ASCII et avec BOM : Windows PowerShell 5.1 relit un .ps1 sans BOM en ANSI.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/outlook-local-lien-connexion.ps1 -Expediteur 'anthropic|claude' -Depuis <ISO> -Out <fichier>
#   Codes : 0 trouve (fichier ecrit) - 1 aucun mail dans le delai - 2 Outlook illisible
#   -Corps <texte> : n'ouvre pas Outlook, extrait depuis ce texte (test).

param(
  [Parameter(Mandatory = $true)][string]$Out,
  # Motif (regex, sans la casse) sur l'adresse ET le nom de l'expediteur.
  [string]$Expediteur = '.',
  # Instant de la DEMANDE de connexion (ISO). Un mail plus ancien est un lien deja use ou perime.
  [string]$Depuis = '',
  [ValidateRange(0, 600)][int]$AttenteSecondes = 90,
  [string]$Corps = $null
)

$ErrorActionPreference = 'Stop'

function Get-Connexion([string]$texte) {
  $lien = ''
  # Liens de connexion : le mot qui les signe (magic-link, login, verify, signin, auth, token).
  $m = [regex]::Match($texte, '(?i)https://[^\s"''<>]*(magic-link|login|verify|sign-?in|auth|token)[^\s"''<>]*')
  if ($m.Success) { $lien = [System.Net.WebUtility]::HtmlDecode($m.Value) }
  $code = ''
  # Un code ne compte que PRES du mot "code" : un nombre isole (date, montant) n'en est pas un.
  $c = [regex]::Match($texte, '(?i)code[^0-9]{0,40}(?<![0-9])([0-9]{4,8})(?![0-9])')
  if ($c.Success) { $code = $c.Groups[1].Value }
  return @{ lien = $lien; code = $code }
}

function Write-Resultat($objet) {
  $json = $objet | ConvertTo-Json -Compress
  [System.IO.File]::WriteAllText($Out, $json, (New-Object System.Text.UTF8Encoding($false)))
}

if ($null -ne $Corps -and $Corps -ne '') {
  $r = Get-Connexion $Corps
  Write-Resultat @{ recu = ''; sujet = ''; lien = $r.lien; code = $r.code }
  Write-Output ("trouve: lien=" + [bool]$r.lien + " code=" + [bool]$r.code)
  exit 0
}

$depuisDate = [datetime]::MinValue
if ($Depuis -ne '') { $depuisDate = [datetime]::Parse($Depuis).ToLocalTime().AddSeconds(-5) }

try {
  # Liage TARDIF, comme outlook-local-snapshot.ps1 : New-Object -ComObject echoue sur ce poste au
  # premier acces membre (0x80040155).
  $typeOutlook = [Type]::GetTypeFromProgID('Outlook.Application')
  if ($null -eq $typeOutlook) { throw "Outlook n'est pas installe sur ce poste." }
  $outlook = [Activator]::CreateInstance($typeOutlook)
  $session = $outlook.GetNamespace('MAPI')
} catch {
  Write-Output ("Outlook illisible : " + $_.Exception.Message)
  exit 2
}

# Tous les magasins du profil (Exchange ET Kerio sur ce poste), comme l'instantane.
$boites = New-Object System.Collections.ArrayList
foreach ($magasin in $session.Stores) { try { [void]$boites.Add($magasin.GetDefaultFolder(6)) } catch { } }
if ($boites.Count -eq 0) { [void]$boites.Add($session.GetDefaultFolder(6)) }

$fin = (Get-Date).AddSeconds($AttenteSecondes)
do {
  foreach ($boite in $boites) {
    $items = $boite.Items
    $items.Sort('[ReceivedTime]', $true)
    $vus = 0
    foreach ($item in $items) {
      if ($vus++ -ge 30) { break }
      if ($item.MessageClass -notlike 'IPM.Note*') { continue }
      if ($item.ReceivedTime -lt $depuisDate) { break }
      $qui = ([string]$item.SenderEmailAddress) + ' ' + ([string]$item.SenderName)
      if ($qui -notmatch $Expediteur) { continue }
      $r = Get-Connexion (([string]$item.HTMLBody) + ' ' + ([string]$item.Body))
      if (-not $r.lien -and -not $r.code) { continue }
      Write-Resultat @{ recu = $item.ReceivedTime.ToString('o'); sujet = [string]$item.Subject; lien = $r.lien; code = $r.code }
      Write-Output ("trouve: recu=" + $item.ReceivedTime.ToString('HH:mm:ss') + " lien=" + [bool]$r.lien + " code=" + [bool]$r.code)
      exit 0
    }
  }
  if ((Get-Date) -ge $fin) { break }
  Start-Sleep -Seconds 3
} while ($true)

Write-Output 'aucun mail de connexion recu dans le delai'
exit 1
