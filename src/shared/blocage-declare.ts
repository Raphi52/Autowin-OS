/**
 * LA LIGNE OÙ UN AGENT SE DÉCLARE BLOQUÉ, lue partout avec la même règle : par le plan de lots
 * (`plan-de-lots-preuves.ts`), par la carte du fil (`carte-du-fil.ts`) et par la coupe du compte
 * rendu (`orchestration-outcome.ts`). Avec deux règles, l'un voit un blocage que l'autre montre en
 * vert. Module sans import : le plan de lots dépend déjà d'`orchestration-outcome.ts`.
 *
 * La consigne de réponse (`response-style.ts`) fait écrire ces deux marqueurs pour un échec. Le
 * sélecteur d'emoji (U+FE0F) est facultatif, et le gras admis entre le signe et le mot : les agents
 * écrivent aussi « ⛔ **Bloqué ». Un marqueur refermé aussitôt par un guillemet est une citation de
 * la règle, pas un blocage ; ce contrôle ne regarde jamais la ligne suivante.
 */
export const BLOCAGE_DECLARE =
  /^.*(?:⛔\uFE0F?[\s*]*Bloqué|⚠\uFE0F?[\s*]*Non résolu)(?!(?:[^\S\r\n]|\*)*»).*$/mu

/** Le marqueur seul sur sa ligne (un titre) : ce qui l'explique est écrit dessous. */
export const MARQUEUR_SEUL = /^(?:⛔\uFE0F?[\s*]*Bloqué|⚠\uFE0F?[\s*]*Non résolu)[\s*:.—–-]*$/u

/** Au-delà, la ligne gardée cesse d'être une ligne : elle est bornée, le reste est dans le run. */
const LIGNE_GARDEE_MAX = 600

export interface LigneDeBlocage {
  /** Où commence le passage gardé dans le texte. */
  debut: number
  /** Le passage à montrer : du marqueur à la fin de sa ligne, plus l'explication d'un marqueur seul. */
  texte: string
}

/**
 * Les lignes de blocage d'un compte rendu, prêtes à être montrées hors de leur place. Les agents
 * collent souvent le marqueur à la dernière phrase de leur récit : ce récit n'est pas repris.
 */
export function lignesDeBlocage(texte: string): LigneDeBlocage[] {
  // Les deux signes d'abord : l'expression essaie chaque ligne d'un texte qui n'en a presque jamais.
  if (!texte.includes('⛔') && !texte.includes('⚠')) return []
  const lignes: LigneDeBlocage[] = []
  for (const trouve of texte.matchAll(new RegExp(BLOCAGE_DECLARE, 'gmu'))) {
    const ligne = trouve[0]
    const signe = Math.max(ligne.lastIndexOf('⛔'), ligne.lastIndexOf('⚠'))
    const avant = ligne.slice(0, signe)
    // Une puce, un titre ou un gras ouvert juste avant appartient au blocage.
    const reprise = /^[\s#>*-]*$/u.test(avant) ? 0 : signe - (avant.endsWith('**') ? 2 : 0)
    const debut = trouve.index + reprise
    let garde = ligne.slice(reprise).trimEnd()
    if (MARQUEUR_SEUL.test(ligne.slice(signe))) {
      const explication = /^\s*\S.*/u.exec(texte.slice(trouve.index + ligne.length))?.[0]
      if (explication) garde += explication.trimEnd()
    }
    lignes.push({
      debut,
      texte: garde.length > LIGNE_GARDEE_MAX ? `${garde.slice(0, LIGNE_GARDEE_MAX)}…` : garde
    })
  }
  return lignes
}
