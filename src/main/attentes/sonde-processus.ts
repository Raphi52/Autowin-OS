import { execFileHorsFil } from '../gel/execution-hors-fil'
import { withHardDeadline } from '../providers/watchdog'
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
 * `ps` de Git Bash connaît le vrai parent (colonnes PPID et WINPID) ; on ajoute ses liens.
 *
 * Limites : un programme lancé par un intermédiaire Windows mort avant la première photo reste
 * invisible, et une attente réseau en UDP seul n'est pas vue.
 */

const SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object Text.UTF8Encoding $false
$p = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,ExecutablePath,CreationDate,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount)
$t = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -Property OwningProcess,State | Where-Object { $_.State -eq 5 -or $_.State -eq 3 } | ForEach-Object { $_.OwningProcess })
$d = @($p | Where-Object { $_.ExecutablePath } | ForEach-Object { [IO.Path]::GetDirectoryName($_.ExecutablePath) } | Sort-Object -Unique | Where-Object { [IO.File]::Exists("$_\\msys-2.0.dll") -and [IO.File]::Exists("$_\\ps.exe") })
$m = @($d | ForEach-Object { $s = (& "$_\\ps.exe" -a -e -l) -join [char]10; if ($LASTEXITCODE -ne 0) { throw 'ps' }; $s })
$l = @($p | ForEach-Object { ,@($_.ProcessId, $_.ParentProcessId, $_.Name, $_.CommandLine, $(if ($_.CreationDate) { $_.CreationDate.ToFileTimeUtc() } else { 0 }), $_.KernelModeTime, $_.UserModeTime, $_.ReadTransferCount, $_.WriteTransferCount) })
ConvertTo-Json -Compress -Depth 4 @{ processus = $l; connexions = $t; msys = $m }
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
}

/** 100 ns entre 1601 et 1970, l'origine des dates de Windows. */
const ORIGINE_FILETIME_MS = 11_644_473_600_000

function lireNombre(valeur: unknown): number {
  if (typeof valeur !== 'number' || !Number.isFinite(valeur)) throw new Error('mesure illisible')
  return valeur
}

export function lirePhoto(json: string): Photo {
  const brut = JSON.parse(json) as { processus: unknown[][]; connexions: number[]; msys: string[] }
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
  return { processus, connexions: brut.connexions, parentsMsys }
}

/** Ils délèguent à un service hors de leur arbre, par un canal qu'aucune mesure ne montre. */
const DELEGUE_AILLEURS = /^(?:docker(?:-compose|-buildx)?|podman|wsl|msiexec)\.exe$/u
/** `timeout 5` patiente ; `timeout 5 commande` (Git Bash) lance un vrai travail, qui se juge lui-même. */
const PAUSE_WINDOWS = /\btimeout(?:\.exe)?"?\s+(?:\/t\s+)?\d+(?:\s+\/nobreak)?\s*$/iu
/** Leur ligne de commande est leur programme ; celle de Git Bash n'est pas lue, `sleep.exe` y fait foi. */
const INTERPRETE = /^(?:powershell|pwsh|python[\d.]*|py)\.exe$/u
const BOUCLE = /\b(?:while|until|for|foreach|do)\b/iu

function programmeDe(commande: string): string {
  const encode = /\s-e(?:nc|ncodedcommand)?\s+([A-Za-z0-9+/=]{8,})/iu.exec(commande)?.[1]
  return encode ? Buffer.from(encode, 'base64').toString('utf16le') : commande
}

export function reconnaitreAttente({
  nom,
  commande
}: Pick<ProcessusLu, 'nom' | 'commande'>): AttenteReconnue | null {
  if (nom === 'sleep.exe' || (nom === 'timeout.exe' && PAUSE_WINDOWS.test(commande))) {
    return { motif: 'pause volontaire (sleep)', dureeMs: null }
  }
  if (DELEGUE_AILLEURS.test(nom)) return { motif: `attend ${nom}`, dureeMs: null }
  if (!INTERPRETE.test(nom)) return null
  const programme = programmeDe(commande)
  if (/\bWait-Process\b|\battendre-fin\.ps1\b/iu.test(programme)) {
    return { motif: "attend la fin d'un autre processus", dureeMs: null }
  }
  const pauses = [
    ...programme.matchAll(
      /\bStart-Sleep\b(?:\s+-(m\w*|s\w*))?\s*([\d.]+)?|\btime\.sleep\(\s*([\d.]+)?/giu
    )
  ]
  if (pauses.length === 0) return null
  const durees = pauses.map(([, unite, powershell, python]) => {
    const valeur = Number(powershell ?? python ?? NaN)
    return unite?.toLowerCase().startsWith('m') ? valeur : valeur * 1000
  })
  const total = durees.reduce((somme, duree) => somme + duree, 0)
  return {
    motif: 'pause volontaire (sleep)',
    dureeMs: BOUCLE.test(programme) || Number.isNaN(total) ? null : total
  }
}

/** Marge entre l'horloge de Windows et l'instant où l'app a noté le numéro. */
const MARGE_CREATION_MS = 5_000

/** Découpe l'arbre d'une attente. `null` : le numéro désigne désormais un autre programme. */
export function mesurerArbre(photo: Photo, attente: Attente, a: number): MesureReussie | null {
  const { processus, connexions, parentsMsys } = photo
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
  }
  for (let p = aVisiter.pop(); p; p = aVisiter.pop()) {
    if (arbre.has(p.pid)) continue
    arbre.set(p.pid, p)
    aVisiter.push(...(enfants.get(p.pid) ?? []))
  }

  const vivants = [...arbre.values()]
  const reconnues = vivants.flatMap((p) => reconnaitreAttente(p) ?? [])
  return {
    a,
    processus: vivants.map(({ pid, creeA, nom, processeurMs, octetsLus, octetsEcrits }) => ({
      pid,
      creeA,
      nom,
      processeurMs,
      octetsLus,
      octetsEcrits
    })),
    connexions: connexions.filter((pid) => arbre.has(pid)).length,
    // La plus longue l'emporte ; une durée illisible compte comme sans fin.
    reconnue:
      reconnues.sort((x, y) => (y.dureeMs ?? Infinity) - (x.dureeMs ?? Infinity) || 0)[0] ?? null
  }
}

/** Ceux qui exécutent la commande d'un agent. `cmd.exe` lance aussi des serveurs d'outils : à part. */
const COQUILLE = /^(?:bash|sh|zsh|powershell|pwsh)\.exe$/u
/** Le PowerShell par lequel l'app lance un CLI : il est au-dessus du CLI, pas dessous. */
const RELAIS_DE_L_APP = /windows-survivable-runner/u
/** Sans guillemets, échappements ni espaces : chaque CLI cite la commande à sa façon. */
const essentiel = (commande: string): string => commande.replace(/["'`\\\s]/gu, '')
const LONGUEUR_COMPARABLE = 8

/**
 * Le shell d'une commande, parmi les descendants du CLI. Aucun CLI n'annonce son numéro.
 *
 * Par le texte de la commande d'abord. Claude ne l'écrit pas dans la ligne de son shell (il la lui
 * dicte par l'entrée) : si c'est la `seule` commande en cours, on accepte alors le SEUL shell ouvert.
 * Au moindre doute, `null` : suivre le shell d'une autre commande ferait passer un travail vivant
 * pour figé.
 */
export function trouverLeShell(
  photo: Photo,
  pidCli: number,
  commande: string,
  seule: boolean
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
  const parTexte =
    cherchee.length < LONGUEUR_COMPARABLE
      ? []
      : shells.filter((p) => essentiel(p.commande).includes(cherchee))
  const candidats = parTexte.length > 0 ? parTexte : seule ? shells : []
  return candidats.length === 1 ? candidats[0].pid : null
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
    commande: string,
    seule: boolean,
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
      return (
        mesurerArbre(lue, attente, a) ?? { a: horloge(), echec: 'numéro de processus réattribué' }
      )
    } catch (erreur) {
      const motif = erreur instanceof Error ? erreur.message.split('\n')[0].slice(0, 120) : 'erreur'
      return { a: horloge(), echec: motif }
    }
  }

  return {
    sonderSiMuette,
    localiser: async (pidCli, commande, seule, reglages = REGLAGES_ATTENTES) => {
      try {
        const { photo } = photoPartagee(reglages.delaiSondeMs)
        const lue = await withHardDeadline(photo, reglages.delaiSondeMs, 'délai dépassé')
        return trouverLeShell(lue, pidCli, commande, seule)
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
