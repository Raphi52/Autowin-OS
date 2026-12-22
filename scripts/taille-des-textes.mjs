/**
 * LA TAILLE DES TEXTES : fait suivre à chaque taille de police la jauge des réglages d'apparence.
 *
 * L'interface écrit 1 100 tailles de police en pixels, dans plus de cent feuilles : aucune règle CSS ne
 * peut les changer d'un coup, et le zoom de l'app agrandit tout (cadres, marges, icônes), pas le texte
 * seul. Ce module, branché dans electron.vite.config.ts, réécrit donc chaque taille à la construction :
 * `13px` devient `calc(13px * var(--taille-texte, 1))`. La jauge n'a plus qu'à poser `--taille-texte`
 * sur la racine (apparence.ts) ; sans elle, le facteur vaut 1 et rien ne change.
 *
 * Laissées telles quelles : les tailles en `em` et en `%`, qui suivent déjà celle de leur parent, et
 * les hauteurs de ligne en pixels, qui centrent un texte dans une boîte fixe.
 *
 * Une feuille qui ne doit pas suivre la jauge pose `--taille-texte: 1` sur son bloc (la popup des
 * réglages : elle bougerait sous la souris pendant qu'on tire la jauge).
 */
const FACTEUR = 'var(--taille-texte, 1)'
const LONGUEUR = /(?<![\w.-])(\d*\.?\d+)(px|rem)\b/

/** Les jetons qui portent une taille de police, écrits en pixels dans les feuilles de thème. */
const JETON_DE_TAILLE = /^--module-(title|eyebrow)-size$/

const suivre = (longueur) => `calc(${longueur} * ${FACTEUR})`

/** La valeur qui suit la jauge, ou la même quand elle n'a rien à suivre. */
export function valeurSuivie(propriete, valeur) {
  if (valeur.includes('--taille-texte')) return valeur
  const prop = propriete.toLowerCase()
  if (prop === 'font-size' || JETON_DE_TAILLE.test(prop))
    return valeur.replace(new RegExp(LONGUEUR, 'g'), (longueur) => suivre(longueur))
  // Dans le raccourci, seule la première longueur est la taille ; la suivante est la hauteur de ligne.
  if (prop === 'font') return valeur.replace(LONGUEUR, (longueur) => suivre(longueur))
  return valeur
}

export function tailleDesTextes() {
  return {
    postcssPlugin: 'autowin-taille-des-textes',
    OnceExit(racine) {
      racine.walkDecls(/^(font|font-size|--module-.*-size)$/i, (declaration) => {
        const valeur = valeurSuivie(declaration.prop, declaration.value)
        if (valeur !== declaration.value) declaration.value = valeur
      })
    }
  }
}
