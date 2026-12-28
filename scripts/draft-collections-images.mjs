/**
 * LES IMAGES D'UNE COLLECTION /draft : `{ "nom": "Paris", "image": "dossier/paris.png" }`.
 *
 * La page du fil n'a ni réseau ni accès au disque, et s'arrête à 2 000 000 de caractères
 * (MAX_PAGE_INTERACTIVE_CHARS, src/shared/scene-3d.ts) : chaque image est lue ici, réduite à sa part de
 * ce budget et embarquée. La même image citée deux fois n'est comptée qu'une fois.
 */
import { existsSync, readFileSync } from 'node:fs'
import { extname, resolve } from 'node:path'

/** Laisse de la place au carrousel, à ses scripts et aux autres maquettes. */
export const BUDGET_IMAGES = 200_000
const TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml'
}

// Exécutée dans le navigateur : la plus grande version qui tient dans `part` caractères.
async function reduire({ source, part, fond }) {
  const image = new Image()
  image.src = source
  await image.decode()
  const cote = Math.max(image.naturalWidth, image.naturalHeight) || 512
  let sortie
  for (const [taille, qualite] of [
    [720, 0.82],
    [560, 0.8],
    [440, 0.78],
    [400, 0.7],
    [380, 0.6],
    [340, 0.6],
    [320, 0.5],
    [260, 0.7],
    [200, 0.66],
    [150, 0.6],
    [110, 0.5]
  ]) {
    const echelle = Math.min(1, taille / cote)
    const toile = document.createElement('canvas')
    toile.width = Math.max(1, Math.round((image.naturalWidth || 512) * echelle))
    toile.height = Math.max(1, Math.round((image.naturalHeight || 512) * echelle))
    const dessin = toile.getContext('2d')
    if (fond) {
      dessin.fillStyle = fond
      dessin.fillRect(0, 0, toile.width, toile.height)
    }
    dessin.drawImage(image, 0, 0, toile.width, toile.height)
    sortie = { uri: toile.toDataURL('image/webp', qualite), largeur: toile.width }
    if (sortie.uri.length <= part) break
  }
  return sortie
}

const elements = (spec) =>
  (Array.isArray(spec?.propositions) ? spec.propositions : [])
    .flatMap((p, i) =>
      (Array.isArray(p?.collection) ? p.collection : []).map((e) => ({ e, rang: i + 1 }))
    )
    .filter(({ e }) => typeof e?.image === 'string')

/**
 * La même spécification, chaque `image` devenue une adresse `data:`. Les chemins partent de `dossier`,
 * celui du propositions.json ; `budget` : caractères partagés entre les images ;
 * `fond` : couleur peinte derrière une image transparente (elle pèse alors bien moins). Rend `{ spec, erreurs, images }`.
 */
export async function chargerImages(spec, dossier, budget = BUDGET_IMAGES, fond = null) {
  const cites = elements(spec)
  if (!cites.length) return { spec, erreurs: [], images: null }
  const erreurs = []
  const sources = new Map()
  for (const { e, rang } of cites) {
    if (sources.has(e.image)) continue
    if (e.image.startsWith('data:image/')) {
      sources.set(e.image, e.image)
      continue
    }
    const fichier = resolve(dossier, e.image)
    const type = TYPES[extname(fichier).toLowerCase()]
    if (!type || !existsSync(fichier))
      erreurs.push(
        `proposition ${rang}, « ${e.nom} » : image ${type ? 'introuvable' : 'de type inconnu'} — ${fichier}`
      )
    else sources.set(e.image, `data:${type};base64,${readFileSync(fichier).toString('base64')}`)
  }
  if (erreurs.length) return { spec, erreurs, images: null }
  const { chromium } = await import('playwright-core')
  const navigateur = await chromium.launch({
    headless: true,
    ...(process.env.AUTOWIN_NAVIGATEUR
      ? { executablePath: process.env.AUTOWIN_NAVIGATEUR }
      : { channel: 'chrome' })
  })
  const pretes = new Map()
  try {
    const page = await navigateur.newPage()
    for (const [cle, source] of sources)
      try {
        pretes.set(cle, await page.evaluate(reduire, { source, part: budget / sources.size, fond }))
      } catch {
        erreurs.push(`image illisible : ${cle.slice(0, 120)}`)
      }
  } finally {
    await navigateur.close()
  }
  if (erreurs.length) return { spec, erreurs, images: null }
  return {
    erreurs,
    images: {
      nombre: pretes.size,
      // Sous 200 px environ, l'image devient floue en grand : moins d'éléments, ou moins de propositions.
      plusPetiteLargeur: Math.min(...[...pretes.values()].map((i) => i.largeur))
    },
    spec: {
      ...spec,
      propositions: spec.propositions.map((p) =>
        Array.isArray(p?.collection)
          ? {
              ...p,
              collection: p.collection.map((e) =>
                typeof e?.image === 'string' ? { ...e, image: pretes.get(e.image).uri } : e
              )
            }
          : p
      )
    }
  }
}
