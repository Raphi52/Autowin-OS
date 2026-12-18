import { vi } from 'vitest'
import { ATTRIBUT_NON_RENDUS } from './chat-mesure-messages'

/**
 * UN LECTEUR QUI VOIT LE HAUT DU FIL, pour les bancs sans mise en page (happy-dom).
 *
 * Le fil se charge à la demande (fil-progressif.ts) : ses messages anciens ne se rendent que
 * lorsque l'amorce posée en haut (`AmorceDuFil`) arrive à portée du lecteur. happy-dom ne calcule
 * aucune position et son IntersectionObserver ne rappelle jamais : sans ce banc, un test ne verrait
 * que la fin du fil. Ici, chaque amorce observée est aussitôt à portée — le cas réel d'un fil court
 * qui tient à l'écran, ou d'un lecteur qui remonte jusqu'en haut. Les autres cibles gardent
 * l'observateur de happy-dom, muet : rien d'autre ne change de comportement.
 */
export function installerLecteurDuFil(): void {
  const Muet = globalThis.IntersectionObserver
  // Déjà posé (un montage par test) : ne pas empiler les sous-classes.
  if (!Muet || 'lecteurDuFil' in Muet) return
  class LecteurDuFil extends Muet {
    static readonly lecteurDuFil = true
    readonly #rappel: IntersectionObserverCallback
    #coupe = false
    constructor(rappel: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      super(rappel, options)
      this.#rappel = rappel
    }
    override observe(cible: Element): void {
      if (!cible.hasAttribute(ATTRIBUT_NON_RENDUS)) return super.observe(cible)
      setTimeout(() => {
        if (this.#coupe) return
        this.#rappel([{ isIntersecting: true, target: cible } as IntersectionObserverEntry], this)
      }, 0)
    }
    override disconnect(): void {
      this.#coupe = true
      super.disconnect()
    }
  }
  vi.stubGlobal('IntersectionObserver', LecteurDuFil)
}
