import { realpathSync } from 'node:fs'
import { formeDuChemin } from '../fichiers/meme-chemin'
import { depotPrincipalSurDisque } from './depot-git'

/**
 * Des gestes qui passent un à un par clé, dans l'ordre des appels. Un geste à plusieurs clés attend que
 * toutes soient libres, puis les retient toutes : les clés se prennent ensemble, sans blocage croisé.
 */
export class FileParCle {
  private readonly derniers = new Map<string, Promise<void>>()

  passer<T>(cles: readonly string[], geste: () => Promise<T>): Promise<T> {
    const resultat = Promise.all(cles.map((cle) => this.derniers.get(cle))).then(geste)
    const fin = resultat.then(
      () => undefined,
      () => undefined
    )
    for (const cle of cles) this.derniers.set(cle, fin)
    void fin.then(() => {
      for (const cle of cles) if (this.derniers.get(cle) === fin) this.derniers.delete(cle)
    })
    return resultat
  }
}

/**
 * Les entrées dans la branche d'un projet, contrôles compris : celles des fils de chat et celles des runs.
 * Une seule file pour les deux, car chaque entrée fait avancer la branche et périmerait les contrôles en
 * cours de toutes les autres, qui se rejoueraient en entier.
 */
export const entreesParProjet = new FileParCle()

/**
 * Ce qui désigne le projet d'un dossier : son dépôt git principal. Une copie de fil partage les branches de
 * son dépôt, elle a donc la même clé ; un dossier sans git lisible se désigne lui-même.
 */
export function cleDuProjet(dossier: string): string {
  const depot = depotPrincipalSurDisque(dossier) ?? dossier
  try {
    return formeDuChemin(realpathSync.native(depot))
  } catch {
    return formeDuChemin(depot)
  }
}
