/**
 * MESURE UN ÉLÉMENT DE L'INTERFACE À PLUSIEURS LARGEURS DE FENÊTRE, dans la même instance cachée — module de `ui-capture.mjs --largeurs`.
 *
 * Une barre qui « tient sur une ligne » ne se prouve qu'en la regardant se resserrer : `--largeur` seul
 * relançait l'app entière à chaque taille. Ici la page garde son état (fil ouvert, thème, volet ouvert
 * par `--click`) et seule sa largeur change.
 */

/** « 1300,900 » → [1300, 900], de la plus large à la plus étroite ; illisible = `undefined`. */
export const lireLargeurs = (texte) => {
  const nombres = String(texte ?? '')
    .split(',')
    .map((morceau) => Number(morceau.trim()))
  if (nombres.some((n) => !Number.isFinite(n) || n < 1)) return undefined
  return [...new Set(nombres.map(Math.round))].sort((a, b) => b - a)
}

/**
 * Relevé fait DANS la page. Un texte coupé est rapporté avec son contenu entier ; une rangée se compte
 * sur les enfants visibles de l'élément, `display: contents` traversé (il n'a pas de boîte à lui).
 */
export const scriptMesure = (selecteur) => `(() => {
  const el = [...document.querySelectorAll(${JSON.stringify(selecteur)})].find((e) => e.checkVisibility())
  if (!el) return null
  const c = el.getBoundingClientRect()
  const enfants = (parent) => [...parent.children].flatMap((e) => {
    const s = getComputedStyle(e)
    if (s.display === 'contents') return enfants(e)
    return s.display === 'none' || s.position === 'absolute' || s.position === 'fixed' ? [] : [e]
  })
  const boites = enfants(el).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0)
  let rangees = 0
  let bas = -Infinity
  for (const r of [...boites].sort((a, b) => a.top - b.top)) {
    if (r.top >= bas - 1) rangees++
    bas = Math.max(bas, r.bottom)
  }
  const coupes = [...el.querySelectorAll('*')]
    .filter((e) => e.checkVisibility() && getComputedStyle(e).textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth)
    .map((e) => e.textContent.trim())
  return {
    boite: { x: c.x, y: c.y, largeur: c.width, hauteur: c.height },
    rangees,
    deborde: Math.max(0, Math.round(Math.max(0, ...boites.map((r) => r.right)) - c.right)),
    coupes,
    texte: el.innerText.replaceAll('\\n', ' | ')
  }
})()`

/** Rouge si l'élément manque, passe à la ligne ou sort de son cadre. */
export const verdictLargeurs = (selecteur, releves) => {
  if (releves.length === 0) return { ok: false, echecs: ['aucune-largeur-mesuree'] }
  const echecs = releves.flatMap(({ largeur, boite, rangees, deborde }) => {
    if (!boite) return [`element-absent(${largeur} px, ${selecteur})`]
    return [
      ...(rangees > 1 ? [`plusieurs-rangees(${largeur} px, ${rangees})`] : []),
      ...(deborde > 0 ? [`debordement(${largeur} px, ${deborde} px)`] : [])
    ]
  })
  return { ok: echecs.length === 0, echecs }
}
