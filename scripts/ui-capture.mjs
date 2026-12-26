/**
 * Harnais de capture UI destiné aux phases BUILD/CLEAN, appelable en UNE commande depuis Bash.
 *
 * Pourquoi il existe : mesuré le 2026-08-12, le juge exigeait « une preuve UI live sur un binaire
 * packagé frais » et « la capture/CDP de l'application réelle » alors que le producteur in-app n'a
 * que Read/Grep/Glob + Bash/Edit/Write. Il réclamait donc une preuve que personne ne pouvait
 * produire. Plutôt que d'abaisser l'exigence du juge, on met la preuve à portée du producteur.
 *
 * Pourquoi PAS une extension de `autowin-cdp-proof.mjs` : celui-ci balaie les destinations
 * canoniques avec vérifications de thème sur une instance headless dédiée. Ici il faut l'inverse —
 * UNE vue, sur l'app réellement ouverte, avec un verdict machine et un code de sortie.
 *
 * CONTRAT ANTI-FAUX-VERT — la capture n'est déclarée valide QUE si, dans l'ordre :
 *   1. le CDP répond et une page Autowin existe ;
 *   2. la vue demandée est un identifiant connu de `APP_DESTINATIONS` ;
 *   3. après navigation, la destination ACTIVE est bien celle demandée ;
 *   4. la vue rend un contenu non trivial (texte + éléments au-dessus des seuils) ;
 *   5. le PNG écrit sur disque dépasse la taille d'une image vide.
 * Tout manquement rend un code de sortie non nul et un JSON qui NOMME l'étape fautive : une
 * capture d'écran noire ne peut pas se faire passer pour une preuve.
 *
 * Usage : node scripts/ui-capture.mjs --view worktree --out artifacts/preuve.png [--port 9231]
 *         [--css <fichier.css>]      injecte une feuille de style d'une COPIE DE TRAVAIL par-dessus
 *                                    celle du depot : sans elle, un agent en worktree ne peut rien
 *                                    prouver visuellement (l'app sert le depot, pas sa copie). Le
 *                                    JSON porte alors `cssInjecte` — la capture le DIT.
 *         [--code-dev] [--renderer-url <url>] L'INSTANCE CACHEE LANCE LE CODE EN COURS (2026-09-26) :
 *                                    electron.exe du depot + interface servie par le serveur de dev
 *                                    (trouve seul : ELECTRON_RENDERER_URL, puis la fenetre de dev
 *                                    ouverte ; `--renderer-url` l'impose). Sans cette option,
 *                                    l'instance cachee lance le binaire EMPAQUETE (dist/win-unpacked)
 *                                    et montre l'interface du dernier empaquetage. Le JSON porte
 *                                    toujours `interfaceCapturee` (code-dev | code-construit |
 *                                    application-empaquetee). Depuis une COPIE DE TRAVAIL d'agent,
 *                                    `--code-dev` la reconstruit puis lance SES fichiers (code-construit) ;
 *                                    `--code-dev` sur une page non servie par le dev = echec nomme,
 *                                    et l'enrobage sort en 7 si aucun serveur de dev n'est joignable.
 *         PAR DEFAUT (depuis le 2026-09-13) : instance cachee, ecran intact. `--instance-dediee` reste
 *         accepte (sans effet). `--fenetre-reelle` ou `--port <n>` pilotent la fenetre ouverte.
 *         [--instance-dediee] [--instance-id <id>] PREND LA PREUVE SANS TOUCHER A L'ECRAN : la
 *                                    capture se fait sur une instance cachee demarree puis arretee
 *                                    pour l'occasion (scripts/avec-instance-headless.mjs), profil
 *                                    dedie, aucun vol de focus, aucun reste ouvert derriere.
 *         [--scroll <selecteur CSS>] AMENE la cible dans le cadre avant de declencher (une vue
 *                                    longue cache sa moitie basse : la capture serait verte et
 *                                    montrerait autre chose). La cible est ATTENDUE 20 s apres le
 *                                    clic (vue qui charge ses donnees) ; absente = echec nomme, code 9.
 *                                    Dans le chat, un vrai coup de molette precede le cadrage (le
 *                                    fil se recolle en bas sans geste du lecteur). La cible est
 *                                    REMESUREE au moment de la photo (`cadrage`) : hors du cadre =
 *                                    `scroll-cible-hors-cadre`, code 5 (conv-1014).
 *         [--conversation <id>] [--donnees <racine>] OUVRE CETTE CONVERSATION dans l'instance
 *                                    cachee (avec --view chat) : elle y est COPIEE avant le demarrage
 *                                    depuis <racine> (defaut .autowin-data/autowin-os) — stockage,
 *                                    trace, activite, runs ; jamais turn-journals ni run-state, qui
 *                                    feraient reprendre un tour ou relancer un run —, ouverte, VERIFIEE
 *                                    ouverte (code 10 sinon), puis la copie est retiree apres capture.
 *         [--collegue [demande]]     POSE UN FAUX COLLEGUE dans l'instance cachee (semer-collegue.mjs) :
 *                                    son menu au-dessus de la recherche, sa liste et ses fils, sans
 *                                    toucher au vrai partage. Son fil ouvert : `--attendre
 *                                    '[data-testid="chat-collegues"]' --click '[data-testid="chat-collegues"]
 *                                    >> [data-testid="chat-collegue-camille.martin"] >> .conv-pick'`.
 *                                    `demande` : il attend en plus mon accord, en tete de la liste.
 *                                    Refuse dans la fenetre reelle (code 10).
 *         [--comptes]                POSE PLUSIEURS COMPTES Claude et ChatGPT dans l'instance cachee
 *                                    (semer-comptes.mjs), avec leurs jauges d'essai. Le compte actif de
 *                                    chaque service, relu sur le disque apres les clics, sort sur la
 *                                    ligne « comptes actifs » : la preuve d'une bascule. Refuse dans la
 *                                    fenetre reelle (code 10).
 *         [--fils-multiples]         POSE QUATORZE FILS D'ESSAI et leurs traces dans l'instance cachee
 *                                    (semer-fils-multiples.mjs) : un en cours, un en echec, un refuse. Pour
 *                                    un ecran qui en reunit plusieurs (Observatory, listes). Incompatible
 *                                    avec --conversation ; refuse dans la fenetre reelle (code 10).
 *         [--stockage-local <fichier.json>] avec --conversation : SEME ces cles localStorage
 *                                    ({ cle: valeur }) dans l'instance cachee puis recharge — pour un
 *                                    affichage memorise cote interface (detail du contexte, jauge).
 *                                    Jamais dans la fenetre reelle (code 10).
 *                                    Refusee dans la fenetre reelle. Voir semer-conversation.mjs.
 *         [--tour <turnId>]          choisit la demande affichee par le graphe (liste deroulante
 *                                    `[data-execution-turn-select]`), APRES les --click ; un tour
 *                                    absent de la liste est un echec nomme (code 9).
 *         [--choisir <selecteur> --valeur <v>] la meme chose pour N'IMPORTE QUELLE liste <select>
 *                                    (conv-981 : le cercle du changement de theme part du `change`
 *                                    de la liste de Settings · Interface, qu'aucun clic ne declenche).
 *                                    Liste ou valeur absente = echec nomme (code 9).
 *         [--click <selecteur CSS>]  ouvre ce que la vue seule ne montre pas (popover, menu,
 *                                    onglet) AVANT de capturer. Le clic doit avoir un EFFET :
 *                                    un declencheur absent ou inerte est un echec nomme, jamais
 *                                    une capture silencieuse de la vue fermee.
 *                                    Prefixes d'etape (conv-1038) : `alt:<sel>` = Alt+clic,
 *                                    `selection:<sel>` = selectionne le texte de la cible puis
 *                                    relache la souris (barre « repondre a un passage »).
 *                                    `point:<sel>` (conv-1130) = clic AVEC la position de la souris,
 *                                    au centre de la cible (un geste qui lit clientX/clientY).
 *                                    `alt-souris:<sel>` (conv-1338) = VRAI clic de souris, Alt tenu :
 *                                    `alt:` est simule, il atteint meme un bouton grise, ou une vraie
 *                                    souris ne produit aucun `click`. Le geste amene au chat.
 *                                    `saisie:<texte>` (conv-1338) = pose ce texte dans le premier
 *                                    `textarea` AU MILIEU de la chaine : `--taper` joue apres les
 *                                    clics, donc rien ne pouvait cliquer ce que la frappe ouvre.
 *                                    `attendre:<selecteur>` = 20 s au plus pour qu'un element existe AU
 *                                    MILIEU de la chaine : une popup qui charge sa liste apres le clic
 *                                    qui l'ouvre n'a pas encore la ligne que l'etape suivante vise.
 *                                    `souris:<x>,<y>` = VRAIE souris posee a ce point de page, sans
 *                                    clic : le survol d'une scene dessinee (toile de l'Accueil).
 *                                    Le Quartier se charge APRES la vue : un seul geste tombe avant
 *                                    lui (clic-sans-effet) ; repeter l'etape (`>>`) sur quelques s.
 *         [--state attention|occupe|atterrissage-reussi|atterrissage-echec|arrivee]
 *         [--state-selector <sel>] force un etat DOM (defaut
 *                                    `.chat-mosaic-window`) que la navigation seule ne produit pas.
 *                                    Zero element touche = echec nomme (code 7).
 *         [--largeur <px>] [--hauteur <px>] emule une fenetre de cette taille (defaut hauteur =
 *                                    largeur x 9/16) : l'instance cachee s'ouvre en 900 x 670, ou
 *                                    les vues larges (chat en colonnes) ne se voient pas.
 *         [--largeurs <px,px,...> --mesurer <selecteur>] REJOUE un element a plusieurs largeurs de
 *                                    fenetre, sans relancer l'app : une photo par largeur
 *                                    (`<out>-<largeur>.png`) et le releve `largeurs` (nombre de
 *                                    rangees, debordement, textes coupes). Passe a la ligne ou
 *                                    deborde = echec nomme (code 5). Voir ui-capture-largeurs.mjs.
 *         [--attendre <selecteur CSS>] ATTEND (20 s max) qu'un element de la vue CHARGEE existe
 *                                    avant de declencher, mesurer et capturer. Delai depasse =
 *                                    echec nomme, code 9.
 *                                    SANS option, la photo attend aussi (10 s max) la fin du fondu
 *                                    entre deux vues (`vue-en-transition` sur <html>) ; fondu encore
 *                                    en cours = `capture-pendant-le-fondu`, code 5. Le JSON porte
 *                                    `enTransition` et `fonduAttendu`.
 *         [--retraits]               MESURE le retrait horizontal du contenu dans le cadre de page
 *                                    (`.view-page` de la vue active) : distance entre le bord du
 *                                    cadre et le bloc peint (fond ou bord visible) le plus a gauche,
 *                                    puis le plus a droite, avec l'element temoin. Le JSON porte
 *                                    `retraits` ; aucune vue a cadre active = `retraits: null`.
 *         [--motion <selecteur CSS>] [--reduced-motion | --full-motion] PROUVE QUE CA BOUGE. Capture N frames de chaque occurrence du
 *                                    selecteur, a sa taille de rendu REELLE, et rend la fraction de
 *                                    pixels qui change entre frames. Un element immobile est un
 *                                    echec nomme. Options : --frames (defaut 4), --interval ms
 *                                    (defaut 220). La planche de contact ecrite dans --out agrandit
 *                                    les vignettes pour l'oeil ; le DIFF, lui, est mesure au rendu
 *                                    vrai (scale 1) — un agrandi ressusciterait un detail
 *                                    sous-pixel et rendrait « ca bouge » sur un ecran ou l'humain
 *                                    ne voit rien.
 *         [--taper <texte>] [--champ <selecteur>] SAISIT ce texte (apres les --click) dans le champ
 *                                    (defaut : premier `textarea`) : ce qui ne s'ouvre qu'a la
 *                                    frappe (palette `/`). Champ absent = code 9. Valeur rendue
 *                                    a la fin.
 *         [--clic-page <selecteur | texte:libelle>] [--page <selecteur>] [--saisie-attendue <t>]
 *                                    CLIQUE DANS UNE PAGE INTERACTIVE du fil (bloc ```html-interactif,
 *                                    conv-1304) : cible cherchee DANS son cadre isole, amenee a
 *                                    l'ecran, puis VRAI clic de souris (activation utilisateur
 *                                    comprise). Rapport `clicPage` : libelle, point, saisie et
 *                                    messages de l'utilisateur avant/apres. Cible absente = code 9 ;
 *                                    point masque, saisie differente de --saisie-attendue ou message
 *                                    parti = echec nomme (code 5). Saisie rendue a la fin.
 *                                    Voir scripts/ui-capture-clic-page.mjs.
 *         [--ralenti <1..20>]        avec --motion : ralentit l'horloge des animations AVANT le
 *                                    declencheur (defaut x10 avec --click, --taper ou --state,
 *                                    x1 sinon ; 1 = coupe).
 *                                    Une ouverture de 130 ms finit sinon avant la premiere image.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, parse, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bailDeviceMetricsOverride } from './cdp-device-metrics.mjs'
import {
  CADRE_DE_PAGE,
  MESSAGES_UTILISATEUR,
  clicDansLaPage,
  decalagePourVoir,
  echecsDuClicPage,
  pointDuClic,
  scriptCibleDansLaPage
} from './ui-capture-clic-page.mjs'
import { lireLargeurs, scriptMesure, verdictLargeurs } from './ui-capture-largeurs.mjs'
import { cheminDevToolsPort, racineDepot } from './racine-depot.mjs'
import { retirerCollegue, semerCollegue } from './semer-collegue.mjs'
import { comptesActifs, retirerComptes, semerComptes } from './semer-comptes.mjs'
import { retirerFilsMultiples, semerFilsMultiples } from './semer-fils-multiples.mjs'
import {
  estIdDeConversation,
  racineDonneesInstance,
  retirerSemence,
  semerConversation
} from './semer-conversation.mjs'
import { noterCapture } from './bureau-cache-registre.mjs'

/** Vrai quand ce fichier est LANCE en CLI, faux quand un test l'importe pour ses fonctions pures. */
const lanceEnCli = Boolean(process.argv[1] && process.argv[1].endsWith('ui-capture.mjs'))

/** Identifiants réels du catalogue applicatif (src/shared/navigation.ts). */
export const VUES_CONNUES = [
  // 'accueil' MANQUAIT alors que c'est la premiere vue du catalogue (src/shared/navigation.ts:2) :
  // aucune preuve visuelle de la page d'accueil n'etait donc capturable.
  'accueil',
  'chat',
  'tests',
  'workflows',
  'knowledge',
  'observatory',
  'agents-distants',
  'task-manager',
  'worktree',
  // Carte des besoins (conv-1089) — `ui-capture.vues.test.mjs` garde cette liste égale au catalogue.
  'besoins',
  'settings'
]

/** Alias tolérés : le pluriel et l'ancien nom traînent dans les scripts et la documentation. */
const ALIAS = {
  worktrees: 'worktree',
  'agent-studio': 'workflows',
  'agent studio': 'workflows',
  workflow: 'workflows',
  home: 'accueil'
}

export const resoudreVue = (valeur) => {
  const brut = String(valeur ?? '')
    .trim()
    .toLowerCase()
  const canonique = ALIAS[brut] ?? brut
  return VUES_CONNUES.includes(canonique) ? canonique : undefined
}

/** Seuils au-dessus desquels une vue est considérée comme ayant réellement rendu. */
/**
 * VUE A RESTAURER — le harnais pilote la fenetre REELLE de l'utilisateur (il clique son propre
 * bouton de navigation, ligne ~411). Mesure du 2026-09-02 : une phase terrain a ainsi deplace
 * l'utilisateur DEUX FOIS sur Knowledge pendant qu'il travaillait, sans jamais le ramener. Une
 * preuve visuelle ne doit pas laisser l'app ailleurs qu'ou elle etait.
 * Rend la destination a re-cliquer, ou `undefined` quand il n'y a rien a defaire (deja sur la vue
 * demandee, destination inconnue, ou mesure absente : on ne clique jamais au hasard).
 */
export const vueARestaurer = ({ vueAvant, vueDemandee } = {}) => {
  const avant = String(vueAvant ?? '').trim()
  if (!avant || !VUES_CONNUES.includes(avant)) return undefined
  return avant === vueDemandee ? undefined : avant
}

export const SEUILS = {
  texte: 40,
  elements: 12,
  octetsPng: 8 * 1024,
  /**
   * Fraction de pixels devant changer entre deux frames pour qu'un element soit dit MOBILE.
   *
   * Le cas mesure separe franchement : une orbite qui tourne deplace ~20 % des pixels de sa boite,
   * un rendu fige en deplace 0. Le seuil est place bas — assez pour accepter une rotation lente,
   * assez haut pour ne pas prendre le bruit d'anticrenelage d'un rendu identique pour du mouvement.
   */
  mouvement: 0.004
}

/**
 * Verdict PUR de mouvement, par OCCURRENCE.
 *
 * Chaque occurrence porte sa taille de rendu REELLE et les fractions de pixels ayant change entre
 * frames consecutives. Le verdict accuse l'occurrence fautive nommement : une moyenne, ou un « au
 * moins une bouge », rendrait vert le defaut exact rapporte le 2026-08-28 — le rail tourne, la
 * pastille de la sidebar est morte.
 *
 * L'ordre des gardes n'est pas cosmetique. Une occurrence de taille nulle est INVISIBLE, pas
 * immobile : l'accuser aussi d'immobilite enverrait corriger l'animation d'un element qui n'est
 * meme pas affiche.
 */
export const verdictMouvement = ({ selecteur, occurrences }) => {
  const liste = occurrences ?? []
  if (liste.length === 0) return { ok: false, echecs: [`selecteur-sans-occurrence(${selecteur})`] }
  const echecs = []
  liste.forEach((occurrence, index) => {
    const nom = `${selecteur}#${index + 1}`
    const largeur = occurrence.largeur ?? 0
    const hauteur = occurrence.hauteur ?? 0
    const taille = `${largeur}x${hauteur}`
    if (largeur < 1 || hauteur < 1) {
      echecs.push(`occurrence-invisible(${nom}, ${taille})`)
      return
    }
    // HORS DE LA FENETRE : non photographiee, donc non mesuree — ni immobile, ni a court d'images.
    // La photographier faisait expirer TOUT le releve (Chrome ne rend pas une zone hors fenetre),
    // et un selecteur qui vise aussi les tours plus anciens d'un fil en a toujours.
    if (occurrence.horsChamp) {
      echecs.push(`occurrence-hors-champ(${nom}, ${taille})`)
      return
    }
    const ratios = occurrence.ratios ?? []
    if (ratios.length === 0) {
      // Une seule frame ne prouve rien : sans deuxieme instant, « immobile » et « pas mesure » sont
      // le meme JSON. On les separe.
      echecs.push(`frames-insuffisantes(${nom})`)
      return
    }
    const max = Math.max(...ratios)
    if (max < SEUILS.mouvement) echecs.push(`mouvement-absent(${nom}, ${taille}, max=${max})`)
  })
  return { ok: echecs.length === 0, echecs }
}

/**
 * L'accuse de reception d'une image du flux (`Page.startScreencast`), ou null. Pure.
 *
 * Mesure du 2026-10-15 (conv-981) : la fenetre de l'instance cachee n'est jamais affichee
 * (`presentAutomationWindow` rend false en mode test cache) ; elle dessine ~2 images/s, les
 * animations avancent par a-coups et une capture sur deux attend une image qui ne vient pas
 * (`Page.captureScreenshot expire`). Un flux d'images ouvert la fait dessiner a ~33 images/s.
 * Chromium n'envoie l'image suivante qu'apres l'accuse de la precedente.
 */
export const accuseDImage = (message) =>
  message?.method === 'Page.screencastFrame'
    ? { method: 'Page.screencastFrameAck', params: { sessionId: message.params?.sessionId } }
    : null

/**
 * Ce que `--taper <texte> [--champ <selecteur>]` demande de saisir, ou null. Pure.
 *
 * Certains affichages ne s'ouvrent qu'a la FRAPPE (la palette `/` du composer, conv-981) : aucun
 * `--click` ne les montre. Le champ par defaut est le premier `textarea` de la page.
 */
/**
 * LE GESTE D'UNE ETAPE de la chaine `--click` (conv-1038, 2026-10-21). `element.click()` ne savait
 * ni tenir Alt ni selectionner : la barre posee sur un passage selectionne et l'Alt+clic
 * « C'est quoi ca ? » du chat ne se prouvaient sur aucune capture. Seuls les prefixes EXACTS
 * `alt:` et `selection:` changent le geste : un `:` de pseudo-classe (`button:not(...)`) reste un
 * selecteur de clic ordinaire.
 */
export const gesteDeLEtape = (etape) => {
  const prefixe = /^(alt-souris|alt|selection|survol|point|saisie|souris|attendre):\s*(.+)$/u.exec(
    etape.trim()
  )
  if (!prefixe) return { geste: 'clic', selecteur: etape.trim() }
  const geste = {
    'alt-souris': 'alt-souris',
    alt: 'alt-clic',
    selection: 'selection',
    survol: 'survol',
    point: 'point',
    saisie: 'saisie',
    souris: 'souris',
    attendre: 'attendre'
  }[prefixe[1]]
  return { geste, selecteur: prefixe[2].trim() }
}

/**
 * LA VUE QU'OUVRE UNE CHAINE --click (conv-1105, 2026-10-22). Pure. `--conversation` exige
 * `--view chat` : l'Observatory d'une conversation copiee ne s'atteint qu'en cliquant `nav-observatory`.
 * Le verdict comparait pourtant la vue active a `--view` et rendait `navigation-non-appliquee` sur une
 * photo qui montrait bien la vue cliquee. La vue attendue est celle du DERNIER bouton de navigation
 * CLIQUE (un survol ne navigue pas) ; un bouton hors catalogue ou aucun = `vue`, comme avant.
 */
export const vueAttendueApresClics = (vue, declencheur) => {
  if (!declencheur) return vue
  let attendue = vue
  const etapes = declencheur
    .split('>>')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const etape of etapes) {
    const { geste, selecteur } = gesteDeLEtape(etape)
    if (geste === 'alt-souris') attendue = 'chat'
    if (geste !== 'clic' && geste !== 'alt-clic') continue
    const id = /^\[data-testid=(["']?)nav-([a-z-]+)\1\]$/u.exec(selecteur)?.[2]
    if (id && VUES_CONNUES.includes(id)) attendue = id
  }
  return attendue
}

/** Le centre de la cible, en pixels de page ; `null` si elle n'existe pas. */
export const scriptDuPoint = (selecteur) => `(() => {
  const cible = document.querySelector(${JSON.stringify(selecteur)})
  if (!cible) return null
  const r = cible.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
})()`

/**
 * Le point de `souris:<x>,<y>`, en pixels de page, ou `null` s'il ne se lit pas. Pure. Une scene
 * dessinee dans une toile (le Quartier de l'Accueil) n'a aucun element a viser : son survol ne se
 * prouve qu'en posant la vraie souris a un point lu sur une premiere capture.
 */
export const pointDeLaSouris = (texte) => {
  const m = /^(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)$/u.exec(texte.trim())
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null
}

/** Les ordres d'un vrai clic gauche, Alt tenu (`modifiers: 1` dans le pilotage du navigateur). */
export const clicAltSouris = ({ x, y }) => [
  { type: 'mouseMoved', x, y, modifiers: 1 },
  { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers: 1 },
  { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1, modifiers: 1 }
]

/** Le script joue dans la page pour ce geste ; il rend `true` si la cible existe. */
export const scriptDuGeste = ({ geste, selecteur }) => {
  const cible = `const cible = document.querySelector(${JSON.stringify(selecteur)})`
  if (geste === 'alt-clic')
    return `(() => {
        ${cible}
        cible?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, altKey: true }))
        return Boolean(cible)
      })()`
  if (geste === 'selection')
    return `(() => {
        ${cible}
        if (!cible) return false
        const plage = document.createRange()
        plage.selectNodeContents(cible)
        const selection = window.getSelection()
        selection.removeAllRanges()
        selection.addRange(plage)
        cible.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
        return true
      })()`
  // SURVOL + FOCUS, sans clic (conv-1059) : ce que fait une vraie souris sur un élément. React lit
  // `mouseover` pour onMouseEnter et `focusin` pour onFocus ; `element.click()` ne fait ni l'un ni
  // l'autre, donc un détail ouvert au survol n'apparaissait sur aucune capture.
  if (geste === 'survol')
    return `(() => {
        ${cible}
        if (!cible) return false
        cible.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }))
        cible.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        cible.focus()
        return true
      })()`
  // fix-ok: conv-1338 — `selecteur` porte ici le texte a saisir. Le setter natif : React compare au
  // dernier `value` connu, une affectation directe serait ignoree.
  if (geste === 'saisie')
    return `(() => {
        const champ = document.querySelector('textarea')
        if (!champ) return false
        champ.focus()
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(champ, ${JSON.stringify(selecteur)})
        champ.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`
  // CLIC AU POINT (conv-1130) : `element.click()` part avec clientX = clientY = 0. Un clic qui lit
  // la position (la colonne cliquée de la rivière du Board) ne se prouvait donc sur aucune capture.
  if (geste === 'point')
    return `(() => {
        ${cible}
        if (!cible) return false
        const r = cible.getBoundingClientRect()
        const init = { bubbles: true, cancelable: true, button: 0, pointerId: 1,
          clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }
        cible.dispatchEvent(new PointerEvent('pointerdown', init))
        cible.dispatchEvent(new PointerEvent('pointerup', init))
        cible.dispatchEvent(new MouseEvent('click', init))
        return true
      })()`
  return `(() => {
        ${cible}
        cible?.click()
        return Boolean(cible)
      })()`
}

/**
 * La chaîne de clics, TOUTES occurrences de `--click` comprises, jointes par ` >> `. Pure.
 * Avant (conv-1530, 2026-11-04), seule la première était lue et la suivante ignorée sans erreur :
 * `--click <menu> --click <onglet>` capturait le menu sur son onglet par défaut, en vert.
 */
export const chaineDeClics = (argv) => {
  const etapes = argv.flatMap((mot, i) => {
    const valeur = argv[i + 1]
    return mot === '--click' && typeof valeur === 'string' && valeur && !valeur.startsWith('--')
      ? [valeur]
      : []
  })
  return etapes.length > 0 ? etapes.join(' >> ') : undefined
}

export const saisieDemandee = (argv) => {
  const i = argv.indexOf('--taper')
  const texte = i >= 0 ? argv[i + 1] : undefined
  if (typeof texte !== 'string' || texte.startsWith('--')) return null
  const j = argv.indexOf('--champ')
  const champ = j >= 0 && argv[j + 1] && !argv[j + 1].startsWith('--') ? argv[j + 1] : 'textarea'
  return { champ, texte }
}

/**
 * Vitesse de l'horloge des animations pendant une mesure de mouvement. Pure.
 *
 * Une animation d'OUVERTURE (menu de 130 ms) est finie avant la premiere image : le clic est suivi
 * de 600 ms d'attente, et chaque capture prend ~1 s dans l'instance cachee. Apres un `--click`, on
 * ralentit donc 10 fois (`Animation.setPlaybackRate`) AVANT le clic. Ralentir ne fabrique aucun
 * mouvement : un element immobile reste a 0, et un mouvement lent donne des ecarts PLUS petits entre
 * images — l'outil devient plus severe, pas plus laxiste. `--ralenti <n>` (1 a 20) regle le facteur,
 * `--ralenti 1` le coupe. Une saisie (`--taper`) ou un etat force (`--state`) declenchent comme un
 * clic : la palette `/` s'ouvre a la frappe, le reflet du verdict a l'apparition de son attribut.
 * Sans declencheur, une boucle se mesure a sa vitesse reelle.
 */
export const tauxDeLectureDuMouvement = (argv) => {
  if (!argv.includes('--motion')) return 1
  const i = argv.indexOf('--ralenti')
  const demande = i >= 0 ? Number(argv[i + 1]) : NaN
  const facteur = Number.isFinite(demande)
    ? Math.min(20, Math.max(1, demande))
    : argv.includes('--click') ||
        argv.includes('--taper') ||
        argv.includes('--state') ||
        argv.includes('--choisir')
      ? 10
      : 1
  return 1 / facteur
}

/** Classes que src/renderer/src/transition-de-vue.ts pose sur <html> le temps d'un fondu anime. */
export const CLASSES_DE_FONDU = ['vue-en-transition', 'theme-en-transition']

/**
 * Attend que `lireEnTransition()` (une lecture de la page) rende faux, `delaiMs` au plus. Rend
 * `{ enTransition, attendu }` : `enTransition` vrai = le fondu jouait encore au bout du delai (la photo
 * sera refusee par `verdictCapture`), `attendu` vrai = au moins une lecture l'a trouve en cours.
 */
export async function attendreFinDeTransition(
  lireEnTransition,
  { delaiMs = 10_000, pasMs = 100 } = {}
) {
  const debut = Date.now()
  let attendu = false
  for (;;) {
    const enTransition = Boolean(await lireEnTransition())
    if (!enTransition) return { enTransition, attendu }
    attendu = true
    if (Date.now() - debut >= delaiMs) return { enTransition, attendu }
    await new Promise((r) => setTimeout(r, pasMs))
  }
}

/**
 * Attend qu'un element existe (`present()` lit la page), `delaiMs` au plus ; rend vrai s'il est la.
 * Partage par `--attendre` (avant le clic) et `--scroll` (apres) : une vue qui rend son contenu une
 * fois ses donnees lues APRES le clic (Settings > Providers) n'a pas encore sa cible a cet instant.
 */
export async function attendreElement(
  present,
  {
    delaiMs = 20_000,
    pasMs = 250,
    maintenant = Date.now,
    dormir = (ms) => new Promise((r) => setTimeout(r, ms))
  } = {}
) {
  const debut = maintenant()
  for (;;) {
    if (await present()) return true
    if (maintenant() - debut >= delaiMs) return false
    await dormir(pasMs)
  }
}

/**
 * La cible de `--scroll` est-elle VRAIMENT dans le cadre ? Pure. `cadrage` est mesure dans la page
 * (voir `MESURE_CADRAGE`) : hauteur de la cible, sa partie visible (fenetre ET conteneurs qui la
 * rognent), et la hauteur de la zone visible ou elle vit (le fil du chat, pas toute la fenetre).
 *
 * Une cible qui tient dans la zone doit y etre ENTIERE ; une cible plus haute qu'elle doit la
 * REMPLIR. Pourquoi si strict (conv-1014, 2026-10-16) : la capture verte du chat montrait le bas du
 * fil ; une regle laxiste (« quelques pixels visibles ») aurait accepte la meme photo.
 */
export const cibleDansLeCadre = (cadrage) => {
  if (!cadrage) return false
  const { hauteur, hauteurVisible, largeurVisible, hauteurCadre } = cadrage
  if (!(hauteurVisible > 0) || !(largeurVisible > 0)) return false
  // 1 px de tolerance : les bords fractionnaires arrondis par le navigateur.
  return hauteurVisible + 1 >= Math.min(hauteur, hauteurCadre)
}

/**
 * Faut-il un VRAI coup de molette avant `scrollIntoView` ? Pure. Seulement dans le chat : son fil se
 * recolle en bas tant que le lecteur n'a fait aucun geste (ChatView, `gesteLecteurRef`), et un
 * defilement programmatique n'en est pas un. Ailleurs la molette n'est pas neutre (elle zoome les
 * graphes) : on ne l'envoie pas.
 */
export const moletteAvantDefilement = (vue) => vue === 'chat'

/**
 * Mesure du cadrage de la cible, evaluee DANS la page. `__SELECTEUR__` est remplace par le selecteur
 * en JSON. Chaque ancetre qui rogne (overflow non visible) reduit la zone visible : la cible peut
 * etre dans la fenetre et pourtant cachee sous le bord du fil.
 */
const MESURE_CADRAGE = `(() => {
  const cible = document.querySelector(__SELECTEUR__)
  if (!cible) return null
  const r = cible.getBoundingClientRect()
  let haut = 0, bas = innerHeight, gauche = 0, droite = innerWidth
  for (let a = cible.parentElement; a && a !== document.documentElement; a = a.parentElement) {
    const st = getComputedStyle(a)
    if (st.overflowY === 'visible' && st.overflowX === 'visible') continue
    const ra = a.getBoundingClientRect()
    haut = Math.max(haut, ra.top); bas = Math.min(bas, ra.bottom)
    gauche = Math.max(gauche, ra.left); droite = Math.min(droite, ra.right)
  }
  const arrondi = (v) => Math.round(Math.max(0, v))
  return {
    hauteur: arrondi(r.height),
    hauteurVisible: arrondi(Math.min(r.bottom, bas) - Math.max(r.top, haut)),
    largeurVisible: arrondi(Math.min(r.right, droite) - Math.max(r.left, gauche)),
    hauteurCadre: arrondi(bas - haut)
  }
})()`

/**
 * Verdict PUR à partir des mesures — testable sans app. Rend `ok:false` ET l'étape fautive, jamais
 * un booléen nu : un échec doit dire OÙ il a eu lieu.
 */
export const verdictCapture = (mesures) => {
  const echecs = []
  if (!mesures.vue) echecs.push('vue-inconnue')
  // `--code-dev` promet le code EN COURS : une page servie depuis des fichiers construits montrerait
  // l'interface d'un ancien empaquetage en se disant a jour.
  if (mesures.codeDevExige && !SOURCES_CODE_EN_COURS.includes(mesures.interfaceCapturee?.source)) {
    echecs.push(`code-dev-non-servi(${mesures.interfaceCapturee?.source ?? 'inconnue'})`)
  }
  // La vue attendue est celle qu'a ouverte la chaine --click quand elle navigue (conv-1105).
  const vueAttendue = mesures.vueAttendue ?? mesures.vue
  if (mesures.destinationActive && vueAttendue && mesures.destinationActive !== vueAttendue) {
    echecs.push(`navigation-non-appliquee(${mesures.destinationActive})`)
  }
  // Photo prise pendant le fondu d'une vue a l'autre (2026-10-16, ninja-chat.png : « Accueil » encore
  // selectionne, chat a moitie transparent, verdict vert). `main` attend la fin du fondu avant la photo ;
  // s'il dure au-dela du delai, la photo ne montre pas la vue demandee : echec nomme.
  if (mesures.enTransition) echecs.push('capture-pendant-le-fondu')
  if ((mesures.longueurTexte ?? 0) < SEUILS.texte) echecs.push('vue-vide-texte')
  if ((mesures.elements ?? 0) < SEUILS.elements) echecs.push('vue-vide-elements')
  if (mesures.declencheur) {
    // Un declencheur introuvable ne doit JAMAIS se solder par une capture de la vue fermee : la
    // preuve montrerait autre chose que ce qu'elle affirme, et le juge la croirait.
    // LE DELTA SE LIT AUSSI SUR CE QUI EST DESSINÉ (conv-1211, 2026-10-28). Un <details> (menu
    // « Projets » du Board) garde sa liste dans la page même fermé : le nombre d'éléments ne bouge
    // pas quand il s'ouvre, et le menu ouvert sur l'image était déclaré « clic-sans-effet ». Quand
    // le total est inchangé, le compte des éléments VISIBLES décide, avec la même règle de sens.
    const deltaTotal = (mesures.elements ?? 0) - (mesures.elementsAvantClic ?? 0)
    const deltaVisible =
      mesures.elementsVisibles !== undefined && mesures.elementsVisiblesAvantClic !== undefined
        ? mesures.elementsVisibles - mesures.elementsVisiblesAvantClic
        : 0
    const delta = deltaTotal !== 0 ? deltaTotal : deltaVisible
    if (!mesures.declencheurTrouve) {
      echecs.push(`declencheur-absent(${mesures.declencheur})`)
    } else if (delta === 0) {
      // Le declencheur existe, le clic part, et rien ne s'ouvre — deja ouvert, clic absorbe,
      // handler non pose. Sans cette garde le verdict dirait « prouve » sur une vue inchangee.
      // Le DELTA est ce qui rend le clic falsifiable ; « j'ai clique » ne l'est pas.
      // fix-ok: cause mesurée 2026-10-02 — la garde exigeait une HAUSSE (>=) ; un onglet REMPLACE la
      // vue (Budget : 521 -> 354 elements, panneau visible) et etait refuse. Delta nul = inerte ; une
      // baisse n'est recevable qu'avec une cible --scroll retrouvee apres le clic (garde suivante).
      echecs.push(`clic-sans-effet(${mesures.declencheur})`)
    } else if (delta < 0 && !mesures.defilementVers) {
      // Une BAISSE peut etre un onglet qui remplace la vue... ou un menu qui se FERME, une vue qui
      // casse. Elle n'est recevable que si `--scroll` a retrouve la cible nommee APRES le clic
      // (absente => exit 9 avant ce verdict). Objection du juge du 2026-10-02.
      echecs.push(`clic-reduit-vue-sans-cible(${mesures.declencheur})`)
    }
  }
  // --scroll promet la cible SUR LA PHOTO : mesuree au moment de la prise, pas supposee (conv-1014).
  if (mesures.defilementVers && !cibleDansLeCadre(mesures.cadrage)) {
    echecs.push(`scroll-cible-hors-cadre(${mesures.defilementVers})`)
  }
  if ((mesures.octetsPng ?? 0) < SEUILS.octetsPng) echecs.push('png-trop-petit')
  return { ok: echecs.length === 0, echecs }
}

/**
 * La liste a regler et la valeur a y choisir, ou null. Pure. `--tour <id>` vise la liste des tours
 * du graphe ; `--choisir <selecteur> --valeur <v>` (conv-981) vise n'importe quelle liste : un
 * `change` de <select> ne se declenche par aucun clic (le menu natif s'ouvre hors de la page). Les
 * echecs gardent le prefixe `tour-` pour `--tour`, `liste-` sinon.
 */
export const choixDeListe = (argv) => {
  const valeurApres = (nom) => {
    const i = argv.indexOf(nom)
    const v = i >= 0 ? argv[i + 1] : undefined
    return typeof v === 'string' && !v.startsWith('--') ? v : undefined
  }
  const tour = valeurApres('--tour')
  if (tour !== undefined) {
    return { selecteur: '[data-execution-turn-select]', valeur: tour, prefixe: 'tour' }
  }
  const selecteur = valeurApres('--choisir')
  const valeur = valeurApres('--valeur')
  if (selecteur === undefined || valeur === undefined) return null
  return { selecteur, valeur, prefixe: 'liste' }
}

/**
 * Etats forcables par `--state`, tels que le composant les ECRIT reellement
 * (src/renderer/src/components/ChatMosaic.tsx : data-etat = 'occupe' | 'attention').
 */
/**
 * Quelle valeur de `prefers-reduced-motion` emuler, d'apres les drapeaux CLI.
 * `--reduced-motion` (couper) l'emporte sur `--full-motion` (no-preference) : demander une
 * preuve dans la condition reduite ne doit jamais etre neutralise par l'autre drapeau.
 * Mesure du 2026-08-31 : le poste reel repond deja `reduce`, donc sans `--full-motion` une
 * animation correcte se mesure IMMOBILE — ce qui est vrai, mais ne dit rien du poste standard.
 */
export const mediaMouvementEmulee = (argv) => {
  if (argv.includes('--reduced-motion')) return 'reduce'
  if (argv.includes('--full-motion')) return 'no-preference'
  return undefined
}

/**
 * PREUVE SANS TOUCHER A L'ECRAN DE L'UTILISATEUR (`--instance-dediee`).
 *
 * Par defaut ce harnais pilote la fenetre REELLE du poste : il clique le vrai bouton de navigation
 * (mesure du 2026-09-02 : l'utilisateur a ete deplace deux fois sur Knowledge pendant qu'il
 * travaillait). Avec `--instance-dediee`, la capture est prise sur une instance cachee demarree puis
 * ARRETEE pour l'occasion, via `scripts/avec-instance-headless.mjs` : rien ne bouge a l'ecran et
 * rien ne reste ouvert derriere.
 *
 * Rend les arguments de la re-execution : on RETIRE le drapeau (sinon la relance boucle a l'infini)
 * et on laisse l'enrobage imposer le port de l'instance qu'il vient d'ouvrir. Pure.
 */
export const argumentsInstanceDediee = (argv, { enrobage, script, instanceId }) => {
  // `--code-dev` va AUSSI a l'enrobage : c'est lui qui lance electron.exe sur le depot au lieu du
  // binaire empaquete. L'enfant le garde, pour refuser une capture qui ne viendrait pas du serveur de dev.
  const i = argv.indexOf('--renderer-url')
  const rendererUrl = i >= 0 ? argv[i + 1] : undefined
  const codeDev = argv.includes('--code-dev')
  return [
    enrobage,
    '--instance-id',
    instanceId,
    ...(codeDev ? ['--code-dev'] : []),
    ...(codeDev && rendererUrl ? ['--renderer-url', rendererUrl] : []),
    '--',
    'node',
    script,
    ...argv.filter((a) => a !== '--instance-dediee' && a !== '--fenetre-reelle')
  ]
}

/**
 * LE PIEGE DU 2026-09-26, rendu visible dans le rapport : un agent lance par l'app de dev capture en
 * fenetre cachee, obtient `ok: true`... sur l'interface du dernier EMPAQUETAGE, sans son changement.
 * Quand un serveur de dev est connu (ELECTRON_RENDERER_URL heritee) et que la capture vient de fichiers
 * construits, le rapport le DIT et donne l'option. Ce n'est pas un echec : le binaire empaquete peut
 * etre exactement ce qu'on voulait voir. Pure.
 */
export const avertissementInterface = (capturee, env) =>
  capturee?.source === 'application-empaquetee' && env?.ELECTRON_RENDERER_URL
    ? {
        avertissement: `capture de l'application empaquetee, pas du code en cours (servi sur ${env.ELECTRON_RENDERER_URL}) : ajoute --code-dev pour le voir`
      }
    : {}

/**
 * LE PIEGE DE conv-1158 (2026-10-26), rendu visible dans le rapport : `--code-dev` sert l'interface
 * a jour, mais le process principal et le pont sont ceux que le serveur de dev a construits a son
 * demarrage. L'enrobage (avec-instance-headless.mjs) passe dans AUTOWIN_CAPTURE_MAIN_PERIME les
 * sources modifiees depuis ; le rapport les recopie. Pas un echec : un changement du seul renderer
 * reste prouve. Pure.
 */
export const avertissementProcessPrincipal = (env) => {
  const brut = env?.AUTOWIN_CAPTURE_MAIN_PERIME
  if (!brut) return {}
  let perime
  try {
    perime = JSON.parse(brut)
  } catch {
    // Valeur posee par l'enrobage : illisible, on la rend telle quelle plutot que de la taire.
    return {
      avertissementProcessPrincipal: `process principal peut-etre perime (indication illisible : ${brut})`
    }
  }
  const exemples = (perime.fichiers ?? []).join(', ')
  return {
    processPrincipalPerime: perime,
    avertissementProcessPrincipal: `process principal construit le ${perime.construitLe}, AVANT la modification de ${perime.total} fichier(s) de src/main, src/preload ou src/shared (${exemples}) : un changement de ces fichiers n'est PAS dans cette capture — restart_app reconstruit le process principal`
  }
}

/**
 * D'OU VIENT L'INTERFACE CAPTUREE, lu sur l'adresse de la page. C'est ce fait — pas l'option
 * demandee — qui dit ce que montre la capture. Pure.
 * - `code-dev` : serveur de dev local, le code en cours du depot principal ;
 * - `code-construit` : fichiers construits de CE depot ou de CETTE copie (`<racine>/out/renderer`),
 *   que `--code-dev` vient de reconstruire depuis une copie de travail ;
 * - `application-empaquetee` : toute autre page de fichiers, en pratique le binaire empaquete
 *   (`dist/win-unpacked/.../app.asar`), qui ne contient pas une modification non empaquetee ;
 * - `inconnue` : ni l'un ni l'autre.
 */
export const interfaceCapturee = (url, racine) => {
  const texte = typeof url === 'string' ? url : ''
  const dev = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.exec(texte)
  if (dev) return { source: 'code-dev', origine: new URL(texte).origin }
  if (texte.startsWith('file:')) {
    let chemin = ''
    try {
      chemin = fileURLToPath(texte.split(/[?#]/)[0])
    } catch {
      chemin = ''
    }
    const construit = racine ? resolve(racine, 'out', 'renderer') : ''
    const normaliser = (c) => resolve(c).toLowerCase()
    if (construit && chemin && normaliser(chemin).startsWith(`${normaliser(construit)}${sep}`))
      return { source: 'code-construit', racine: resolve(racine) }
    return { source: 'application-empaquetee' }
  }
  return { source: 'inconnue', ...(texte ? { url: texte.slice(0, 120) } : {}) }
}

/** Les sources qui montrent le code EN COURS : ce que `--code-dev` promet. */
export const SOURCES_CODE_EN_COURS = ['code-dev', 'code-construit']

/**
 * LE BUREAU CACHE EST LE COMPORTEMENT PAR DEFAUT (demande utilisateur du 2026-09-13, conv-526 :
 * « je t'ai code une feature pour que tu travailles en non invasif hdesk, ca doit etre ton
 * comportement par defaut »). Le drapeau `--instance-dediee` existait mais restait OPT-IN : un
 * agent qui suivait la consigne de preuve (« navigue par le vrai bouton ») pilotait donc la fenetre
 * de l'utilisateur. Ne pilote la fenetre reelle QUE sur demande nommee : `--fenetre-reelle`, ou un
 * `--port` explicite (c'est aussi ce que recoit la re-execution derriere l'enrobage : pas de boucle).
 * Pure.
 */
// fix-ok: main() ne passait par l'instance cachee que si argv contenait --instance-dediee (opt-in) — conv-526 turnId c14c2d28-f864-4ca5-ba3f-3dfe24e41d47 a pilote l'ecran reel ; defaut desormais = instance cachee, ecran reel seulement via --fenetre-reelle ou --port
export const doitPasserParInstanceCachee = (argv) =>
  !argv.includes('--fenetre-reelle') && !argv.includes('--port')

/** `--collegue` ne vaut que pour l'instance cachee : la fenetre reelle montre les vrais collegues. Pure. */
export const doitSemerUnCollegue = (argv) =>
  argv.includes('--collegue') && doitPasserParInstanceCachee(argv)

/** `--comptes` non plus : la fenetre reelle garde les vrais comptes. Pure. */
export const doitSemerDesComptes = (argv) =>
  argv.includes('--comptes') && doitPasserParInstanceCachee(argv)

/** `--fils-multiples` non plus : la fenetre reelle montre les vrais fils. Pure. */
export const doitSemerDesFils = (argv) =>
  argv.includes('--fils-multiples') && doitPasserParInstanceCachee(argv)

/**
 * L'IDENTIFIANT D'INSTANCE EST PROPRE A CHAQUE EXECUTION.
 *
 * Defaut mesure (conv-618, 2026-09-16) : « mes travaux en parallele se parasitent ». Le defaut
 * valait la CONSTANTE 'ui-capture'. Deux travaux paralleles qui prenaient une preuve UI
 * demandaient donc le MEME bureau cache et le MEME verrou d'instance : le second etait refuse,
 * ou reprenait l'instance du premier. `avec-instance-headless.mjs` isole par identifiant — un
 * identifiant partage annule cette isolation. Pure.
 */
export const instanceIdUiCapture = (argv, pid) => {
  const i = argv.indexOf('--instance-id')
  const explicite = i >= 0 ? argv[i + 1] : undefined
  return explicite && !explicite.startsWith('--') ? explicite : `ui-capture-${pid}`
}

/**
 * --conversation <id> : UNE CONVERSATION PRÉCISE, OUVERTE DANS L'INSTANCE CACHÉE (conv-966).
 *
 * L'instance cachée démarre vide : la preuve d'un affichage propre à une conversation (le graphe
 * d'un tour, le fil d'un run) n'y était pas prenable. La conversation est COPIÉE dans l'instance
 * avant son démarrage (`semer-conversation.mjs`), puis ouverte et VÉRIFIÉE ouverte.
 *
 * Refusée dans la fenêtre réelle : là, elle changerait la conversation de l'utilisateur. Rend
 * `undefined` sans l'option, `{ id }` ou `{ echec }`. Pure.
 */
export const demandeDeConversation = (argv) => {
  const i = argv.indexOf('--conversation')
  if (i < 0) return undefined
  const id = argv[i + 1]
  if (!estIdDeConversation(id) || id.startsWith('--'))
    return { echec: `conversation-id-invalide(${id ?? ''})` }
  if (argv.includes('--fenetre-reelle')) return { echec: 'conversation-hors-instance-cachee' }
  return { id }
}

/**
 * Variable posée par le lanceur pour le script qui tourne DANS l'instance : elle atteste que la
 * conversation y a été copiée. Sans elle (un `--port` pointé à la main sur la fenêtre réelle), la
 * capture refuse d'ouvrir une conversation.
 */
export const ENV_CONVERSATION_SEMEE = 'AUTOWIN_CAPTURE_CONVERSATION_SEMEE'

/**
 * Le bureau caché ou tourne l'enfant, pose par la capture qui l'a lance. Ses images sont notees
 * (`captures.jsonl`) : le fil ne les recopie pas quand l'agent les ouvre, l'onglet Bureaux caches
 * a montre le bureau. Absente (fenetre reelle, `--port` a la main) : rien n'est note.
 */
export const ENV_BUREAU_CACHE = 'AUTOWIN_BUREAU_CACHE_ID'
const noterSiBureauCache = (fichier) => {
  const id = process.env[ENV_BUREAU_CACHE]
  if (id) noterCapture(fichier, { id })
}

/** Clé de la conversation rouverte au démarrage (`derniere-conversation.ts`, renderer). */
export const CLE_DERNIERE_CONVERSATION = 'autowin.chat.derniereConversation'

export const ETATS_CONNUS = [
  'attention',
  'occupe',
  'atterrissage-reussi',
  'atterrissage-echec',
  'arrivee'
]

/**
 * L'attribut qu'un etat force ECRIT, tel que le composant le pose. Pure. La mosaique ecrit
 * `data-etat` ; le rond de verre ecrit `data-atterrissage` a la fin d'un run vu en cours
 * (anneau-activite.tsx, conv-981) : reflet si reussi, secousse si echec. La pastille
 * « compréhension » du fil ecrit `data-arrivee` pendant le tour qui l'a vue arriver
 * (ChatMessageRow.tsx, conv-1280) : son reflet ne passe qu'a ce moment-la, jamais sur un fil rouvert.
 */
export const attributDEtat = (etat) =>
  etat === 'arrivee'
    ? { nom: 'data-arrivee', valeur: '' }
    : etat.startsWith('atterrissage-')
      ? { nom: 'data-atterrissage', valeur: etat.slice('atterrissage-'.length) }
      : { nom: 'data-etat', valeur: etat }

export const resoudreEtat = (valeur) => {
  const brut = String(valeur ?? '')
    .trim()
    .toLowerCase()
  return ETATS_CONNUS.includes(brut) ? brut : undefined
}

/**
 * Un etat force n'est une preuve que s'il a TOUCHE quelque chose. Mosaique vide => appliques: 0 =>
 * l'anneau dore n'existe pas dans le DOM ; un vert rendu la serait un faux vert.
 */
export const verdictEtat = ({ etat, selecteur, appliques }) => {
  const echecs = []
  if (!resoudreEtat(etat)) echecs.push(`etat-inconnu(${etat})`)
  if (!(Number(appliques) > 0)) echecs.push(`etat-sans-cible(${selecteur})`)
  return { ok: echecs.length === 0, echecs }
}

/**
 * `--theme <id>` : la base (`clair` | `sombre`) du theme, lue dans le REGISTRE de l'application
 * (texte de theme-mode.ts, entrees `{ id, libelle, base }`), comme `appliquerThemeMode` la lit. Le
 * suffixe `-clair` ne suffit pas : « Vanilla Claude » est clair sans le porter (conv-269). Rend
 * `undefined` pour un identifiant absent du registre : l'application le refuserait aussi.
 */
export const baseDuThemeDemande = (id, registre) => {
  for (const m of String(registre).matchAll(
    /\{\s*id:\s*'([^']+)'[^{}]*?base:\s*'(clair|sombre)'\s*\}/g
  )) {
    if (m[1] === id) return m[2]
  }
  return undefined
}

// ————————————————————————————————————————————————————————————————————————
// À partir d'ici : pilotage réel. Rien de tout cela ne s'exécute à l'import.
// ————————————————————————————————————————————————————————————————————————

/** Une option SANS valeur (`--code-dev`) : presente ou non. */
const drapeau = (nom) => process.argv.includes(nom)

const argument = (nom, defaut) => {
  const i = process.argv.indexOf(nom)
  return i >= 0 ? process.argv[i + 1] : defaut
}

/**
 * Où vit le `DevToolsActivePort` de l'instance ouverte.
 *
 * Ce chemin était CODÉ EN DUR sur une seule installation (`C:/<editeur>/Autowin OS/...`). Le harnais
 * rendait donc `cdp-injoignable` sur toute autre machine ET depuis tout worktree d'agent, alors que
 * l'application tournait : un instrument de preuve qui impute au produit un défaut qui est le sien.
 * On REMONTE désormais les parents du script jusqu'à trouver le fichier — depuis un worktree
 * (`<depot>/.autowin-data/autowin-os/worktrees/…`) comme depuis le dépôt, la remontée croise la
 * racine réelle. L'ancien chemin reste en dernier recours, et `AUTOWIN_DATA_DIR` passe devant tout.
 */
const candidatsDevToolsPort = () => {
  const candidats = []
  if (process.env.AUTOWIN_DATA_DIR) {
    candidats.push(resolve(process.env.AUTOWIN_DATA_DIR, 'DevToolsActivePort'))
  }
  let dossier = dirname(fileURLToPath(import.meta.url))
  const racineDisque = parse(dossier).root
  for (;;) {
    candidats.push(resolve(dossier, '.autowin-data/autowin-os/DevToolsActivePort'))
    const parent = dirname(dossier)
    if (dossier === racineDisque || parent === dossier) break
    dossier = parent
  }
  candidats.push(cheminDevToolsPort())
  return candidats
}

/**
 * Découvre la page à piloter.
 *
 * Le repli sur `DevToolsActivePort` n'est autorisé QUE si l'appelant n'a pas imposé de port.
 * Sinon un port mort passé en argument se rabattait EN SILENCE sur l'instance réellement ouverte
 * et rendait `ok: true` — la capture venait alors d'une autre app que celle visée. Défaut trouvé
 * dans ce harnais même, le 2026-08-12, en testant son chemin d'échec.
 */
const decouvrirCible = async (port, portImpose) => {
  const lire = async (p) => {
    const reponse = await fetch(`http://127.0.0.1:${p}/json`, {
      signal: AbortSignal.timeout(15_000)
    })
    return { cibles: await reponse.json(), portUtilise: String(p) }
  }
  // AUCUN PORT DEVINE (conv-615) : sans `--port` ni AUTOWIN_CDP_PORT, on lit d'abord le
  // DevToolsActivePort de CE depot. L'ancien defaut `9231` etait sonde EN PREMIER : quand un autre
  // travail parallele ecoutait dessus, la capture venait de SON application, en rendant ok: true.
  try {
    if (port === undefined) throw new Error('aucun port explicite')
    return await lire(port)
  } catch (erreur) {
    if (portImpose) throw erreur
    const candidats = candidatsDevToolsPort()
    const trouve = candidats.find((c) => existsSync(c))
    if (!trouve) {
      // On NOMME ce qui a été sondé : un « injoignable » sans inventaire est indébogable.
      throw new Error(
        `DevToolsActivePort introuvable. Sondes : ${candidats.join(' | ')}. Amont : ${erreur}`
      )
    }
    const actif = readFileSync(trouve, 'utf8').trim().split(/\r?\n/)
    return lire(actif[0])
  }
}

const main = async () => {
  // --conversation est refusee AVANT toute connexion : dans la fenetre reelle (--fenetre-reelle, ou
  // un --port donne a la main sans copie attestee), la capture aurait deja navigue chez
  // l'utilisateur avant que le refus ne tombe.
  const conversationAuDepart = demandeDeConversation(process.argv.slice(2))
  if (
    conversationAuDepart?.echec ||
    (conversationAuDepart?.id &&
      !doitPasserParInstanceCachee(process.argv.slice(2)) &&
      process.env[ENV_CONVERSATION_SEMEE] !== conversationAuDepart.id)
  ) {
    console.log(
      JSON.stringify(
        {
          ok: false,
          echecs: [
            conversationAuDepart.echec ?? `conversation-non-semee(${conversationAuDepart.id})`
          ],
          detail:
            'une conversation ne s’ouvre que dans une instance cachee ou ui-capture l’a copiee (sans --port ni --fenetre-reelle)'
        },
        null,
        2
      )
    )
    process.exit(10)
  }
  if (
    process.argv.includes('--collegue') &&
    !doitSemerUnCollegue(process.argv.slice(2)) &&
    !process.env[ENV_BUREAU_CACHE]
  ) {
    console.log(JSON.stringify({ ok: false, echecs: ['collegue-hors-instance-cachee'] }, null, 2))
    process.exit(10)
  }
  if (
    process.argv.includes('--comptes') &&
    !doitSemerDesComptes(process.argv.slice(2)) &&
    !process.env[ENV_BUREAU_CACHE]
  ) {
    console.log(JSON.stringify({ ok: false, echecs: ['comptes-hors-instance-cachee'] }, null, 2))
    process.exit(10)
  }
  if (
    process.argv.includes('--fils-multiples') &&
    !doitSemerDesFils(process.argv.slice(2)) &&
    !process.env[ENV_BUREAU_CACHE]
  ) {
    console.log(JSON.stringify({ ok: false, echecs: ['fils-hors-instance-cachee'] }, null, 2))
    process.exit(10)
  }
  // `--instance-dediee` : on se relance a l'identique DERRIERE l'enrobage, qui ouvre une instance
  // cachee, nous passe son port, puis l'arrete quoi qu'il arrive. Le code de sortie est le notre.
  if (doitPasserParInstanceCachee(process.argv.slice(2))) {
    const dossierScripts = dirname(fileURLToPath(import.meta.url))
    const instanceId = instanceIdUiCapture(process.argv.slice(2), process.pid)
    // --conversation : la conversation est COPIEE dans l'instance AVANT son demarrage, puis la
    // copie est RETIREE apres la capture (voir `semer-conversation.mjs`).
    const demande = demandeDeConversation(process.argv.slice(2))
    const refuser = (echec, detail) => {
      console.log(
        JSON.stringify({ ok: false, echecs: [echec], ...(detail ? { detail } : {}) }, null, 2)
      )
      process.exit(10)
    }
    if (demande?.echec) refuser(demande.echec)
    let semence
    const racine = racineDepot()
    const destination = racineDonneesInstance(racine, instanceId)
    if (demande?.id) {
      // Une instance deja peuplee (identifiant explicite reutilise) n'est jamais ecrasee.
      if (existsSync(resolve(destination, 'conversations.json')))
        refuser(`instance-deja-peuplee(${instanceId})`, destination)
      const source = resolve(argument('--donnees', resolve(racine, '.autowin-data', 'autowin-os')))
      semence = semerConversation({ source, destination, id: demande.id })
      if (!semence.ok) refuser(semence.echec, source)
      console.error(
        `[ui-capture] conversation ${demande.id} copiee dans l'instance ${instanceId} : ` +
          `${semence.ecrits.length} element(s), ${semence.runs} run(s) — turn-journals et run-state exclus`
      )
    }
    // Apres --conversation : l'instance deja peuplee par elle est refusee, jamais melangee.
    const fils = doitSemerDesFils(process.argv.slice(2))
      ? semerFilsMultiples(destination)
      : undefined
    if (fils && !fils.ok) {
      retirerSemence(destination, semence)
      refuser(fils.echec)
    }
    const collegue = doitSemerUnCollegue(process.argv.slice(2))
    if (collegue) {
      const pose = semerCollegue(destination, {
        demande: argument('--collegue') === 'demande',
        conversationId: demande?.id
      })
      if (!pose.ok) refuser(pose.echec)
    }
    const comptes = doitSemerDesComptes(process.argv.slice(2))
    if (comptes) {
      const pose = semerComptes(destination)
      if (!pose.ok) refuser(pose.echec)
      console.error(`[ui-capture] comptes actifs avant : ${JSON.stringify(pose.actifs)}`)
    }
    const { status, error } = spawnSync(
      process.execPath,
      argumentsInstanceDediee(process.argv.slice(2), {
        enrobage: resolve(dossierScripts, 'avec-instance-headless.mjs'),
        script: resolve(dossierScripts, 'ui-capture.mjs'),
        instanceId
      }),
      {
        stdio: 'inherit',
        windowsHide: true,
        env: {
          ...process.env,
          [ENV_BUREAU_CACHE]: instanceId,
          ...(demande?.id ? { [ENV_CONVERSATION_SEMEE]: demande.id } : {})
        }
      }
    )
    retirerFilsMultiples(destination, fils)
    if (collegue) retirerCollegue(destination)
    if (comptes) {
      console.error(
        `[ui-capture] comptes actifs apres : ${JSON.stringify(comptesActifs(destination))}`
      )
      retirerComptes(destination)
    }
    if (semence?.ok) {
      const { retires, restants } = retirerSemence(destination, semence)
      console.error(
        `[ui-capture] copie de ${demande.id} retiree de l'instance : ${retires.length} element(s)` +
          (restants.length ? ` — NON retires : ${restants.join(', ')}` : '')
      )
    }
    if (error) {
      console.error(`[ui-capture] instance dediee illancable : ${error.message}`)
      process.exit(9)
    }
    process.exit(status ?? 1)
  }

  const vue = resoudreVue(argument('--view'))
  const sortie = resolve(argument('--out', `artifacts/ui-capture-${vue ?? 'inconnue'}.png`))
  const portImpose = process.argv.includes('--port')
  const port = argument('--port', process.env.AUTOWIN_CDP_PORT)

  const rendre = (charge, code) => {
    console.log(JSON.stringify(charge, null, 2))
    process.exit(code)
  }

  if (!vue) {
    rendre(
      {
        ok: false,
        echecs: ['vue-inconnue'],
        vueDemandee: argument('--view'),
        vuesConnues: VUES_CONNUES
      },
      2
    )
  }

  let cibles
  let portUtilise = port === undefined ? '' : String(port)
  try {
    const trouve = await decouvrirCible(port, portImpose)
    cibles = trouve.cibles
    portUtilise = trouve.portUtilise
  } catch (erreur) {
    rendre(
      {
        ok: false,
        echecs: ['cdp-injoignable'],
        port: String(port),
        detail: String(erreur).slice(0, 200)
      },
      3
    )
  }
  const page = cibles.find((c) => c.type === 'page')
  if (!page) rendre({ ok: false, echecs: ['page-autowin-absente'] }, 3)

  const socket = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((ok, ko) => {
    socket.onopen = ok
    socket.onerror = ko
  })
  let id = 0
  const attente = new Map()
  const erreursConsole = []
  // Cadres isoles vivant dans un AUTRE processus (--clic-page, conv-1304) : leur session de
  // debogage, par identifiant de cadre, annoncee par `Target.setAutoAttach`.
  const sessionsDesCadres = new Map()
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data)
    if (m.method === 'Target.attachedToTarget' && m.params?.targetInfo?.type === 'iframe') {
      sessionsDesCadres.set(m.params.targetInfo.targetId, m.params.sessionId)
      return
    }
    const accuse = accuseDImage(m)
    if (accuse) {
      socket.send(JSON.stringify({ id: ++id, ...accuse }))
      return
    }
    const cb = attente.get(m.id)
    if (cb) {
      attente.delete(m.id)
      m.error ? cb.ko(new Error(m.error.message)) : cb.ok(m.result)
      return
    }
    if (m.method === 'Log.entryAdded' && m.params?.entry?.level === 'error') {
      erreursConsole.push(String(m.params.entry.text).slice(0, 200))
    }
  }
  const envoyer = (methode, params = {}, session) =>
    new Promise((ok, ko) => {
      const n = ++id
      const t = setTimeout(() => {
        attente.delete(n)
        ko(new Error(`${methode} expiré`))
      }, 120_000)
      attente.set(n, {
        ok: (v) => (clearTimeout(t), ok(v)),
        ko: (e) => (clearTimeout(t), ko(e))
      })
      socket.send(
        JSON.stringify({
          id: n,
          method: methode,
          params,
          ...(session ? { sessionId: session } : {})
        })
      )
    })
  const evaluer = async (expression) => {
    const r = await envoyer('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    })
    if (r.exceptionDetails) {
      throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    }
    return r.result?.value
  }

  await envoyer('Runtime.enable')
  await envoyer('Log.enable')

  // --largeur <px> [--hauteur <px>] : REGARDER UNE MISE EN PAGE LARGE. L'instance cachee s'ouvre
  // toujours en 900 x 670 (src/main/app/window.ts) : sous 1180 px, le chat replie le panneau Details
  // en tiroir et la disposition en colonnes, celle d'un ecran 1920 px, n'etait jamais capturable
  // (constate le 2026-10-09, conv-124). On emule la taille demandee sur la page elle-meme : les
  // media queries et la mise en page voient cette largeur, la capture la rend a l'echelle 1.
  // Posee par BAIL (cdp-device-metrics.mjs) : `rendre` sort par process.exit, aucun finally ne
  // tournerait — chaque sortie la rend par `restaurerVue` (conv-1056).
  const largeurDemandee = Number(argument('--largeur') ?? 0)
  let libererLargeur
  if (largeurDemandee > 0) {
    const hauteurDemandee = Number(argument('--hauteur') ?? Math.round((largeurDemandee * 9) / 16))
    libererLargeur = await bailDeviceMetricsOverride(envoyer, {
      width: Math.round(largeurDemandee),
      height: Math.round(hauteurDemandee),
      deviceScaleFactor: 1,
      mobile: false
    })
  }

  // fix-ok: scripts/ui-capture.mjs — une instance cachee neuve repond au debogueur AVANT que React
  // ait rendu la navigation : le bouton etait cherche trop tot (code 4 bouton-nav-absent). On
  // attend l'apparition des boutons (borne 30 s) ; absents apres ce delai, le code 4 reste du.
  for (let essai = 0; essai < 60; essai++) {
    const pret = await evaluer(`Boolean(document.querySelector('[data-testid^="nav-"]'))`).catch(
      () => false
    )
    if (pret) break
    await new Promise((r) => setTimeout(r, 500))
  }

  // --reduced-motion : rejoue la condition reelle d'un poste ou les effets visuels systeme sont
  // desactives (Windows > Accessibilite). Sans cette emulation, une preuve de mouvement ne dit
  // RIEN du poste utilisateur : elle mesure un navigateur ou l'animation n'a jamais ete coupee.
  const mediaMouvement = mediaMouvementEmulee(process.argv)
  if (mediaMouvement) {
    await envoyer('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-reduced-motion', value: mediaMouvement }]
    })
  }

  // --------------------------------------------------------------------
  // --css : RENDRE LA FEUILLE DE STYLE D'UNE COPIE DE TRAVAIL.
  //
  // Pourquoi : l'application ouverte sert son rendu depuis le depot de l'utilisateur (vite sur
  // localhost:5173). Un agent qui travaille dans une copie isolee ne peut donc RIEN prouver
  // visuellement : sa feuille de style n'est jamais chargee par la page qu'il capture. Le harnais
  // rendait alors une capture verte de l'ANCIEN rendu — un faux vert parfait.
  // Ce que ca fait : injecte le fichier CSS demande en DERNIERE feuille du document, donc par-dessus
  // celle du depot. Rien n'est ecrit sur disque, rien n'est modifie dans le depot de l'utilisateur ;
  // l'injection meurt avec le rechargement de la page.
  // Anti-faux-vert : fichier introuvable, vide, ou feuille dont le navigateur n'a retenu AUCUNE
  // regle => echec nomme (code 8). Le JSON PORTE `cssInjecte` : une capture obtenue par injection
  // ne peut pas se faire passer pour le rendu natif du depot.
  const cheminCss = argument('--css')
  let cssInjecte
  if (cheminCss) {
    const absolu = resolve(cheminCss)
    if (!existsSync(absolu)) {
      socket.close()
      rendre({ ok: false, echecs: [`css-introuvable(${absolu})`], vue }, 8)
    }
    const source = readFileSync(absolu, 'utf8')
    if (source.trim().length === 0) {
      socket.close()
      rendre({ ok: false, echecs: [`css-vide(${absolu})`], vue }, 8)
    }
    const regles = await evaluer(`(() => {
      document.getElementById('aw-css-injecte')?.remove()
      const noeud = document.createElement('style')
      noeud.id = 'aw-css-injecte'
      noeud.textContent = ${JSON.stringify(source)}
      document.head.appendChild(noeud)
      try {
        return noeud.sheet ? noeud.sheet.cssRules.length : 0
      } catch {
        return 0
      }
    })()`)
    if (!regles) {
      socket.close()
      rendre({ ok: false, echecs: [`css-sans-regle-retenue(${absolu})`], vue }, 8)
    }
    cssInjecte = { fichier: absolu, regles, octets: source.length }
    await new Promise((r) => setTimeout(r, 300))
  }

  // --theme : REGARDER un theme sans passer par la liste deroulante des Reglages. Une liste
  // <select> s'ouvre HORS de la page (menu natif Windows) : aucun clic scriptable n'y choisit une
  // option, donc un theme n'etait tout simplement pas capturable. On ecrit le reglage la ou
  // l'application le lit (localStorage) ET sur le document, comme `appliquerThemeMode` le fait.
  // Le JSON porte `themeForce` : une capture obtenue ainsi ne se fait pas passer pour un reglage
  // choisi a la main.
  const themeDemande = argument('--theme')
  let themeForce
  if (themeDemande !== undefined) {
    const base = baseDuThemeDemande(
      themeDemande,
      readFileSync(new URL('../src/renderer/src/theme-mode.ts', import.meta.url), 'utf8')
    )
    if (!base) {
      socket.close()
      rendre({ ok: false, echecs: [`theme-inconnu(${themeDemande})`], vue }, 9)
    }
    const applique = await evaluer(`(() => {
      const id = ${JSON.stringify(themeDemande)}
      const clair = ${JSON.stringify(base === 'clair')}
      try {
        localStorage.setItem('autowin-theme-mode.v1', id)
      } catch {
        /* profil sans stockage : l'attribut suffit pour la capture */
      }
      const racine = document.documentElement
      if (id === 'sombre') racine.removeAttribute('data-theme')
      else racine.setAttribute('data-theme', id)
      if (clair) racine.setAttribute('data-base', 'clair')
      else racine.removeAttribute('data-base')
      return racine.getAttribute('data-theme') ?? 'sombre'
    })()`)
    if (applique !== themeDemande) {
      socket.close()
      rendre({ ok: false, echecs: [`theme-non-applique(${themeDemande})`], vue }, 9)
    }
    themeForce = { theme: themeDemande }
    await new Promise((r) => setTimeout(r, 300))
  }

  // Ou etait l'utilisateur AVANT qu'on lui prenne la main : mesure avant tout clic, sinon il n'y a
  // plus rien a restaurer.
  const vueAvant = await evaluer(`(() => {
    const actif = [...document.querySelectorAll('[data-testid^="nav-"]')]
      .find((b) => b.className.includes('active') || b.getAttribute('aria-current'))
    return actif?.getAttribute('data-testid')?.replace(/^nav-/, '') ?? null
  })()`)
  const aRestaurer = vueARestaurer({ vueAvant, vueDemandee: vue })
  // Appelee sur CHAQUE sortie posterieure a la navigation, y compris les echecs : une capture qui
  // echoue n'a pas moins deplace l'utilisateur qu'une capture qui reussit.
  // Ce que --taper a ecrase : rendu a la fin, sinon le brouillon de l'utilisateur serait perdu
  // sur une fenetre reelle.
  let saisieARestaurer
  const restaurerVue = async () => {
    // La taille emulee par --largeur ne survit JAMAIS a la capture : sur une fenetre reelle
    // (--port, --fenetre-reelle), elle laisserait l'app de l'utilisateur mise en page a une
    // largeur qui n'est pas celle de son ecran. Toutes les sorties passent par ici.
    if (libererLargeur) await libererLargeur().catch(() => {})
    if (saisieARestaurer) {
      await evaluer(`(() => {
        const el = document.querySelector(${JSON.stringify(saisieARestaurer.champ)})
        if (!el) return false
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(saisieARestaurer.valeur)})
        el.dispatchEvent(new Event('input', { bubbles: true }))
        return true
      })()`).catch(() => {})
    }
    if (!aRestaurer) return
    try {
      await evaluer(
        `(() => { document.querySelector('[data-testid="nav-${aRestaurer}"]')?.click(); return true })()`
      )
    } catch {
      // Une restauration impossible ne doit pas effacer le verdict de la capture elle-meme.
    }
  }

  // Navigation par le VRAI bouton de navigation, pas par un état interne : on prouve le chemin
  // qu'emprunte l'utilisateur, pas un raccourci que lui n'a pas.
  const navigue = await evaluer(`(() => {
    const bouton = document.querySelector('[data-testid="nav-${vue}"]')
    bouton?.click()
    return Boolean(bouton)
  })()`)
  if (!navigue) {
    // Cette sortie quittait sans retirer la taille de --largeur (conv-1056) : sur une fenetre
    // reelle, l'app de l'utilisateur restait mise en page a une largeur emulee.
    await restaurerVue()
    socket.close()
    rendre({ ok: false, echecs: [`bouton-nav-absent(nav-${vue})`], vue }, 4)
  }
  await new Promise((r) => setTimeout(r, 1_200))

  const mesurerDom = () =>
    evaluer(`(() => {
    const actif = [...document.querySelectorAll('[data-testid^="nav-"]')]
      .find((b) => b.className.includes('active') || b.getAttribute('aria-current'))
    return {
      destinationActive: actif?.getAttribute('data-testid')?.replace(/^nav-/, '') ?? null,
      longueurTexte: (document.querySelector('main')?.innerText ?? document.body.innerText ?? '').trim().length,
      // LE PERIMETRE EST 'body', PAS 'main' (2026-09-17, conv-79) : un menu contextuel, un popover
      // ou une boite modale sont dessines PAR-DESSUS la page, rattaches a 'body' et non a 'main'.
      // Les compter dans 'main' rendait un delta NUL apres un clic qui ouvrait pourtant le menu :
      // le harnais criait « clic-sans-effet » sur une interface qui fonctionnait, et aucune preuve
      // visuelle de menu n'etait capturable. 'body' contient 'main' : le seuil de vue vide est
      // inchange pour toutes les autres captures.
      elements: document.querySelectorAll('body *').length,
      // Les éléments DESSINÉS (conv-1211) : un <details> fermé, un panneau en display:none ou en
      // visibility:hidden sont dans le total mais pas ici. Sans ce compte, un clic qui ne fait que
      // RÉVÉLER du contenu déjà présent passait pour « sans effet ».
      elementsVisibles: [...document.querySelectorAll('body *')].filter((el) =>
        typeof el.checkVisibility === 'function'
          ? el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })
          : el.getClientRects().length > 0
      ).length,
      // L'ADRESSE DU DOCUMENT MESURE, pas celle de la liste CDP lue a la decouverte : l'instance est
      // declaree prete des qu'une page autre que l'attente existe, 'about:blank' compris. Mesure du
      // 2026-09-26 : une capture --code-dev verte par ailleurs a ete classee « inconnue » une fois.
      adressePage: location.href,
      enTransition: ${JSON.stringify(CLASSES_DE_FONDU)}.some((c) => document.documentElement.classList.contains(c))
    }
  })()`)
  // --stockage-local <fichier.json> : SEME des cles localStorage dans l'instance cachee, puis
  // recharge (conv-1000, 2026-10-16). Un affichage memorise cote interface (detail du contexte par
  // conversation, jauge) n'existe pas dans un profil neuf : sans semis, sa preuve exigeait un tour
  // paye DANS l'instance. Reserve a l'instance ou la conversation a ete copiee : jamais la fenetre
  // reelle, dont le stockage est celui de l'utilisateur.
  const semis = argument('--stockage-local')
  if (semis) {
    if (!process.env[ENV_CONVERSATION_SEMEE]) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: ['stockage-local-hors-instance-cachee'], vue }, 10)
    }
    let paires
    try {
      paires = JSON.parse(readFileSync(semis, 'utf8'))
    } catch (error) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: [`stockage-local-illisible(${error.message})`], vue }, 10)
    }
    await evaluer(`(() => {
      for (const [cle, valeur] of Object.entries(${JSON.stringify(paires)}))
        localStorage.setItem(cle, typeof valeur === 'string' ? valeur : JSON.stringify(valeur))
      setTimeout(() => location.reload(), 50)
      return true
    })()`).catch(() => false)
    await new Promise((r) => setTimeout(r, 1_500))
    for (let essai = 0; essai < 60; essai++) {
      const pret = await evaluer(
        `Boolean(document.querySelector('[data-testid="nav-${vue}"]'))`
      ).catch(() => false)
      if (pret) break
      await new Promise((r) => setTimeout(r, 500))
    }
  }
  // --conversation : OUVRIR la conversation copiee, et le VERIFIER sur la page. L'instance la rouvre
  // seule (c'est la seule, ou la derniere memorisee) ; sinon on memorise son identifiant et on
  // recharge. Le verdict exige `data-active-conversation-id` egal a l'identifiant demande : une
  // capture d'une autre conversation ne peut pas passer pour la bonne.
  const conversationDemandee = demandeDeConversation(process.argv.slice(2))
  let conversationOuverte
  if (conversationDemandee) {
    const refuser = async (echecs, extra = {}) => {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs, vue, ...extra }, 10)
    }
    if (conversationDemandee.echec) await refuser([conversationDemandee.echec])
    const id = conversationDemandee.id
    if (process.env[ENV_CONVERSATION_SEMEE] !== id)
      await refuser([`conversation-non-semee(${id})`], {
        detail:
          'une conversation ne s’ouvre que dans une instance cachee ou ui-capture l’a copiee (sans --port ni --fenetre-reelle)'
      })
    if (vue !== 'chat') await refuser([`conversation-exige-vue-chat(${vue})`])
    const affichee = () =>
      evaluer(
        `document.querySelector('[data-active-conversation-id]')?.getAttribute('data-active-conversation-id') || null`
      ).catch(() => null)
    const attendreConversation = async (delaiMs) => {
      const debut = Date.now()
      let lue = await affichee()
      while (lue !== id && Date.now() - debut < delaiMs) {
        await new Promise((r) => setTimeout(r, 300))
        lue = await affichee()
      }
      return lue
    }
    let lue = await attendreConversation(15_000)
    if (lue !== id) {
      await evaluer(`(() => {
        localStorage.setItem(${JSON.stringify(CLE_DERNIERE_CONVERSATION)}, ${JSON.stringify(id)})
        setTimeout(() => location.reload(), 50)
        return true
      })()`).catch(() => false)
      await new Promise((r) => setTimeout(r, 1_500))
      for (let essai = 0; essai < 60; essai++) {
        const pret = await evaluer(
          `Boolean(document.querySelector('[data-testid="nav-${vue}"]'))`
        ).catch(() => false)
        if (pret) break
        await new Promise((r) => setTimeout(r, 500))
      }
      await evaluer(
        `(() => { document.querySelector('[data-testid="nav-${vue}"]')?.click(); return true })()`
      ).catch(() => false)
      lue = await attendreConversation(30_000)
    }
    if (lue !== id)
      await refuser([`conversation-non-ouverte(${id})`], { conversationAffichee: lue })
    conversationOuverte = { id, ouverte: true }
    await new Promise((r) => setTimeout(r, 800))
  }

  let mesuresDom = await mesurerDom()

  // Ce que le harnais ne savait pas faire, et qui a coute deux runs le 2026-08-26 (conv-1420) : un
  // popover, un menu, un onglet n'existent dans le DOM qu'APRES un clic. On mesure donc le DOM
  // avant, on declenche, on laisse le rendu se poser, et le verdict exige un DELTA -- un clic sans
  // effet ne doit pas produire une capture de la vue fermee portant un verdict vert.
  // MESURE DE MOUVEMENT : la fenetre doit DESSINER pendant la mesure (voir `accuseDImage`), et
  // l'animation que le declencheur lance (--state, --click, --taper) doit encore tourner a la
  // premiere image (voir `tauxDeLectureDuMouvement`). Les deux se posent AVANT tout declencheur.
  // fix-ok: scripts/ui-capture.mjs — mesure du 2026-10-15 (conv-981) : la fenetre cachee jamais
  // affichee dessine ~2 images/s (une capture sur deux expire, 33 images/s avec le flux) ; une
  // ouverture de 130 ms finit avant la 1re image (600 ms d'attente apres le declencheur).
  const mesureMouvement = drapeau('--motion')
  // UN SEUL flux d'images pour tout le pilotage : la mesure de mouvement, la chaine --click et le
  // cadrage --scroll en ont besoin, et chacun l'ouvrait de son cote.
  let fluxOuvert = false
  const ouvrirFlux = async () => {
    if (fluxOuvert) return
    await envoyer('Page.startScreencast', {
      format: 'jpeg',
      quality: 10,
      maxWidth: 64,
      maxHeight: 64
    })
    fluxOuvert = true
  }
  const lireFondu = () =>
    evaluer(
      `${JSON.stringify(CLASSES_DE_FONDU)}.some((c) => document.documentElement.classList.contains(c))`
    )
  if (mesureMouvement) await ouvrirFlux()
  const tauxDeLecture = tauxDeLectureDuMouvement(process.argv)
  if (tauxDeLecture !== 1) {
    await envoyer('Animation.enable')
    await envoyer('Animation.setPlaybackRate', { playbackRate: tauxDeLecture })
  }

  // --state : amene l'UI dans un etat qu'aucune navigation ne produit a la demande (une fenetre
  // mosaique passe en data-etat='attention' seulement a la FIN d'un tour). On l'ECRIT sur le DOM,
  // et le verdict exige que l'ecriture ait touche au moins un element.
  const etatDemande = argument('--state')
  let verdictEtatForce
  if (etatDemande !== undefined) {
    const etat = resoudreEtat(etatDemande)
    const selecteurEtat = argument('--state-selector', '.chat-mosaic-window')
    const appliques = etat
      ? await evaluer(`(() => {
      const noeuds = [...document.querySelectorAll(${JSON.stringify(selecteurEtat)})]
      noeuds.forEach((n) => n.setAttribute(${JSON.stringify(attributDEtat(etat ?? '').nom)}, ${JSON.stringify(attributDEtat(etat ?? '').valeur)}))
      return noeuds.length
    })()`)
      : 0
    verdictEtatForce = {
      ...verdictEtat({ etat: etatDemande, selecteur: selecteurEtat, appliques }),
      etat: etatDemande,
      selecteurEtat,
      appliques
    }
    if (!verdictEtatForce.ok) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: verdictEtatForce.echecs, vue, etatForce: verdictEtatForce }, 7)
    }
    await new Promise((r) => setTimeout(r, 300))
    mesuresDom = await mesurerDom()
  }

  // --attendre (conv-160) : une vue qui charge ses donnees (Worktrees : « Lecture… ») etait mesuree
  // et capturee sur son indicateur de chargement. On attend l'element qui n'existe qu'une fois la
  // vue chargee ; absent au bout du delai = echec nomme, jamais une capture du chargement.
  const cibleAttendue = argument('--attendre')
  if (cibleAttendue) {
    const delaiMs = 20_000
    const presente = await attendreElement(
      () => evaluer(`Boolean(document.querySelector(${JSON.stringify(cibleAttendue)}))`),
      { delaiMs }
    )
    if (!presente) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: [`attente-expiree(${cibleAttendue}, ${delaiMs} ms)`], vue }, 9)
    }
    await new Promise((r) => setTimeout(r, 300))
    mesuresDom = await mesurerDom()
  }

  const declencheur = chaineDeClics(process.argv)
  const vueAttendue = vueAttendueApresClics(vue, declencheur)
  let declencheurTrouve
  let elementsAvantClic
  let elementsVisiblesAvantClic
  if (declencheur) {
    elementsAvantClic = mesuresDom.elements
    elementsVisiblesAvantClic = mesuresDom.elementsVisibles
    // CHAINE de clics : certaines vues ne s'atteignent pas en UN geste (ouvrir l'onglet, puis la
    // ligne, puis le sous-onglet). Les selecteurs sont separes par ` >> ` et joues DANS L'ORDRE,
    // avec une pause entre chacun — le suivant n'existe qu'apres le rendu du precedent.
    // UN SEUL selecteur introuvable fait echouer toute la chaine : sans cela, une capture serait
    // prise sur une vue a mi-chemin en pretendant montrer la destination.
    const etapes = declencheur
      .split('>>')
      .map((s) => s.trim())
      .filter(Boolean)
    // LA FENETRE CACHEE DOIT DESSINER PENDANT LES CLICS (conv-1105, 2026-10-22). Un clic de
    // navigation passe par `document.startViewTransition` (transition-de-vue.ts) : la nouvelle vue
    // n'est montee qu'a l'image SUIVANTE, et la fenetre cachee n'en dessine presque pas sans flux
    // (voir --scroll). Mesure : 600 ms apres `nav-observatory`, page encore sur « chat » et
    // `vue-en-transition` pose — --scroll et --taper ne trouvaient pas leur cible (code 9) ; seule la
    // photo, qui force une image, montrait l'Observatory. Avec le flux, on attend en plus la fin du
    // fondu apres CHAQUE etape : l'etape suivante vise un element de la vue qui vient de s'ouvrir.
    await ouvrirFlux()
    // UN CLIC DE L'UTILISATEUR PART D'UNE FENETRE QUI A LE FOCUS (2026-11-25, conv-2163). La fenetre
    // cachee, elle, ne l'a jamais : `document.hasFocus()` y vaut false, et ce qui l'exige echoue en
    // silence — mesure : clic sur l'identifiant `conv-XXX` de l'en-tete, `navigator.clipboard.writeText`
    // refuse, presse-papiers vide, `clic-sans-effet` (code 5). Meme emulation que pour --taper.
    await envoyer('Emulation.setFocusEmulationEnabled', { enabled: true })
    declencheurTrouve = true
    for (const etape of etapes) {
      const geste = gesteDeLEtape(etape)
      let trouve
      if (geste.geste === 'alt-souris') {
        // Pendant le fondu d'une vue, une vraie souris touche le fond de la page, pas l'element.
        await attendreFinDeTransition(lireFondu)
        const point = await evaluer(scriptDuPoint(geste.selecteur))
        trouve = Boolean(point)
        if (point)
          for (const ordre of clicAltSouris(point)) await envoyer('Input.dispatchMouseEvent', ordre)
        // Le geste capture l'element AVANT de changer de vue (1,5 s au plus, alt-clic.ts) : une
        // capture prend environ 1 s dans l'instance cachee, soit plus que la pause ordinaire.
        await new Promise((r) => setTimeout(r, 2500))
      } else if (geste.geste === 'souris') {
        // La vraie souris, sans clic : le navigateur choisit lui-meme l'element sous le point.
        const point = pointDeLaSouris(geste.selecteur)
        trouve = Boolean(point)
        if (point) await envoyer('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point })
      } else if (geste.geste === 'attendre') {
        trouve = await attendreElement(() =>
          evaluer(`Boolean(document.querySelector(${JSON.stringify(geste.selecteur)}))`)
        )
      } else {
        trouve = await evaluer(scriptDuGeste(geste))
      }
      if (!trouve) {
        declencheurTrouve = false
        break
      }
      await new Promise((r) => setTimeout(r, 600))
      await attendreFinDeTransition(lireFondu)
    }
    if (declencheurTrouve) {
      mesuresDom = await mesurerDom()
    }
  }

  // --taper <texte> : SAISIE dans un champ (voir `saisieDemandee`). La valeur est posee comme React
  // l'attend (setter natif + evenement `input`), APRES les --click, donc apres le ralenti : ce que la
  // frappe ouvre s'anime pendant la mesure. Champ introuvable = echec nomme, jamais une capture
  // sans la saisie presentee comme avec.
  const saisie = saisieDemandee(process.argv)
  if (saisie) {
    // L'instance cachee n'a jamais le focus de Windows : sans cette emulation, `el.focus()` ne fait
    // pas matcher `:focus`, et la capture montre le champ AU REPOS alors que l'utilisateur, lui,
    // le voit pendant qu'il ecrit (contour de focus).
    await envoyer('Emulation.setFocusEmulationEnabled', { enabled: true })
    const avant = await evaluer(`(() => {
      const el = document.querySelector(${JSON.stringify(saisie.champ)})
      if (!el || !(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement)) return { echec: true }
      const valeur = el.value
      el.focus()
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(saisie.texte)})
      el.setSelectionRange?.(el.value.length, el.value.length)
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return { valeur }
    })()`)
    if (avant?.echec) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: [`champ-absent(${saisie.champ})`], vue }, 9)
    }
    saisieARestaurer = { champ: saisie.champ, valeur: avant.valeur }
    await new Promise((r) => setTimeout(r, 600))
    mesuresDom = await mesurerDom()
  }

  // --tour <id> : LA DEMANDE AFFICHEE PAR LE GRAPHE (conv-966). Le graphe projette le DERNIER tour ;
  // un tour plus ancien se choisit dans une liste deroulante, qu'un clic ne regle pas. La valeur est
  // posee comme React l'attend (setter natif + evenement `change`), puis RELUE : un tour absent de
  // la liste est un echec nomme, jamais une capture du dernier tour presentee comme celle demandee.
  // --choisir <selecteur> --valeur <v> (conv-981) : le meme geste sur n'importe quelle liste.
  const choix = choixDeListe(process.argv)
  let tourChoisi
  let listeChoisie
  if (choix) {
    const { selecteur, valeur, prefixe } = choix
    const pose = await evaluer(`(() => {
      const liste = document.querySelector(${JSON.stringify(selecteur)})
      if (!(liste instanceof HTMLSelectElement)) return { echec: ${JSON.stringify(prefixe === 'tour' ? 'selecteur-de-tour-absent' : 'liste-absente')} }
      const valeurs = [...liste.options].map((option) => option.value)
      if (!valeurs.includes(${JSON.stringify(valeur)})) return { echec: ${JSON.stringify(prefixe === 'tour' ? 'tour-inconnu' : 'valeur-inconnue')}, valeurs: valeurs.slice(0, 20) }
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(liste, ${JSON.stringify(valeur)})
      liste.dispatchEvent(new Event('change', { bubbles: true }))
      return { ok: true }
    })()`)
    if (!pose?.ok) {
      await restaurerVue()
      socket.close()
      rendre(
        {
          ok: false,
          echecs: [`${prefixe}-non-choisi(${pose?.echec ?? 'inconnu'})`],
          vue,
          ...(pose?.valeurs
            ? prefixe === 'tour'
              ? { toursDisponibles: pose.valeurs }
              : { valeursDisponibles: pose.valeurs }
            : {})
        },
        9
      )
    }
    let relu
    for (let essai = 0; essai < 25; essai++) {
      await new Promise((r) => setTimeout(r, 200))
      relu = await evaluer(`document.querySelector(${JSON.stringify(selecteur)})?.value ?? null`)
      if (relu === valeur) break
    }
    if (relu !== valeur) {
      await restaurerVue()
      socket.close()
      rendre(
        {
          ok: false,
          echecs: [`${prefixe}-non-applique(${valeur})`],
          vue,
          ...(prefixe === 'tour' ? { tourLu: relu } : { valeurLue: relu })
        },
        9
      )
    }
    if (prefixe === 'tour') tourChoisi = valeur
    else listeChoisie = { selecteur, valeur }
    // Une mesure de mouvement part vite : ce que le choix lance (le cercle du theme) doit encore
    // tourner a la premiere image. Sans mesure, on laisse le rendu se poser comme avant.
    await new Promise((r) =>
      setTimeout(r, prefixe === 'liste' && drapeau('--motion') ? 200 : 1_000)
    )
    mesuresDom = await mesurerDom()
  }

  // --scroll : AMENER LA PREUVE DANS LE CADRE.
  //
  // Mesure du 2026-09-15 : la vue « worktree » fait 31 444 caracteres et le graphe git vit tout en
  // bas. La capture prise en haut de page etait verte (vue active, 3 235 elements) et ne montrait
  // PAS l'element change — une preuve vraie de la mauvaise chose. Un selecteur, un
  // `scrollIntoView`, et le verdict refuse une cible absente au lieu de capturer le haut de page
  // en silence.
  //
  // conv-1014 (2026-10-16) : dans le chat, un `scrollIntoView` seul ne TENAIT pas — le fil se
  // recollait en bas (pas de geste du lecteur), et la photo verte montrait le bas du fil. On envoie
  // donc d'abord un VRAI coup de molette (CDP `Input.dispatchMouseEvent`) au-dessus du fil, puis on
  // cadre, et on recommence tant que la cible n'a pas TENU deux mesures de suite (le rendu tardif du
  // fil deplace encore la page apres un premier cadrage). Le verdict remesure au moment de la photo.
  const cibleDefilement = argument('--scroll')
  const mesurerCadrage = () =>
    // Remplacement par FONCTION : un `$` du selecteur ne doit pas etre lu comme motif de remplacement.
    evaluer(MESURE_CADRAGE.replace('__SELECTEUR__', () => JSON.stringify(cibleDefilement))).catch(
      () => null
    )
  if (cibleDefilement) {
    // Attendue, pas lue une seule fois : la cible peut n'apparaitre qu'une fois les donnees de la
    // vue chargees, apres le clic (cartes de Settings > Providers, rendues apres lecture des statuts).
    const trouve = await attendreElement(() =>
      evaluer(`Boolean(document.querySelector(${JSON.stringify(cibleDefilement)}))`)
    )
    if (!trouve) {
      const etatPage = await mesurerDom().catch(() => ({}))
      await restaurerVue()
      socket.close()
      rendre(
        {
          ok: false,
          echecs: [`scroll-cible-absente(${cibleDefilement})`],
          vue,
          // Ce que la page montrait quand la cible manquait : une vue encore en transition ou restee
          // sur l'ancien onglet dit que le clic n'avait pas fini, pas que la cible n'existe pas.
          destinationActive: etatPage.destinationActive ?? null,
          enTransition: Boolean(etatPage.enTransition)
        },
        9
      )
    }
    // LA PHOTO DOIT SUIVRE LE DEFILEMENT. La fenetre cachee ne dessine que ~2 images/s sans flux
    // ouvert (voir `accuseDImage`), et `Page.captureScreenshot` rend la DERNIERE image dessinee.
    // Mesure du 2026-10-16 (conv-1014) : sans flux, 2 photos sur 2 montraient le fil AVANT le
    // cadrage alors que la page mesurait la cible en place (761 px sur 761) ; avec le flux, 3 sur 3
    // conformes a la mesure. Le flux reste ouvert jusqu'a la photo.
    await ouvrirFlux()
    let tenue = 0
    for (let essai = 0; essai < 8 && tenue < 2; essai++) {
      if (tenue === 0) {
        if (moletteAvantDefilement(vue)) {
          // Le centre de la zone qui DEFILE autour de la cible : c'est elle qui doit recevoir le geste.
          const point = await evaluer(`(() => {
            const cible = document.querySelector(${JSON.stringify(cibleDefilement)})
            let zone = cible?.parentElement
            while (zone && !(zone.scrollHeight > zone.clientHeight + 1 &&
              /auto|scroll|overlay/.test(getComputedStyle(zone).overflowY))) zone = zone.parentElement
            const r = (zone ?? document.documentElement).getBoundingClientRect()
            const haut = Math.max(r.top, 0), bas = Math.min(r.bottom, innerHeight)
            const gauche = Math.max(r.left, 0), droite = Math.min(r.right, innerWidth)
            return { x: (gauche + droite) / 2, y: (haut + bas) / 2 }
          })()`)
          if (point) {
            await envoyer('Input.dispatchMouseEvent', {
              type: 'mouseWheel',
              x: point.x,
              y: point.y,
              deltaX: 0,
              deltaY: -400
            })
            // La molette defile en douceur : la laisser finir avant de cadrer, sinon elle deplace
            // la cible APRES le cadrage.
            await new Promise((r) => setTimeout(r, 250))
          }
        }
        // Une cible plus haute que la zone qui defile se cadre par son HAUT : centree, la photo n'en
        // montrait que le milieu (conv-1014 : un message de 1597 px sans sa phrase d'ouverture).
        await evaluer(`(() => {
          const cible = document.querySelector(${JSON.stringify(cibleDefilement)})
          if (!cible) return false
          let zone = cible.parentElement
          while (zone && !(zone.scrollHeight > zone.clientHeight + 1 &&
            /auto|scroll|overlay/.test(getComputedStyle(zone).overflowY))) zone = zone.parentElement
          const hauteurZone = zone ? zone.clientHeight : innerHeight
          const haute = cible.getBoundingClientRect().height > hauteurZone
          cible.scrollIntoView({ block: haute ? 'start' : 'center', behavior: 'instant' })
          return true
        })()`)
      }
      await new Promise((r) => setTimeout(r, 350))
      tenue = cibleDansLeCadre(await mesurerCadrage()) ? tenue + 1 : 0
    }
    mesuresDom = await mesurerDom()
  }

  // --clic-page (conv-1304, 2026-10-30) : un VRAI clic DANS une page interactive du fil. Voir
  // scripts/ui-capture-clic-page.mjs pour le pourquoi ; ici, la partie qui parle a l'instance.
  const clicPage = clicDansLaPage(process.argv)
  let rapportClicPage
  if (clicPage) {
    await ouvrirFlux()
    await envoyer('DOM.enable')
    await envoyer('Target.setAutoAttach', {
      autoAttach: true,
      waitForDebuggerOnStart: false,
      flatten: true
    }).catch(() => {})
    const pause = (ms) => new Promise((r) => setTimeout(r, ms))
    const listeDesCadres = `(() => {
      const page = ${JSON.stringify(clicPage.page)}
      return page
        ? [...document.querySelectorAll(page)].map((el) => (el.matches('iframe') ? el : el.querySelector('iframe'))).filter(Boolean)
        : [...document.querySelectorAll(${JSON.stringify(CADRE_DE_PAGE)})]
    })()`
    // Le cadre n°i de la liste, en objet de debogage, puis l'identifiant de SON document.
    const cadreNumero = async (i) => {
      const r = await envoyer('Runtime.evaluate', { expression: `${listeDesCadres}[${i}] ?? null` })
      if (!r.result?.objectId) return null
      const { node } = await envoyer('DOM.describeNode', { objectId: r.result.objectId })
      return node?.frameId ?? null
    }
    // Monde isole DU CADRE : meme processus d'abord, sinon la session du cadre. Un monde cree avant
    // le chargement de la page meurt avec le document vide : on le recree une fois si besoin.
    const mondes = new Map()
    const evaluerDansLeCadre = async (frameId, expression, nouvelEssai = true) => {
      let monde = mondes.get(frameId)
      if (!monde) {
        for (const session of [undefined, sessionsDesCadres.get(frameId)]) {
          if (session === null) continue
          try {
            const { executionContextId } = await envoyer(
              'Page.createIsolatedWorld',
              { frameId, worldName: 'ui-capture-clic-page' },
              session
            )
            monde = { session, contexte: executionContextId }
            break
          } catch {
            // Cadre d'un autre processus : la session suivante.
          }
        }
        if (!monde) return { inaccessible: true }
        mondes.set(frameId, monde)
      }
      try {
        const r = await envoyer(
          'Runtime.evaluate',
          { expression, contextId: monde.contexte, returnByValue: true },
          monde.session
        )
        return { valeur: r.result?.value ?? null, processus: monde.session ? 'separe' : 'meme' }
      } catch (erreur) {
        mondes.delete(frameId)
        if (nouvelEssai) return evaluerDansLeCadre(frameId, expression, false)
        throw erreur
      }
    }
    const script = scriptCibleDansLaPage(clicPage.cible)
    const nomCible = clicPage.cible.texte
      ? `texte:${clicPage.cible.texte}`
      : clicPage.cible.selecteur
    // 1. Chercher la cible, page par page, jusqu'a 10 s : une page montee recoit son contenu apres
    // son « pret », et une page 3D charge d'abord son moteur.
    let trouvee = null
    let pagesFouillees = 0
    let inaccessibles = 0
    for (const debut = Date.now(); !trouvee && Date.now() - debut < 10_000;) {
      const nombre = await evaluer(`${listeDesCadres}.length`)
      pagesFouillees = nombre
      inaccessibles = 0
      for (let i = 0; i < nombre && !trouvee; i++) {
        const frameId = await cadreNumero(i)
        if (!frameId) continue
        const r = await evaluerDansLeCadre(frameId, script).catch(() => ({ inaccessible: true }))
        if (r.inaccessible) inaccessibles++
        else if (r.valeur) trouvee = { rang: i, frameId, processus: r.processus }
      }
      if (!trouvee) await pause(400)
    }
    if (!trouvee) {
      await restaurerVue()
      socket.close()
      rendre(
        {
          ok: false,
          echecs: [
            `clic-page-cible-absente(${nomCible}, ${pagesFouillees} page(s) fouillee(s)${inaccessibles ? `, ${inaccessibles} inaccessible(s)` : ''})`
          ],
          vue
        },
        9
      )
    }
    // 2. Amener le point a l'ecran : une VRAIE molette au-dessus du fil (un defilement de script
    // ne tenait pas, le fil se recollait en bas — voir --scroll), jusqu'a ce qu'il y reste.
    const mesurerLeClic = async () => {
      const cadre = await evaluer(`(() => {
        const c = ${listeDesCadres}[${trouvee.rang}]
        if (!c) return null
        const r = c.getBoundingClientRect()
        let zone = c.parentElement
        while (zone && !(zone.scrollHeight > zone.clientHeight + 1 &&
          /auto|scroll|overlay/.test(getComputedStyle(zone).overflowY))) zone = zone.parentElement
        const z = (zone ?? document.documentElement).getBoundingClientRect()
        const haut = Math.max(z.top, 0), bas = Math.min(z.bottom, innerHeight)
        return { x: r.left, y: r.top, bordGauche: c.clientLeft, bordHaut: c.clientTop,
          zone: { haut, hauteur: bas - haut, centreX: (Math.max(z.left, 0) + Math.min(z.right, innerWidth)) / 2 } }
      })()`)
      const cible = (await evaluerDansLeCadre(trouvee.frameId, script)).valeur
      return cadre && cible ? { cadre, cible, point: pointDuClic(cadre, cible.rect) } : null
    }
    let mesure = await mesurerLeClic()
    for (let essai = 0; mesure && essai < 6; essai++) {
      const decalage = decalagePourVoir(mesure.point.y, mesure.cadre.zone)
      if (decalage === 0) break
      await envoyer('Input.dispatchMouseEvent', {
        type: 'mouseWheel',
        x: mesure.cadre.zone.centreX,
        y: mesure.cadre.zone.haut + mesure.cadre.zone.hauteur / 2,
        deltaX: 0,
        deltaY: decalage
      })
      await pause(450)
      mesure = await mesurerLeClic()
    }
    rapportClicPage = {
      cible: nomCible,
      page: trouvee.rang + 1,
      processusDuCadre: trouvee.processus,
      saisieAttendue: clicPage.saisieAttendue
    }
    if (!mesure) {
      rapportClicPage.echec = `clic-page-cible-perdue(${nomCible})`
    } else {
      rapportClicPage.libelle = mesure.cible.libelle
      rapportClicPage.point = mesure.point
      // 3. Rien ne doit masquer le point : ni dans la page de l'app (bouton flottant, tiroir), ni
      // dans la page elle-meme (un calque par-dessus la cible).
      const dessus = await evaluer(`(() => {
        const c = ${listeDesCadres}[${trouvee.rang}]
        const el = document.elementFromPoint(${mesure.point.x}, ${mesure.point.y})
        if (el === c) return null
        // Sans regex : un antislash serait mange par ce gabarit de chaine.
        return el ? el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(' ')[0] : '') : 'hors-de-la-fenetre'
      })()`)
      if (dessus) rapportClicPage.echec = `clic-page-masque(${dessus})`
      else if (!mesure.cible.atteignable)
        rapportClicPage.echec = `clic-page-cible-couverte(${nomCible})`
    }
    if (!rapportClicPage.echec) {
      const lireLeFil = () =>
        evaluer(`({
          saisie: document.querySelector(${JSON.stringify(clicPage.champ)})?.value ?? null,
          messages: document.querySelectorAll(${JSON.stringify(MESSAGES_UTILISATEUR)}).length
        })`)
      const avant = await lireLeFil()
      // 4. Le clic, a la souris : le navigateur le route vers le cadre et lui donne l'activation.
      const { x, y } = mesure.point
      await envoyer('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y })
      await envoyer('Input.dispatchMouseEvent', {
        type: 'mousePressed',
        x,
        y,
        button: 'left',
        buttons: 1,
        clickCount: 1
      })
      await envoyer('Input.dispatchMouseEvent', {
        type: 'mouseReleased',
        x,
        y,
        button: 'left',
        buttons: 0,
        clickCount: 1
      })
      await pause(900)
      const apres = await lireLeFil()
      Object.assign(rapportClicPage, {
        saisieAvant: avant.saisie,
        saisieApres: apres.saisie,
        messagesAvant: avant.messages,
        messagesApres: apres.messages
      })
      // Le brouillon de l'utilisateur est rendu a la fin (fenetre reelle), comme pour --taper.
      if (!saisieARestaurer && avant.saisie !== null && apres.saisie !== avant.saisie) {
        saisieARestaurer = { champ: clicPage.champ, valeur: avant.saisie }
      }
    }
    mesuresDom = await mesurerDom()
  }

  // --retraits (conv-160) : le retrait du contenu se MESURE au rendu, il ne se lit pas a l'oeil sur
  // une capture — deux vues a 18 et 38 px du bord se ressemblent, et c'est cet ecart qui derivait.
  const retraits = drapeau('--retraits')
    ? await evaluer(`(() => {
        const cadre = document.querySelector('.view-slot.is-active .view-page')
        if (!cadre) return null
        const c = cadre.getBoundingClientRect()
        // Sans regex : ce code vit dans un gabarit de chaine, ou chaque antislash serait mange.
        const transparent = (v) => v === 'transparent' || v.replaceAll(' ', '').endsWith(',0)')
        const nomSimple = (el) =>
          el.tagName.toLowerCase() + (el.classList.length ? '.' + [...el.classList].join('.') : '')
        // Un element sans classe ne se retrouve pas dans le code : on nomme aussi son parent.
        const nom = (el) =>
          el.classList.length || !el.parentElement
            ? nomSimple(el)
            : nomSimple(el.parentElement) + ' > ' + nomSimple(el)
        let gauche = { px: Infinity, temoin: null }
        let droite = { px: Infinity, temoin: null }
        for (const el of cadre.querySelectorAll('*')) {
          const r = el.getBoundingClientRect()
          if (r.width < 2 || r.height < 2) continue
          if (r.right <= c.left || r.left >= c.right || r.bottom <= c.top || r.top >= c.bottom) continue
          const st = getComputedStyle(el)
          if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue
          // Le contenu d'un <details> FERME a une geometrie (Chromium le met en
          // content-visibility: hidden) mais n'est pas peint : il passait pour un bloc hors cadre.
          if (el.checkVisibility && !el.checkVisibility({ contentVisibilityAuto: true, opacityProperty: true, visibilityProperty: true })) continue
          const fond = !transparent(st.backgroundColor) || st.backgroundImage !== 'none'
          const bord = ['Left', 'Right', 'Top', 'Bottom'].some(
            (k) =>
              parseFloat(st['border' + k + 'Width']) > 0 &&
              st['border' + k + 'Style'] !== 'none' &&
              !transparent(st['border' + k + 'Color'])
          )
          if (!fond && !bord) continue
          // La partie VISIBLE seulement : un bloc rogne par un ancetre qui coupe ce qui deborde
          // (overflow autre que visible) ne compte que jusqu'au bord de cet ancetre. Sans cela, un
          // tiroir hors ecran ou une liste defilee horizontalement passait pour un retrait negatif.
          let gaucheVue = r.left
          let droiteVue = r.right
          for (let a = el.parentElement; a && a !== cadre.parentElement; a = a.parentElement) {
            if (getComputedStyle(a).overflowX === 'visible') continue
            const ra = a.getBoundingClientRect()
            gaucheVue = Math.max(gaucheVue, ra.left)
            droiteVue = Math.min(droiteVue, ra.right)
          }
          if (droiteVue - gaucheVue < 2) continue
          const g = Math.round((gaucheVue - c.left) * 10) / 10
          const d = Math.round((c.right - droiteVue) * 10) / 10
          if (g < gauche.px) gauche = { px: g, temoin: nom(el) }
          if (d < droite.px) droite = { px: d, temoin: nom(el) }
        }
        return { cadre: nom(cadre), gauche, droite }
      })()`)
    : undefined

  // --------------------------------------------------------------------
  // MOUVEMENT — la seule chose qu'une capture fixe ne peut pas prouver.
  // --------------------------------------------------------------------
  const selecteurMouvement = argument('--motion')
  if (selecteurMouvement) {
    const frames = Math.min(8, Math.max(2, Number(argument('--frames', '4')) || 4))
    const intervalle = Math.min(2_000, Math.max(60, Number(argument('--interval', '220')) || 220))
    // Plafond d'occurrences : un selecteur large (`.spinner` en compte des dizaines a l'ecran)
    // ferait exploser le nombre de captures. On borne, et on DIT ce qu'on a laisse de cote —
    // une troncature muette se lirait comme « tout est couvert ».
    const PLAFOND = 6

    const boites = await evaluer(`(() => {
      const noeuds = [...document.querySelectorAll(${JSON.stringify(selecteurMouvement)})]
      return {
        total: noeuds.length,
        boites: noeuds.slice(0, ${PLAFOND}).map((n) => {
          const r = n.getBoundingClientRect()
          // La photo ne prend que la part de la boite DANS la fenetre : Chrome ne rend jamais
          // celle d'une zone hors de la fenetre, et la capture expirait apres 120 s.
          const gauche = Math.max(r.left, 0)
          const haut = Math.max(r.top, 0)
          const largeurVue = Math.min(r.right, window.innerWidth) - gauche
          const hauteurVue = Math.min(r.bottom, window.innerHeight) - haut
          return {
            x: gauche + window.scrollX,
            y: haut + window.scrollY,
            largeur: Math.round(r.width),
            hauteur: Math.round(r.height),
            largeurVue: Math.round(largeurVue),
            hauteurVue: Math.round(hauteurVue),
            horsChamp: r.width >= 1 && r.height >= 1 && (largeurVue < 1 || hauteurVue < 1)
          }
        })
      }
    })()`)

    // Le comparateur vit DANS la page : Chrome sait decoder un PNG, Node sans dependance non.
    // Un pixel compte comme change des qu'un canal bouge de plus de 12/255 — au-dessus du bruit
    // d'anticrenelage, tres en dessous d'un deplacement reel.
    await evaluer(`(() => {
      window.__awCharger = (url) => new Promise((ok, ko) => {
        const img = new Image()
        img.onload = () => ok(img)
        img.onerror = ko
        img.src = url
      })
      window.__awDiff = async (a, b) => {
        const [ia, ib] = await Promise.all([window.__awCharger(a), window.__awCharger(b)])
        const w = Math.min(ia.naturalWidth, ib.naturalWidth)
        const h = Math.min(ia.naturalHeight, ib.naturalHeight)
        if (w < 1 || h < 1) return 0
        const lire = (img) => {
          const c = document.createElement('canvas')
          c.width = w
          c.height = h
          const ctx = c.getContext('2d')
          ctx.drawImage(img, 0, 0)
          return ctx.getImageData(0, 0, w, h).data
        }
        const pa = lire(ia)
        const pb = lire(ib)
        let changes = 0
        for (let i = 0; i < pa.length; i += 4) {
          if (
            Math.abs(pa[i] - pb[i]) > 12 ||
            Math.abs(pa[i + 1] - pb[i + 1]) > 12 ||
            Math.abs(pa[i + 2] - pb[i + 2]) > 12 ||
            Math.abs(pa[i + 3] - pb[i + 3]) > 12
          ) changes++
        }
        return changes / (w * h)
      }
      window.__awPlanche = []
      return true
    })()`)

    const occurrences = []
    for (const boite of boites.boites) {
      if (boite.largeur < 1 || boite.hauteur < 1 || boite.horsChamp) {
        occurrences.push({ ...boite, ratios: [] })
        continue
      }
      const clip = { x: boite.x, y: boite.y, width: boite.largeurVue, height: boite.hauteurVue }
      const prises = []
      for (let f = 0; f < frames; f++) {
        // scale 1 : le rendu VRAI. C'est ici que se joue l'honnetete de l'outil.
        const brut = await envoyer('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          captureBeyondViewport: false,
          clip: { ...clip, scale: 1 }
        })
        prises.push(`data:image/png;base64,${brut.data}`)
        if (f < frames - 1) await new Promise((r) => setTimeout(r, intervalle))
      }
      const ratios = []
      for (let f = 1; f < prises.length; f++) {
        ratios.push(
          Number(
            await evaluer(
              `window.__awDiff(${JSON.stringify(prises[f - 1])}, ${JSON.stringify(prises[f])})`
            )
          )
        )
      }
      occurrences.push({ ...boite, ratios })
      await evaluer(`(() => { window.__awPlanche.push(${JSON.stringify(prises)}); return true })()`)
    }

    if (boites.boites.length > 0) {
      // Planche de contact : les vignettes sont AGRANDIES sans lissage pour l'oeil humain. Elle
      // ILLUSTRE, elle ne juge pas — le verdict vient des ratios mesures a scale 1 ci-dessus.
      const planche = await evaluer(`(async () => {
        const G = window.__awPlanche
        const CELL = 96
        const MARGE = 8
        const lignes = G.length
        const colonnes = Math.max(...G.map((r) => r.length))
        const c = document.createElement('canvas')
        c.width = colonnes * (CELL + MARGE) + MARGE
        c.height = lignes * (CELL + MARGE) + MARGE
        const ctx = c.getContext('2d')
        ctx.fillStyle = '#0b0d13'
        ctx.fillRect(0, 0, c.width, c.height)
        ctx.imageSmoothingEnabled = false
        for (let l = 0; l < lignes; l++) {
          for (let col = 0; col < G[l].length; col++) {
            const img = await window.__awCharger(G[l][col])
            const x = MARGE + col * (CELL + MARGE)
            const y = MARGE + l * (CELL + MARGE)
            ctx.strokeStyle = 'rgba(255,255,255,.14)'
            ctx.strokeRect(x - 0.5, y - 0.5, CELL + 1, CELL + 1)
            ctx.drawImage(img, x, y, CELL, CELL)
          }
        }
        return c.toDataURL('image/png')
      })()`)
      mkdirSync(dirname(sortie), { recursive: true })
      writeFileSync(sortie, Buffer.from(String(planche).split(',')[1], 'base64'))
      noterSiBureauCache(sortie)
    }

    const verdictM = verdictMouvement({ selecteur: selecteurMouvement, occurrences })
    if (tauxDeLecture !== 1) await envoyer('Animation.setPlaybackRate', { playbackRate: 1 })
    await envoyer('Page.stopScreencast')
    await restaurerVue()
    socket.close()
    rendre(
      {
        ...verdictM,
        vue,
        ...(verdictEtatForce ? { etatForce: verdictEtatForce } : {}),
        ...(cssInjecte ? { cssInjecte } : {}),
        ...(themeForce ? { themeForce } : {}),
        ...(listeChoisie ? { listeChoisie } : {}),
        planche: boites.boites.length > 0 ? sortie : null,
        portUtilise,
        selecteur: selecteurMouvement,
        frames,
        intervalle,
        ...(tauxDeLecture !== 1 ? { ralenti: Math.round(1 / tauxDeLecture) } : {}),
        occurrencesTotal: boites.total,
        // Seules celles qui ont ete photographiees : une occurrence hors champ ou invisible est
        // listee, pas mesuree.
        occurrencesMesurees: occurrences.filter((o) => o.ratios.length > 0).length,
        ...(boites.total > occurrences.length
          ? { tronque: `${boites.total - occurrences.length} occurrence(s) non mesuree(s)` }
          : {}),
        occurrences,
        erreursConsole: erreursConsole.slice(0, 5),
        preuve: verdictM.ok
          ? `mouvement mesure sur ${occurrences.length} occurrence(s) de « ${selecteurMouvement} » : ` +
            occurrences
              .map((o, i) => `#${i + 1} ${o.largeur}x${o.hauteur} max=${Math.max(...o.ratios, 0)}`)
              .join(', ')
          : null
      },
      verdictM.ok ? 0 : 6
    )
  }

  // LE FONDU D'UNE VUE A L'AUTRE (2026-10-16) : la photo prise 1,2 s apres le clic de navigation
  // tombait en plein fondu dans l'instance cachee (ninja-chat.png). On attend que <html> perde la
  // classe du fondu ; s'il a fallu attendre, la page est remesuree, car l'etat lu plus tot etait
  // celui du fondu. Fondu encore en cours au bout de 10 s = `capture-pendant-le-fondu` (code 5).
  const fondu = await attendreFinDeTransition(lireFondu)
  if (fondu.attendu && !fondu.enTransition) {
    await new Promise((r) => setTimeout(r, 300))
    mesuresDom = await mesurerDom()
  }
  mesuresDom = { ...mesuresDom, enTransition: fondu.enTransition, fonduAttendu: fondu.attendu }
  // Le cadrage de la cible --scroll, lu JUSTE AVANT la photo : c'est lui que le verdict juge.
  const cadrage = cibleDefilement ? await mesurerCadrage() : undefined
  const capture = await envoyer('Page.captureScreenshot', { format: 'png', fromSurface: true })
  mkdirSync(dirname(sortie), { recursive: true })
  writeFileSync(sortie, Buffer.from(capture.data, 'base64'))
  noterSiBureauCache(sortie)
  const octetsPng = statSync(sortie).size

  const elementMesure = argument('--mesurer')
  let largeurs
  if (elementMesure) {
    const demandees = lireLargeurs(argument('--largeurs'))
    if (!demandees) {
      await restaurerVue()
      socket.close()
      rendre({ ok: false, echecs: ['largeurs-illisibles(--largeurs 1300,900)'], vue }, 9)
    }
    const height = Number(argument('--hauteur') ?? 800)
    const metriques = { height, deviceScaleFactor: 1, mobile: false }
    // Le bail de `--largeur` peut deja etre pris : `restaurerVue` le rend, sinon c'est celui-ci.
    libererLargeur ??= await bailDeviceMetricsOverride(envoyer, {
      ...metriques,
      width: demandees[0]
    })
    // Sans flux d'images, une fenetre cachee ne redessine plus apres un changement de taille : la photo expire.
    await ouvrirFlux()
    largeurs = []
    for (const width of demandees) {
      await envoyer('Emulation.setDeviceMetricsOverride', { ...metriques, width })
      await new Promise((r) => setTimeout(r, 700))
      const releve = (await evaluer(scriptMesure(elementMesure))) ?? { boite: null }
      const photo = sortie.replace(/\.png$/i, '') + `-${width}.png`
      if (releve.boite) {
        const { x, y, largeur, hauteur } = releve.boite
        const image = await envoyer('Page.captureScreenshot', {
          format: 'png',
          fromSurface: true,
          clip: {
            x: Math.max(0, x - 12),
            y: Math.max(0, y - 12),
            width: largeur + 24,
            height: hauteur + 60,
            scale: 1
          }
        })
        writeFileSync(photo, Buffer.from(image.data, 'base64'))
        noterSiBureauCache(photo)
      }
      largeurs.push({ largeur: width, ...releve, ...(releve.boite ? { photo } : {}) })
    }
  }

  // Le flux ouvert pour --click, --scroll ou --largeurs n'a plus de raison d'etre. Un echec de cet
  // arret ne touche pas les photos deja prises, et la connexion se ferme juste apres : on l'ignore.
  if (fluxOuvert) await envoyer('Page.stopScreencast').catch(() => {})
  await restaurerVue()
  socket.close()

  const mesures = {
    vue,
    ...mesuresDom,
    octetsPng,
    interfaceCapturee: interfaceCapturee(mesuresDom.adressePage ?? page.url, racineDepot()),
    ...(drapeau('--code-dev') ? { codeDevExige: true } : {}),
    ...(cibleDefilement ? { defilementVers: cibleDefilement, cadrage } : {}),
    ...(declencheur
      ? { declencheur, declencheurTrouve, elementsAvantClic, elementsVisiblesAvantClic }
      : {}),
    ...(vueAttendue !== vue ? { vueAttendue } : {}),
    ...(retraits !== undefined ? { retraits } : {}),
    ...(conversationOuverte ? { conversation: conversationOuverte } : {}),
    ...(tourChoisi ? { tour: tourChoisi } : {}),
    ...(listeChoisie ? { listeChoisie } : {}),
    ...(rapportClicPage ? { clicPage: rapportClicPage } : {}),
    ...(largeurs ? { largeurs } : {})
  }
  const verdictDeLaVue = verdictCapture(mesures)
  const echecs = [
    ...verdictDeLaVue.echecs,
    ...echecsDuClicPage(rapportClicPage),
    ...(largeurs ? verdictLargeurs(elementMesure, largeurs).echecs : [])
  ]
  const verdict = { ok: verdictDeLaVue.ok && echecs.length === 0, echecs }
  rendre(
    {
      ...verdict,
      vue,
      ...(verdictEtatForce ? { etatForce: verdictEtatForce } : {}),
      ...(cssInjecte ? { cssInjecte } : {}),
      ...(themeForce ? { themeForce } : {}),
      fichier: sortie,
      portUtilise,
      vueAvant,
      vueRestauree: aRestaurer ?? null,
      ...mesures,
      ...avertissementInterface(mesures.interfaceCapturee, process.env),
      ...avertissementProcessPrincipal(process.env),
      erreursConsole: erreursConsole.slice(0, 5),
      // Ce que le producteur peut CITER au juge comme preuve hors-modèle.
      preuve: verdict.ok
        ? `capture ${sortie} (${octetsPng} octets), vue « ${vueAttendue} » active, ${mesures.elements} éléments rendus`
        : null
    },
    verdict.ok ? 0 : 5
  )
}

// N'exécute le pilotage que lancé en CLI : les tests importent les fonctions pures.
if (lanceEnCli) {
  // Node 20 n'expose WebSocket qu'avec --experimental-websocket (global par défaut depuis Node 22).
  // Mesuré 2026-10-02 sur Node 20.20.2 : « ReferenceError: WebSocket is not defined » au branchement
  // CDP. Le script se relance lui-même avec l'option, au lieu d'exiger NODE_OPTIONS de l'appelant.
  // Cette relance vivait en TETE de module, donc s'executait aussi a l'IMPORT : sous Node 20, chaque
  // fichier de test qui importait une fonction pure relancait un process puis appelait
  // `process.exit`, et Vitest tuait le fichier (« process.exit unexpectedly called with "1" »).
  // Mesure 2026-10-10 (conv-160) : 4 fichiers de test sur 4 sans aucun test execute. Elle n'a de
  // sens qu'au lancement en CLI, juste avant `main()` — le seul code qui ouvre un WebSocket.
  if (
    typeof globalThis.WebSocket !== 'function' &&
    !process.execArgv.includes('--experimental-websocket')
  ) {
    const relance = spawnSync(
      process.execPath,
      ['--experimental-websocket', ...process.argv.slice(1)],
      {
        stdio: 'inherit'
      }
    )
    process.exit(relance.status ?? 1)
  }
  await main()
}
