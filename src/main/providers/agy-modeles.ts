/**
 * Modèles Gemini proposés par agy (2026-11-04). Avant, le catalogue n'offrait que
 * l'entrée « défaut » d'agy (`modelesAgy` dans agy.ts) : l'onglet Gemini du choix de modèle
 * n'avait aucun modèle à choisir, alors que `agy models` en annonce plusieurs pour le compte.
 *
 * Fichier à part plutôt qu'ajouté dans agy.ts : agy.ts portait le travail non commité
 * au moment de ce correctif.
 */
import { execFile } from 'node:child_process'
import type { ReasoningEffort } from '../profil/roles'
import { enregistrerTransportsAgy, modelesAgy, resolveAgyBin } from './agy'

export interface ModeleAgy {
  id: string
  provider: string
  model: string
  label: string
  reasoningEfforts: ReasoningEffort[]
  defaultReasoningEffort: ReasoningEffort
  transportByEffort?: Partial<Record<ReasoningEffort, string>>
  dynamicallyLoaded: boolean
}

const EFFORT_SUFFIX_RE = /^(gemini-[a-z0-9][a-z0-9.-]*)-(minimal|low|medium|high|xhigh|max|ultra)$/
const LABEL_EFFORT_RE = /\s*\((minimal|low|medium|high|xhigh|max|ultra)\)\s*$/i
const ORDRE_EFFORTS: readonly ReasoningEffort[] = [
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra'
]
const ORDRE_DEFAUT: readonly ReasoningEffort[] = ['high', 'medium', 'low', 'xhigh', 'max']

function extraireVariante(
  id: string,
  libelleBrut: string
): {
  baseId: string
  effort: ReasoningEffort
  label: string
} {
  const match = EFFORT_SUFFIX_RE.exec(id)
  if (!match) {
    return { baseId: id, effort: 'none', label: libelleBrut || id }
  }
  const baseId = match[1]
  const effort = match[2] as ReasoningEffort
  const label = libelleBrut.replace(LABEL_EFFORT_RE, '').trim() || baseId
  return { baseId, effort, label }
}

/**
 * Lit la sortie de `agy models` : une ligne `<id>\t<libellé>` par modèle, après une ligne
 * « Fetching available models... » (mesuré, agy 1.5.0 / 1.5.25). Seuls les modèles Gemini sont
 * gardés : l'onglet « Gemini » les regroupe, et Claude passe par Claude Code, jamais par agy.
 * Quand l'effort est encodé dans l'id (`gemini-4-hydrogen-high|medium|low|xhigh`), les variantes
 * d'un même modèle sont regroupées sous une seule entrée avec leurs crans d'effort.
 */
export function lireModelesAgy(sortie: string): ModeleAgy[] {
  const vus = new Set<string>()
  const groupes = new Map<
    string,
    {
      label: string
      efforts: Set<ReasoningEffort>
      transports: Partial<Record<ReasoningEffort, string>>
    }
  >()

  for (const ligne of sortie.split(/\r?\n/)) {
    const [id = '', ...reste] = ligne.trim().split('\t')
    if (!/^gemini-[a-z0-9][a-z0-9.-]*$/.test(id) || vus.has(id)) continue
    vus.add(id)
    const { baseId, effort, label } = extraireVariante(id, reste.join(' ').trim())
    const groupe = groupes.get(baseId) ?? {
      label,
      efforts: new Set<ReasoningEffort>(),
      transports: {}
    }
    if (!groupes.has(baseId)) groupes.set(baseId, groupe)
    groupe.efforts.add(effort)
    groupe.transports[effort] = id
  }

  const resultats: ModeleAgy[] = []
  for (const [baseId, groupe] of groupes) {
    const reels = ORDRE_EFFORTS.filter((e) => groupe.efforts.has(e))
    const aDesEfforts = reels.length > 0
    const reasoningEfforts: ReasoningEffort[] = aDesEfforts ? reels : ['none']
    const defaultReasoningEffort: ReasoningEffort = aDesEfforts
      ? (ORDRE_DEFAUT.find((e) => reasoningEfforts.includes(e)) ?? reasoningEfforts[0])
      : 'none'
    const transportByEffort = aDesEfforts ? groupe.transports : undefined
    resultats.push({
      id: `agy/${baseId}`,
      provider: 'agy',
      model: baseId,
      label: groupe.label,
      reasoningEfforts,
      defaultReasoningEffort,
      ...(transportByEffort ? { transportByEffort } : {}),
      dynamicallyLoaded: true
    })
  }
  enregistrerTransportsAgy(resultats)
  return resultats
}

/** Le niveau d'un compte Gemini, seul indice qu'agy en donne : les modèles qu'il lui ouvre. */
export type NiveauAgy = 'gratuit' | 'payant'

/**
 * Déduit le niveau de la sortie de `agy models`. Mesuré le 13/12/2026 sur un compte gratuit : les
 * seuls modèles listés sont les variantes de Gemini 4 Hydrogen ; Neon et Carbon n'apparaissent que
 * pour un abonnement payant. Un modèle d'une autre famille laisse le niveau inconnu plutôt que de
 * le deviner, comme une sortie sans aucun modèle Gemini (session absente ou expirée).
 */
export function niveauDuCompteAgy(sortie: string): NiveauAgy | undefined {
  const ids = sortie
    .split(/\r?\n/)
    .map((ligne) => ligne.trim().split('\t')[0] ?? '')
    .filter((id) => /^gemini-[a-z0-9][a-z0-9.-]*$/.test(id))
  if (ids.length === 0) return undefined
  if (ids.some((id) => /-(neon|carbon)(-|$)/.test(id))) return 'payant'
  return ids.every((id) => /-hydrogen(-|$)/.test(id)) ? 'gratuit' : undefined
}

/** `agy models` — environ 1,3 à 5 s mesuré ; abandonné au-delà de 15 s. */
function listerAgy(bin: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, ['models'], { timeout: 15_000, windowsHide: true }, (erreur, stdout) =>
      erreur ? reject(erreur) : resolve(String(stdout))
    )
  })
}

/**
 * Catalogue agy : chaque modèle Gemini annoncé par `agy models`, ou à défaut l'entrée générique
 * « défaut » quand le listage échoue ou ne rend aucun modèle Gemini. Programme absent → rien.
 */
export async function catalogueAgy(
  resoudre: () => string | undefined = resolveAgyBin,
  lister: (bin: string) => Promise<string> = listerAgy
): Promise<ModeleAgy[]> {
  const bin = resoudre()
  if (!bin) return []
  const defaut: ModeleAgy[] = modelesAgy(() => bin)
  try {
    const listes = lireModelesAgy(await lister(bin))
    return listes.length > 0 ? listes : defaut
  } catch {
    return defaut
  }
}
