# OCR de Windows (Windows.Media.Ocr, hors modèle IA) : lit le texte d'images (photos de pages, captures) et rend lignes, mots et positions en JSON UTF-8.
#
# Né de conv-256 (nomenclature boucherie photographiée page par page) : le modèle lisait les pages sur des
# vignettes réduites, et rien ne recoupait les petits textes (codes, numéros de page). Ce script donne une
# deuxième lecture, déterministe, faite par Windows lui-même — rien n'est envoyé hors du poste.
#
# Usage : powershell -NoProfile -File scripts/ocr-windows.ps1 -Sortie <ocr.json> [-Langue fr-FR] <image> [<image> ...]
#         (ou -Liste <fichier texte, un chemin par ligne> pour un grand nombre d'images)
# Sortie : [{ fichier, langue, largeur, hauteur, angle, texte, lignes: [{ texte, x, y, l, h, mots: [{ texte, x, y, l, h }] }] }]
#   - angle : inclinaison du texte détectée par Windows (null si aucune) ;
#   - une image plus grande que la limite de Windows (MaxImageDimension, 10000 px) est rendue en { fichier, erreur }.
# Limites : l'orientation EXIF n'est pas appliquée (passer des copies déjà redressées : scripts/lire_pages_photos.py le
# fait) ; l'écriture manuscrite et le texte très incliné se lisent mal ; la langue doit être installée dans Windows
# (Paramètres > Heure et langue) — les langues disponibles s'affichent si celle demandée manque.
[CmdletBinding(PositionalBinding = $false)]
param(
  [Parameter(Mandatory = $true)][string]$Sortie,
  [string]$Langue = 'fr-FR',
  [string]$Liste,
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Images
)
$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime]
$null = [Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime]

$asTaskGenerique = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Attendre($operation, [Type]$type) {
  $tache = $asTaskGenerique.MakeGenericMethod($type).Invoke($null, @($operation))
  $null = $tache.Wait(-1)
  $tache.Result
}

$chemins = @()
if ($Liste) { $chemins += Get-Content -LiteralPath $Liste -Encoding UTF8 | Where-Object { $_.Trim() } }
if ($Images) { $chemins += $Images }
if (-not $chemins) { throw 'Aucune image : passe des chemins ou -Liste <fichier>.' }

$langueWin = [Windows.Globalization.Language]::new($Langue)
if (-not [Windows.Media.Ocr.OcrEngine]::IsLanguageSupported($langueWin)) {
  $dispo = ([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag }) -join ', '
  throw "Langue OCR '$Langue' absente de Windows. Disponibles : $dispo"
}
$moteur = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($langueWin)
$limite = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension

function Boite($r) { [ordered]@{ x = [int]$r.X; y = [int]$r.Y; l = [int]$r.Width; h = [int]$r.Height } }

$resultats = New-Object System.Collections.Generic.List[object]
foreach ($chemin in $chemins) {
  $complet = (Resolve-Path -LiteralPath $chemin).ProviderPath
  $flux = $null
  try {
    $fichier = Attendre ([Windows.Storage.StorageFile]::GetFileFromPathAsync($complet)) ([Windows.Storage.StorageFile])
    $flux = Attendre ($fichier.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decodeur = Attendre ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($flux)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ($decodeur.PixelWidth -gt $limite -or $decodeur.PixelHeight -gt $limite) {
      $resultats.Add([ordered]@{ fichier = $complet; erreur = "image plus grande que $limite px : reduis-la d'abord" })  # ASCII : Windows PowerShell 5.1 lit ce fichier sans BOM en ANSI
      continue
    }
    $bitmap = Attendre ($decodeur.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $ocr = Attendre ($moteur.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lignes = foreach ($ligne in $ocr.Lines) {
      $mots = @(foreach ($mot in $ligne.Words) { $b = Boite $mot.BoundingRect; $b.Insert(0, 'texte', $mot.Text); $b })
      $xs = $mots | ForEach-Object { $_.x }; $ys = $mots | ForEach-Object { $_.y }
      $xf = $mots | ForEach-Object { $_.x + $_.l }; $yf = $mots | ForEach-Object { $_.y + $_.h }
      $x0 = ($xs | Measure-Object -Minimum).Minimum; $y0 = ($ys | Measure-Object -Minimum).Minimum
      [ordered]@{
        texte = $ligne.Text
        x = [int]$x0; y = [int]$y0
        l = [int](($xf | Measure-Object -Maximum).Maximum - $x0); h = [int](($yf | Measure-Object -Maximum).Maximum - $y0)
        mots = $mots
      }
    }
    $resultats.Add([ordered]@{
        fichier = $complet; langue = $Langue
        largeur = [int]$decodeur.PixelWidth; hauteur = [int]$decodeur.PixelHeight
        angle = $ocr.TextAngle; texte = $ocr.Text; lignes = @($lignes)
      })
  } catch {
    $resultats.Add([ordered]@{ fichier = $complet; erreur = $_.Exception.Message })
  } finally {
    if ($flux) { $flux.Dispose() }
  }
}

$json = ConvertTo-Json -InputObject @($resultats.ToArray()) -Depth 8
[System.IO.File]::WriteAllText($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Sortie), $json, (New-Object System.Text.UTF8Encoding($false)))
$enErreur = @($resultats | Where-Object { $_.Contains('erreur') }).Count
Write-Output ("{0} image(s) lue(s), {1} en erreur -> {2}" -f $resultats.Count, $enErreur, $Sortie)
