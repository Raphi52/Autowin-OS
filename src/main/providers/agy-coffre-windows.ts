/**
 * LE COFFRE WINDOWS DES COMPTES GEMINI (agy) : le seul module qui touche au Gestionnaire
 * d'identification, et le seul qui liste les processus agy vivants.
 *
 * Mesuré sur agy 1.5.30 (`cmdkey /list`) : la session Google d'agy est UNE entrée générique du
 * coffre, cible `gemini:antigravity-unified`, persistance « ordinateur local », sans attribut ni
 * commentaire. Aucun dossier ne l'isole (contrairement à `CLAUDE_CONFIG_DIR`) : garder plusieurs
 * comptes revient à ranger chaque session dans sa propre entrée `autowin-agy:<id>` et à recopier
 * celle du compte voulu dans `gemini:antigravity-unified`.
 *
 * LE SECRET NE SORT JAMAIS DU COFFRE. Chaque opération est un script PowerShell qui appelle
 * CredRead/CredWrite/CredDelete (advapi32) par Add-Type : le contenu passe d'une entrée à l'autre
 * dans la mémoire de ce processus, et seul un code de sortie revient. Le script ne porte que des NOMS
 * d'entrées (validés, voir `NOM_D_ENTREE`), jamais un contenu ; stdout n'en écrit aucun.
 * La copie est relue et comparée octet par octet DANS le script : `copier` ne rend « copie » que si
 * l'entrée écrite est identique à la source (type, persistance, utilisateur, contenu).
 *
 * Lancé par `execFileHorsFil` : la création d'un processus fige la fenêtre sur ce poste.
 */
import { execFileHorsFil, type OptionsHorsFil } from '../gel/execution-hors-fil'

/** L'entrée que lit agy à chaque lancement : la session du compte actif. */
export const CIBLE_SESSION_AGY = 'gemini:antigravity-unified'
/** Préfixe des entrées où Autowin range la session de chaque compte. */
export const PREFIXE_COMPTE_AGY = 'autowin-agy:'

export function cibleDuCompteAgy(id: string): string {
  return `${PREFIXE_COMPTE_AGY}${id}`
}

export type IssueCopie = 'copie' | 'source-absente'
export type IssueSuppression = 'supprimee' | 'absente'

/** Les gestes sur le coffre, injectables : les tests passent un faux, jamais le vrai coffre. */
export interface CoffreAgy {
  /** Recopie `source` dans `cible` puis vérifie la copie ; « source-absente » si rien à copier. */
  copier(source: string, cible: string): Promise<IssueCopie>
  existe(cible: string): Promise<boolean>
  supprimer(cible: string): Promise<IssueSuppression>
  /** Attend que `cible` apparaisse (fin d'un `agy login`), au plus `delaiMs`. */
  attendre(cible: string, delaiMs: number): Promise<boolean>
}

/** Un processus agy vivant : son PID et sa sous-commande (`acp`, `usage`…), rien d'autre. */
export interface ProcessusAgy {
  pid: number
  commande: string
}

export type ExecuterCommande = (
  fichier: string,
  args: readonly string[],
  options: OptionsHorsFil
) => Promise<{ stdout: string; stderr: string }>

/**
 * Un nom d'entrée entre dans le script entre apostrophes : on n'y admet que des caractères qui ne
 * peuvent rien fermer ni rien injecter. Les ids de compte (`default`, `compte-2`) y tiennent.
 */
const NOM_D_ENTREE = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,200}$/

function nomVerifie(nom: string): string {
  if (!NOM_D_ENTREE.test(nom))
    throw new Error(`nom d'entrée du coffre refusé : ${JSON.stringify(nom)}`)
  return nom
}

/** Délai maximal d'une opération sur le coffre : compilation Add-Type comprise (0,2 s mesuré). */
const DELAI_OPERATION_MS = 60_000

/** Codes de sortie du script, partagés avec le C# ci-dessous. */
const CODE_OK = 0
const CODE_ABSENTE = 2
const CODE_COPIE_DIFFERENTE = 3
const CODE_DELAI_DEPASSE = 4

const CODE_CSHARP = `using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Threading;
public static class CoffreAutowinAgy {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  private struct CREDENTIAL {
    public uint Flags; public uint Type; public string TargetName; public string Comment;
    public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
    public uint CredentialBlobSize; public IntPtr CredentialBlob; public uint Persist;
    public uint AttributeCount; public IntPtr Attributes; public string TargetAlias; public string UserName;
  }
  [DllImport("advapi32.dll", EntryPoint = "CredReadW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredRead(string target, uint type, uint flags, out IntPtr cred);
  [DllImport("advapi32.dll", EntryPoint = "CredWriteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredWrite(ref CREDENTIAL cred, uint flags);
  [DllImport("advapi32.dll", EntryPoint = "CredDeleteW", CharSet = CharSet.Unicode, SetLastError = true)]
  private static extern bool CredDelete(string target, uint type, uint flags);
  [DllImport("advapi32.dll")]
  private static extern void CredFree(IntPtr buffer);
  private const uint GENERIQUE = 1;
  private const int ERREUR_ABSENTE = 1168;

  private static bool Lire(string cible, out IntPtr p) {
    if (CredRead(cible, GENERIQUE, 0, out p)) return true;
    int erreur = Marshal.GetLastWin32Error();
    if (erreur == ERREUR_ABSENTE) return false;
    throw new Win32Exception(erreur);
  }

  public static int Copier(string source, string cible) {
    IntPtr ps;
    if (!Lire(source, out ps)) return ${CODE_ABSENTE};
    try {
      CREDENTIAL s = (CREDENTIAL)Marshal.PtrToStructure(ps, typeof(CREDENTIAL));
      CREDENTIAL c = new CREDENTIAL();
      c.Type = s.Type; c.TargetName = cible; c.Comment = s.Comment; c.Persist = s.Persist;
      c.UserName = s.UserName; c.CredentialBlobSize = s.CredentialBlobSize; c.CredentialBlob = s.CredentialBlob;
      c.AttributeCount = s.AttributeCount; c.Attributes = s.Attributes;
      if (!CredWrite(ref c, 0)) throw new Win32Exception(Marshal.GetLastWin32Error());
      return Identiques(s, cible) ? ${CODE_OK} : ${CODE_COPIE_DIFFERENTE};
    } finally { CredFree(ps); }
  }

  private static bool Identiques(CREDENTIAL s, string cible) {
    IntPtr pc;
    if (!Lire(cible, out pc)) return false;
    try {
      CREDENTIAL c = (CREDENTIAL)Marshal.PtrToStructure(pc, typeof(CREDENTIAL));
      if (c.Type != s.Type || c.Persist != s.Persist || c.UserName != s.UserName) return false;
      if (c.CredentialBlobSize != s.CredentialBlobSize) return false;
      for (int i = 0; i < (int)s.CredentialBlobSize; i++) {
        if (Marshal.ReadByte(s.CredentialBlob, i) != Marshal.ReadByte(c.CredentialBlob, i)) return false;
      }
      return true;
    } finally { CredFree(pc); }
  }

  public static int Existe(string cible) {
    IntPtr p;
    if (!Lire(cible, out p)) return ${CODE_ABSENTE};
    CredFree(p);
    return ${CODE_OK};
  }

  public static int Supprimer(string cible) {
    if (CredDelete(cible, GENERIQUE, 0)) return ${CODE_OK};
    int erreur = Marshal.GetLastWin32Error();
    if (erreur == ERREUR_ABSENTE) return ${CODE_ABSENTE};
    throw new Win32Exception(erreur);
  }

  public static int Attendre(string cible, int delaiMs) {
    DateTime fin = DateTime.UtcNow.AddMilliseconds(delaiMs);
    while (true) {
      if (Existe(cible) == ${CODE_OK}) return ${CODE_OK};
      if (DateTime.UtcNow >= fin) return ${CODE_DELAI_DEPASSE};
      Thread.Sleep(1500);
    }
  }
}`

/** Le script complet d'une opération : le C# compilé, un seul appel, son code en sortie. */
export function scriptDuCoffre(appel: string): string {
  return [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -TypeDefinition @'",
    CODE_CSHARP,
    "'@",
    `$code = [CoffreAutowinAgy]::${appel}`,
    'exit $code'
  ].join('\n')
}

/** `-EncodedCommand` : aucun guillemet à échapper, aucun fichier temporaire laissé derrière. */
function argumentsPowerShell(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64')
  ]
}

/** Le code de sortie d'un script, que `execFileHorsFil` porte sur son rejet quand il n'est pas nul. */
function codeDeSortie(erreur: unknown): number | undefined {
  const code = (erreur as { code?: unknown } | null)?.code
  return typeof code === 'number' ? code : undefined
}

function echec(operation: string, erreur: unknown): Error {
  const detail = (erreur as { stderr?: unknown } | null)?.stderr
  const texte =
    typeof detail === 'string' && detail.trim()
      ? detail.trim().slice(0, 300)
      : erreur instanceof Error
        ? erreur.message
        : String(erreur)
  return new Error(`coffre Windows (${operation}) en échec : ${texte}`)
}

/** Le coffre réel. `executer` n'est remplacé que par les tests du script. */
export function coffreAgyWindows(executer: ExecuterCommande = execFileHorsFil): CoffreAgy {
  const lancer = async (appel: string, delaiMs: number): Promise<number> => {
    try {
      await executer('powershell.exe', argumentsPowerShell(scriptDuCoffre(appel)), {
        timeout: delaiMs,
        windowsHide: true
      })
      return CODE_OK
    } catch (erreur) {
      const code = codeDeSortie(erreur)
      if (code === CODE_ABSENTE || code === CODE_COPIE_DIFFERENTE || code === CODE_DELAI_DEPASSE) {
        return code
      }
      throw echec(appel.slice(0, appel.indexOf('(')), erreur)
    }
  }
  return {
    async copier(source, cible) {
      const code = await lancer(
        `Copier('${nomVerifie(source)}', '${nomVerifie(cible)}')`,
        DELAI_OPERATION_MS
      )
      if (code === CODE_ABSENTE) return 'source-absente'
      if (code === CODE_COPIE_DIFFERENTE) {
        throw new Error(`coffre Windows : la copie de ${source} dans ${cible} relue différente`)
      }
      return 'copie'
    },
    async existe(cible) {
      return (await lancer(`Existe('${nomVerifie(cible)}')`, DELAI_OPERATION_MS)) === CODE_OK
    },
    async supprimer(cible) {
      const code = await lancer(`Supprimer('${nomVerifie(cible)}')`, DELAI_OPERATION_MS)
      return code === CODE_ABSENTE ? 'absente' : 'supprimee'
    },
    async attendre(cible, delaiMs) {
      const attente = Math.max(0, Math.min(Math.floor(delaiMs), 2_000_000_000))
      const code = await lancer(
        `Attendre('${nomVerifie(cible)}', ${attente})`,
        attente + DELAI_OPERATION_MS
      )
      return code === CODE_OK
    }
  }
}

/**
 * Les processus `agy.exe` vivants. Seuls le PID et le premier mot après l'exécutable sortent :
 * la ligne de commande d'un ancien mode d'agy pouvait porter le texte du tour.
 */
const SCRIPT_PROCESSUS = [
  "$ErrorActionPreference = 'Stop'",
  'Get-CimInstance Win32_Process -Filter "Name=\'agy.exe\'" | ForEach-Object {',
  "  $reste = ([string]$_.CommandLine) -replace '^\\s*(\"[^\"]*\"|\\S+)\\s*', ''",
  "  $mot = ($reste -split '\\s+')[0]",
  "  if ($mot -notmatch '^[a-z][a-z-]*$') { $mot = '?' }",
  '  "$($_.ProcessId) $mot"',
  '}'
].join('\n')

export function lireProcessusAgy(sortie: string): ProcessusAgy[] {
  const processus: ProcessusAgy[] = []
  for (const ligne of sortie.split(/\r?\n/)) {
    const correspondance = /^\s*(\d+)\s+([a-z][a-z-]*|\?)\s*$/.exec(ligne)
    if (correspondance) {
      processus.push({ pid: Number(correspondance[1]), commande: correspondance[2] })
    }
  }
  return processus
}

/**
 * Tout agy vivant peut réécrire la session (rafraîchissement du jeton) : un tour de chat ou de run
 * (`agy acp`, par le relais), une question à côté (`agy acp`, sans le registre des fournisseurs),
 * une sonde de quota (`agy usage`), un agy ouvert par l'utilisateur dans un terminal. Un échec de la
 * sonde se lève : l'appelant refuse alors la bascule plutôt que de la tenter à l'aveugle.
 */
export async function processusAgyVivants(
  executer: ExecuterCommande = execFileHorsFil
): Promise<ProcessusAgy[]> {
  try {
    const { stdout } = await executer('powershell.exe', argumentsPowerShell(SCRIPT_PROCESSUS), {
      timeout: DELAI_OPERATION_MS,
      windowsHide: true
    })
    return lireProcessusAgy(stdout)
  } catch (erreur) {
    throw echec('processus agy', erreur)
  }
}
