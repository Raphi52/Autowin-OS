/**
 * LES PERSONNAGES DE LA VILLE : ceux de l'Accueil, avec l'animal et la tenue de chacun, un par demande,
 * debout sur son nuage. Seules deux rangées de leur planche servent ici ; elles sont découpées
 * à part, pour ne pas envoyer la planche entière (3 024 × 9 520) à la carte graphique.
 */
import { CanvasTexture, SRGBColorSpace } from 'three'
import type { AnimalAgent, TenueAgent } from '../../../shared/quartier-presence'
import donnees from '../assets/quartier/donnees.json'
import urlTanuki from '../assets/quartier/atlas.avif'
import urlRenard from '../assets/quartier/atlas-renard.avif'
import urlPanda from '../assets/quartier/atlas-panda.avif'
import urlPandaRoux from '../assets/quartier/atlas-panda-roux.avif'
import { caseDeTenue, FENETRES_DE_TENUE, masqueDeTenue } from '../quartier/quartier-tenue'

const PLANCHES: Readonly<Record<AnimalAgent, string>> = {
  tanuki: urlTanuki,
  renard: urlRenard,
  panda: urlPanda,
  'panda-roux': urlPandaRoux
}
export const COLONNES = 12
const LARGEUR = donnees.an.cw
const HAUTEUR = donnees.an.ch
export const PROPORTION_AGENT = LARGEUR / HAUTEUR
/** Le geste d'une demande en cours (le maillet), et celui d'une demande finie (les bras ouverts). */
export const GESTES = { ecrit: donnees.gestes.ma.r, salue: donnees.gestes.su.r } as const
export type GesteDAgent = keyof typeof GESTES

const planches = new Map<string, Promise<CanvasTexture>>()

async function decouper(
  animal: AnimalAgent,
  tenue: TenueAgent | null,
  geste: GesteDAgent
): Promise<CanvasTexture> {
  const blob = await (await fetch(PLANCHES[animal])).blob()
  const image = await createImageBitmap(blob)
  // Les planches livrées sont deux fois plus fines que la case de référence.
  const finesse = image.width / (COLONNES * LARGEUR)
  const toile = document.createElement('canvas')
  toile.width = COLONNES * LARGEUR
  toile.height = HAUTEUR
  const x = toile.getContext('2d', { willReadFrequently: tenue !== null })
  if (!x) throw new Error('toile indisponible')
  x.drawImage(
    image,
    0,
    GESTES[geste] * HAUTEUR * finesse,
    image.width,
    HAUTEUR * finesse,
    0,
    0,
    toile.width,
    toile.height
  )
  image.close()
  if (tenue) {
    const masque = masqueDeTenue(
      x.getImageData(0, 0, toile.width, toile.height).data,
      FENETRES_DE_TENUE[animal]
    )
    x.globalCompositeOperation = 'color'
    for (let c = 0; c < COLONNES; c += 1)
      x.drawImage(caseDeTenue(masque, toile.width, c, 0, LARGEUR, HAUTEUR, tenue), c * LARGEUR, 0)
  }
  const texture = new CanvasTexture(toile)
  texture.colorSpace = SRGBColorSpace
  return texture
}

/** La rangée d'un geste, découpée une seule fois par animal et par tenue. */
export function plancheDeLAgent(
  animal: AnimalAgent,
  tenue: TenueAgent | null,
  geste: GesteDAgent
): Promise<CanvasTexture> {
  const cle = `${animal}|${tenue ?? ''}|${geste}`
  const connue = planches.get(cle)
  if (connue) return connue
  const neuve = decouper(animal, tenue, geste)
  planches.set(cle, neuve)
  // Un échec ne se retient pas : la prochaine image le retentera.
  neuve.catch(() => planches.delete(cle))
  return neuve
}
