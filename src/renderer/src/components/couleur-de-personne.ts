/**
 * Une couleur par personne, partagée par la Rivière du Board (punaises, noms au feutre) et la vue
 * Équipe (noms des collègues) : la même personne y porte la même teinte quand elle a le même rang.
 */

/** La palette reste la même dans tous les thèmes : c'est la couleur de la punaise de chacun. */
const COULEURS_PERSONNES = ['#e9bd4e', '#4fb6e0', '#ff85c8', '#7cc46b', '#b48cff', '#ff9f5a'] // couleur-fixe: punaises

/**
 * La couleur de la i-ème personne. Au-delà de la palette, l'ancien `i % 6` redonnait la couleur d'une
 * autre ; l'angle d'or écarte chaque teinte suivante de toutes les précédentes.
 */
export function couleurDePersonne(i: number): string {
  if (i < COULEURS_PERSONNES.length) return COULEURS_PERSONNES[i]
  const teinte = Math.round(((i - COULEURS_PERSONNES.length) * 137.508 + 20) % 360)
  return `hsl(${teinte}, 70%, 55%)`
}
