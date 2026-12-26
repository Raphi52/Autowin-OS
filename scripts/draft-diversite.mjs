/**
 * Compare les compositions rendues d'un /draft avant d'écrire le carrousel.
 * Conv-2507 : titres, décors et fiches différents, mais les mêmes écrans derrière.
 * On mesure les maquettes seules, sans la légende, les vignettes ni les couleurs.
 */
import { chromium } from 'playwright-core'
import { AXES } from './draft-axes.mjs'

const normaliser = (texte) =>
  (texte ?? '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}]+/gu, ' ')
    .trim()

// Exécuté par Playwright, dans une page sans scripts de la maquette ni accès réseau.
function releverDispositions(etatsParCarte) {
  const cartes = [...document.querySelectorAll('.dkc-sl > .dkc-mq')]
  const mesurer = (carte) => {
    // Une collection (draft-collections.mjs) est rangée par NOTRE grille : la comparer ferait passer
    // deux jeux d'icônes pour la même maquette. On compare ses éléments, chacun dans son cadre.
    const pieces = [...carte.querySelectorAll('.dk-pv')]
    return pieces.length
      ? pieces.flatMap((p, i) => mesurerDans(p, true).map(([x, ...z]) => [x + 10 * i, ...z]))
      : mesurerDans(carte, false)
  }
  const mesurerDans = (carte, piece) => {
    const cadre = carte.getBoundingClientRect()
    if (!cadre.width || !cadre.height) return []
    const zones = []
    for (const el of carte.querySelectorAll('*')) {
      // Une enveloppe de mise en page ne doit pas compter autant que son contenu.
      if (
        el.children.length &&
        !el.matches('svg,button,a') &&
        ![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())
      )
        continue
      if (
        el.parentElement.closest('svg,button,a') ||
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      )
        continue
      const r = el.getBoundingClientRect()
      if (r.width < 4 || r.height < 4) continue
      // Une illustration seule n'est pas une grille de composants : sa boîte
      // ne dit rien de la composition dessinée à l'intérieur.
      if (
        el.matches('svg,img,canvas') &&
        (piece || (r.width >= cadre.width * 0.9 && r.height >= cadre.height * 0.9))
      )
        continue
      zones.push([
        (r.x - cadre.x + r.width / 2) / cadre.width,
        (r.y - cadre.y + r.height / 2) / cadre.height,
        r.width / cadre.width,
        r.height / cadre.height
      ])
    }
    return zones
  }
  const vues = cartes.map(() => ({}))
  for (const etat of new Set(['', ...etatsParCarte.flat()])) {
    const classe = 'dk-etat-' + etat
    if (etat) for (const c of cartes) c.parentElement.classList.add(classe)
    cartes.forEach((c, i) => {
      if (!etat || etatsParCarte[i].includes(etat)) vues[i][etat] = mesurer(c)
    })
    if (etat) for (const c of cartes) c.parentElement.classList.remove(classe)
  }
  return vues
}

async function dispositions(html, propositions) {
  const navigateur = await chromium.launch({
    headless: true,
    ...(process.env.AUTOWIN_NAVIGATEUR
      ? { executablePath: process.env.AUTOWIN_NAVIGATEUR }
      : { channel: 'chrome' })
  })
  try {
    const page = await navigateur.newPage({
      viewport: { width: 860, height: 900 },
      javaScriptEnabled: false,
      offline: true
    })
    await page.setContent(
      `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">` +
        html +
        '<style>*{transition:none!important;animation:none!important}</style>'
    )
    const vues = await page.evaluate(
      releverDispositions,
      propositions.map((p) => p.etats ?? [])
    )
    if (vues.length !== propositions.length)
      throw new Error('Nombre de maquettes rendues inattendu')
    return vues
  } finally {
    await navigateur.close()
  }
}

// Une zone ne s'apparie qu'une fois. Comparer les surfaces des éléments :
// les cinq pastilles d'une barre d'état ne pèsent pas cinq fois la vue principale.
function memeDisposition(a, b) {
  const libres = b.slice()
  const surface = (zones) => zones.reduce((s, [, , w, h]) => s + w * h, 0)
  let commun = 0
  for (const [x, y, w, h] of a) {
    const i = libres.findIndex(
      ([u, v, l, t]) =>
        Math.abs(u - x) <= 0.04 &&
        Math.abs(v - y) <= 0.05 &&
        Math.abs(l - w) <= 0.08 &&
        Math.abs(t - h) <= 0.08
    )
    if (i < 0) continue
    const [[, , l, t]] = libres.splice(i, 1)
    commun += w * h + l * t
  }
  return commun >= 0.8 * (surface(a) + surface(b))
}

/** Après validation du format. La scène 3D est contrôlée par scene-3d-apercu, pas par ses fiches. */
export async function verifierDiversite(spec, html) {
  const { propositions, affinage } = spec
  const erreurs = []
  const paires = []
  if (affinage !== undefined && (typeof affinage !== 'string' || !affinage.trim()))
    erreurs.push(
      '« affinage » doit citer le choix ou la contrainte de présentation de l’utilisateur'
    )
  if (!affinage && !spec.scene3d) {
    for (const [axe] of AXES) {
      const vus = new Map()
      for (const [i, p] of propositions.entries()) {
        const cle = normaliser(p[axe])
        if (!cle) {
          erreurs.push(`Précise le « ${axe} » de chaque proposition.`)
          break
        }
        if (vus.has(cle)) erreurs.push(`Propositions ${vus.get(cle)} et ${i + 1} : même ${axe}.`)
        else vus.set(cle, i + 1)
      }
    }
  }
  if (erreurs.length || spec.scene3d) return { erreurs, paires }
  const vues = affinage ? null : await dispositions(html, propositions)
  for (const [i, p] of propositions.entries()) {
    for (let j = i + 1; j < propositions.length; j++) {
      const q = propositions[j]
      const rangs = [i + 1, j + 1]
      if (p.html.trim() === q.html.trim() && (p.css ?? '') === (q.css ?? '')) {
        erreurs.push(`Propositions ${rangs.join(' et ')} : maquettes identiques.`)
        continue
      }
      if (!vues) continue
      const communs = Object.keys(vues[i]).filter((e) => vues[i][e].length && vues[j][e]?.length)
      const proches = communs.filter((e) => memeDisposition(vues[i][e], vues[j][e]))
      // Le choix se fait dès la première vue. Un écran d'aide partagé ne
      // suffit pas à lui seul à confondre deux propositions différentes.
      if (proches.includes('') || proches.length > communs.length / 2)
        paires.push({ propositions: rangs, etats: proches.map((e) => e || 'repos') })
    }
  }
  if (paires.length)
    erreurs.push(
      'Même disposition à l’ouverture ou dans la majorité des vues comparables. Recompose les paires signalées : change le point de départ, la place de l’action principale et le parcours, puis régénère.'
    )
  return { erreurs, paires }
}
