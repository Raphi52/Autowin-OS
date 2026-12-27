/**
 * LE REPOS DE LA FENÊTRE : personne ne s'en sert, l'affichage passe en économie.
 *
 * Une seule animation visible suffit à faire recomposer toute la fenêtre à chaque battement de l'écran.
 * La fluidité est voulue quand on regarde Autowin ; pendant qu'on travaille dans un autre logiciel à côté,
 * elle prend du processeur et de la carte graphique à ce logiciel, sans que personne en profite.
 *
 * UNE SEULE RÈGLE pour tout ce qui bouge (décor, ville, indicateurs, bordures) : ce module dit « au
 * repos », chacun ralentit à sa façon, et le premier geste ou le retour du focus rend tout de suite la
 * pleine cadence.
 */

/** Un autre logiciel a le focus, et la souris n'est plus passée sur Autowin depuis ce délai (ms). */
export const REPOS_SANS_FOCUS_MS = 10_000
/** La fenêtre a le focus, mais sans aucun geste depuis ce délai (ms) : assez long pour lire. */
export const REPOS_SANS_GESTE_MS = 5 * 60_000

const GESTES = ['pointermove', 'pointerdown', 'keydown', 'wheel'] as const
const CONTROLE_MS = 1_000

/** La fenêtre est-elle au repos ? `maintenant` et `dernierGeste` sur la même horloge, en ms. */
export function estAuRepos(maintenant: number, dernierGeste: number, aLeFocus: boolean): boolean {
  return maintenant - dernierGeste >= (aLeFocus ? REPOS_SANS_GESTE_MS : REPOS_SANS_FOCUS_MS)
}

let auRepos = false
const abonnes = new Set<(repos: boolean) => void>()

/** L'état du moment, lisible à chaque image. */
export function fenetreAuRepos(): boolean {
  return auRepos
}

/** Prévient à chaque entrée et sortie du repos. Rend de quoi se désabonner. */
export function abonnerAuRepos(rappel: (repos: boolean) => void): () => void {
  abonnes.add(rappel)
  return () => abonnes.delete(rappel)
}

function changer(repos: boolean): void {
  if (repos === auRepos) return
  auRepos = repos
  for (const rappel of abonnes) rappel(repos)
}

/** Installé une fois, avant le premier rendu (main.tsx). Rend de quoi se désinstaller (tests). */
export function installerReposFenetre(): () => void {
  let dernierGeste = performance.now()
  const geste = (): void => {
    dernierGeste = performance.now()
    changer(false)
  }
  // En capture : un `stopPropagation` posé plus bas ne doit pas laisser l'affichage au ralenti.
  const options = { passive: true, capture: true }
  for (const nom of GESTES) window.addEventListener(nom, geste, options)
  window.addEventListener('focus', geste)
  const minuteur = setInterval(
    () => changer(estAuRepos(performance.now(), dernierGeste, document.hasFocus())),
    CONTROLE_MS
  )
  return () => {
    clearInterval(minuteur)
    for (const nom of GESTES) window.removeEventListener(nom, geste, options)
    window.removeEventListener('focus', geste)
    changer(false)
  }
}
