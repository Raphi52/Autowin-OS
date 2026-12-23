/**
 * PLANCHE VIVANTE d'un tour /draft : joue le code des maquettes animées (`scene3d`) et capture chaque
 * proposition à plusieurs instants, côte à côte, pour relire le mouvement avant de poser le carrousel.
 *
 * Pourquoi il existe : draft-planche.mjs recopie le `html` seul, sans le code de la page. Une maquette
 * qui s'ouvre, gonfle ou se replie n'y montre que son état de départ, et un texte coupé pendant ou
 * après le geste passe inaperçu.
 *
 * Usage : node scripts/draft-planche.mjs <propositions.json> --vivant 600,1800 [--etats repos,clair]
 *           [--largeur 860] [--out <planche.html>]
 *   - les instants sont en millisecondes après l'affichage de la proposition ;
 *   - une image par état (`pages`) : une ligne par proposition, une colonne par instant ;
 *   - `hors` : les éléments visibles qui dépassent du cadre de leur maquette sur les côtés ;
 *   - `immobiles` : les propositions identiques à tous les instants, dont le code ne fait rien ;
 *   - `--exige "conv-3075|30,99 $"` : les textes qui doivent se lire au premier instant, sans aucun geste ;
 *     `manquants` nomme ceux qui sont absents, repliés, coupés ou recouverts (code 3) ;
 *   - `erreurs` : les erreurs JavaScript de la page.
 */
import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { pageDuCarrousel } from './draft-carrousel.mjs'

/** Une adresse, et non `setContent` : sans origine, `localStorage` est refusé et le code s'arrête. */
const ADRESSE = 'http://maquette.local/'

// Exécuté dans la page : ce qui dépasse de la maquette affichée, à gauche ou à droite.
function depassements(rang) {
  const cadre = document.querySelectorAll('.dkc-sl > .dkc-mq')[rang - 1]
  const c = cadre.getBoundingClientRect()
  // Un parent plus petit que le cadre et qui masque son contenu (un volet en train de s'ouvrir) l'a
  // déjà coupé avant le bord : rien ne dépasse à l'écran.
  const dejaMasque = (e) => {
    for (let p = e.parentElement; p && p !== cadre; p = p.parentElement) {
      const r = p.getBoundingClientRect()
      if (getComputedStyle(p).overflowX !== 'visible' && r.right < c.right - 1 && r.left >= c.left)
        return true
    }
    return false
  }
  return [...cadre.querySelectorAll('*')]
    .filter(
      (e) =>
        !e.closest('svg *') &&
        e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
        !dejaMasque(e)
    )
    .map((e) => {
      const r = e.getBoundingClientRect()
      return {
        element: (e.getAttribute('class') || e.tagName).slice(0, 60),
        px: Math.round(Math.max(r.right - c.right, c.left - r.left)),
        taille: r.width
      }
    })
    .filter((e) => e.taille > 1 && e.px > 1)
    .map(({ element, px }) => ({ element, px }))
}

// Exécuté dans la page : ceux des `textes` qu'on ne lit pas en entier dans la maquette affichée.
function illisibles({ rang, textes }) {
  const cadre = document.querySelectorAll('.dkc-sl > .dkc-mq')[rang - 1]
  const lisible = (noeud) => {
    const e = noeud.parentElement
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const plage = document.createRange()
    plage.selectNodeContents(noeud)
    const rects = [...plage.getClientRects()].filter((r) => r.width > 0.5)
    if (!rects.length) return false
    for (let p = e; p && p !== cadre.parentElement; p = p.parentElement) {
      if (p !== cadre && getComputedStyle(p).overflowX === 'visible') continue
      const c = p.getBoundingClientRect()
      if (
        rects.some((r) => r.right > c.right + 1 || r.left < c.left - 1 || r.bottom > c.bottom + 1)
      )
        return false
    }
    return rects.every((r) => {
      const dessus = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
      return dessus && (e.contains(dessus) || dessus.contains(e))
    })
  }
  const parcours = document.createTreeWalker(cadre, NodeFilter.SHOW_TEXT)
  const lus = []
  while (parcours.nextNode())
    if (parcours.currentNode.data.trim() && lisible(parcours.currentNode))
      lus.push(parcours.currentNode.data)
  const aPlat = (t) => t.replace(/\s+/gu, ' ').trim()
  const lu = aPlat(lus.join(' '))
  return textes.filter((t) => !lu.includes(aPlat(t)))
}

/** Joue la page du carrousel et rend `{ pages, hors, immobiles, manquants, erreurs }`. */
export async function relireVivant(
  spec,
  { etats = ['repos'], instants, largeur = 860, dossier, nom = 'vivante', exige = [] }
) {
  mkdirSync(dossier, { recursive: true })
  const navigateur = await chromium.launch({
    headless: true,
    ...(process.env.AUTOWIN_NAVIGATEUR
      ? { executablePath: process.env.AUTOWIN_NAVIGATEUR }
      : { channel: 'chrome' })
  })
  try {
    const page = await navigateur.newPage({ viewport: { width: largeur, height: 1000 } })
    const erreurs = []
    page.on('pageerror', (e) => erreurs.push(e.message))
    await page.route(ADRESSE, (r) =>
      r.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><body style="margin:0;background:#17131a;color:#eee">${pageDuCarrousel(spec)}</body>`
      })
    )
    await page.goto(ADRESSE)
    // Toute la page dans la fenêtre dès le départ : `fullPage` la redimensionne à chaque capture, ce qui
    // retarde les instants et a rendu une image à la mauvaise échelle pendant une animation.
    const hauteur = await page.evaluate(() => document.documentElement.scrollHeight)
    await page.setViewportSize({ width: largeur, height: hauteur + 400 })
    const rangs = spec.propositions.map((_, i) => i + 1)
    const afficher = (n) =>
      page.evaluate((n) => {
        const cases = document.querySelectorAll('.dkc-car > input[type="radio"]')
        cases[n - 1].checked = true
        cases[n - 1].dispatchEvent(new Event('change', { bubbles: true }))
      }, n)
    const pages = []
    const hors = []
    const manquants = []
    const bouge = new Set()
    for (const etat of etats) {
      await page.evaluate(
        (etat) => {
          for (const b of document.querySelectorAll('.dkc-ce'))
            if (b.dataset.etat === etat) b.click()
        },
        etat === 'repos' || etat === spec.propositions[0].etatRepos ? '' : etat
      )
      const images = []
      for (const n of rangs) {
        // Repasser par une autre proposition relance la démonstration, même quand il n'y en a qu'un état.
        await afficher(n === 1 ? rangs.length : 1)
        await afficher(n)
        const debut = Date.now()
        const empreintes = new Set()
        for (const instant of instants) {
          await page.waitForTimeout(Math.max(0, instant - (Date.now() - debut)))
          if (exige.length && instant === instants[0]) {
            const textes = await page.evaluate(illisibles, { rang: n, textes: exige })
            if (textes.length) manquants.push({ proposition: n, etat, textes })
          }
          // Un cadrage de la page, pas `locator.screenshot()` : lui attend la fin des transitions, et
          // l'instant demandé serait déjà passé.
          const clip = await page.evaluate((n) => {
            const r = document.querySelectorAll('.dkc-sl > .dkc-mq')[n - 1].getBoundingClientRect()
            return { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height }
          }, n)
          const image = await page.screenshot({ clip })
          for (const h of await page.evaluate(depassements, n))
            hors.push({ proposition: n, etat, instant, ...h })
          empreintes.add(createHash('sha1').update(image).digest('hex'))
          images.push(image.toString('base64'))
        }
        if (empreintes.size > 1) bouge.add(n)
      }
      const planche = await navigateur.newPage({
        viewport: { width: largeur * instants.length, height: 600 }
      })
      await planche.setContent(
        `<body style="margin:0;background:#000;display:grid;gap:6px;grid-template-columns:repeat(${instants.length},1fr)">` +
          images.map((i) => `<img style="width:100%" src="data:image/png;base64,${i}">`).join('') +
          '</body>'
      )
      const capture = join(dossier, `${nom}-${largeur}-${etat}.png`)
      await planche.screenshot({ path: capture, fullPage: true })
      await planche.close()
      pages.push({ etat, capture })
    }
    return {
      pages,
      hors,
      manquants,
      immobiles: instants.length > 1 ? rangs.filter((n) => !bouge.has(n)) : [],
      erreurs
    }
  } finally {
    await navigateur.close()
  }
}
