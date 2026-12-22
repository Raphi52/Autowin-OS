import { existsSync, readFileSync, unlinkSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import {
  ajouterAuFichier,
  attendreLesAjouts,
  avecLesAjouts,
  oublierLesAjouts
} from '../gel/ajout-hors-fil'

/**
 * Journal d'activité PAR CONVERSATION — chaque appel modèle facturé (tour de chat de
 * l'agent, sous-étape d'orchestration) laisse une entrée avec son coût en tokens.
 * Un fichier JSONL par conversation : `%APPDATA%\autowin-os\activity\<convId>.jsonl`.
 * C'est la matière de l'onglet Activité (scopé à la conversation, plus de global).
 */
export interface ConvActivityEntry {
  ts: string
  kind: 'chat' | 'exec' | 'judge' | 'gate' | string
  label: string
  provider?: string
  model?: string
  reasoningEffort?: string
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  /**
   * Tokens ECRITS en cache (le PRIX du cache, la contrepartie de `cacheReadTokens`). Absent du
   * journal jusqu'au 2026-09-16 : la projection le portait, cette recopie champ par champ le
   * jetait — d'ou le « cacheCreationTokens cumules = 0 » de `scripts/audit-cout-tokens.mjs`.
   */
  cacheCreationTokens?: number
  /**
   * ENTREE DU DERNIER APPEL PROVIDER de ce tour — l'OCCUPATION de la fenetre, et non la depense.
   * `inputTokens` ci-dessus est un CUMUL (toutes les iterations du tour), donc inexploitable pour
   * mesurer une fenetre : un tour a affiche 10,6 M de cumul sur un modele servi bien en dessous.
   * ABSENT jusqu'au 2026-09-04 : la jauge de contexte calculait ce nombre a l'ecran sans qu'aucune
   * ligne ne le garde, donc la fenetre servie ne pouvait etre que DECLAREE, jamais mesuree.
   */
  derniereEntree?: number
  /** Part de `derniereEntree` relue depuis le cache : occupe la fenetre sans etre repayee. */
  derniereEntreeCache?: number
  costUsd?: number
  /** Stable id of the provider call, when this entry mirrors prompt observability. */
  usageCallId?: string
  /**
   * Tour de chat d'origine. ABSENT jusqu'au 2026-09-02 : le rapport /rendement devait deviner le
   * tour par l'HORODATAGE (« la derniere demande utilisateur avant cet evenement »), ce qui casse
   * des que deux tours se chevauchent. Renseigne seulement quand l'appelant le connait.
   */
  turnId?: string
  /** Phase du pipeline (frame, build, judge...) quand elle est connue — jamais devinee. */
  phase?: string
  /**
   * Run d'orchestration d'origine. ABSENT jusqu'au 2026-09-02 (mesure : 0 ligne sur 2578
   * en portait un), donc une depense de sous-agent n'etait rattachable a AUCUN run : un banc
   * /arena ne pouvait pas attribuer son cout a un bras. Renseigne seulement quand l'appelant le
   * connait — jamais devine.
   */
  runId?: string
  /**
   * Duree de l'operation. ABSENTE jusqu'au 2026-07-29 : ce journal porte les sous-agents les plus
   * couteux (mesure : 2,83 $ vus cote appels contre ~20,70 $ reels), donc on ne pouvait pas
   * repondre a « quelle phase prend le TEMPS », seulement a « laquelle prend l'argent » — les deux ne
   * coincident pas forcement.
   */
  durationMs?: number
  text?: string
  screenshots?: string[]
}

const TEXT_CAP = 600
const SCREENSHOT_RE =
  /(?:[A-Za-z]:[\\/][^\n\r<>|?*"']+?\.(?:png|jpe?g|webp|gif|bmp)|(?:\.\.?[\\/])[^\n\r<>|?*"']+?\.(?:png|jpe?g|webp|gif|bmp))/gi

/** Chemins image cités par un agent : preuve locale, jamais un scan du disque. */
export function extractScreenshotEvidence(text?: string): string[] {
  if (!text) return []
  return [...new Set((text.match(SCREENSHOT_RE) ?? []).map((path) => path.trim()))]
}

function convActivityRoot(): string {
  return join(ensureAutowinAppData(), 'activity')
}

function fileFor(convId: string, root: string): string {
  // convId est de forme conv-N (sûr) ; on neutralise tout de même les séparateurs.
  return join(root, `${convId.replace(/[^a-zA-Z0-9_-]/g, '_')}.jsonl`)
}

export function appendConvActivity(
  convId: string,
  entry: Omit<ConvActivityEntry, 'ts'>,
  root = convActivityRoot(),
  now: () => number = () => Date.now()
): void {
  try {
    const e: ConvActivityEntry = {
      ts: new Date(now()).toISOString(),
      kind: entry.kind,
      label: entry.label,
      provider: entry.provider,
      model: entry.model,
      reasoningEffort: entry.reasoningEffort,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      cacheReadTokens: entry.cacheReadTokens,
      cacheCreationTokens: entry.cacheCreationTokens,
      derniereEntree: entry.derniereEntree,
      derniereEntreeCache: entry.derniereEntreeCache,
      costUsd: entry.costUsd,
      usageCallId: entry.usageCallId,
      turnId: entry.turnId,
      phase: entry.phase,
      runId: entry.runId,
      durationMs: entry.durationMs,
      // Configuration diffs are audit evidence: truncating them would make the
      // Workflows view unable to explain the exact effective prompt change.
      text: entry.text
        ? entry.kind === 'configuration-change'
          ? entry.text
          : entry.text.slice(0, TEXT_CAP)
        : undefined,
      screenshots: extractScreenshotEvidence(entry.text)
    }
    ajouterAuFichier(fileFor(convId, root), `${JSON.stringify(e)}\n`)
  } catch {
    /* le journal est un bonus : son échec ne casse jamais l'action tracée */
  }
}

/** Entrées d'une conversation, dans l'ordre chronologique. */
export function loadConvActivity(convId: string, root = convActivityRoot()): ConvActivityEntry[] {
  try {
    const p = fileFor(convId, root)
    return entreesDuJournal(avecLesAjouts(p, existsSync(p) ? readFileSync(p, 'utf8') : ''))
  } catch {
    return []
  }
}

/** Les mêmes entrées, lues sans tenir la fenêtre (voir `lireAppelsSansBloquer`). */
export async function lireActiviteSansBloquer(
  convId: string,
  root = convActivityRoot()
): Promise<ConvActivityEntry[]> {
  try {
    const p = fileFor(convId, root)
    await attendreLesAjouts(p)
    return entreesDuJournal(await readFile(p, 'utf8'))
  } catch {
    return []
  }
}

function entreesDuJournal(texte: string): ConvActivityEntry[] {
  return texte
    .trimEnd()
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as ConvActivityEntry
      } catch {
        return null
      }
    })
    .filter((e): e is ConvActivityEntry => e !== null)
}

/**
 * Supprime le journal d'activité d'une conversation. Appelé par la suppression (unitaire ou en
 * lot) : sans cela, `activity/conv-N.jsonl` survivait à la conversation et son contenu remontait
 * dans une future conversation réutilisant l'identifiant.
 */
export function removeConvActivity(convId: string, root = convActivityRoot()): boolean {
  try {
    const p = fileFor(convId, root)
    const enRoute = oublierLesAjouts(p)
    if (!existsSync(p)) return enRoute
    unlinkSync(p)
    return true
  } catch {
    return false
  }
}

/**
 * L'effort REELLEMENT envoye par une etape d'orchestration, lu dans son enveloppe de prompt.
 *
 * Pourquoi (2026-10-16) : les lignes `exec`/`judge` du journal n'avaient jamais d'effort, alors que
 * celles du chat l'ont — `OrchestrationStep` ne le porte pas. L'enveloppe observee porte l'argv exact
 * remis au CLI : on y lit la valeur de `--effort`, donc ce qui est PARTI (une valeur refusee par le
 * CLI n'y figure pas), et non le reglage demande. Repli sur `options.reasoningEffort` si un
 * fournisseur l'expose ainsi ; sinon absent, jamais devine.
 */
export function effortEnvoyeDeLEnveloppe(
  prompt: { options?: Record<string, unknown> } | undefined
): string | undefined {
  const options = prompt?.options
  if (!options) return undefined
  const argv = options.argv
  if (Array.isArray(argv)) {
    const i = argv.indexOf('--effort')
    const valeur = i >= 0 ? argv[i + 1] : undefined
    if (typeof valeur === 'string' && valeur) return valeur
  }
  return typeof options.reasoningEffort === 'string' && options.reasoningEffort
    ? options.reasoningEffort
    : undefined
}
