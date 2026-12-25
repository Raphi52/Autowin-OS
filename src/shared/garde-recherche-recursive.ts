/**
 * GARDE : UNE RECHERCHE RÉCURSIVE NE PART PAS DE LA RACINE D'UN DOSSIER QUI CONTIENT DES COPIES DE TRAVAIL.
 *
 * MESURÉ le 2026-12-25 : `grep -rIl <mot> … .` à la racine de ce dépôt a tenu un tour 6 min 16 s pour
 * supprimer une skill. `.autowin-tmp` porte des copies entières du dépôt (28 939 fichiers) et
 * `.autowin-data` celles des autres fils ; `git grep` rend les mêmes lignes utiles en 1 à 2 s.
 *
 * PORTÉE ÉTROITE : seulement `grep -r` / `-R` dont une cible est la racine elle-même (`.`, `./`, `*`,
 * aucune cible) ou l'un de ces deux dossiers de l'app. Un dossier nommé (`src`, `scripts`) reste libre,
 * comme une racine qui ne contient pas de copies : `contientDesCopies` en décide.
 *
 * CONTRAINTE : fonction AUTOPORTÉE (aucun import) — sérialisée telle quelle dans le script de hook du
 * CLI (`scriptHookGardes`).
 */
export function refusRechercheRecursive(
  commande: string,
  cwd: string,
  contientDesCopies: (dossier: string) => boolean
): string | undefined {
  let dossier = cwd
  // Les textes entre guillemets sont des motifs : leurs `|`, `;` et `.` ne sont ni du shell ni des cibles.
  const segments = String(commande ?? '')
    .replace(/\\\r?\n/g, ' ')
    .split(/(?:\|\||&&|[;|\n()])(?=(?:[^"']|"[^"]*"|'[^']*')*$)/)
  for (const segment of segments) {
    const mots = segment.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []
    const nu = (mot: string): string => mot.replace(/^(["'])([\s\S]*)\1$/, '$2')
    if (mots[0] === 'cd' && mots[1]) {
      const cible = nu(mots[1]).replace(/^\/([a-z])(?=\/|$)/i, '$1:')
      dossier = /^([a-z]:|\/|~|\$)/i.test(cible) ? cible : `${dossier}/${cible}`
      continue
    }
    const i = mots.findIndex((mot) => /^(?:.*\/)?grep$/.test(mot))
    // `git grep -r` est déjà la voie sûre ; `… | xargs grep -r` reçoit ses cibles d'ailleurs.
    if (i < 0 || /^(git|xargs)$/.test(mots[0] ?? '')) continue
    let recursif = false
    let motifDonne = false
    const libres: string[] = []
    for (let j = i + 1; j < mots.length; j++) {
      const mot = mots[j]
      if (/^\d*[<>]/.test(mot)) {
        if (/^\d*[<>]+&?$/.test(mot)) j++
      } else if (/^--(recursive|dereference-recursive)$/.test(mot)) recursif = true
      else if (/^--(regexp|file)=/.test(mot)) motifDonne = true
      else if (mot.startsWith('--')) continue
      else if (/^-[a-z]/i.test(mot)) {
        if (/^-[a-z]*r/i.test(mot)) recursif = true
        if (/^-[a-z]*[ef]$/i.test(mot) && !/^-[a-z]*[EF]$/.test(mot)) {
          motifDonne = true
          j++
        } else if (/^-[a-z]*[ABCm]$/.test(mot)) j++
      } else libres.push(nu(mot))
    }
    if (!recursif) continue
    const cibles = motifDonne ? libres : libres.slice(1)
    const trop = (cible: string): boolean =>
      /^(\.\/?|\*|\.\/\*)$/.test(cible)
        ? contientDesCopies(dossier)
        : /(^|\/)\.autowin-(tmp|data)(\/autowin-os)?\/?$/.test(cible.replace(/\\/g, '/'))
    if (!(cibles.length === 0 ? contientDesCopies(dossier) : cibles.some(trop))) continue
    return (
      `Recherche récursive refusée : elle lirait aussi les copies de travail des autres fils ` +
      `(mesuré : 28 939 fichiers, 6 min). Voie rapide, 1 à 2 s : git grep -n "<motif>" ` +
      `(ajoute --untracked pour les fichiers pas encore suivis), l'outil Grep, ou grep -r sur des ` +
      `dossiers nommés (src scripts skills). Pour les données de l'app, nomme le fichier ou le sous-dossier.`
    )
  }
  return undefined
}
