import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { racineSelonLePont } from './racine-selon-le-pont'
import { BarriereErreur } from './components/BarriereErreur'
import { surveillerGelsRenderer } from './gel-renderer'
import { detailDeGelPourVue, vueDominanteRecente } from './components/rendu-long'
import { appliquerThemeMode, lireThemeMode } from './theme-mode'
import { lireApparence, poserApparence, restaurerApparence } from './apparence/apparence'
import { appliquerLangue, lireLangue, transmettreLangueAuMoteur } from './langue'
import { installerCopiePropre } from './copie-propre'
import { installerAnimationsParCrans } from './animations-par-crans'
import { installerPauseHorsChamp } from './animations-hors-champ'
import { installerReposFenetre } from './repos-fenetre'
import { installerModaliteSaisie } from './modalite-saisie'
import { installerMesuresReactSansRetenue } from './mesures-react'
import { demarrerAgentsQuartier } from './quartier/agents-quartier'

/*
 * En développement, React 19.2.7 empile une mesure par composant redessiné, jamais retirée : 1,5 Go
 * de mémoire pour 140 000 mesures, puis des gels de 12 à 19 s. Rien de tel en production.
 */
if (import.meta.env.DEV) installerMesuresReactSansRetenue()

/*
 * Le mode d'affichage est posé AVANT le premier rendu : appliqué après, l'application
 * clignoterait en sombre le temps d'une image à chaque démarrage. Le fond et les panneaux d'abord : le
 * thème relit ses couleurs calculées pour les boutons de fenêtre.
 *
 * Le fichier du poste d'abord : sur un autre port que d'habitude, le stockage local est vide.
 */
await restaurerApparence()
poserApparence(lireApparence())
appliquerThemeMode(lireThemeMode())

/*
 * La langue aussi, AVANT le premier rendu : posée après, l'écran s'afficherait une image
 * en français avant de basculer. Le moteur la reçoit une fois ici — une instance neuve ou un dossier
 * de données recréé ne la connaît pas encore — puis à chaque changement dans Settings · Interface.
 */
const langueAuDemarrage = lireLangue()
appliquerLangue(langueAuDemarrage)
void transmettreLangueAuMoteur(langueAuDemarrage)

/*
 * Un Ctrl+C collé dans Gmail emportait le fond sombre de l'app, en bandes noires :
 * la copie passe désormais par un HTML sans styles, pour toute la fenêtre.
 */
installerCopiePropre()

/*
 * Les indicateurs « ça travaille » (atomes, point de la carte du fil) avancent par crans de 100 ms,
 * tous calés sur la même horloge : en continu, un seul faisait recomposer toute la fenêtre 60 fois
 * par seconde, 20 à 33 % de la carte graphique de l'utilisateur.
 */
installerAnimationsParCrans()

/*
 * Ce qui sort du champ (bulle remontée, fil masqué par le défilement) ne s'anime plus : les
 * animations fluides tournaient aussi hors de vue, 101 % d'un cœur pour la fenêtre.
 */
installerPauseHorsChamp()

/*
 * Pendant qu'on travaille dans un autre logiciel, tout ce qui bouge ici passe en économie ; le premier
 * geste ou le retour sur la fenêtre rend la pleine fluidité.
 */
installerReposFenetre()

/*
 * Le contour de focus d'un bouton ne s'allume qu'en naviguant au clavier : Chromium
 * l'allumait aussi sur un bouton cliqué dès qu'une touche partait ensuite, Maj seule comprise.
 * Posé AVANT le premier rendu, pour qu'aucun contour n'apparaisse au démarrage.
 */
installerModaliteSaisie()

/*
 * La sonde demarre AVANT le premier rendu, et pour toute la duree de la session : un gel se produit
 * quand il veut, pas quand on ouvre l'onglet Latence. Elle n'est jamais arretee — sa vie est celle
 * de la fenetre.
 */
surveillerGelsRenderer((dureeMs) => {
  const api = (
    window as unknown as {
      api?: {
        signalerGelRenderer?: (ms: number, etiquette?: string, detail?: unknown) => unknown
      }
    }
  ).api
  /*
   * On joint la vue qui a le plus rendu juste avant : sans elle, la tache longue repart sous
   * `renderer:longtask`, le nom qui portait 272 s de fenetre morte sans accuser personne.
   * Aucune vue mesuree = aucune etiquette, jamais un nom invente.
   */
  const vue = vueDominanteRecente()
  // Dominee par la liste des conversations : ses lignes redessinees et leurs declencheurs.
  const detail = detailDeGelPourVue(vue, dureeMs)
  if (detail) api?.signalerGelRenderer?.(dureeMs, vue, detail)
  else api?.signalerGelRenderer?.(dureeMs, vue)
})

/*
 * Les tanukis du poste écoutent les tours dès le démarrage, et non à la première ouverture du Quartier :
 * sinon, sous un autre décor ou tant que l'Accueil n'a pas été ouvert, le poste ne publiait rien au
 * village commun (décision du lot 1). Sans pont (navigateur ordinaire), l'appel ne fait rien.
 */
demarrerAgentsQuartier()

/*
 * Ouverte dans un navigateur ordinaire (`localhost:5173` hors d'Electron), l'interface n'a pas le pont
 * `window.api` et plantait en écran noir : elle n'est alors pas montée, un écran dit pourquoi.
 *
 * LE DERNIER FILET : ce qui tombe hors des écrans protégés par `VueMesuree` (le menu, la
 * coque, `App` lui-même) laisserait sinon la fenêtre noire, sans rien à cliquer.
 */
createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BarriereErreur zone="racine">{racineSelonLePont(window, <App />)}</BarriereErreur>
  </StrictMode>
)
