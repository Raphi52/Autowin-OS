$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'utilisateur-inactif.ps1'

$sortie = & powershell -NoProfile -File $script
if ($LASTEXITCODE -ne 0 -or "$sortie".Trim() -notmatch '^\d+$') { throw "sans argument, un nombre de secondes est attendu : '$sortie' (code $LASTEXITCODE)" }
Write-Host "PASS: inactivite mesuree ($("$sortie".Trim()) s)."

# Session verrouillee (LogonUI DANS la session courante) : l'attente s'arrete en code 2, quel que soit le seuil.
# Un LogonUI d'une AUTRE session ne compte pas : connecte a distance (RDP, session 2), la console (session 1) affiche
# l'ecran de connexion en permanence (conv-245, 10/12/2026 : faux « session verrouillee » alors que les clics passaient).
$session = [System.Diagnostics.Process]::GetCurrentProcess().SessionId
$verrouillee = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
$autreSession = [bool](Get-Process -Name LogonUI -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -ne $session })
if ($autreSession) { Write-Host "INFO: ecran de connexion dans une autre session que la $session : il ne doit pas compter." }

$sortie = & powershell -NoProfile -File $script -Attendre 0 -Max 5
if ($verrouillee) {
  if ($LASTEXITCODE -ne 2 -or "$sortie" -notmatch 'verrouillee') { throw "session verrouillee : code 2 attendu : '$sortie' (code $LASTEXITCODE)" }
  Write-Host 'PASS: session verrouillee -> code 2 (les cas suivants exigent une session ouverte).'
  exit 0
}
if ($LASTEXITCODE -ne 0 -or "$sortie" -notmatch 'inactif depuis') { throw "attendre 0 s doit reussir tout de suite : '$sortie' (code $LASTEXITCODE)" }
Write-Host 'PASS: un seuil deja atteint rend la main avec le code 0.'

$sortie = & powershell -NoProfile -File $script -Attendre 999999 -Max 2
if ($LASTEXITCODE -ne 1 -or "$sortie" -notmatch 'toujours actif') { throw "un seuil inatteignable doit finir en code 1 : '$sortie' (code $LASTEXITCODE)" }
Write-Host 'PASS: delai depasse -> code 1.'
