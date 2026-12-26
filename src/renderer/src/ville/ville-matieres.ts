/**
 * LES MATIÈRES DE LA VILLE — peintes à la main dans des toiles, d'après la maquette de l'Accueil :
 * planches de bois clair, papier de shoji, tuiles d'ardoise, baie turquoise. Aucune image à charger.
 */
import {
  CanvasTexture,
  LatheGeometry,
  RepeatWrapping,
  SRGBColorSpace,
  Vector2,
  type BufferGeometry
} from 'three'

/** Un hasard qui ne change pas d'une ouverture à l'autre : la ville garde ses veines de bois. */
export function hasard(graine: number): () => number {
  let e = graine >>> 0 || 1
  return () => {
    e = (Math.imul(e, 1664525) + 1013904223) >>> 0
    return e / 4294967296
  }
}

function peindre(
  largeur: number,
  hauteur: number,
  dessin: (x: CanvasRenderingContext2D, alea: () => number) => void,
  repete = false
): CanvasTexture {
  const toile = document.createElement('canvas')
  toile.width = largeur
  toile.height = hauteur
  const x = toile.getContext('2d')
  if (x) dessin(x, hasard(largeur * 31 + hauteur))
  const texture = new CanvasTexture(toile)
  texture.colorSpace = SRGBColorSpace
  texture.anisotropy = 4
  if (repete) texture.wrapS = texture.wrapT = RepeatWrapping
  return texture
}

/** Le plancher d'un quartier : des lames, leurs joints sombres, quelques veines. */
export function planches(): CanvasTexture {
  return peindre(
    256,
    256,
    (x, alea) => {
      for (let i = 0; i < 8; i += 1) {
        const y = i * 32
        x.fillStyle = `hsl(${30 + alea() * 5} ${46 + alea() * 8}% ${60 + alea() * 9}%)`
        x.fillRect(0, y, 256, 32)
        for (let v = 0; v < 7; v += 1) {
          x.fillStyle = `hsl(26 45% 38% / ${0.05 + alea() * 0.1})` // couleur-fixe: peinture du décor
          x.fillRect(0, y + alea() * 30, 256, 1 + alea() * 1.5)
        }
        x.fillStyle = 'hsl(25 45% 28% / 0.6)' // couleur-fixe: peinture du décor
        x.fillRect(0, y, 256, 2)
        x.fillRect((i % 2 ? 60 : 180) + alea() * 20, y, 2, 32)
      }
    },
    true
  )
}

/** Un étage prouvé : papier tendu et fenêtres éclairées. Le papier est clair : il prend la teinte. */
export function facadeFinie(): CanvasTexture {
  return peindre(128, 96, (x, alea) => {
    x.fillStyle = 'hsl(42 60% 96%)' // couleur-fixe: peinture du décor
    x.fillRect(0, 0, 128, 96)
    x.fillStyle = 'hsl(24 40% 88%)' // couleur-fixe: peinture du décor
    x.fillRect(0, 70, 128, 20)
    for (const cx of [12, 47, 82]) {
      const lueur = x.createLinearGradient(0, 20, 0, 64)
      lueur.addColorStop(0, 'hsl(48 100% 97%)') // couleur-fixe: peinture du décor
      lueur.addColorStop(1, 'hsl(38 90% 82%)') // couleur-fixe: peinture du décor
      x.fillStyle = lueur
      x.fillRect(cx, 20, 34, 44)
      x.strokeStyle = 'hsl(24 42% 24%)' // couleur-fixe: peinture du décor
      x.lineWidth = 3
      x.strokeRect(cx, 20, 34, 44)
      x.lineWidth = 1.4
      x.beginPath()
      for (let k = 1; k < 3; k += 1) {
        x.moveTo(cx + (34 * k) / 3, 20)
        x.lineTo(cx + (34 * k) / 3, 64)
        x.moveTo(cx, 20 + (44 * k) / 3)
        x.lineTo(cx + 34, 20 + (44 * k) / 3)
      }
      x.stroke()
    }
    x.fillStyle = 'hsl(24 40% 30%)' // couleur-fixe: peinture du décor
    x.fillRect(0, 0, 128, 8)
    x.fillRect(0, 88, 128, 8)
    x.fillRect(0, 0, 6, 96)
    x.fillRect(122, 0, 6, 96)
    x.fillStyle = 'hsl(0 0% 100% / 0.12)' // couleur-fixe: peinture du décor
    for (let i = 0; i < 40; i += 1) x.fillRect(alea() * 128, alea() * 96, 6, 1)
  })
}

/** Un étage pas encore prouvé : la charpente seule, on voit le jour à travers. */
export function facadeEnCharpente(): CanvasTexture {
  return peindre(128, 96, (x) => {
    x.clearRect(0, 0, 128, 96)
    // Un bardage à mi-hauteur : la teinte de la demande se lit de loin, le jour passe au-dessus.
    for (let i = 0; i < 4; i += 1) {
      x.fillStyle = `hsl(36 40% ${84 - (i % 2) * 8}%)` // couleur-fixe: peinture du décor
      x.fillRect(0, 44 + i * 13, 128, 13)
    }
    x.strokeStyle = 'hsl(36 45% 90%)' // couleur-fixe: peinture du décor
    x.lineWidth = 11
    x.strokeRect(5, 5, 118, 86)
    x.beginPath()
    x.moveTo(64, 0)
    x.lineTo(64, 96)
    x.moveTo(8, 88)
    x.lineTo(64, 8)
    x.lineTo(120, 88)
    x.stroke()
  })
}

/** Les tuiles d'un toit, en rangs qui se recouvrent. */
export function tuiles(): CanvasTexture {
  return peindre(
    128,
    128,
    (x, alea) => {
      x.fillStyle = 'hsl(212 20% 50%)' // couleur-fixe: peinture du décor
      x.fillRect(0, 0, 128, 128)
      for (let r = 0; r < 8; r += 1)
        for (let c = -1; c < 8; c += 1) {
          x.fillStyle = `hsl(${208 + alea() * 14} ${14 + alea() * 8}% ${60 + alea() * 14}%)`
          x.beginPath()
          x.ellipse(c * 16 + (r % 2 ? 16 : 8), r * 16 + 4, 7.4, 11, 0, 0, Math.PI * 2)
          x.fill()
        }
    },
    true
  )
}

/** La baie : des vaguelettes au pinceau, plus claires que l'eau. */
export function eau(): CanvasTexture {
  return peindre(
    512,
    512,
    (x, alea) => {
      x.fillStyle = 'hsl(182 52% 60%)' // couleur-fixe: peinture du décor
      x.fillRect(0, 0, 512, 512)
      for (let i = 0; i < 260; i += 1) {
        const l = 14 + alea() * 46
        const px = alea() * 512
        const py = alea() * 512
        x.strokeStyle =
          alea() > 0.4
            ? `hsl(178 65% 86% / ${0.12 + alea() * 0.26})` // couleur-fixe: peinture du décor
            : `hsl(192 60% 42% / ${0.08 + alea() * 0.14})` // couleur-fixe: peinture du décor
        x.lineWidth = 1 + alea() * 2.4
        // Un trait coupé par le bord se redessine de l'autre côté : la toile se répète sans couture.
        for (const dx of [0, -512]) {
          x.beginPath()
          x.moveTo(px + dx, py)
          x.quadraticCurveTo(px + dx + l / 2, py - 5, px + dx + l, py)
          x.stroke()
        }
      }
    },
    true
  )
}

/** Un halo doux, pour l'ombre au sol, l'écume et la lueur d'un chantier. */
export function halo(): CanvasTexture {
  return peindre(64, 64, (x) => {
    const g = x.createRadialGradient(32, 32, 2, 32, 32, 32)
    g.addColorStop(0, 'hsl(0 0% 100% / 1)') // couleur-fixe: peinture du décor
    g.addColorStop(0.55, 'hsl(0 0% 100% / 0.5)') // couleur-fixe: peinture du décor
    g.addColorStop(1, 'hsl(0 0% 100% / 0)') // couleur-fixe: peinture du décor
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
  })
}

/** Un toit japonais : quatre pans creusés, dont les coins remontent. Base 1 × 1, posé à y = 0. */
export function toitJaponais(): BufferGeometry {
  const profil = [
    [0.86, 0.03],
    [0.88, 0.09],
    [0.6, 0.2],
    [0.34, 0.38],
    [0.12, 0.62],
    [0.05, 0.74],
    [0, 0.76]
  ].map(([r, y]) => new Vector2(r, y))
  const geometrie = new LatheGeometry(profil, 4, Math.PI / 4).toNonIndexed()
  // L'arête d'un pan est à un sommet du tour : relever les sommets du bas courbe les coins.
  geometrie.computeVertexNormals()
  return geometrie
}
