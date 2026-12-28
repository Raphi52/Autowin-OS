import { appendFile, open } from 'node:fs/promises'
import { resoudreBash } from '../chat/relance-taches-de-fond'
import { deposerDonneeDuFil } from '../conversations/orientations-en-cours-app'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { dureeEnMots } from './phrase-attente'
import { REGLAGES_ATTENTES, type ReglagesAttentes } from './reglages-attentes'
import { sonde as sondeDeLApp, type Sonde } from './sonde-processus'
import { jugerAttente, noterMesure, type Attente, type ProcessusMesure } from './verdict-attente'

/**
 * REND LA MAIN À L'AGENT QUAND SA COMMANDE EST FIGÉE : arrête l'arbre de CETTE commande, et lui seul.
 * Le CLI voit son shell sortir, rend la sortie déjà écrite, et le tour continue.
 *
 * Au moindre doute, on n'arrête rien : mesure refaite juste avant, programmes nés après la commande
 * seulement, identité (numéro ET heure de création) revérifiée sur le processus tenu ouvert.
 *
 * CE QUE CHAQUE MODÈLE PERMET, essayé sur les vrais CLI :
 * - Claude 2.1.358 : rend « Exit code 255 » et la sortie partielle ; il écrit cette sortie dans un
 *   fichier, l'app y ajoute donc la raison. Une commande finie dont un enfant garde la sortie ouverte
 *   ne le retient pas : il n'attend que son shell.
 * - Codex 0.180.0 : rend « Process exited with code -1 » et la sortie partielle. Il la lit par un tuyau
 *   où l'on ne peut rien ajouter : la raison part avec l'outil suivant, dans un chat ; une étape de
 *   travail délégué n'a que le code. Lui non plus n'attend pas un enfant qui garde la sortie, et rend
 *   de lui-même la main au modèle toutes les 10 s environ : une commande qu'il a laissée tourner est
 *   comme une tâche de fond, le suivi ne la fait pas couper.
 * - Antigravity et Grok : absents de ce poste, rien n'est prouvé. Observés, jamais coupés.
 */
export const MODELES_A_COMMANDE_COUPABLE: ReadonlySet<string> = new Set(['claude', 'codex'])

export type Coupure =
  | { faite: false; refus: string }
  | {
      faite: true
      raison: string
      arretes: number
      /** Par où l'agent apprend la raison. */
      prevenu: 'sortie' | 'outil-suivant' | 'non'
    }

export interface DemandeDeCoupure {
  attente: Attente
  pidCli?: number
  fil?: string
  /** Le résultat est arrivé, ou l'utilisateur a tout arrêté : plus rien à couper. */
  annulee: () => boolean
}

export interface MoyensDeCoupure {
  sonde?: Pick<Sonde, 'sonderSiMuette'>
  arreter?: typeof arreterLesProcessus
  trouverSortie?: typeof fichierDeSortie
  deposer?: (fil: string, texte: string) => void
  horloge?: () => number
  reglages?: ReglagesAttentes
}

/** Écart admis entre l'heure lue par l'app dans le flux et celle de Windows. */
const MARGE_NAISSANCE_MS = 5_000

export async function couperCommande(
  { attente, pidCli, fil, annulee }: DemandeDeCoupure,
  moyens: MoyensDeCoupure = {}
): Promise<Coupure> {
  const {
    sonde = sondeDeLApp,
    arreter = arreterLesProcessus,
    trouverSortie = fichierDeSortie,
    deposer = deposerDonneeDuFil,
    horloge = Date.now,
    reglages = REGLAGES_ATTENTES
  } = moyens
  const refuser = (refus: string): Coupure => ({ faite: false, refus })

  // La dernière mesure a jusqu'à 45 s : la commande a pu repartir depuis.
  const toutDeSuite = { ...reglages, silenceAvantSondeMs: 0, intervalleSondeMs: 0 }
  const mesure = await sonde.sonderSiMuette(attente, horloge, toutDeSuite)
  if (!mesure || 'echec' in mesure) return refuser('mesure impossible avant l’arrêt')
  const verdict = jugerAttente(noterMesure(attente, mesure, reglages), horloge(), reglages)
  if (verdict.etat !== 'fige') return refuser(`plus figée : ${verdict.motif}`)

  const { processus } = mesure
  if (processus.some((p) => p.pid === pidCli || p.pid === process.pid)) {
    return refuser('le CLI est dans l’arbre')
  }
  // Seul le shell peut l'être : Claude en ouvre un d'avance.
  if (processus.some((p) => !p.relais && p.creeA < attente.depuis - MARGE_NAISSANCE_MS)) {
    return refuser('un processus est plus vieux que la commande')
  }

  const sortie = await trouverSortie(processus)
  const fin = sortie ? await lireLaFin(sortie) : ''
  const { motif } = jugerAttente({ ...verdict.attente, finDeSortie: fin }, horloge(), reglages)
  const raison = raisonPourLAgent(
    motif === 'attend une saisie au clavier',
    horloge() - attente.dernierAvancement.a,
    Boolean(sortie)
  )
  if (annulee()) return refuser('attente finie entre-temps')

  // Avant l'arrêt : le CLI relit ce fichier dès que le shell sort.
  const ecrite =
    sortie !== undefined &&
    (await appendFile(sortie, `\n${raison}\n`, 'utf8').then(
      () => true,
      () => false
    ))
  const arretes = await arreter(processus)
  if (arretes === 0) return refuser('aucun processus arrêté')
  if (ecrite) return { faite: true, raison, arretes, prevenu: 'sortie' }
  if (!fil) return { faite: true, raison, arretes, prevenu: 'non' }
  deposer(fil, raison)
  return { faite: true, raison, arretes, prevenu: 'outil-suivant' }
}

export function raisonPourLAgent(saisie: boolean, silenceMs: number, sortieLue: boolean): string {
  const cause = saisie
    ? `elle attend une saisie au clavier depuis ${dureeEnMots(silenceMs)}, et personne ne peut répondre`
    : `aucune activité depuis ${dureeEnMots(silenceMs)} : ni sortie, ni processeur, ni disque, ni réseau`
  const conseil = saisie
    ? 'Passe la réponse en option ou par l’entrée (--yes, < fichier).'
    : sortieLue
      ? 'Ne la relance pas telle quelle : cherche ce qu’elle attend, ou change d’approche.'
      : 'Si sa sortie finit par une question, elle attendait une réponse au clavier. Ne la relance pas telle quelle.'
  return `[Autowin] Commande arrêtée par l’app : ${cause}. La sortie qui précède est partielle. ${conseil}`
}

/**
 * Claude donne à son shell un fichier `…/tasks/<id>.output`. Lui seul est accepté : la commande a pu
 * rediriger la sortie d'un programme vers un fichier de l'utilisateur.
 */
const SCRIPT_SORTIE = `
for p in /proc/[0-9]*; do
  { read -r w < "$p/winpid"; } 2>/dev/null || continue
  case " $PIDS " in *" $w "*) ;; *) continue ;; esac
  f=$(readlink "$p/fd/1" 2>/dev/null)
  case "$f" in */claude/*/tasks/*.output) cygpath -w "$f"; exit ;; esac
done`

async function fichierDeSortie(processus: ProcessusMesure[]): Promise<string | undefined> {
  if (!processus.some((p) => p.nom === 'bash.exe')) return undefined
  try {
    const { stdout } = await execFileHorsFil(resoudreBash(), ['-c', SCRIPT_SORTIE], {
      env: { ...process.env, PIDS: processus.map((p) => p.pid).join(' ') },
      windowsHide: true,
      timeout: 10_000
    })
    return stdout.trim() || undefined
  } catch {
    return undefined // sans elle, la raison part avec l'outil suivant
  }
}

async function lireLaFin(chemin: string): Promise<string> {
  try {
    const fichier = await open(chemin, 'r')
    try {
      const { size } = await fichier.stat()
      const tampon = Buffer.alloc(Math.min(size, 800))
      await fichier.read(tampon, 0, tampon.length, size - tampon.length)
      // Les CLI finissent souvent leur question par une ligne vide.
      return tampon.toString('utf8').trimEnd()
    } finally {
      await fichier.close()
    }
  } catch {
    return ''
  }
}

/**
 * Tenir un processus ouvert fige son numéro : entre la vérification et l'arrêt, Windows ne peut plus
 * le donner à un autre. Les enfants nés depuis la mesure suivent, reconnus par leur parent tenu.
 */
const scriptDArret = (cibles: string): string => `
$tenus = @{}
$arretes = 0
function Tenir($numero, $creeA) {
  try {
    $q = [Diagnostics.Process]::GetProcessById($numero)
    [void]$q.Handle
    $vu = [Math]::Round($q.StartTime.ToFileTimeUtc() / 10000) - 11644473600000
    if ([Math]::Abs($vu - $creeA) -le 2) { $tenus[[int]$numero] = @($q, $vu); return $true }
  } catch { }
  return $false
}
$ordre = @(@(${cibles}) | Where-Object { Tenir $_[0] $_[1] })
foreach ($c in $ordre) { try { $tenus[[int]$c[0]][0].Kill(); $arretes++ } catch { } }
for ($passe = 0; $passe -lt 3; $passe++) {
  $nouveaux = 0
  foreach ($e in @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate)) {
    $parent = $tenus[[int]$e.ParentProcessId]
    if (-not $parent -or $tenus.ContainsKey([int]$e.ProcessId) -or -not $e.CreationDate) { continue }
    $ne = [Math]::Round($e.CreationDate.ToFileTimeUtc() / 10000) - 11644473600000
    if ($ne -ge $parent[1] -and (Tenir $e.ProcessId $ne)) {
      $nouveaux++
      try { $tenus[[int]$e.ProcessId][0].Kill(); $arretes++ } catch { }
    }
  }
  if ($nouveaux -eq 0) { break }
}
$arretes`

/** Rend le nombre de processus vraiment arrêtés. Les parents d'abord : le shell ne lance pas la suite. */
export async function arreterLesProcessus(
  processus: Array<Pick<ProcessusMesure, 'pid' | 'creeA'>>
): Promise<number> {
  if (process.platform !== 'win32' || processus.length === 0) return 0
  const cibles = [...processus]
    .sort((x, y) => x.creeA - y.creeA)
    .map((p) => `,@(${Math.trunc(p.pid)},${Math.trunc(p.creeA)})`)
    .join(';')
  try {
    const { stdout } = await execFileHorsFil(
      'powershell.exe',
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(scriptDArret(cibles), 'utf16le').toString('base64')
      ],
      { windowsHide: true, timeout: 20_000 }
    )
    return Number(stdout.trim()) || 0
  } catch {
    return 0
  }
}
