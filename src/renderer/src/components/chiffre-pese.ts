import type { CSSProperties } from 'react'

/**
 * UN POURCENTAGE DONT L'ÉPAISSEUR SUIT LA VALEUR : 8 % est un cheveu, 94 % un trait plein. Un quota
 * ou un contexte presque plein se repère ainsi sans lire le nombre. L'épaisseur suit TOUJOURS le
 * nombre écrit : là où l'app affiche un RESTE, c'est donc une grande marge qui est épaisse, et la
 * couleur de la jauge garde l'alerte.
 *
 * Le calcul est dans theme.css (`.chiffre-pese`) ; ici, seulement la valeur.
 */
export const pese = (valeur: number): CSSProperties =>
  ({ '--valeur': Math.min(100, Math.max(0, Math.round(valeur))) }) as CSSProperties
