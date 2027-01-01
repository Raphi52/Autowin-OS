import { DELAI_DE_SURVIE_MS } from './garde-reprise-plantage'

/**
 * Écart entre deux départs tant qu'une reprise tourne : une app qui meurt abandonne toutes celles
 * parties depuis moins que ce délai (`garde-reprise-plantage.ts`), et le démarrage est déjà chargé.
 */
export const ECART_DES_DEPARTS_MS = DELAI_DE_SURVIE_MS

/**
 * File des reprises automatiques.
 *
 * Chaque orchestration possède ses propres limites, mais un redémarrage peut retrouver plusieurs
 * conversations : sans cette file, toutes repartent ensemble et multiplient agents, worktrees et
 * appels providers. Une erreur ne condamne pas les reprises suivantes.
 *
 * `places` borne ce qui tourne ensemble. À une place, une reprise longue retient toutes les autres :
 * 5 h 14 le 2026-11-12, puis six travaux déjà finis derrière une seule reprise le 2026-12-25.
 */
export class StartupResumeQueue {
  private readonly attente: Array<{ fil?: string; horsPlaces: boolean; partir: () => void }> = []
  private readonly filsOccupes = new Set<string>()
  /** Tout ce qui tourne, et la part qui occupe une place. */
  private enCours = 0
  private placesPrises = 0
  private dernierDepart = 0
  private minuterie: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly places = 1) {}

  /**
   * `fil` : deux reprises du même fil ne tournent jamais ensemble, sans retenir les autres fils.
   * `horsPlaces` : un message tapé par une personne n'attend pas la fin des tours des autres fils,
   * comme hors redémarrage ; seul l'écart entre deux départs vaut pour lui. Un run dont le dernier
   * agent a fini en profite aussi (`resteSeulementALivrer`).
   */
  async enqueue(task: () => Promise<void>, fil?: string, horsPlaces = false): Promise<void> {
    await new Promise<void>((partir) => {
      this.attente.push({ fil, horsPlaces, partir })
      this.servir()
    })
    try {
      await task()
    } finally {
      this.enCours -= 1
      if (!horsPlaces) this.placesPrises -= 1
      if (fil) this.filsOccupes.delete(fil)
      this.servir()
    }
  }

  private servir(): void {
    const placeLibre = this.placesPrises < this.places
    const rang = this.attente.findIndex(
      ({ fil, horsPlaces }) => (horsPlaces || placeLibre) && (!fil || !this.filsOccupes.has(fil))
    )
    if (rang < 0) return
    const reste = this.dernierDepart + ECART_DES_DEPARTS_MS - Date.now()
    if (this.enCours > 0 && reste > 0) {
      this.minuterie ??= setTimeout(() => {
        this.minuterie = undefined
        this.servir()
      }, reste)
      return
    }
    const [{ fil, horsPlaces, partir }] = this.attente.splice(rang, 1)
    this.enCours += 1
    if (!horsPlaces) this.placesPrises += 1
    this.dernierDepart = Date.now()
    if (fil) this.filsOccupes.add(fil)
    partir()
    this.servir()
  }
}
