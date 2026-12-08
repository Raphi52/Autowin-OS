/**
 * LA BRANCHE D'UN LOT — facultative, donnée par le chef au dépôt du plan (`branche` + `base`).
 *
 * Sans elle, rien ne change : le lot travaille dans le dossier du chef, et son travail y entre en fin
 * de tour. Avec elle, l'app ouvre au lot SA copie git, sur cette branche partie de `base`, rangée sous
 * `branches-de-lots/` dans ses données (`main/orchestration/branche-de-lot-git.ts`). Le lot y commite,
 * pousse et ouvre sa demande de fusion lui-même ; rien n'entre dans le dossier du chef, et l'app
 * retire la copie quand le chef valide le lot. Le refus de `git worktree add` écrit dans une demande
 * reste entier : la copie est ouverte par l'app, qui la range, jamais à la main.
 */

/** Le dossier, dans les données de l'app, où s'ouvrent les copies des lots à branche. */
export const DOSSIER_DES_BRANCHES_DE_LOTS = 'branches-de-lots'

const REF_MAX = 200
/** Un nom de branche que git accepte, sans `..`, `//`, `@{`, `.lock`, ni fin en `.` ou `/`. */
const REF_VALIDE =
  /^(?!.*\.\.)(?!.*\/\/)(?!.*@\{)(?!.*\.lock(?:\/|$))[A-Za-z0-9][A-Za-z0-9._/-]*(?<![./])$/u

export type LectureBrancheDuLot =
  { ok: true; branche?: string; base?: string } | { ok: false; erreur: string }

function lireRef(
  valeur: unknown,
  champ: 'branche' | 'base',
  rang: number
): string | { erreur: string } {
  if (typeof valeur !== 'string' || !valeur.trim())
    return { erreur: `lot ${rang} : ${champ} — nom de branche git attendu.` }
  const ref = valeur.trim()
  if (ref.length > REF_MAX || !REF_VALIDE.test(ref))
    return {
      erreur: `lot ${rang} : ${champ} « ${ref.slice(0, 80)} » n’est pas un nom de branche git valide.`
    }
  return ref
}

/**
 * Lit `branche` et `base` d'un lot brut. Les deux vont ensemble : une branche sans base partirait
 * d'une tête devinée, une base sans branche ne servirait à rien.
 */
export function lireBrancheDuLot(l: Record<string, unknown>, rang: number): LectureBrancheDuLot {
  if (l.branche === undefined && l.base === undefined) return { ok: true }
  if (l.branche === undefined)
    return {
      ok: false,
      erreur: `lot ${rang} : base sans branche — donne aussi « branche », la branche que le lot créera et poussera.`
    }
  if (l.base === undefined)
    return {
      ok: false,
      erreur: `lot ${rang} : branche sans base — donne « base », la référence d’où elle part (ex. origin/dev, ou la branche d’un lot dont il dépend).`
    }
  const branche = lireRef(l.branche, 'branche', rang)
  if (typeof branche !== 'string') return { ok: false, ...branche }
  if (/^(?:refs|origin|HEAD)(?:\/|$)/u.test(branche))
    return {
      ok: false,
      erreur: `lot ${rang} : branche « ${branche} » — un nom de branche locale, sans « refs/ », « origin/ » ni « HEAD ».`
    }
  const base = lireRef(l.base, 'base', rang)
  if (typeof base !== 'string') return { ok: false, ...base }
  return { ok: true, branche, base }
}

/** Le nom du dossier de la copie d'un lot à branche : court (chemins Windows) et unique par plan. */
export function nomDuDossierDeBrancheDeLot(planId: string, rang: number): string {
  const court =
    planId
      .replace(/^plan-/u, '')
      .replace(/[^A-Za-z0-9]/gu, '')
      .slice(0, 8) || 'plan'
  return `${court}-${rang}`
}

/** Le chemin est-il la copie d'un lot à branche, ouverte par l'app dans ses données ? */
export function estUneBrancheDeLot(chemin: string | null | undefined): boolean {
  const segments = (chemin ?? '').split(/[\\/]/u).map((s) => s.toLowerCase())
  return segments.includes('.autowin-data') && segments.includes(DOSSIER_DES_BRANCHES_DE_LOTS)
}

/** Ce que le fil d'un lot à branche doit savoir de son dossier, à la place de la ligne des fichiers. */
export function consigneDeLaBrancheDuLot(
  lot: { branche: string; base: string; fichiers: readonly string[] },
  dossier: string
): string {
  const fichiers = lot.fichiers.length ? ` Fichiers prévus : ${lot.fichiers.join(', ')}.` : ''
  return (
    `Ton dossier de travail est ${dossier} : une copie git à toi seul, sur la branche ${lot.branche}, partie de ${lot.base}, ouverte par l’app. ` +
    'Rien de ce que tu y écris n’entre dans le dossier du chef. Commite toi-même au format du dépôt, pousse la branche (git push -u origin ' +
    `${lot.branche}) et ouvre la demande de fusion toi-même : l’app ne le fera pas, et retirera cette copie quand le chef validera le lot.${fichiers}`
  )
}
