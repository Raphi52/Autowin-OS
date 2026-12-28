import { execFileHorsFil } from '../gel/execution-hors-fil'
import { withHardDeadline } from '../providers/watchdog'
import {
  attendDehors,
  langageDe,
  lireLesProgrammes,
  pausesDuProgramme,
  type Programmes
} from './programme-interprete'
import { REGLAGES_ATTENTES, type ReglagesAttentes } from './reglages-attentes'
import {
  fautIlSonder,
  type Attente,
  type AttenteReconnue,
  type Mesure,
  type MesureReussie
} from './verdict-attente'

/**
 * LA SONDE DES PROCESSUS, UNE POUR TOUTES LES ATTENTES.
 *
 * Un PowerShell photographie TOUS les processus du poste ; chaque attente y découpe son arbre. Dix
 * attentes muettes ne coûtent donc qu'une photo. Elle part hors du fil principal, avec un délai
 * maximal, et n'arrête jamais rien.
 *
 * LES LIENS DE PARENTÉ DE WINDOWS NE SUFFISENT PAS. Sous Git Bash, `env x`, `exec x`, un tube ou un
 * script `npx` laissent `x` rattaché à un parent déjà mort : un travail vivant deviendrait invisible.
 * `ps` de Git Bash connaît le vrai parent (colonnes PPID et WINPID) ; on ajoute ses liens. Et quand un
 * intermédiaire est déjà mort (`cmd /c start /b x`, `npx` qui remplace son shell), il reste la CONSOLE :
 * chaque commande ouvre la sienne, et tout ce qu'elle lance y est attaché.
 *
 * Ce que la sonde sait ne pas voir se dit (`aveugle`) et vaut « inconnu », jamais « figé ».
 */

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$p = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath,CreationDate,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount)
$t = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Property OwningProcess,State | Where-Object { $_.State -eq 5 -or $_.State -eq 3 -or $_.State -eq 2 } | ForEach-Object { $_.OwningProcess })
$t += @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetUDPEndpoint -Property OwningProcess | ForEach-Object { $_.OwningProcess })
$c = @()
try {
  $type = [AppDomain]::CurrentDomain.DefineDynamicAssembly((New-Object Reflection.AssemblyName 'sonde'), 'Run').DefineDynamicModule('sonde').DefineType('Consoles', 'Public,Class')
  function Importer($nom, $dll, $rend, [Type[]]$recoit) { $type.DefinePInvokeMethod($nom, $dll, 'Public,Static,PinvokeImpl', 'Standard', $rend, $recoit, 'Winapi', 'Unicode').SetImplementationFlags('PreserveSig') }
  Importer 'OpenProcess' 'kernel32.dll' ([IntPtr]) @([int], [bool], [int])
  Importer 'CloseHandle' 'kernel32.dll' ([bool]) @([IntPtr])
  Importer 'NtQueryInformationProcess' 'ntdll.dll' ([int]) @([IntPtr], [int], [IntPtr[]], [int], [IntPtr])
  $n = $type.CreateType()
  $r = New-Object IntPtr[] 1
  $c = @($p | ForEach-Object {
    $h = $n::OpenProcess(0x1000, $false, $_.ProcessId)
    if ($h -ne [IntPtr]::Zero) {
      $r[0] = [IntPtr]::Zero
      $lu = $n::NtQueryInformationProcess($h, 49, $r, [IntPtr]::Size, [IntPtr]::Zero)
      [void]$n::CloseHandle($h)
      $hote = $r[0].ToInt64() -band -4
      if ($lu -eq 0 -and $hote -ne 0) { ,@($_.ProcessId, $hote) }
    }
  })
} catch { $c = @() }
$d = @($p | Where-Object { $_.ExecutablePath } | ForEach-Object { [IO.Path]::GetDirectoryName($_.ExecutablePath) } | Sort-Object -Unique | Where-Object { [IO.File]::Exists("$_\\msys-2.0.dll") -and [IO.File]::Exists("$_\\ps.exe") })
$m = @($d | ForEach-Object { $s = (& "$_\\ps.exe" -a -e -l) -join [char]10; if ($LASTEXITCODE -ne 0) { throw 'ps' }; $s })
$l = @($p | ForEach-Object { ,@($_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }), $_.KernelModeTime, $_.UserModeTime, $_.ReadTransferCount, $_.WriteTransferCount) })
ConvertTo-Json -Compress -Depth 4 @{ processus = $l; connexions = $t; msys = $m; consoles = $c }
`

interface ProcessusLu {
  pid: number
  parent: number
  nom: string
  commande: string
  creeA: number
  processeurMs: number
  octetsLus: number
  octetsEcrits: number
}

/** Photo de tout le poste. Les lignes de commande n'en sortent pas : elles peuvent porter un secret. */
export interface Photo {
  processus: Map<number, ProcessusLu>
  connexions: number[]
  /** Parent réel d'un processus de Git Bash, en numéros Windows. */
  parentsMsys: Map<number, number>
  /** Le programme de console (`conhost.exe`) auquel chaque processus est attaché. */
  consoles: Map<number, number>
}

/** 100 ns entre 1601 et 1970, l'origine des dates de Windows. */
const ORIGINE_FILETIME_MS = 11_644_473_600_000

function lireNombre(valeur: unknown): number {
  if (typeof valeur !== 'number' || !Number.isFinite(valeur)) throw new Error('mesure illisible')
  return valeur
}

export function lirePhoto(json: string): Photo {
  const brut = JSON.parse(json) as {
    processus: unknown[][]
    connexions: number[]
    msys: string[]
    consoles?: Array<[number, number]>
  }
  const processus = new Map<number, ProcessusLu>()
  for (const [
    pid,
    parent,
    nom,
    commande,
    cree,
    noyau,
    utilisateur,
    lus,
    ecrits
  ] of brut.processus) {
    processus.set(lireNombre(pid), {
      pid: lireNombre(pid),
      parent: lireNombre(parent),
      nom: String(nom ?? '').toLowerCase(),
      commande: String(commande ?? ''),
      creeA: Math.round(lireNombre(cree) / 10_000) - ORIGINE_FILETIME_MS,
      processeurMs: (lireNombre(noyau) + lireNombre(utilisateur)) / 10_000,
      octetsLus: lireNombre(lus),
      octetsEcrits: lireNombre(ecrits)
    })
  }
  if (processus.size === 0) throw new Error('aucun processus lu')

  const parentsMsys = new Map<number, number>()
  for (const table of brut.msys) {
    // Colonnes PID, PPID, PGID, WINPID, parfois précédées d'une lettre d'état.
    const lignes = [...table.matchAll(/^\s*(?:[A-Z]\s+)?(\d+)\s+(\d+)\s+\d+\s+(\d+)\s/gmu)]
    const versWindows = new Map(lignes.map((l) => [l[1], Number(l[3])]))
    for (const [, , parent, winpid] of lignes) {
      const parentWindows = versWindows.get(parent)
      if (parentWindows) parentsMsys.set(Number(winpid), parentWindows)
    }
  }
  return {
    processus,
    connexions: brut.connexions,
    parentsMsys,
    consoles: new Map(brut.consoles ?? [])
  }
}

/** Ils délèguent à un service hors de leur arbre, par un canal qu'aucune mesure ne montre. */
const DELEGUE_AILLEURS =
  /^(?:docker(?:-compose|-buildx)?|podman|wsl|msiexec|winget|dism|sqlcmd|osql|bcp)\.exe$/u
/** Une fenêtre qui demande à l'utilisateur de s'identifier. */
const DEMANDE_A_L_HUMAIN =
  /^(?:git-credential-manager(?:-core)?|pinentry[\w-]*|ssh-askpass|git-askpass|git-gui--askpass)\.exe$/u
/** `timeout 5` patiente ; `timeout 5 commande` (Git Bash) lance un vrai travail, qui se juge lui-même. */
const PAUSE_WINDOWS = /\btimeout(?:\.exe)?"?\s+(?:\/t\s+)?\d+(?:\s+\/nobreak)?\s*$/iu
export function reconnaitreAttente({
  nom,
  commande
}: Pick<ProcessusLu, 'nom' | 'commande'>): AttenteReconnue | null {
  if (nom === 'sleep.exe' || (nom === 'timeout.exe' && PAUSE_WINDOWS.test(commande))) {
    return { motif: 'pause volontaire (sleep)', dureeMs: null }
  }
  if (DELEGUE_AILLEURS.test(nom)) return { motif: `attend ${nom}`, dureeMs: null }
  if (DEMANDE_A_L_HUMAIN.test(nom)) {
    return { motif: "attend une réponse de l'utilisateur", dureeMs: null }
  }
  return pausesDuProgramme(nom, commande)
}

/** Marge entre l'horloge de Windows et l'instant où l'app a noté le numéro. */
const MARGE_CREATION_MS = 5_000

/** Les processus vivants d'une attente. `null` : le numéro désigne désormais un autre programme. */
function decouperArbre(
  photo: Photo,
  attente: Pick<Attente, 'processus' | 'reference'>
): ProcessusLu[] | null {
  const { processus, parentsMsys, consoles } = photo
  const suivi = attente.processus
  if (!suivi) return null
  const connus = attente.reference?.processus ?? []
  const racineConnue = connus.find((p) => p.pid === suivi.pid)
  const racine = processus.get(suivi.pid)
  if (racine && !racineConnue && racine.creeA > suivi.noteA + MARGE_CREATION_MS) return null

  // Repartir aussi des processus déjà vus : un descendant survit à la mort de son parent.
  const arbre = new Map<number, ProcessusLu>()
  const aVisiter = connus.flatMap(({ pid, creeA }) => {
    const p = processus.get(pid)
    return p?.creeA === creeA ? [p] : []
  })
  if (racine && !racineConnue) aVisiter.push(racine)

  const enfants = new Map<number, ProcessusLu[]>()
  const lier = (parent: ProcessusLu | undefined, enfant: ProcessusLu): void => {
    // Un parent plus jeune que son enfant n'est pas son parent : son numéro a été réattribué.
    if (!parent || parent === enfant || parent.creeA > enfant.creeA) return
    enfants.set(parent.pid, [...(enfants.get(parent.pid) ?? []), enfant])
  }
  for (const p of processus.values()) {
    lier(processus.get(p.parent), p)
    const parentMsys = parentsMsys.get(p.pid)
    if (parentMsys !== undefined) lier(processus.get(parentMsys), p)
    // Une console ouverte par la commande est à elle seule. Celle du CLI n'est pas dans l'arbre.
    const console = consoles.get(p.pid)
    if (console !== undefined) lier(processus.get(console), p)
  }
  for (let p = aVisiter.pop(); p; p = aVisiter.pop()) {
    if (arbre.has(p.pid)) continue
    arbre.set(p.pid, p)
    aVisiter.push(...(enfants.get(p.pid) ?? []))
  }

  return [...arbre.values()]
}

/**
 * Ils ne font qu'attendre un autre programme ou relayer sa sortie. Seuls dans l'arbre, immobiles, ils
 * trahissent un travail que la sonde ne voit pas.
 */
const PASSIF =
  /^(?:bash|sh|dash|zsh|cmd|conhost|openconsole|env|xargs|cat|tee|head|tail|grep|sed|awk|gawk|sort|uniq|wc|tr|cut|winpty|winpty-agent)\.exe$/u

/**
 * Programmes compilés qui n'ont jamais de pause à eux : immobiles, ils sont bloqués. La liste est
 * courte exprès. `git-lfs` et `git-remote-https` réessaient le réseau ; `ping`, `gh`, un jeu d'essai compilé peuvent dormir exprès, et rien ne le montre.
 */
const SANS_PAUSE =
  /^(?:git|find|xargs|rg|jq|tar|gzip|unzip|zip|cp|mv|rm|ls|du|diff|cksum|md5sum|sha\d+sum|timeout|time|esbuild|vim?|nano|less|more)\.exe$/u

/** Pourquoi l'immobilité de cet arbre ne prouve rien ; `undefined` : elle prouve un blocage. */
function pourquoiAveugle(vivants: ProcessusLu[], programmes: Programmes): string | undefined {
  if (vivants.length === 0) return undefined
  if (vivants.every((p) => PASSIF.test(p.nom) || programmes.get(p.pid)?.lanceur)) {
    return 'le programme attendu est invisible'
  }
  // Un interpréteur se juge sur son code, déjà lu ; les autres, sur leur ligne.
  if (
    vivants.some(({ pid, nom, commande }) =>
      langageDe(nom) ? programmes.get(pid)?.illisible : attendDehors(commande)
    )
  ) {
    return 'un programme en cours fait peut-être une pause, ou attend un autre programme'
  }
  const inconnu = vivants.find(
    ({ nom }) => !PASSIF.test(nom) && !SANS_PAUSE.test(nom) && !langageDe(nom)
  )
  return inconnu && `${inconnu.nom} fait peut-être une pause`
}

/** Mesure l'arbre d'une attente. `null` : le numéro désigne désormais un autre programme. */
export function mesurerArbre(
  photo: Photo,
  attente: Attente,
  a: number,
  programmes: Programmes = new Map()
): MesureReussie | null {
  const vivants = decouperArbre(photo, attente)
  if (!vivants) return null
  const pids = new Set(vivants.map((p) => p.pid))
  const reconnues = vivants.flatMap(({ pid, nom, commande }) => {
    const texte = programmes.get(pid)?.texte
    return reconnaitreAttente({ nom, commande: texte ? `${commande}\n${texte}` : commande }) ?? []
  })
  const aveugle = pourquoiAveugle(vivants, programmes)
  return {
    a,
    processus: vivants.map(({ pid, creeA, nom, processeurMs, octetsLus, octetsEcrits }) => ({
      pid,
      creeA,
      nom,
      processeurMs,
      octetsLus,
      octetsEcrits,
      ...(PASSIF.test(nom) ? { relais: true } : {})
    })),
    connexions: photo.connexions.filter((pid) => pids.has(pid)).length,
    // La plus longue l'emporte ; une durée illisible compte comme sans fin.
    reconnue:
      reconnues.sort((x, y) => (y.dureeMs ?? Infinity) - (x.dureeMs ?? Infinity) || 0)[0] ?? null,
    ...(aveugle ? { aveugle } : {})
  }
}

/** Ceux qui exécutent la commande d'un agent. `cmd.exe` lance aussi des serveurs d'outils : à part. */
const COQUILLE = /^(?:bash|sh|zsh|powershell|pwsh)\.exe$/u
/** Le PowerShell par lequel l'app lance un CLI : il est au-dessus du CLI, pas dessous. */
const RELAIS_DE_L_APP = /windows-survivable-runner/u
/** Sans guillemets, échappements ni espaces : chaque CLI cite la commande à sa façon. */
const essentiel = (commande: string): string => commande.replace(/["'`\\\s]/gu, '')
const LONGUEUR_COMPARABLE = 8

/** Ce qu'un programme a reçu, sans son propre chemin. */
const parametres = (commande: string): string =>
  essentiel(commande.replace(/^\s*(?:"[^"]*"|\S+)\s*/u, ''))

export interface CommandeCherchee {
  commande: string
  /** Quand elle a été demandée : ses programmes sont nés après. */
  depuis: number
  /** La seule commande de premier plan possible. */
  seule: boolean
  /** Tâches de fond en cours sous le même CLI : elles ont aussi leur shell. */
  fonds: number
}

/**
 * Le shell d'une commande, parmi les descendants du CLI. Aucun CLI n'annonce son numéro.
 *
 * Par le texte de la commande d'abord, dans la ligne du shell ou de ses programmes. Claude ne l'écrit pas
 * toujours dans celle de son shell (il la lui dicte par l'entrée) : si c'est la `seule` commande possible,
 * on accepte alors le SEUL shell dont tous les programmes sont nés après la demande, une fois les tâches de
 * fond comptées ; Claude garde aussi un shell d'avance, vide, pour la commande suivante. Au moindre
 * doute, `null` : suivre le shell d'une autre commande ferait passer un travail vivant pour figé.
 */
export function trouverLeShell(
  photo: Photo,
  pidCli: number,
  { commande, depuis, seule, fonds }: CommandeCherchee
): number | null {
  const { processus } = photo
  const shells: ProcessusLu[] = []
  const descendre = (parent: ProcessusLu, vus: Set<number>): void => {
    for (const p of processus.values()) {
      if (p.parent !== parent.pid || vus.has(p.pid) || p.creeA < parent.creeA) continue
      vus.add(p.pid)
      // Un shell garde pour lui ce qu'il a lancé : c'est tout son arbre qu'on suivra.
      if (COQUILLE.test(p.nom) && !RELAIS_DE_L_APP.test(p.commande)) shells.push(p)
      else descendre(p, vus)
    }
  }
  const cli = processus.get(pidCli)
  if (!cli) return null
  descendre(cli, new Set([pidCli]))
  const cherchee = essentiel(commande)
  const unSeul = (candidats: Array<{ pid: number }>): number | null =>
    candidats.length === 1 ? candidats[0].pid : null
  if (cherchee.length >= LONGUEUR_COMPARABLE) {
    const parTexte = shells.filter((p) => essentiel(p.commande).includes(cherchee))
    if (parTexte.length > 0) return unSeul(parTexte)
  }

  const occupes = shells.flatMap(({ pid, creeA }) => {
    const arbre = decouperArbre(photo, { processus: { pid, noteA: creeA } }) ?? []
    const programmes = arbre.filter((p) => !PASSIF.test(p.nom))
    return programmes.length > 0 ? [{ pid, programmes }] : []
  })
  const nesApres = occupes.filter(({ programmes }) =>
    programmes.every((p) => p.creeA >= depuis - MARGE_CREATION_MS)
  )
  const reconnus = nesApres.filter(({ programmes }) =>
    programmes.some((p) => {
      const recus = parametres(p.commande)
      return recus.length >= LONGUEUR_COMPARABLE && cherchee.includes(recus)
    })
  )
  if (reconnus.length > 0) return unSeul(reconnus)
  if (!seule) return null
  if (fonds === 0 && shells.length === 1) return shells[0].pid
  // Une tâche de fond en boucle a aussi des programmes récents : il faut voir son shell ET le nôtre.
  return occupes.length > fonds ? unSeul(nesApres) : null
}

async function photographier(delaiMs: number): Promise<Photo> {
  if (process.platform !== 'win32') throw new Error('sonde réservée à Windows')
  const { stdout } = await execFileHorsFil(
    'powershell.exe',
    [
      '-NoLogo',
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(SCRIPT, 'utf16le').toString('base64')
    ],
    { windowsHide: true, timeout: delaiMs, maxBuffer: 32 * 1024 * 1024 }
  )
  return lirePhoto(stdout)
}

/** Une photo aussi récente sert à toutes les attentes. */
const PHOTO_PARTAGEE_MS = 5_000

export type SonderSiMuette = (
  attente: Attente,
  horloge?: () => number,
  reglages?: ReglagesAttentes
) => Promise<Mesure | undefined>

export interface Sonde {
  sonderSiMuette: SonderSiMuette
  /** Le shell de cette commande sous ce CLI, ou `null` si rien ne le désigne sûrement. */
  localiser: (
    pidCli: number,
    cherchee: CommandeCherchee,
    reglages?: ReglagesAttentes
  ) => Promise<number | null>
  /** `undefined` : on ne sait pas, et on ne conclut rien. */
  cliVivant?: (pid: number) => boolean | undefined
}

/** Pour les tests : une sonde à soi, dont on fournit la photo. L'app n'emploie que `sonderSiMuette`. */
export function creerSonde(prendre: typeof photographier = photographier): SonderSiMuette {
  return creerSondeComplete(prendre).sonderSiMuette
}

/** Une seule photo sert à trouver le shell d'une commande puis à mesurer son arbre. */
export function creerSondeComplete(prendre: typeof photographier = photographier): Sonde {
  let courante: { lanceeA: number; finie: boolean; photo: Promise<Photo> } | undefined

  function photoPartagee(delaiMs: number): NonNullable<typeof courante> {
    // Une photo en cours n'est jamais doublée, même lente : on n'empile pas de PowerShell.
    if (courante && (!courante.finie || performance.now() - courante.lanceeA < PHOTO_PARTAGEE_MS)) {
      return courante
    }
    const nouvelle = { lanceeA: performance.now(), finie: false, photo: prendre(delaiMs) }
    const finir = (): void => {
      nouvelle.finie = true
    }
    nouvelle.photo.then(finir, finir)
    courante = nouvelle
    return nouvelle
  }

  const sonderSiMuette: SonderSiMuette = async (
    attente,
    horloge = Date.now,
    reglages = REGLAGES_ATTENTES
  ) => {
    if (!fautIlSonder(attente, horloge(), reglages)) return undefined
    try {
      const { lanceeA, photo } = photoPartagee(reglages.delaiSondeMs)
      const lue = await withHardDeadline(photo, reglages.delaiSondeMs, 'délai dépassé')
      const a = horloge() - Math.round(performance.now() - lanceeA)
      const programmes = await lireLesProgrammes(decouperArbre(lue, attente) ?? [], attente)
      return (
        mesurerArbre(lue, attente, a, programmes) ?? {
          a: horloge(),
          echec: 'numéro de processus réattribué'
        }
      )
    } catch (erreur) {
      const motif = erreur instanceof Error ? erreur.message.split('\n')[0].slice(0, 120) : 'erreur'
      return { a: horloge(), echec: motif }
    }
  }

  return {
    sonderSiMuette,
    localiser: async (pidCli, cherchee, reglages = REGLAGES_ATTENTES) => {
      try {
        const { photo } = photoPartagee(reglages.delaiSondeMs)
        const lue = await withHardDeadline(photo, reglages.delaiSondeMs, 'délai dépassé')
        return trouverLeShell(lue, pidCli, cherchee)
      } catch {
        return null
      }
    }
  }
}

/** La sonde de l'app : toutes les attentes partagent ses photos. */
export const sonde: Sonde = {
  ...creerSondeComplete(),
  // Une simple question au système, sans rien lancer. Un numéro réattribué répond « vivant » : on n'agit pas.
  cliVivant: (pid) => {
    try {
      process.kill(pid, 0)
      return true
    } catch (erreur) {
      return (erreur as NodeJS.ErrnoException).code === 'ESRCH' ? false : undefined
    }
  }
}

/**
 * Mesure l'arbre d'une commande muette, ou rend `undefined` s'il n'y a pas lieu de sonder. Ne rejette
 * jamais : un échec est une mesure `echec`. À passer à `noterMesure` avec l'attente DU MOMENT : le
 * flux a pu parler pendant la sonde.
 */
export const { sonderSiMuette } = sonde
