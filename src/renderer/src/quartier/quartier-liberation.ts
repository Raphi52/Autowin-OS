/**
 * RENDRE LA MÉMOIRE DU QUARTIER quand sa scène se ferme.
 *
 * DÉFAUT MESURÉ (2026-12-27, `scripts/cdp-fuite-fenetre.mjs --gestes veille`) : cinq minutes après avoir
 * quitté l'Accueil, le décor est détruit, mais ses ~330 Mo de toiles restaient occupés. Perdre la
 * référence d'une toile ne suffit pas : sa surface vit hors du tas JavaScript, et ne part qu'au prochain
 * grand ramassage, que rien ne déclenche tant que ce tas, lui, reste petit.
 *
 * Une toile ramenée à 0 × 0 et une image fermée rendent leur surface tout de suite.
 */
export function rendreLesImages(
  images: Iterable<HTMLCanvasElement | ImageBitmap | undefined>
): void {
  for (const i of images) {
    if (!i) continue
    if ('close' in i) i.close()
    else i.width = i.height = 0
  }
}

/**
 * Des planches préparées À LA DEMANDE, une fois par clé. `lire` rend null tant que la planche se prépare ;
 * un chargement en échec se retente à la demande suivante. Après `liberer`, plus rien n'est préparé par
 * `lire`, et une planche dont le chargement finit trop tard est rendue aussitôt.
 */
export interface PlanchesALaDemande<Cle, Planche> {
  lire(cle: Cle): Planche | null
  preparer(cle: Cle): Promise<Planche>
  liberer(): void
}

export function preparerALaDemande<Cle, Planche>(
  fabriquer: (cle: Cle) => Promise<Planche>,
  rendre: (planche: Planche) => void
): PlanchesALaDemande<Cle, Planche> {
  const pretes = new Map<Cle, Planche>()
  const enCours = new Map<Cle, Promise<Planche>>()
  let libere = false
  const preparer = (cle: Cle): Promise<Planche> => {
    let p = enCours.get(cle)
    if (!p) {
      p = fabriquer(cle).then((planche) => {
        if (libere) rendre(planche)
        else pretes.set(cle, planche)
        return planche
      })
      p.catch(() => enCours.delete(cle))
      enCours.set(cle, p)
    }
    return p
  }
  return {
    lire: (cle) => {
      const planche = pretes.get(cle)
      if (planche) return planche
      if (!libere) void preparer(cle)
      return null
    },
    preparer,
    liberer: () => {
      libere = true
      for (const planche of pretes.values()) rendre(planche)
      pretes.clear()
    }
  }
}
