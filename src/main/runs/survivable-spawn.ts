import { spawn, type ChildProcess } from 'node:child_process'
import { closeSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { open as openAsync, writeFile as writeFileAsync } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { join, win32 } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { PART_AUTORISEE } from '../app/limite-du-materiel'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import {
  openStdoutJournal,
  openStderrJournal,
  survivableExitPath,
  tailJsonLines,
  writeSurvivableExit,
  type TailOptions,
  type TailResult
} from './stdout-journal'

/**
 * Lancement d'un CLI qui SURVIT à la fermeture de l'app.
 *
 * Pourquoi ici et pas dans chaque adaptateur : la survie était écrite À L'INTÉRIEUR de `claude.ts`.
 * Résultat mesuré — `codex` et `kimi` lançaient leurs processus en pipes non détachés, donc leur
 * travail mourait avec l'app, et un provider branché plus tard héritait de CE comportement-là sans
 * qu'aucun signal ne le dise. Une capacité transverse ne peut pas vivre dans une spécialité.
 *
 * Le mécanisme : sortie redirigée vers un JOURNAL fichier (au lieu d'un pipe mémoire perdu avec le
 * parent), relais `detached` + `unref()`. Sous Windows, ce relais crée le CLI avec `CREATE_NO_WINDOW`
 * et le garde dans un Job Object : le run survit à l'app, sans exposer ses consoles dans Alt+Tab.
 * L'app SUIT le journal et une instance ultérieure reprend depuis l'offset atteint.
 *
 * Dégradation assumée : sans racine de journal (ou si son ouverture échoue), on retombe sur des
 * pipes classiques et `survivable` vaut false — mieux vaut un run non survivable qu'un run refusé.
 */

export interface SurvivableSpawnInput {
  bin: string
  args: string[]
  cwd?: string
  env?: NodeJS.ProcessEnv
  /** Identifie le journal sur disque. Un jeton unique par spawn évite d'écraser un run voisin. */
  runId?: string
  /** Racine des journaux. Défaut : `AUTOWIN_RUN_JOURNAL_ROOT` posée par l'app au démarrage. */
  journalRoot?: string
  /** Échappatoire historique : `AUTOWIN_DETACHED_RUNS=0` force le mode pipe. */
  detachedEnabled?: boolean
  /** Entrée complète remise au CLI. Nécessaire au relais Windows, dont les stdio sont matérialisés. */
  stdin?: string
  /**
   * Barrière durable appelée APRÈS création du journal mais AVANT tout spawn. Si elle échoue, aucun
   * provider n'est lancé. Sa présence rend le journal obligatoire : pas de dégradation silencieuse.
   */
  onJournalPrepared?: (journalPath: string) => void
}

export interface SurvivableRun {
  child: ChildProcess
  pid?: number
  /** Jeton de ce lancement — sert de nom de journal et de clé de lease worktree. */
  spawnToken: string
  /** Chemin du journal, ou undefined en mode dégradé (pipes). */
  journalPath?: string
  /** Diagnostics CLI séparés de stdout : ils ne peuvent pas devenir un faux résultat après crash. */
  diagnosticPath?: string
  /** Preuve de fermeture du relais, physiquement séparée des flux contrôlés par le provider. */
  completionPath?: string
  /** Vrai si ce run continue de produire même l'app fermée. */
  survivable: boolean
  /** Vrai quand `child` est le relais Windows : sa mort coupe aussitôt tout l'arbre du CLI. */
  relais?: boolean
  /** Suit la sortie ligne par ligne. En mode dégradé, lit le pipe stdout. */
  tail(onLine: (line: string) => void, options?: TailOptions): Promise<TailResult>
  /** Referme le fd du journal côté parent (le processus garde le sien). */
  release(): void
  /**
   * Tenue quand un journal resté vide a fini d'être effacé, avec sa preuve de sortie, après la fermeture.
   * À attendre avant d'écrire soi-même à côté de ce journal : l'effacement emporterait ce qu'on y pose.
   */
  journalRange?: Promise<void>
}

function journalRootFrom(input: SurvivableSpawnInput): string | undefined {
  return input.journalRoot ?? process.env.AUTOWIN_RUN_JOURNAL_ROOT
}

function detachedAllowed(input: SurvivableSpawnInput): boolean {
  if (input.detachedEnabled !== undefined) return input.detachedEnabled
  return process.env.AUTOWIN_DETACHED_RUNS !== '0'
}

/**
 * LE PROGRAMME QUI LANCE L'AGENT sous Windows : fenêtre cachée, priorité réduite, un plafond de
 * processeur commun à tous les agents, et un groupe de processus que la mort du relais emporte.
 *
 * COMPILÉ UNE FOIS, PUIS LANCÉ TEL QUEL. Chaque agent ouvrait PowerShell, qui recompilait ce texte :
 * les deux étapes les plus longues du lancement sur un poste chargé (22/12/2026, 8 passages :
 * compilation 5,1 s en médiane et 15 s au pire, ouverture de PowerShell 2,8 s et 25 s au pire, sur
 * 11 s en tout). PowerShell ne sert plus qu'au premier lancement, qui fabrique le programme, et de
 * secours quand Windows ou l'antivirus le refuse.
 */
const PROGRAMME_DU_RELAIS = String.raw`using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class AutowinHiddenRunner {
  const uint CREATE_SUSPENDED = 0x00000004;
  const uint CREATE_NO_WINDOW = 0x08000000;
  const uint CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
  const int ERROR_ACCESS_DENIED = 5;
  // Tests et builds d'agents saturent le poste : a priorite egale, la fenetre de l'app attendait son
  // tour derriere eux. Windows transmet cette classe reduite a tout ce que l'agent lance.
  const uint BELOW_NORMAL_PRIORITY_CLASS = 0x00004000;
  const uint STARTF_USESTDHANDLES = 0x00000100;
  const uint EXTENDED_STARTUPINFO_PRESENT = 0x00080000;
  static readonly IntPtr PROC_THREAD_ATTRIBUTE_HANDLE_LIST = new IntPtr(0x00020002);
  const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000;
  const int JobObjectExtendedLimitInformation = 9;
  const int JobObjectCpuRateControlInformation = 15;
  const uint JOB_OBJECT_CPU_RATE_CONTROL_ENABLE = 0x1;
  const uint JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP = 0x4;
  // Part du processeur que TOUS les agents reunis peuvent prendre : le reste demeure a l'utilisateur.
  // Docker est hors du groupe : il a sa propre limite (processors, dans .wslconfig), a compter en plus.
  // Le 29/12/2026, 24 calculs lances par deux agents sur 16 coeurs ont fige le PC malgre leur priorite
  // reduite. Un script improvise echappe a toute file d'attente, pas a une limite tenue par Windows.
  const uint PLAFOND_POURCENT = ${PART_AUTORISEE};
  const uint INFINITE = 0xFFFFFFFF;
  const uint SYNCHRONIZE = 0x00100000;
  const uint WAIT_OBJECT_0 = 0;

  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct STARTUPINFO {
    public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
    public int dwX; public int dwY; public int dwXSize; public int dwYSize;
    public int dwXCountChars; public int dwYCountChars; public int dwFillAttribute;
    public uint dwFlags; public short wShowWindow; public short cbReserved2;
    public IntPtr lpReserved2; public IntPtr hStdInput; public IntPtr hStdOutput; public IntPtr hStdError;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct STARTUPINFOEX { public STARTUPINFO StartupInfo; public IntPtr lpAttributeList; }
  [StructLayout(LayoutKind.Sequential)]
  struct PROCESS_INFORMATION { public IntPtr hProcess; public IntPtr hThread; public uint dwProcessId; public uint dwThreadId; }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_BASIC_LIMIT_INFORMATION {
    public long PerProcessUserTimeLimit; public long PerJobUserTimeLimit; public uint LimitFlags;
    public UIntPtr MinimumWorkingSetSize; public UIntPtr MaximumWorkingSetSize; public uint ActiveProcessLimit;
    public UIntPtr Affinity; public uint PriorityClass; public uint SchedulingClass;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct IO_COUNTERS {
    public ulong ReadOperationCount; public ulong WriteOperationCount; public ulong OtherOperationCount;
    public ulong ReadTransferCount; public ulong WriteTransferCount; public ulong OtherTransferCount;
  }
  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
    public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation; public IO_COUNTERS IoInfo;
    public UIntPtr ProcessMemoryLimit; public UIntPtr JobMemoryLimit; public UIntPtr PeakProcessMemoryUsed;
    public UIntPtr PeakJobMemoryUsed;
  }

  [StructLayout(LayoutKind.Sequential)]
  struct JOBOBJECT_CPU_RATE_CONTROL_INFORMATION { public uint ControlFlags; public uint CpuRate; }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool CreateProcessW(string app, StringBuilder command, IntPtr processAttributes,
    IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string cwd,
    ref STARTUPINFOEX startup, out PROCESS_INFORMATION process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool InitializeProcThreadAttributeList(IntPtr liste, int nombre, int options, ref IntPtr taille);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool UpdateProcThreadAttribute(IntPtr liste, uint options, IntPtr attribut, IntPtr valeur, IntPtr taille, IntPtr avant, IntPtr tailleRendue);
  [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr liste);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr attributes, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool inside);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int infoClass, IntPtr info, uint length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint exitCode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint exitCode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
  [DllImport("kernel32.dll", SetLastError = true)] static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint milliseconds);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool DuplicateHandle(
    IntPtr sourceProcess, IntPtr source, IntPtr targetProcess, out IntPtr target,
    uint access, bool inherit, uint options);

  static IntPtr InheritableHandle(IntPtr source) {
    IntPtr current = GetCurrentProcess(); IntPtr duplicate;
    if (!DuplicateHandle(current, source, current, out duplicate, 0, true, 2))
      throw new Win32Exception(Marshal.GetLastWin32Error());
    return duplicate;
  }

  static string Quote(string value) {
    if (value.Length > 0 && value.IndexOfAny(new char[] { ' ', '\t', '\n', '\v', '"' }) < 0) return value;
    var result = new StringBuilder("\"");
    int slashes = 0;
    foreach (char current in value) {
      if (current == '\\') { slashes++; continue; }
      if (current == '"') { result.Append('\\', slashes * 2 + 1); result.Append('"'); slashes = 0; continue; }
      result.Append('\\', slashes); slashes = 0; result.Append(current);
    }
    result.Append('\\', slashes * 2); result.Append('"');
    return result.ToString();
  }

  // Le groupe commun a un NOM : chaque lanceur ouvre le meme, et Windows compte la somme. Un refus laisse
  // l'agent partir sans plafond, et le dit au journal de diagnostic.
  static IntPtr RejoindreLeGroupeCommun(IntPtr process) {
    uint pourcent = PLAFOND_POURCENT; string nom = "agents";
    // AUTOWIN_PLAFOND_PROCESSEUR=<pourcent>:<nom> : un groupe a part, pour les tests.
    string[] regle = (Environment.GetEnvironmentVariable("AUTOWIN_PLAFOND_PROCESSEUR") ?? "").Split(':');
    uint lu;
    if (regle.Length == 2 && uint.TryParse(regle[0], out lu) && lu >= 1 && lu <= 100) { pourcent = lu; nom = regle[1]; }
    IntPtr groupe = CreateJobObject(IntPtr.Zero, "Local\\autowin-plafond-" + nom);
    if (groupe == IntPtr.Zero) { Console.Error.WriteLine("plafond processeur : groupe refuse, erreur " + Marshal.GetLastWin32Error()); return groupe; }
    var plafond = new JOBOBJECT_CPU_RATE_CONTROL_INFORMATION();
    plafond.ControlFlags = JOB_OBJECT_CPU_RATE_CONTROL_ENABLE | JOB_OBJECT_CPU_RATE_CONTROL_HARD_CAP;
    plafond.CpuRate = pourcent * 100;
    int taille = Marshal.SizeOf(plafond); IntPtr memoire = Marshal.AllocHGlobal(taille);
    try {
      Marshal.StructureToPtr(plafond, memoire, false);
      if (!SetInformationJobObject(groupe, JobObjectCpuRateControlInformation, memoire, (uint)taille))
        Console.Error.WriteLine("plafond processeur : limite refusee, erreur " + Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(memoire); }
    // Un agent lance par un autre agent est deja dans le groupe : rien a rejoindre.
    bool dedans;
    if (!(IsProcessInJob(process, groupe, out dedans) && dedans) && !AssignProcessToJobObject(groupe, process))
      Console.Error.WriteLine("plafond processeur : agent hors du groupe, erreur " + Marshal.GetLastWin32Error());
    return groupe;
  }

  // La commande n'herite que de ses entree, sortie et erreur. Sans cette liste, elle recevait aussi celles du
  // lanceur et une copie que .NET en fait, sans les connaitre, et les passait a tout ce qu'elle lance : un
  // programme laisse en fond tenait la sortie ouverte, et l'app attendait une commande finie.
  static bool Creer(string executable, string command, uint flags, string cwd, STARTUPINFO startup,
    out PROCESS_INFORMATION child, out int erreur) {
    IntPtr taille = IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref taille);
    IntPtr liste = Marshal.AllocHGlobal(taille); IntPtr transmis = Marshal.AllocHGlobal(3 * IntPtr.Size);
    bool prete = false;
    try {
      Marshal.Copy(new IntPtr[] { startup.hStdInput, startup.hStdOutput, startup.hStdError }, 0, transmis, 3);
      prete = InitializeProcThreadAttributeList(liste, 1, 0, ref taille);
      if (!prete || !UpdateProcThreadAttribute(liste, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, transmis,
        new IntPtr(3 * IntPtr.Size), IntPtr.Zero, IntPtr.Zero)) throw new Win32Exception(Marshal.GetLastWin32Error());
      var etendu = new STARTUPINFOEX(); etendu.StartupInfo = startup; etendu.lpAttributeList = liste;
      etendu.StartupInfo.cb = Marshal.SizeOf(etendu);
      bool cree = CreateProcessW(executable, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, true,
        flags | EXTENDED_STARTUPINFO_PRESENT, IntPtr.Zero, cwd, ref etendu, out child);
      erreur = Marshal.GetLastWin32Error();
      return cree;
    } finally {
      if (prete) DeleteProcThreadAttributeList(liste);
      Marshal.FreeHGlobal(liste); Marshal.FreeHGlobal(transmis);
    }
  }

  // Windows refuse (erreur 5) un processus tenu par un autre job que ceux des membres presents. Or il ouvre
  // un job par lancement de l'app, et Node range ses enfants dans un job a lui, qui meurt avec lui : le
  // premier entre y attachait tout le groupe. Le processus nait donc hors de ces jobs, puis entre dans le
  // groupe avant d'avoir rien execute. Un job qui interdit d'en sortir (celui d'un agent) refuse la
  // creation : il y reste, et avec lui dans le groupe si l'agent y est.
  static IntPtr CreerDansLeGroupe(string executable, string command, uint flags, string cwd,
    STARTUPINFO startup, out PROCESS_INFORMATION child) {
    flags |= CREATE_SUSPENDED | BELOW_NORMAL_PRIORITY_CLASS;
    int erreur;
    bool cree = Creer(executable, command, flags | CREATE_BREAKAWAY_FROM_JOB, cwd, startup, out child, out erreur);
    if (!cree && erreur == ERROR_ACCESS_DENIED) cree = Creer(executable, command, flags, cwd, startup, out child, out erreur);
    CloseHandle(startup.hStdInput); CloseHandle(startup.hStdOutput); CloseHandle(startup.hStdError);
    if (!cree) throw new Win32Exception(erreur);
    // Avant le job propre a la commande : Windows n'emboite que du plus large au plus etroit.
    return RejoindreLeGroupeCommun(child.hProcess);
  }

  public static int Run(string executable, string[] args, string cwd, string inputPath, string journalPath, string diagnosticPath, uint relayPid) {
    var command = new StringBuilder(Quote(executable));
    foreach (string arg in args) command.Append(' ').Append(Quote(arg ?? ""));
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    var limits = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    int limitsSize = Marshal.SizeOf(limits);
    IntPtr limitsPtr = Marshal.AllocHGlobal(limitsSize);
    try {
      Marshal.StructureToPtr(limits, limitsPtr, false);
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, limitsPtr, (uint)limitsSize))
        throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(limitsPtr); }

    using (var input = new FileStream(inputPath, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
    using (var output = new FileStream(journalPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete))
    using (var diagnostic = new FileStream(diagnosticPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite | FileShare.Delete)) {
      var startup = new STARTUPINFO();
      startup.cb = Marshal.SizeOf(startup); startup.dwFlags = STARTF_USESTDHANDLES;
      startup.hStdInput = InheritableHandle(input.SafeFileHandle.DangerousGetHandle());
      startup.hStdOutput = InheritableHandle(output.SafeFileHandle.DangerousGetHandle());
      startup.hStdError = InheritableHandle(diagnostic.SafeFileHandle.DangerousGetHandle());
      PROCESS_INFORMATION child;
      IntPtr groupe;
      try { groupe = CreerDansLeGroupe(executable, command.ToString(), CREATE_NO_WINDOW, cwd, startup, out child); }
      catch { CloseHandle(job); throw; }
      try {
        if (!AssignProcessToJobObject(job, child.hProcess)) {
          TerminateProcess(child.hProcess, 1); throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        if (ResumeThread(child.hThread) == 0xFFFFFFFF) {
          TerminateProcess(child.hProcess, 1); throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        IntPtr relay = OpenProcess(SYNCHRONIZE, false, relayPid);
        if (relay == IntPtr.Zero) {
          TerminateJobObject(job, 1); throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        uint waitResult;
        try { waitResult = WaitForMultipleObjects(2, new IntPtr[] { child.hProcess, relay }, false, INFINITE); }
        finally { CloseHandle(relay); }
        if (waitResult == WAIT_OBJECT_0 + 1) { TerminateJobObject(job, 1); return 1; }
        if (waitResult != WAIT_OBJECT_0) { TerminateJobObject(job, 1); throw new Win32Exception(Marshal.GetLastWin32Error()); }
        uint exitCode; if (!GetExitCodeProcess(child.hProcess, out exitCode)) throw new Win32Exception(Marshal.GetLastWin32Error());
        output.Flush(); return unchecked((int)exitCode);
      } finally { CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); if (groupe != IntPtr.Zero) CloseHandle(groupe); }
      }
  }

  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int numero);

  static void CouperAvecLeLanceur(IntPtr job, bool couper) {
    var limites = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
    limites.BasicLimitInformation.LimitFlags = couper ? JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE : 0;
    int taille = Marshal.SizeOf(limites); IntPtr memoire = Marshal.AllocHGlobal(taille);
    try {
      Marshal.StructureToPtr(limites, memoire, false);
      if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, memoire, (uint)taille))
        throw new Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.FreeHGlobal(memoire); }
  }

  // Une commande lancee par l'app elle-meme (controles, tests) : memes entrees et sorties, meme code. Le
  // lanceur reste dehors, tenu par le job de Node, et ne fait qu'attendre. Tue, il l'emporte ;
  // finie d'elle-meme, elle laisse vivre ce qu'elle a mis en fond, comme sans lanceur.
  static int LancerSousPlafond(string ligne) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    CouperAvecLeLanceur(job, true);
    var startup = new STARTUPINFO();
    startup.cb = Marshal.SizeOf(startup); startup.dwFlags = STARTF_USESTDHANDLES;
    startup.hStdInput = InheritableHandle(GetStdHandle(-10));
    startup.hStdOutput = InheritableHandle(GetStdHandle(-11));
    startup.hStdError = InheritableHandle(GetStdHandle(-12));
    PROCESS_INFORMATION child;
    IntPtr groupe = CreerDansLeGroupe(null, ligne, 0, null, startup, out child);
    if (!AssignProcessToJobObject(job, child.hProcess) || ResumeThread(child.hThread) == 0xFFFFFFFF) {
      int erreur = Marshal.GetLastWin32Error(); TerminateProcess(child.hProcess, 1); throw new Win32Exception(erreur);
    }
    WaitForMultipleObjects(1, new IntPtr[] { child.hProcess }, false, INFINITE);
    uint code; if (!GetExitCodeProcess(child.hProcess, out code)) throw new Win32Exception(Marshal.GetLastWin32Error());
    CouperAvecLeLanceur(job, false);
    CloseHandle(child.hThread); CloseHandle(child.hProcess); CloseHandle(job); if (groupe != IntPtr.Zero) CloseHandle(groupe);
    return unchecked((int)code);
  }

  static string Decode(string value) { return Encoding.UTF8.GetString(Convert.FromBase64String(value)); }

  // Arguments : numero du relais, puis en base64 programme, arguments (chacun suivi d'un octet nul),
  // journal, diagnostic, preuve de sortie, entree.
  public static int Main(string[] values) {
    // --plafond : la suite de la ligne est la commande, reprise telle quelle. --fabriquer : rien a lancer.
    if (values.Length > 0 && values[0] == "--plafond") {
      const string repere = " --plafond ";
      string ligne = Environment.CommandLine;
      try { return LancerSousPlafond(ligne.Substring(ligne.IndexOf(repere, StringComparison.Ordinal) + repere.Length)); }
      catch (Exception error) { Console.Error.WriteLine(error); return 1; }
    }
    if (values.Length == 2 && values[1] == "--fabriquer") return 0;
    string inputPath = null;
    try {
      inputPath = Decode(values[6]);
      string joined = Decode(values[2]);
      string[] args = joined.Length == 0 ? new string[0] : joined.Substring(0, joined.Length - 1).Split('\0');
      int exitCode = Run(Decode(values[1]), args, Environment.CurrentDirectory, inputPath, Decode(values[3]), Decode(values[4]), uint.Parse(values[0]));
      File.WriteAllText(Decode(values[5]), "{\"type\":\"autowin.survivable-exit\",\"exit_code\":" + exitCode + "}", new UTF8Encoding(false));
      return exitCode;
    } catch (Exception error) {
      Console.Error.WriteLine(error);
      return 1;
    } finally {
      try { if (inputPath != null) File.Delete(inputPath); } catch (Exception) { }
    }
  }
}
`

const WINDOWS_SURVIVAL_RELAY = String.raw`param(
  [Parameter(Mandatory = $true)][string]$ProgrammeB64,
  [Parameter(Mandatory = $true)][uint32]$RelayPid,
  [Parameter(Mandatory = $true)][string]$ArgumentsB64
)
$ErrorActionPreference = 'Stop'
$source = @'
${PROGRAMME_DU_RELAIS}'@
$programme = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($ProgrammeB64))
$pret = $false
$present = [IO.File]::Exists($programme)
if ($present) {
  try { [void][Reflection.Assembly]::LoadFrom($programme); $pret = $true }
  catch { Remove-Item -LiteralPath $programme -Force -ErrorAction SilentlyContinue }
}
if (-not $pret) {
  # Un nom a soi, puis un deplacement d'un bloc : deux agents lances ensemble ne voient jamais un
  # programme a moitie ecrit, et le second trouve la place prise.
  $brouillon = "$programme.$PID.exe"
  try {
    [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($programme))
    Add-Type -TypeDefinition $source -OutputAssembly $brouillon -OutputType ConsoleApplication
    [IO.File]::Move($brouillon, $programme)
  } catch { } finally { Remove-Item -LiteralPath $brouillon -Force -ErrorAction SilentlyContinue }
  # .NET retient l'echec d'un chemin : un programme abime puis refait ne se relit pas dans ce processus.
  if (-not $present) { try { [void][Reflection.Assembly]::LoadFrom($programme); $pret = $true } catch { } }
}
if (-not $pret) { Add-Type -TypeDefinition $source }
[string[]]$valeurs = @([string]$RelayPid) + $ArgumentsB64.Split(',')
exit [AutowinHiddenRunner]::Main($valeurs)
`

const WINDOWS_SURVIVAL_NODE_RELAY = String.raw`const { spawn } = require('node:child_process')
const { closeSync, existsSync, openSync } = require('node:fs')
const lancement = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'))
const journalPath = Buffer.from(process.argv[3], 'base64').toString('utf8')
const diagnosticPath = Buffer.from(process.argv[4], 'base64').toString('utf8')
const electronRunAsNode = process.argv[5]
const childEnv = { ...process.env }
// Le relais pose ELECTRON_RUN_AS_NODE pour son propre démarrage : ne le transmettre au processus
// cible que si l'appelant l'a explicitement demandé (ex. relais Node lancé via l'exécutable Electron).
if (electronRunAsNode === undefined) delete childEnv.ELECTRON_RUN_AS_NODE
else childEnv.ELECTRON_RUN_AS_NODE = electronRunAsNode
const journalFd = openSync(journalPath, 'a')
const diagnosticFd = openSync(diagnosticPath, 'a')
const finir = (code) => { closeSync(journalFd); closeSync(diagnosticFd); process.exit(code == null ? 1 : code) }
const lancer = (programme, args, siRefuse) => {
  let child
  try {
    child = spawn(programme, args, {
      shell: false,
      windowsHide: true,
      stdio: ['ignore', journalFd, diagnosticFd],
      env: childEnv
    })
  } catch { siRefuse(); return }
  child.once('error', siRefuse)
  child.once('exit', finir)
}
const relais = String(process.pid)
// Programme absent (premier lancement) ou refuse par Windows : PowerShell le fabrique et prend le relais.
const parPowershell = () => lancer('powershell.exe', [
  '-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', lancement.script,
  '-ProgrammeB64', Buffer.from(lancement.programme, 'utf8').toString('base64'),
  '-RelayPid', relais,
  '-ArgumentsB64', lancement.valeurs.join(',')
], () => finir(1))
if (existsSync(lancement.programme)) lancer(lancement.programme, [relais, ...lancement.valeurs], parPowershell)
else parPowershell()
`

export function usesWindowsSurvivalRelay(platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32'
}

/** Ce que `runtimeDuRelais` lit du processus courant (injectable pour les tests). */
export interface ContexteRuntimeRelais {
  execPath: string
  /** Vrai sous Electron (`process.versions.electron`), faux sous un Node ordinaire. */
  electron: boolean
  env: NodeJS.ProcessEnv
  existe: (chemin: string) => boolean
}

/**
 * QUEL EXE FAIT TOURNER LE RELAIS (2026-10-12).
 *
 * Le relais tournait sur `process.execPath` avec `ELECTRON_RUN_AS_NODE`. En dev, c'est
 * `.autowin-data/electron-dev/electron.exe`, dont les DLL sont des liens durs vers
 * `node_modules/electron/dist` (scripts/electron_dev.py). Le relais est fait pour SURVIVRE à l'app, et
 * `restart_app` part toujours d'un tour d'agent : son relais tenait encore l'exe quand le lanceur
 * voulait réinstaller Electron. Trois redémarrages de suite ont fini sur « dependances: electron.exe
 * verrouille — reparation sautee » (launch-dev.log, 12/10 09:19, 09:33, 09:34 ; pid 5304 = le relais
 * de la session qui demandait le redémarrage), et Electron 44 n'a jamais été posé.
 *
 * En dev, le relais tourne donc sur un `node.exe` rangé hors de tout `node_modules` : celui désigné
 * par npm, sinon le premier du PATH. Le script du relais n'utilise que `child_process` et `fs`.
 * L'app INSTALLÉE garde son exe : il ne vit pas dans `node_modules`, et un poste client n'a pas
 * forcément Node. Est « de dev » un exe nommé `electron.exe`, la règle même d'Electron pour
 * `app.isPackaged` (voir EXE dans scripts/electron_dev.py). Sans Node trouvé, on retombe sur l'exe
 * courant : le run part quand même, et le lanceur continuera de refuser d'installer sous un agent vivant.
 */
export function runtimeDuRelais(
  contexte: ContexteRuntimeRelais = contexteRuntimeCourant()
): string {
  const { execPath, electron, env, existe } = contexte
  if (!electron) return execPath
  if (win32.basename(execPath).toLowerCase() !== 'electron.exe') return execPath
  const npm = [env.npm_node_execpath, env.NODE].filter((c): c is string => Boolean(c))
  const dossiers = (env.Path ?? env.PATH ?? '')
    .split(';')
    .map((dossier) => dossier.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
  for (const candidat of [...npm, ...dossiers.map((dossier) => win32.join(dossier, 'node.exe'))]) {
    if (!win32.isAbsolute(candidat)) continue
    if (win32.basename(candidat).toLowerCase() !== 'node.exe') continue
    if (/[\\/]node_modules[\\/]/i.test(candidat)) continue
    if (existe(candidat)) return candidat
  }
  return execPath
}

function contexteRuntimeCourant(): ContexteRuntimeRelais {
  return {
    execPath: process.execPath,
    electron: Boolean(process.versions.electron),
    env: process.env,
    existe: existsSync
  }
}

/** Choix fait une fois par processus : le PATH ne change pas en cours de route, le disque peut ramer. */
let runtimeRelaisMemorise: string | undefined
export function runtimeRelaisCourant(): string {
  if (runtimeRelaisMemorise === undefined) {
    runtimeRelaisMemorise = runtimeDuRelais()
    if (runtimeRelaisMemorise === process.execPath && process.versions.electron) {
      console.warn(
        `[relais survivable] le relais tourne sur ${process.execPath} : en dev, aucun node.exe hors ` +
          'node_modules trouve (npm_node_execpath, NODE, PATH) -- le lanceur ne pourra pas reinstaller ' +
          'Electron tant qu’un agent tourne'
      )
    }
  }
  return runtimeRelaisMemorise
}

function ecrireScriptRelaisSiAbsent(chemin: string, contenu: string): void {
  if (existsSync(chemin)) return
  try {
    writeFileSync(chemin, contenu, { encoding: 'utf8', flag: 'wx' })
  } catch (erreur) {
    if ((erreur as NodeJS.ErrnoException)?.code !== 'EEXIST') throw erreur
  }
}

/** Le nom porte l'empreinte du texte compilé : un texte changé fabrique un autre programme. */
export const NOM_DU_PROGRAMME = `autowin-relais-${createHash('sha256').update(PROGRAMME_DU_RELAIS, 'utf8').digest('hex').slice(0, 16)}.exe`

function windowsSurvivalRelayPaths(root: string): {
  powershell: string
  node: string
  programme: string
} {
  const runtime = join(root, '.runtime')
  mkdirSync(runtime, { recursive: true })
  const powershell = join(runtime, 'windows-survivable-runner-v17.ps1')
  const node = join(runtime, 'windows-survivable-relay-v5.cjs')
  ecrireScriptRelaisSiAbsent(powershell, WINDOWS_SURVIVAL_RELAY)
  ecrireScriptRelaisSiAbsent(node, WINDOWS_SURVIVAL_NODE_RELAY)
  // AUTOWIN_RELAIS_PROGRAMMES : la suite de tests ouvre une racine neuve par test ; sans dossier
  // commun, chacun referait la compilation que ce programme évite.
  const programme = join(process.env.AUTOWIN_RELAIS_PROGRAMMES || runtime, NOM_DU_PROGRAMME)
  return { powershell, node, programme }
}

/** Ce processus a déjà demandé la fabrication du programme : une seule suffit. */
let fabricationDemandee = false

/**
 * UNE COMMANDE LANCÉE PAR L'APP ELLE-MÊME, sous le même plafond de processeur que les agents.
 *
 * Seuls les CLI d'agents entraient dans le groupe : les contrôles d'Autowin (une suite de tests occupe
 * tous les cœurs) et le shell des modèles sans CLI restaient sans limite. `bin` et `args` se passent à
 * `spawn`.
 * Programme pas encore fabriqué : la commande part sans plafond, et la fabrication est lancée.
 */
export function sousPlafond(bin: string, args: string[]): { bin: string; args: string[] } {
  const racine = process.env.AUTOWIN_RUN_JOURNAL_ROOT
  if (process.platform !== 'win32' || !racine) return { bin, args }
  const { programme, powershell } = windowsSurvivalRelayPaths(racine)
  if (existsSync(programme)) return { bin: programme, args: ['--plafond', bin, ...args] }
  if (!fabricationDemandee) {
    fabricationDemandee = true
    spawn(
      'powershell.exe',
      // prettier-ignore
      ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', powershell,
        '-ProgrammeB64', Buffer.from(programme, 'utf8').toString('base64'),
        '-RelayPid', String(process.pid), '-ArgumentsB64', '--fabriquer'],
      { windowsHide: true, stdio: 'ignore' }
    ).once('error', (erreur) => console.warn('[plafond processeur] fabrication refusée', erreur))
  }
  return { bin, args }
}

export interface InvocationSurvivable {
  bin: string
  args: string[]
  env?: NodeJS.ProcessEnv
  relay: boolean
  inputPath?: string
  completionPath: string
}

export function backgroundSurvivalInvocation(
  bin: string,
  args: string[],
  journalRoot: string,
  journalPath: string,
  stdin = '',
  platform: NodeJS.Platform = process.platform,
  diagnosticPath = `${journalPath}.stderr.log`,
  /**
   * Environnement que le VRAI processus doit recevoir. Le relais repartait de process.env et jetait
   * celui de l'appelant : un agent Codex orchestré ne voyait jamais AUTOWIN_CONVERSATION_ID
   * (mesure 2026-09-14, survivable-spawn.test.ts « transmet l'environnement demandé »).
   */
  baseEnv: NodeJS.ProcessEnv = process.env
): InvocationSurvivable {
  const completionPath = survivableExitPath(journalPath)
  if (!usesWindowsSurvivalRelay(platform)) return { bin, args, relay: false, completionPath }
  const inputPath = cheminEntreeRelais(journalPath)
  writeFileSync(inputPath, stdin, { encoding: 'utf8', flag: 'wx' })
  return invocationRelais(bin, args, journalRoot, journalPath, inputPath, diagnosticPath, baseEnv)
}

/**
 * MÊME INVOCATION que `backgroundSurvivalInvocation`, mais le message (`stdin`) part sur le disque
 * SANS TENIR LA BOUCLE D'ÉVÉNEMENTS.
 *
 * Mesure (`gels.jsonl`, 2026-10-11 14:13) : 1 726 ms de fenêtre figée sur UN
 * `writeFileSync …stdout.jsonl.<uuid>.stdin`, appelé par `send` de `claude.ts` au lancement d'un
 * appel Claude, pendant que le disque D: (mécanique) saturait. Écrire quelques kilo-octets ne coûte
 * rien quand le disque répond ; quand il rame, l'écriture synchrone attend avec lui, et la fenêtre
 * aussi. Même drapeau `wx` : un fichier d'entrée déjà présent fait échouer, jamais écraser.
 *
 * Reste synchrone, faute de gel mesuré : la préparation du relais (`windowsSurvivalRelayPaths`,
 * dossier `.runtime` déjà créé et deux scripts déjà présents après le premier appel).
 */
export async function backgroundSurvivalInvocationAsync(
  bin: string,
  args: string[],
  journalRoot: string,
  journalPath: string,
  stdin = '',
  platform: NodeJS.Platform = process.platform,
  diagnosticPath = `${journalPath}.stderr.log`,
  baseEnv: NodeJS.ProcessEnv = process.env
): Promise<InvocationSurvivable> {
  const completionPath = survivableExitPath(journalPath)
  if (!usesWindowsSurvivalRelay(platform)) return { bin, args, relay: false, completionPath }
  const inputPath = cheminEntreeRelais(journalPath)
  await writeFileAsync(inputPath, stdin, { encoding: 'utf8', flag: 'wx' })
  return invocationRelais(bin, args, journalRoot, journalPath, inputPath, diagnosticPath, baseEnv)
}

function cheminEntreeRelais(journalPath: string): string {
  return `${journalPath}.${randomUUID()}.stdin`
}

/** Arguments du relais Windows, une fois le fichier d'entrée écrit. */
function invocationRelais(
  bin: string,
  args: string[],
  journalRoot: string,
  journalPath: string,
  inputPath: string,
  diagnosticPath: string,
  baseEnv: NodeJS.ProcessEnv
): InvocationSurvivable {
  const completionPath = survivableExitPath(journalPath)
  const relayPaths = windowsSurvivalRelayPaths(journalRoot)
  const enBase64 = (texte: string): string => Buffer.from(texte, 'utf8').toString('base64')
  // Même ordre que `Main` du programme. Un argument ne peut pas contenir d'octet nul.
  const lancement = {
    programme: relayPaths.programme,
    script: relayPaths.powershell,
    valeurs: [
      bin,
      args.map((argument) => `${argument}\0`).join(''),
      journalPath,
      diagnosticPath,
      completionPath,
      inputPath
    ].map(enBase64)
  }
  return {
    // Jamais l'exe de dev en dev : il tient node_modules/electron (voir runtimeDuRelais).
    bin: runtimeRelaisCourant(),
    args: [
      relayPaths.node,
      enBase64(JSON.stringify(lancement)),
      enBase64(journalPath),
      enBase64(diagnosticPath),
      ...(baseEnv.ELECTRON_RUN_AS_NODE !== undefined ? [baseEnv.ELECTRON_RUN_AS_NODE] : [])
    ],
    env: { ...baseEnv, ELECTRON_RUN_AS_NODE: '1' },
    relay: true,
    inputPath,
    completionPath
  }
}

/** Espace, tabulation et fins de ligne : un journal qui n'a que ça n'a rien reçu. */
const OCTETS_BLANCS = new Set([0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20])

/**
 * Ce journal n'a-t-il rien reçu ? Lu hors du fil de la fenêtre, et seulement jusqu'au premier octet
 * utile : relire le journal ENTIER d'un agent en bloquant a figé l'app 18 s d'un coup.
 */
async function journalSansContenu(chemin: string): Promise<boolean> {
  const fichier = await openAsync(chemin, 'r')
  try {
    const tampon = Buffer.alloc(4096)
    for (;;) {
      const { bytesRead } = await fichier.read(tampon, 0, tampon.length)
      if (bytesRead === 0) return true
      if (tampon.subarray(0, bytesRead).some((octet) => !OCTETS_BLANCS.has(octet))) return false
    }
  } finally {
    await fichier.close()
  }
}

/** Lance un CLI de façon survivable. Ne jette jamais pour une raison de journal. */
export function spawnSurvivable(input: SurvivableSpawnInput): SurvivableRun {
  const spawnToken = input.runId ?? randomUUID()
  const root = journalRootFrom(input)
  let journal:
    | {
        path: string
        fd: number
        diagnosticPath: string
        diagnosticFd: number
        completionPath: string
      }
    | undefined
  if (detachedAllowed(input) && root) {
    let stdout: { path: string; fd: number } | undefined
    try {
      stdout = openStdoutJournal(root, spawnToken)
      const diagnostic = openStderrJournal(root, spawnToken)
      journal = {
        path: stdout.path,
        fd: stdout.fd,
        diagnosticPath: diagnostic.path,
        diagnosticFd: diagnostic.fd,
        completionPath: survivableExitPath(stdout.path)
      }
    } catch {
      if (stdout) {
        closeSync(stdout.fd)
        rmSync(stdout.path, { force: true })
      }
      journal = undefined // journal impossible → pipes, plutôt que d'échouer le lancement
    }
  }

  if (input.onJournalPrepared) {
    if (!journal) {
      throw new Error('Journal survivable indisponible — provider non lancé pour éviter un doublon')
    }
    try {
      input.onJournalPrepared(journal.path)
    } catch (error) {
      try {
        closeSync(journal.fd)
      } catch {
        /* déjà fermé */
      }
      try {
        closeSync(journal.diagnosticFd)
      } catch {
        /* déjà fermé */
      }
      rmSync(journal.path, { force: true })
      rmSync(journal.diagnosticPath, { force: true })
      rmSync(journal.completionPath, { force: true })
      throw error
    }
  }

  const invocation = journal
    ? backgroundSurvivalInvocation(
        input.bin,
        input.args,
        root!,
        journal.path,
        input.stdin ?? '',
        process.platform,
        journal.diagnosticPath,
        input.env ?? process.env
      )
    : { bin: input.bin, args: input.args, relay: false, completionPath: '' }
  const child = spawn(invocation.bin, invocation.args, {
    shell: false,
    ...(input.cwd ? { cwd: input.cwd } : {}),
    ...((invocation.env ?? input.env) ? { env: invocation.env ?? input.env } : {}),
    windowsHide: true,
    ...(journal
      ? {
          detached: true,
          stdio: invocation.relay
            ? ('ignore' as const)
            : (['pipe', journal.fd, journal.diagnosticFd] as const)
        }
      : { stdio: ['pipe', 'pipe', 'pipe'] as const })
  })
  let inputCleaned = false
  const cleanupInput = (): void => {
    if (inputCleaned || !invocation.inputPath) return
    inputCleaned = true
    try {
      rmSync(invocation.inputPath, { force: true })
    } catch {
      /* le relais a pu supprimer le fichier juste avant sa fermeture */
    }
  }
  child.once('close', cleanupInput)
  // Hors Windows il n'y a pas encore de relais intermédiaire : tant que le main est vivant, il
  // écrit tout de même la preuve de sortie. Sous Windows, le relais l'écrit même après sa mort.
  if (journal && !invocation.relay) {
    child.once('close', (code) => {
      try {
        writeSurvivableExit(journal!.path, code == null ? 1 : code)
      } catch {
        /* preuve indisponible : le récupérateur restera prudemment inactif */
      }
    })
  }
  if (!journal && input.stdin !== undefined) child.stdin?.end(input.stdin)
  // `unref` : l'app peut mourir sans emporter le CLI. Absent sur les doubles de test.
  if (journal && typeof child.unref === 'function') child.unref()

  let released = false
  const release = (): void => {
    if (released || !journal) return
    released = true
    try {
      closeSync(journal.fd)
    } catch {
      /* fd déjà fermé : sans conséquence */
    }
    try {
      closeSync(journal.diagnosticFd)
    } catch {
      /* fd déjà fermé */
    }
  }

  /**
   * Supprime le journal s'il n'a JAMAIS rien reçu.
   *
   * Le journal est ouvert AVANT le spawn — son descripteur sert de stdio à l'enfant, on ne peut donc
   * pas l'ouvrir paresseusement. Quand le CLI n'écrit finalement rien (sortie immédiate, binaire
   * introuvable, signal déjà annulé), le fichier restait à 0 octet et rien ne l'effaçait. Mesuré le
   * 2026-08-06 : 18 journaux vides sur 242, dont aucun UUID n'apparaissait dans une seule trace.
   *
   * Le coût n'était pas le disque mais l'OBSERVABILITÉ : un journal à 0 octet est indiscernable d'un
   * sous-agent figé, et a fait partir un diagnostic sur une fausse piste.
   *
   * Accroché à la FERMETURE du processus, et nulle part ailleurs : c'est le seul instant où l'on sait
   * que plus rien n'arrivera. Le faire dans `release()` casserait la survie — l'app peut appeler
   * `release` à son extinction alors que le CLI détaché, lui, continue d'écrire.
   *
   * Sans risque pour un `tail` en cours : `readChunkFrom` traite un fichier absent comme vide, ce qui
   * est exactement ce qu'un journal vide aurait rendu.
   */
  const REESSAIS = { tentatives: 50 }
  const discardEmptyJournal = async (): Promise<void> => {
    if (!journal) return
    // Fermer le descripteur AVANT d'effacer : sous Windows, un fichier encore ouvert ne s'efface pas.
    release()
    try {
      // Un antivirus ou l'indexation tient souvent un fichier tout juste fermé : l'effacement réessaie.
      if (await journalSansContenu(journal.path)) {
        await supprimerArbreAsync(journal.path, REESSAIS)
        await supprimerArbreAsync(journal.completionPath, REESSAIS)
      }
      if (await journalSansContenu(journal.diagnosticPath)) {
        await supprimerArbreAsync(journal.diagnosticPath, REESSAIS)
      }
    } catch {
      /* déjà effacé, ou verrouillé par le relais : un journal vide de plus n'est pas un échec de run */
    }
  }
  const journalRange = new Promise<void>((resolve) => {
    const ranger = (): void => void discardEmptyJournal().finally(resolve)
    child.once('close', ranger)
    child.once('error', ranger)
  })

  return {
    child,
    pid: child.pid,
    spawnToken,
    journalPath: journal?.path,
    diagnosticPath: journal?.diagnosticPath,
    completionPath: journal?.completionPath,
    survivable: journal !== undefined,
    relais: invocation.relay,
    release,
    journalRange,
    tail: async (onLine, options = {}) => {
      if (journal) return tailJsonLines(journal.path, onLine, options)
      // Mode dégradé : pas de fichier à suivre, on lit le pipe. Rien n'est récupérable après un
      // crash de l'app — c'est exactement ce que la survie évite.
      return await new Promise<TailResult>((resolve) => {
        let buffered = ''
        let offset = 0
        // Le CLI écrit du JSON en UTF-8 : c'est le bon codec. Mais un caractère multi-octets peut
        // être COUPÉ entre deux morceaux du pipe ; décodé morceau par morceau, « é » devenait deux
        // U+FFFD. Le décodeur en flux garde la fin incomplète pour le morceau suivant.
        const decodeur = new StringDecoder('utf8')
        child.stdout?.on('data', (chunk: Buffer) => {
          offset += chunk.length
          buffered += decodeur.write(chunk)
          const parts = buffered.split('\n')
          buffered = parts.pop() ?? ''
          for (const line of parts) if (line.trim()) onLine(line)
        })
        child.on('close', () => {
          buffered += decodeur.end()
          if (buffered.trim()) onLine(buffered.trim())
          resolve({ offset, stopped: false })
        })
      })
    }
  }
}
