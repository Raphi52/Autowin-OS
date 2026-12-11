/**
 * La VRAIE fenêtre de la mascotte du bureau (2026-10-25) — l'état, la page et le
 * placement vivent dans `mascotte.ts`, testés sans Electron.
 *
 * Même fenêtre que les cartes de fin de tour (`notification-popup-fenetre.ts`) : sans bordure,
 * transparente, au premier plan, hors de la barre des tâches, et qui ne prend JAMAIS le focus.
 * Aucun script dans la page : l'état y entre par une feuille de style ajoutée (`insertCSS`, qui
 * n'a pas besoin de JavaScript), le clic en sort par un lien vers un fragment.
 *
 * Elle se CACHE tant qu'une fenêtre d'Autowin est regardée : posée en bas à droite, elle couvrirait
 * le bas de la fenêtre (la saisie), pour la même raison que les cartes se ferment alors.
 *
 * Elle est RECRÉÉE au déverrouillage de la session (`recreerFenetre`) : née pendant une
 * coupure du Bureau à distance, elle ne se dessinait plus après la reconnexion.
 */
import {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  powerMonitor,
  screen,
  type IpcMainEvent
} from 'electron'
import { rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  avecLisereArcEnCiel,
  CANAL_GESTE_MASCOTTE,
  creerGlisserMascotte,
  creerSuiviMascotte,
  cssDeLEtat,
  estLaFermeture,
  etatDeLaMascotte,
  geometrieMascotte,
  gesteDeMascotte,
  htmlDeMascotte,
  issuePourLaMascotte,
  placerMascotteGardee,
  pointSurLaBille,
  positionPourLeStyle,
  PRELOAD_MASCOTTE,
  zoneDesCartes,
  type PositionMascotte
} from './mascotte'
import { entreesDuMenuMascotte } from './mascotte-menu'
import {
  ecrireMascotteAffichee,
  ecrirePositionMascotte,
  lirePositionMascotte,
  type StyleMascotte
} from './mascotte-reglage'
import { creerCompteDesRuns, type EvenementDeRun } from './mascotte-runs'
import type { FinDeTourPourNotification } from '../app/notification-fin-de-tour'
import type { Rect, ZoneDesCartes } from '../app/notification-popup'

export type DependancesMascotte = {
  /**
   * Les fils dont une réponse de chat est en cours, préparation comprise : leur nombre fait la
   * pastille « au travail », et chacun sort de « pour toi » ou « problème » (`suivi.repart`).
   */
  filsEnCours: () => readonly string[]
  /** Une fenêtre d'Autowin a le focus (ni une carte, ni la mascotte). */
  autowinRegardee: () => boolean
  /** Ramène Autowin sur ce fil. */
  ouvrirFil: (conversationId: string) => void
  /** Ramène Autowin, sans fil particulier. */
  ouvrirAutowin: () => void
  /** Le titre d'un fil, pour le menu du clic droit ; absent = son identifiant. */
  titreDuFil: (conversationId: string) => string | null | undefined
}

export type MascotteDuBureau = {
  /**
   * Chaque événement diffusé par le moteur (`broadcast`) : les départs et fins de run y sont
   * comptés, fenêtre principale fermée comprise (`mascotte-runs.ts`).
   */
  evenementDeRun: (evenement: EvenementDeRun) => void
  /** Un tour de chat vient de finir : il attend peut-être l'utilisateur. */
  finDeTour: (
    conversationId: string,
    fin: FinDeTourPourNotification & { tourDeFond?: boolean }
  ) => void
  /**
   * Branche la mascotte sur Autowin (une seule fois) ; sa fenêtre n'est créée que si elle est
   * affichée (`affichee`, le choix de Settings · Interface lu au démarrage), dans le `style` gardé
   * (magicien par défaut).
   */
  demarrer: (deps: DependancesMascotte, affichee: boolean, style?: StyleMascotte) => void
  /**
   * Le choix « Magicien / Basique » de Settings · Interface : la fenêtre est recréée
   * dans le nouveau style, la bille au même point de l'écran.
   */
  changerStyle: (style: StyleMascotte) => void
  /**
   * L'interrupteur de Settings · Interface. Masquée = fenêtre FERMÉE, pas seulement
   * cachée : rien ne reste à l'écran ni en mémoire. Réaffichée = fenêtre recréée.
   */
  afficher: (affichee: boolean) => void
  estLaMascotte: (fenetre: BrowserWindow | null) => boolean
  /**
   * La zone des cartes de fin de tour : à côté de la bille, là où elle est et sur SON écran, quand
   * elle est affichée ; sinon la zone reçue (l'écran principal), inchangée.
   */
  zoneDesCartes: (zone: Rect) => ZoneDesCartes
  /** La page d'une carte : avec le liseré arc-en-ciel quand la mascotte est affichée. */
  decorerCarte: (html: string) => string
  /**
   * Prévenu à chaque déplacement de la bille (glisser, lâcher, écran changé) : les cartes de fin
   * de tour se reposent contre elle et la suivent (« snap ensemble »).
   */
  quandElleBouge: (ecouteur: () => void) => void
}

/** Les réponses de chat n'émettent aucun événement de début : relues à ce rythme. */
const RYTHME_MS = 1500
/**
 * CLICS À TRAVERS LE PERSONNAGE : la fenêtre a grandi pour le chapeau, les bras et les
 * sorts, mais seule la bille (et sa croix) doit prendre les clics — une fenêtre transparente les
 * prend partout sinon (limite documentée d'Electron). Le pointeur est relu à ce rythme, et la
 * fenêtre laisse passer les clics (`setIgnoreMouseEvents`) dès qu'il n'est plus sur la bille. La
 * décision vient de la position lue par le moteur, pas d'un événement de la page : une fenêtre qui
 * laisse passer les clics ne reçoit plus le survol qui la réveillerait.
 */
const RYTHME_SURVOL_MS = 60

export function creerMascotteDuBureau(): MascotteDuBureau {
  const suivi = creerSuiviMascotte()
  const runs = creerCompteDesRuns()
  let deps: DependancesMascotte | null = null
  let affichee = true
  let style: StyleMascotte = 'magicien'
  /** `app.whenReady` passé : avant, aucune fenêtre ne peut naître. */
  let prete = false
  let win: BrowserWindow | null = null
  let chargee = false
  const glisser = creerGlisserMascotte()
  let feuilleCourante = ''
  let cleFeuille: string | null = null
  /** `true` : les clics passent à travers la fenêtre ; `null` = pas encore décidé. */
  let traversante: boolean | null = null
  let fileFeuilles: Promise<void> = Promise.resolve()
  const ecouteursDeplacement: Array<() => void> = []
  /** Un écouteur qui jette ne doit pas figer la bille au milieu d'un glisser. */
  const aBouge = (): void => {
    for (const ecouteur of ecouteursDeplacement) {
      try {
        ecouteur()
      } catch (erreur) {
        console.warn('[mascotte] cartes non replacées —', String(erreur))
      }
    }
  }

  /**
   * Les fils en cours, relus à chaque battement : les réponses de chat n'émettent aucun événement de
   * début. Un fil reparti au travail quitte « pour toi » avant que l'état soit calculé.
   */
  const filsEnCours = (): readonly string[] => {
    const enCours = deps?.filsEnCours() ?? []
    for (const conversationId of enCours) suivi.repart(conversationId)
    return enCours
  }

  const etatCourant = (): ReturnType<typeof etatDeLaMascotte> =>
    etatDeLaMascotte({
      toursEnCours: filsEnCours().length,
      runsActifs: runs.nombre(),
      filsEnAttente: suivi.filsEnAttente(),
      filsEnEchec: suivi.filsEnEchec()
    })

  /** Pose la feuille de l'état si elle a changé ; une à la fois, dans l'ordre. */
  const rafraichir = (): void => {
    if (!win || win.isDestroyed() || !chargee) return
    const feuille = cssDeLEtat(etatCourant(), style)
    if (feuille === feuilleCourante) return
    feuilleCourante = feuille
    const contenu = win.webContents
    fileFeuilles = fileFeuilles
      .then(async () => {
        if (contenu.isDestroyed()) return
        const nouvelle = await contenu.insertCSS(feuille)
        if (cleFeuille) await contenu.removeInsertedCSS(cleFeuille)
        cleFeuille = nouvelle
      })
      .catch((erreur: unknown) => {
        // Une feuille refusée laisse l'état précédent affiché : la prochaine relecture réessaie.
        feuilleCourante = ''
        console.warn('[mascotte] état non appliqué —', String(erreur))
      })
  }

  /** Visible seulement quand elle est affichée et que personne ne regarde Autowin. */
  const ajusterVisibilite = (): void => {
    if (!win || win.isDestroyed() || !chargee || !deps) return
    if (!affichee || deps.autowinRegardee()) {
      if (win.isVisible()) win.hide()
    } else if (!win.isVisible()) win.showInactive()
  }

  /** La place gardée si elle est encore sur un écran, sinon le coin au-dessus de l'horloge. */
  const placement = (): ReturnType<typeof placerMascotteGardee> =>
    placerMascotteGardee(
      lirePositionMascotte(),
      screen.getAllDisplays().map((ecran) => ecran.workArea),
      screen.getPrimaryDisplay().workArea,
      style
    )

  const placer = (): void => {
    if (!win || win.isDestroyed()) return
    win.setBounds(placement())
    aBouge()
  }

  /** Le clic sur la bille : le fil qui t'attend, sinon Autowin. Lu AVANT que l'ouverture l'efface. */
  const cliquer = (): void => {
    if (!deps) return
    const { fil } = etatCourant()
    if (fil) deps.ouvrirFil(fil)
    else deps.ouvrirAutowin()
  }

  /**
   * Le clic droit (ligne 12 du scout) : TOUS les fils qui t'attendent, le clic gauche n'en
   * ouvrant qu'un (`mascotte-menu.ts`). Lu par l'événement `context-menu` du moteur : la page n'a
   * aucun script, et le préchargement n'écoute que le bouton gauche. `x`/`y` sont relatifs à la
   * fenêtre, comme `popup` les attend.
   */
  const montrerMenu = (fenetre: BrowserWindow, x: number, y: number): void => {
    const dependances = deps
    if (!dependances) return
    // Même liste que la bille, sans attendre le prochain battement.
    filsEnCours()
    const modele = entreesDuMenuMascotte({
      filsEnAttente: suivi.filsEnAttente(),
      filsEnEchec: suivi.filsEnEchec(),
      titreDuFil: dependances.titreDuFil
    }).map((entree): Electron.MenuItemConstructorOptions => {
      switch (entree.type) {
        case 'fil':
          return {
            label: entree.libelle,
            click: () => dependances.ouvrirFil(entree.conversationId)
          }
        case 'info':
          return { label: entree.libelle, enabled: false }
        case 'separateur':
          return { type: 'separator' }
        case 'autowin':
          return { label: entree.libelle, click: () => dependances.ouvrirAutowin() }
      }
    })
    Menu.buildFromTemplate(modele).popup({ window: fenetre, x: Math.round(x), y: Math.round(y) })
  }

  /** Le lâcher d'un glisser : ramenée entière sur l'écran, puis la place est gardée. */
  const poser = (fenetre: BrowserWindow, position: PositionMascotte): void => {
    const rect = placerMascotteGardee(
      position,
      screen.getAllDisplays().map((ecran) => ecran.workArea),
      screen.getPrimaryDisplay().workArea,
      style
    )
    fenetre.setBounds(rect)
    aBouge()
    try {
      ecrirePositionMascotte({ x: rect.x, y: rect.y })
    } catch (erreur) {
      console.warn('[mascotte] place non gardée —', String(erreur))
    }
  }

  /**
   * Les gestes du préchargement (`PRELOAD_MASCOTTE`), acceptés de LA fenêtre de la bille seulement.
   * Pendant un glisser, `setBounds` avec la taille fixe : un `setPosition` entre deux écrans
   * d'échelles différentes peut changer la taille de la fenêtre.
   */
  const surGeste = (evenement: IpcMainEvent, brut: unknown, x: unknown, y: unknown): void => {
    const fenetre = win
    if (!fenetre || fenetre.isDestroyed() || evenement.sender !== fenetre.webContents) return
    const recu = gesteDeMascotte(brut, x, y)
    if (!recu) return
    const { geste, curseur } = recu
    if (geste === 'appui') {
      const [x, y] = fenetre.getPosition()
      glisser.appui(curseur, { x, y })
      return
    }
    if (geste === 'bouge') {
      const position = glisser.bouge(curseur)
      if (position) {
        const { largeur, hauteur } = geometrieMascotte(style)
        fenetre.setBounds({ ...position, width: largeur, height: hauteur })
        aBouge()
      }
      return
    }
    const fin = geste === 'lache' ? glisser.lache(curseur) : glisser.annule(curseur)
    if (fin?.type === 'clic') cliquer()
    else if (fin?.type === 'pose') poser(fenetre, fin.position)
  }

  /** La bille sous le pointeur prend les clics ; partout ailleurs, ils passent au bureau. */
  const suivreLePointeur = (): void => {
    const fenetre = win
    if (!fenetre || fenetre.isDestroyed() || !fenetre.isVisible()) return
    const [x, y] = fenetre.getPosition()
    const curseur = screen.getCursorScreenPoint()
    const traverse = !pointSurLaBille({ x: curseur.x - x, y: curseur.y - y }, style)
    if (traverse === traversante) return
    traversante = traverse
    fenetre.setIgnoreMouseEvents(traverse)
  }

  const creerFenetre = (): void => {
    const fichier = join(tmpdir(), `autowin-mascotte-${process.pid}.html`)
    const preload = join(tmpdir(), `autowin-mascotte-${process.pid}.preload.js`)
    writeFileSync(fichier, htmlDeMascotte(style), 'utf8')
    writeFileSync(preload, PRELOAD_MASCOTTE, 'utf8')
    win = new BrowserWindow({
      ...placement(),
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      // Déplacée par le moteur pendant un glisser de la bille (`surGeste`).
      movable: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      focusable: false,
      alwaysOnTop: true,
      title: 'Autowin — mascotte',
      webPreferences: {
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        // Pour le seul préchargement : la page, elle, interdit tout script (sa politique de contenu).
        javascript: true,
        preload,
        spellcheck: false
      }
    })
    const fenetre = win
    // Une fenêtre neuve n'a pas forcément la taille de l'ancienne (style changé) : les
    // cartes ouvertes se recollent contre elle.
    aBouge()
    traversante = null
    const survol = setInterval(suivreLePointeur, RYTHME_SURVOL_MS)
    survol.unref?.()
    fenetre.webContents.on('did-finish-load', () => {
      chargee = true
      feuilleCourante = ''
      cleFeuille = null
      rafraichir()
      ajusterVisibilite()
    })
    // La croix : navigation INTERNE vers `#fermer`. Le clic de la bille passe par `surGeste`.
    fenetre.webContents.on('did-navigate-in-page', (_evenement, url, principale) => {
      if (principale && deps && estLaFermeture(url)) fermerDepuisLaBille()
    })
    fenetre.webContents.on('context-menu', (_evenement, params) => {
      try {
        montrerMenu(fenetre, params.x, params.y)
      } catch (erreur) {
        // Sans menu, le clic gauche ouvre toujours le fil le plus récent.
        console.warn('[mascotte] menu non affiché —', String(erreur))
      }
    })
    fenetre.webContents.on('will-navigate', (evenement) => evenement.preventDefault())
    fenetre.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    fenetre.once('closed', () => {
      clearInterval(survol)
      rmSync(fichier, { force: true })
      rmSync(preload, { force: true })
      if (win === fenetre) win = null
      chargee = false
    })
    fenetre.loadFile(fichier).catch((erreur: unknown) => {
      // Sans page, pas de mascotte : les cartes et la bulle Windows préviennent toujours.
      console.warn('[mascotte] page non chargée —', String(erreur))
      if (!fenetre.isDestroyed()) fenetre.close()
    })
  }

  /** Crée la fenêtre si elle doit exister et n'existe pas encore. */
  const assurerFenetre = (): void => {
    if (!prete || !deps || !affichee || (win && !win.isDestroyed())) return
    try {
      creerFenetre()
    } catch (erreur) {
      console.warn('[mascotte] fenêtre impossible —', String(erreur))
    }
  }

  /**
   * RECONNEXION DU BUREAU À DISTANCE (2026-10-28) : une fenêtre transparente née pendant
   * une coupure de la session ne dessinait plus rien après la reconnexion. Windows l'affichait, sa
   * page se croyait visible, mais le moteur ne produisait aucune image (Autowin relancé à 22:04:27,
   * session coupée de 22:03:53 à 23:01:54, « capture sans image en 4 s » à 23:31:42) ; une fenêtre
   * recréée, elle, se dessine. Electron ne signale pas la reconnexion elle-même, mais elle
   * déverrouille la session (journal Windows : 4778 puis 4801), ce qu'il signale par `unlock-screen`.
   * Un simple déverrouillage la recrée donc aussi : invisible, l'état vit hors de la fenêtre.
   */
  const recreerFenetre = (motif: string): void => {
    const ancienne = win
    if (!ancienne || ancienne.isDestroyed()) {
      assurerFenetre()
      return
    }
    // Après l'écouteur `closed` de `creerFenetre`, qui libère `win` : la neuve peut naître.
    ancienne.once('closed', () => assurerFenetre())
    ancienne.close()
    console.info(`[mascotte] ${motif} — fenêtre recréée`)
  }

  /**
   * MAGICIEN OU BASIQUE : la page, la taille de la fenêtre et la zone qui prend les
   * clics changent avec le style ; la fenêtre est donc recréée, comme au déverrouillage. La place
   * gardée suit (`positionPourLeStyle`) : la bille ne saute pas quand on change de style.
   */
  const changerStyle = (nouveau: StyleMascotte): void => {
    if (nouveau === style) return
    const avant = style
    style = nouveau
    const gardee = lirePositionMascotte()
    if (gardee) {
      try {
        ecrirePositionMascotte(positionPourLeStyle(gardee, avant, nouveau))
      } catch (erreur) {
        console.warn('[mascotte] place non gardée —', String(erreur))
      }
    }
    recreerFenetre('style changé')
  }

  const visible = (): boolean => deps !== null && affichee

  const afficher = (oui: boolean): void => {
    affichee = oui
    if (oui) {
      assurerFenetre()
      ajusterVisibilite()
    } else if (win && !win.isDestroyed()) win.close()
  }

  /**
   * La croix de la bille : le MÊME choix que l'interrupteur « Masquée » de Settings ·
   * Interface, donc gardé — fermée, elle ne revient pas au prochain démarrage, et c'est
   * l'interrupteur qui la rouvre. Un enregistrement impossible la ferme quand même : l'utilisateur
   * a demandé qu'elle parte, elle ne reviendra qu'au prochain démarrage.
   */
  function fermerDepuisLaBille(): void {
    try {
      ecrireMascotteAffichee(false)
    } catch (erreur) {
      console.warn('[mascotte] fermeture non gardée —', String(erreur))
    }
    afficher(false)
  }

  return {
    evenementDeRun: (evenement) => {
      if (evenement.type !== 'orchestrate-start' && evenement.type !== 'orchestrate-end') return
      runs.evenement(evenement)
      rafraichir()
    },
    finDeTour: (conversationId, fin) => {
      if (!deps) return
      const issue = issuePourLaMascotte(fin, deps.autowinRegardee())
      if (!issue) return
      suivi.finDeTour(conversationId, issue)
      rafraichir()
    },
    demarrer: (dependances, afficheeAuDemarrage, styleAuDemarrage) => {
      if (deps) return
      deps = dependances
      affichee = afficheeAuDemarrage
      if (styleAuDemarrage) style = styleAuDemarrage
      ipcMain.on(CANAL_GESTE_MASCOTTE, surGeste)
      void app.whenReady().then(() => {
        prete = true
        assurerFenetre()
        // Regarder Autowin efface « pour toi » et « problème », comme les cartes, et cache la bille.
        app.on('browser-window-focus', (_evenement, fenetre) => {
          if (fenetre === win || !deps?.autowinRegardee()) return
          suivi.regarde()
          rafraichir()
          ajusterVisibilite()
        })
        // Le focus part peut-être vers une autre fenêtre d'Autowin : on relit juste après.
        app.on('browser-window-blur', () => {
          setTimeout(ajusterVisibilite, 120).unref?.()
        })
        screen.on('display-metrics-changed', placer)
        screen.on('display-added', placer)
        screen.on('display-removed', placer)
        powerMonitor.on('unlock-screen', () => recreerFenetre('session déverrouillée'))
        // 2026-11-01, « même hors d'Autowin je ne vois pas la mascotte » : la visibilité
        // ne se relisait qu'au `browser-window-blur` ; un focus perdu sans cet événement (fenêtre
        // cachée ou détruite qui le portait) la laissait masquée pour toujours. Relue à chaque battement.
        setInterval(() => {
          rafraichir()
          ajusterVisibilite()
        }, RYTHME_MS).unref?.()
      })
    },
    afficher,
    changerStyle,
    estLaMascotte: (fenetre) => fenetre !== null && fenetre === win,
    zoneDesCartes: (zone) => {
      if (!visible()) return zone
      // La fenêtre si elle existe ; pas encore créée, la place où elle va naître.
      const bille = win && !win.isDestroyed() ? win.getBounds() : placement()
      return zoneDesCartes(bille, screen.getDisplayMatching(bille).workArea, style)
    },
    decorerCarte: (html) => (visible() ? avecLisereArcEnCiel(html) : html),
    quandElleBouge: (ecouteur) => {
      ecouteursDeplacement.push(ecouteur)
    }
  }
}
