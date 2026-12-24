/**
 * NAVIGATEUR INTÉGRÉ DU CHAT — le CONTRAT partagé entre le processus principal, le pont (preload) et
 * l'interface (lot 1/5, 2026-10-29).
 *
 * Pourquoi un fichier à part : quatre lots s'appuient dessus en parallèle (IPC, panneau, commandes de
 * l'agent, élément choisi envoyé au chat). Tout ce qu'ils échangent est décrit ICI, une seule fois ;
 * le moteur vit dans `src/main/bureau/navigateur-integre.ts`, les scripts de page dans
 * `src/main/bureau/navigateur-page-script.ts`.
 *
 * Ce fichier ne dépend de rien (ni Electron, ni Node, ni React) : il est importé des deux côtés.
 */

/** Un onglet, toujours rattaché à UN fil : chaque conversation a ses propres onglets. */
export interface OngletNavigateur {
  id: string
  conversationId: string
  url: string
  titre: string
  chargement: boolean
  peutReculer: boolean
  peutAvancer: boolean
  /** Icône du site (favicon) en `data:`, lue par le processus principal ; absente tant que la page n'en donne pas. */
  icone?: string
}

/** Mode de la page active : choisir un élément (un clic), ou aucun. */
export type ModeNavigateur = 'choisir' | null

/**
 * PAS-À-PAS (maquette « 1 · Jalons · Aperçu du geste suivant », 2026-10-30) : chaque
 * geste de l'agent est noté dans un journal PAR FIL, que le panneau montre en frise de jalons ; le
 * pilotage du fil dit si ces gestes passent seuls, attendent un ordre, ou sont refusés.
 *
 * fix-ok: run-adc12547df2d-1 — pas de correctif répété : les 5 éditions de ce fichier sont les 5
 * ajouts du contrat (types, état du fil, refus, canal, API), chacun écrit une seule fois, aucun
 * après un test rouge (mesuré dans le journal du run ; 5 blocs dans le commit 261623d0).
 */
export type VerbeGesteNavigateur =
  'ouvrir' | 'lire' | 'capture' | 'clic' | 'saisir' | 'touche' | 'defiler'

/** Un geste de l'agent dans le navigateur du fil. */
export interface GesteNavigateur {
  id: string
  /** L'onglet visé ; vide quand le fil n'en avait aucun au moment du geste. */
  ongletId: string
  verbe: VerbeGesteNavigateur
  /** `lit` (lire, capture, defiler) ou `agit` (ouvrir, clic, saisir, touche). */
  nature: 'lit' | 'agit'
  /** Ce que fait le geste, en mots courants, 120 caractères au plus. */
  description: string
  /** `prochain` = en attente d'un ordre de l'utilisateur (fil en pause). */
  etat: 'fait' | 'en-cours' | 'prochain' | 'refuse'
  /** Horodatage du geste en millisecondes (epoch). */
  debut: number
}

/** `libre` : l'agent joue ses gestes ; `pause` : chacun attend un ordre ; `main` : tous refusés. */
export type PilotageNavigateur = 'libre' | 'pause' | 'main'

/** Les boutons du bandeau « l'agent pilote cet onglet ». */
export type OrdrePilotageNavigateur =
  'pause' | 'reprendre' | 'pas-suivant' | 'reprendre-la-main' | 'rendre-la-main'

/** L'état d'UN fil, poussé à l'interface à chaque changement (`surEtat`). */
export interface EtatNavigateur {
  conversationId: string
  /** Les onglets de CE fil, dans l'ordre d'ouverture. */
  onglets: OngletNavigateur[]
  ongletActif: string | null
  /** Vrai pendant qu'une action de l'agent se joue : l'interface montre le bandeau « l'agent pilote ». */
  agentPilote: boolean
  /** Mode de la page active, si ce fil est celui affiché ; `null` sinon. */
  mode: ModeNavigateur
  /** Éléments choisis dans la page que le panneau n'a pas encore repris : il les prend, la file se vide. */
  nombreElementsChoisis: number
  /** Les 20 derniers gestes de l'agent dans ce fil, tous onglets, du plus ancien au plus récent. */
  gestes: GesteNavigateur[]
  pilotage: PilotageNavigateur
}

/** Rectangle en pixels CSS de la page (ou du rendu, pour `poserCadre`). */
export interface RectNavigateur {
  x: number
  y: number
  largeur: number
  hauteur: number
}

/** Styles calculés de l'élément choisi, ce dont on a besoin pour demander un changement visuel. */
export interface StylesElementNavigateur {
  police: string
  taille: string
  couleur: string
  /** Fond EFFECTIF : le premier fond non transparent en remontant les parents. */
  fond: string
  /** Marges extérieures et retraits intérieurs, sous la forme « marge … · retrait … ». */
  marges: string
}

/** Un élément cliqué en mode Choisir, à insérer dans la saisie du chat. */
export interface ElementChoisiNavigateur {
  id: string
  url: string
  selecteur: string
  texteElement: string
  styles: StylesElementNavigateur
  /** Capture PNG de l'élément, en `data:image/png;base64,…` ; absente si la capture a échoué. */
  captureDataUrl?: string
}

/** Un élément interactif de la page, numéroté pour que l'agent puisse le viser par `ref`. */
export interface ElementInstantane {
  ref: number
  role: string
  nom: string
  /** Sans nom seulement : ses images, son adresse, le texte qui le précède, pour ne pas viser à l'aveugle. */
  indice?: string
  /** Valeur d'un champ. JAMAIS remplie pour un champ de mot de passe ou de code à usage unique. */
  valeur?: string
}

/** Ce que l'agent lit d'une page. */
export interface InstantanePage {
  url: string
  titre: string
  texte: string
  elements: ElementInstantane[]
  /** Fenêtre ou bandeau qui passe devant la page (cookies, dialogue) ; absent si la page est libre. */
  devant?: FenetreDevantPage
}

/** Ce qui recouvre la page : tant qu'elle est là, les clics destinés au fond n'arrivent pas. */
export interface FenetreDevantPage {
  nom: string
  /** Les éléments numérotés qu'elle contient, dans l'ordre de la page. */
  refs: number[]
  /** Elle contient un cadre intégré : son contenu ne se lit pas d'ici, seule une capture le montre. */
  cadreIntegre: boolean
}

export type NiveauConsole = 'info' | 'warning' | 'error' | 'debug'

export interface LigneConsole {
  ongletId: string
  niveau: NiveauConsole
  message: string
  source: string
  ligne: number
  /** Horodatage en millisecondes (epoch). */
  horodatage: number
}

/** Une requête réseau en échec : statut HTTP ≥ 400, ou erreur réseau (sans statut). */
export interface RequeteEchouee {
  ongletId: string
  url: string
  methode: string
  statut?: number
  erreur?: string
  typeRessource: string
  horodatage: number
}

export interface ReglagesNavigateur {
  /** Garder les cookies et connexions d'un lancement à l'autre (session persistante). */
  garderCookies: boolean
  /** Un lien cliqué dans le chat s'ouvre dans ce navigateur plutôt que dans celui du système. */
  ouvrirLiensDuChatIci: boolean
}

export const REGLAGES_NAVIGATEUR_PAR_DEFAUT: ReglagesNavigateur = {
  garderCookies: true,
  ouvrirLiensDuChatIci: true
}

/** Ce que l'agent vise : un élément numéroté par l'instantané, un sélecteur CSS, ou un point. */
export type CibleAgentNavigateur =
  { ref: number } | { selecteur: string } | { x: number; y: number }

/**
 * Une action de l'agent dans la page. `clic`, `saisir` et `touche` ÉCRIVENT ; `defiler` ne fait que
 * lire. `saisir` sans cible tape dans le champ actif ;
 * `remplacer` sélectionne d'abord le contenu existant. `touche` accepte « Enter », « Tab »,
 * « ArrowDown », « Control+A »…
 *
 * `saisir` avec `depuisCoffre` (le NOM d'un mot de passe du coffre lié à un site) au lieu de `texte` :
 * le processus principal lit la valeur et la tape, dans un champ secret de ce site seulement ; elle
 * ne revient jamais dans un résultat, la frise ni la surbrillance.
 */
export type ActionAgentNavigateur =
  | { type: 'clic'; cible: CibleAgentNavigateur; double?: boolean }
  | { type: 'saisir'; texte: string; cible?: CibleAgentNavigateur; remplacer?: boolean }
  | { type: 'saisir'; depuisCoffre: string; cible?: CibleAgentNavigateur; remplacer?: boolean }
  | { type: 'touche'; touche: string; cible?: CibleAgentNavigateur }
  | { type: 'defiler'; dy: number; dx?: number; cible?: CibleAgentNavigateur }

export type RefusActionNavigateur =
  | 'aucun-onglet'
  | 'cible-introuvable'
  /** Une fenêtre ou un bandeau passe devant la cible : le clic serait tombé dessus, il n'est pas parti. */
  | 'cible-recouverte'
  | 'mot-de-passe'
  | 'cadre-integre'
  | 'page-indisponible'
  /** La page a changé de site entre le repérage et l'envoi : rien n'est envoyé, l'agent relit. */
  | 'page-changee'
  /** L'utilisateur a repris la main : plus aucun geste de l'agent jusqu'à ce qu'il la rende. */
  | 'main-reprise'
  /** Fil en pause : l'utilisateur n'a libéré ce geste ni par « Pas suivant » ni par « Reprendre ». */
  | 'pause-expiree'
  /**
   * Secret du coffre non tapé : nom inconnu, aucun site lié, page sur un autre site, champ qui n'est
   * pas un mot de passe, ou `texte` donné avec `depuisCoffre`. Rien n'est tapé.
   */
  | 'secret-coffre'

/** Le compte rendu d'une action, prêt à être rendu à l'agent. */
export interface ResultatActionNavigateur {
  ok: boolean
  message: string
  refus?: RefusActionNavigateur
}

/**
 * Noms des canaux IPC. Le lot IPC les branche ; personne ne les réécrit à la main ailleurs.
 * `evenementEtat` est le seul canal du principal VERS le rendu (pousse un `EtatNavigateur`).
 */
export const CANAUX_NAVIGATEUR = {
  etat: 'navigateur:etat',
  afficherFil: 'navigateur:afficher-fil',
  ouvrir: 'navigateur:ouvrir',
  naviguer: 'navigateur:naviguer',
  reculer: 'navigateur:reculer',
  avancer: 'navigateur:avancer',
  recharger: 'navigateur:recharger',
  arreter: 'navigateur:arreter',
  activerOnglet: 'navigateur:activer-onglet',
  fermerOnglet: 'navigateur:fermer-onglet',
  poserCadre: 'navigateur:poser-cadre',
  basculerMode: 'navigateur:basculer-mode',
  prendreElementsChoisis: 'navigateur:prendre-elements-choisis',
  reglagesLire: 'navigateur:reglages-lire',
  reglagesEcrire: 'navigateur:reglages-ecrire',
  effacerDonnees: 'navigateur:effacer-donnees',
  ouvrirDansNavigateurParDefaut: 'navigateur:ouvrir-dans-navigateur-par-defaut',
  piloter: 'navigateur:piloter',
  evenementEtat: 'navigateur:evenement-etat'
} as const

export type CanalNavigateur = (typeof CANAUX_NAVIGATEUR)[keyof typeof CANAUX_NAVIGATEUR]

/**
 * L'API exposée par le preload à l'interface (`window.api.navigateur`, au choix du lot IPC).
 *
 * `afficherFil` s'ajoute à la liste demandée : `poserCadre(rect, zoom)` ne dit pas QUEL fil est à
 * l'écran, or seul l'onglet actif du fil affiché doit être visible. L'interface l'appelle quand le
 * fil affiché change (et avec `null` quand le panneau se ferme).
 */
export interface ApiNavigateur {
  etat(conversationId: string): Promise<EtatNavigateur>
  afficherFil(conversationId: string | null): Promise<void>
  /** Ouvre l'adresse dans un NOUVEL onglet du fil, qui devient actif. Rend l'id de l'onglet. */
  ouvrir(conversationId: string, url: string): Promise<string>
  /** Charge l'adresse dans cet onglet. */
  naviguer(ongletId: string, url: string): Promise<void>
  reculer(ongletId: string): Promise<void>
  avancer(ongletId: string): Promise<void>
  recharger(ongletId: string): Promise<void>
  arreter(ongletId: string): Promise<void>
  activerOnglet(ongletId: string): Promise<void>
  fermerOnglet(ongletId: string): Promise<void>
  /** Cadre du panneau en pixels CSS du rendu, et le zoom de la fenêtre ; `null` cache la page. */
  poserCadre(rect: RectNavigateur | null, zoom: number): Promise<void>
  basculerMode(mode: ModeNavigateur): Promise<void>
  /** Rend les éléments choisis du fil et vide la file : un élément n'est livré qu'une fois. */
  prendreElementsChoisis(conversationId: string): Promise<ElementChoisiNavigateur[]>
  reglages: {
    lire(): Promise<ReglagesNavigateur>
    ecrire(reglages: Partial<ReglagesNavigateur>): Promise<ReglagesNavigateur>
  }
  /** Efface cookies, stockage et cache des deux sessions du navigateur. */
  effacerDonnees(): Promise<void>
  ouvrirDansNavigateurParDefaut(url: string): Promise<void>
  /** Pause, pas suivant, reprise, main reprise ou rendue : le pilotage des gestes de l'agent du fil. */
  piloter(conversationId: string, ordre: OrdrePilotageNavigateur): Promise<void>
  /** S'abonne aux changements d'état (tous fils confondus) ; rend la fonction de désabonnement. */
  surEtat(rappel: (etat: EtatNavigateur) => void): () => void
}

/** Protocoles qu'un onglet accepte de charger. `javascript:`, `data:` et le reste sont refusés. */
const PROTOCOLES_ACCEPTES = new Set(['http:', 'https:', 'file:'])

/**
 * Transforme ce que l'utilisateur ou l'agent tape en adresse chargeable, ou `null` si elle est
 * refusée. « exemple.fr » → https ; « localhost:5173 » → http (un serveur de dev n'a pas de TLS).
 */
export function normaliserUrlNavigateur(saisie: string): string | null {
  const brut = saisie.trim()
  if (!brut) return null
  if (brut === 'about:blank') return brut
  const avecProtocole = /^[a-z][a-z0-9+.-]*:/i.test(brut) && !/^[^/:]+:\d+(\/|$)/.test(brut)
  let candidat = brut
  if (!avecProtocole) {
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(brut)
    candidat = `${local ? 'http' : 'https'}://${brut}`
  }
  try {
    const url = new URL(candidat)
    return PROTOCOLES_ACCEPTES.has(url.protocol) ? url.href : null
  } catch {
    return null
  }
}
