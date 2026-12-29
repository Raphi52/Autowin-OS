import { nativeImage } from 'electron'

/** Largeurs essayées tour à tour : la première qui tient est gardée, donc la plus nette possible. */
const LARGEURS = [1920, 1440, 1080]
const QUALITE_JPEG = 84

/**
 * Le JPEG le plus net de l'image qui tient sous `maxOctets`, pour la poser dans le fil
 * (`montrer_bloc`). `undefined` : format illisible par Electron, ou trop lourde même réduite.
 */
export function reduireImage(chemin: string, maxOctets: number): Buffer | undefined {
  const image = nativeImage.createFromPath(chemin)
  if (image.isEmpty()) return undefined
  const { width } = image.getSize()
  for (const largeur of LARGEURS) {
    const taillee = width > largeur ? image.resize({ width: largeur, quality: 'best' }) : image
    const jpeg = taillee.toJPEG(QUALITE_JPEG)
    if (jpeg.length > 0 && jpeg.length <= maxOctets) return jpeg
  }
  return undefined
}
