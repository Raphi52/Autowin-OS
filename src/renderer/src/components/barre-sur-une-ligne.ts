import { useLayoutEffect, useState, type RefObject } from 'react'

/**
 * LA BARRE DU HAUT DU FIL TIENT SUR UNE LIGNE, quelle que soit la largeur : elle ne passe jamais à la
 * suivante, elle se resserre cran par cran (BarreDuFil.css, `data-palier`). Le cran se MESURE au lieu de
 * venir d'une largeur fixe : un nom de branche long, un compte sans adresse ou un fil sans sous-agents
 * changent la place prise bien plus que la fenêtre.
 *
 * 0 tout, site du navigateur compris · 1 le titre se raccourcit · 2 « Détails » en icône, les autres
 * icônes devant leur étiquette · 3 la branche et le contexte montent dans l'étiquette voisine ·
 * 4 textes serrés ·
 * 5, 6, 7 : des infos passent derrière « +N » (attribut `data-cede`).
 */
export const DERNIER_PALIER = 7

/** Le plus petit cran qui tient, cherché de proche en proche depuis le cran courant. */
export function choisirPalier(courant: number, tient: (palier: number) => boolean): number {
  let palier = courant
  if (tient(palier)) {
    while (palier > 0 && tient(palier - 1)) palier--
    return palier
  }
  while (palier < DERNIER_PALIER && !tient(++palier));
  return palier
}

/** « 0 1 2 » : chaque cran garde les effets des précédents, sans que le CSS les répète. */
export function poserPalier(capsule: HTMLElement, palier: number): void {
  const crans = Array.from({ length: palier + 1 }, (_, cran) => cran).join(' ')
  if (capsule.dataset.palier !== crans) capsule.dataset.palier = crans
}

/**
 * Où s'ouvre le menu d'une info : à son aplomb, mais sous la barre ENTIÈRE, dont il ne doit cacher aucune
 * autre info. Hors de la barre, ou dans le volet « +N » qui descend plus bas : sous le bouton lui-même.
 */
export function ancreSousLaBarre(bouton: Element): { left: number; top: number } {
  const { left, bottom } = bouton.getBoundingClientRect()
  const barre = bouton.closest('.barre-fil-capsule')?.getBoundingClientRect().bottom ?? 0
  return { left, top: Math.max(bottom, barre) + 6 }
}

/** Le dernier élément de la capsule est-il encore dedans ? */
function tientDansLaCapsule(capsule: HTMLElement): boolean {
  const dernier = capsule.lastElementChild
  if (!dernier) return true
  const marge = parseFloat(getComputedStyle(capsule).paddingRight) || 0
  // Le zoom du mode malvoyant agrandit les boîtes mesurées, pas la marge calculée.
  const zoom = (capsule as HTMLElement & { currentCSSZoom?: number }).currentCSSZoom || 1
  const droite = capsule.getBoundingClientRect().right - marge * zoom
  return dernier.getBoundingClientRect().right <= droite + 0.5
}

/** Tient la capsule sur une ligne ; rend le nombre d'infos passées derrière « +N ». */
export function useBarreSurUneLigne(capsuleRef: RefObject<HTMLElement | null>): number {
  const [cachees, setCachees] = useState(0)
  useLayoutEffect(() => {
    const capsule = capsuleRef.current
    if (!capsule || typeof ResizeObserver === 'undefined') return
    let palier = 0
    const mesurer = (): void => {
      palier = choisirPalier(palier, (essai) => {
        poserPalier(capsule, essai)
        return tientDansLaCapsule(capsule)
      })
      poserPalier(capsule, palier)
      const cedees = capsule.querySelectorAll<HTMLElement>('[data-cede]')
      setCachees([...cedees].filter((info) => Number(info.dataset.cede) <= palier).length)
    }
    // La largeur de la fenêtre, puis la taille des textes (réglages d'apparence, police du thème).
    const taille = new ResizeObserver(mesurer)
    taille.observe(capsule)
    for (const enfant of capsule.children) taille.observe(enfant)
    // Un titre, un compte ou une dépense qui change ne redimensionne pas la capsule.
    const contenu = new MutationObserver(mesurer)
    contenu.observe(capsule, { childList: true, subtree: true, characterData: true })
    return () => {
      taille.disconnect()
      contenu.disconnect()
    }
  }, [capsuleRef])
  return cachees
}
