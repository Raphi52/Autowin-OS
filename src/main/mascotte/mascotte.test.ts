import { describe, expect, it } from 'vitest'
import {
  avecLisereArcEnCiel,
  CANAL_GESTE_MASCOTTE,
  creerGlisserMascotte,
  creerSuiviMascotte,
  cssDeLAccueil,
  cssDeLEtat,
  estLaFermeture,
  etatDeLaMascotte,
  geometrieMascotte,
  gesteDeMascotte,
  HALO_DANS_LA_FENETRE,
  HAUTEUR_MASCOTTE,
  htmlDeMascotte,
  issuePourLaMascotte,
  LARGEUR_MASCOTTE,
  placerMascotte,
  placerMascotteGardee,
  pointSurLaBille,
  positionPourLeStyle,
  PRELOAD_MASCOTTE,
  RETRAIT_COTE,
  SEUIL_GLISSER_PX,
  zoneDesCartes
} from './mascotte'
import { CENTRE_BILLE, RAYON_GLYPHE } from './mascotte-personnage'
import { disposerPopups, htmlDePopup, type Rect } from '../app/notification-popup'

const VIDE = { toursEnCours: 0, runsActifs: 0, filsEnAttente: [], filsEnEchec: [] }
const HALO = HALO_DANS_LA_FENETRE

describe('mascotte sur l’accueil d’un fil vide (conv-1401)', () => {
  const calme = { etat: 'calme', pastille: null, fil: null } as const

  it('dormir, c’est son état calme du bureau, dans les deux styles', () => {
    expect(cssDeLAccueil('sommeil', 0)).toBe(cssDeLEtat(calme))
    expect(cssDeLAccueil('sommeil', 0, 'basique')).toBe(cssDeLEtat(calme, 'basique'))
  })

  it('dès qu’un agent tourne, elle travaille avec le vrai compte, même endormie', () => {
    const travail = { etat: 'travail', pastille: '3', fil: null } as const
    expect(cssDeLAccueil('sommeil', 3)).toBe(cssDeLEtat(travail))
    expect(cssDeLAccueil('eveil', 3, 'basique')).toBe(cssDeLEtat(travail, 'basique'))
    // Le compte s'arrête à 99 : la dizaine et l'unité affichées sont toutes deux un 9.
    expect(cssDeLAccueil('eveil', 150)).toContain('body .vd9{display:inline}')
    expect(cssDeLAccueil('eveil', 150)).toContain('body .vu9{display:inline}')
  })

  it('le coucou reprend ses bras levés, sans aucun chiffre', () => {
    const feuille = cssDeLAccueil('coucou', 0)
    expect(feuille).toContain('body .EA{display:inline}')
    expect(feuille).not.toMatch(/body \.v[du]?\d/)
  })

  it('éveillée : yeux ouverts, bras au repos, ni sommeil ni halo', () => {
    const feuille = cssDeLAccueil('eveil', 0)
    expect(feuille).toContain('body .fA{display:inline}')
    expect(feuille).toContain('body .ER{display:inline}')
    expect(feuille).not.toContain('body .fR')
    expect(feuille).not.toContain('body .z')
    expect(feuille).not.toContain('body .h')
  })

  it('elle lit dans son vrai grimoire, sans lancer de sort', () => {
    const feuille = cssDeLAccueil('lecture', 0)
    expect(feuille).toContain('body .LG{display:inline}')
    expect(feuille).not.toContain('body .ET{')
    expect(feuille).not.toContain('body .GF')
    // Le groupe du grimoire ouvert porte bien la classe que cette feuille allume.
    expect(htmlDeMascotte()).toContain('class="ET LG"')
  })

  it('la bille basique reste entière, éveillée, et son halo tourne quand elle lit', () => {
    expect(cssDeLAccueil('eveil', 0, 'basique')).toBe('')
    expect(cssDeLAccueil('lecture', 0, 'basique')).toBe(
      cssDeLEtat({ etat: 'travail', pastille: null, fil: null }, 'basique')
    )
  })
})

describe('mascotte du bureau — Bille · pastille (conv-1145)', () => {
  it('calme quand rien ne tourne ni n’attend : pas de pastille, le clic ouvre Autowin', () => {
    expect(etatDeLaMascotte(VIDE)).toEqual({ etat: 'calme', pastille: null, fil: null })
  })

  it('au travail : la pastille compte les réponses de chat ET les runs en cours', () => {
    expect(etatDeLaMascotte({ ...VIDE, toursEnCours: 2, runsActifs: 1 })).toEqual({
      etat: 'travail',
      pastille: '3',
      fil: null
    })
    // Le vrai nombre jusqu'à 99 (« au lieu de 9+ ») ; au-delà, la pastille reste à 99.
    expect(etatDeLaMascotte({ ...VIDE, toursEnCours: 12 }).pastille).toBe('12')
    expect(etatDeLaMascotte({ ...VIDE, toursEnCours: 60, runsActifs: 39 }).pastille).toBe('99')
    expect(etatDeLaMascotte({ ...VIDE, toursEnCours: 150 }).pastille).toBe('99')
  })

  it('pour toi l’emporte sur le travail ; le clic ouvre le fil le plus récent', () => {
    expect(
      etatDeLaMascotte({ ...VIDE, toursEnCours: 3, filsEnAttente: ['conv-1', 'conv-2'] })
    ).toEqual({ etat: 'attente', pastille: '2', fil: 'conv-2' })
  })

  it('un échec l’emporte sur tout, pastille « ! »', () => {
    expect(
      etatDeLaMascotte({ ...VIDE, toursEnCours: 1, filsEnAttente: ['a'], filsEnEchec: ['b'] })
    ).toEqual({ etat: 'probleme', pastille: '!', fil: 'b' })
  })

  it('un fil n’est qu’à une place, sa dernière issue l’emporte ; regarder Autowin efface tout', () => {
    const suivi = creerSuiviMascotte()
    suivi.finDeTour('conv-1', 'echec')
    suivi.finDeTour('conv-2', 'prete')
    suivi.finDeTour('conv-1', 'prete')
    expect(suivi.filsEnEchec()).toEqual([])
    expect(suivi.filsEnAttente()).toEqual(['conv-2', 'conv-1'])
    suivi.regarde()
    expect(suivi.filsEnAttente()).toEqual([])
    expect(suivi.filsEnEchec()).toEqual([])
  })

  // « les lots mettent pas à jour la mascotte » (conv-2422) : le chef d'un plan, réveillé par
  // un lot, ou un lot relancé, repartait sans que personne ait regardé Autowin ; resté « pour toi »,
  // il masquait « au travail » jusqu'à la fin du plan.
  it('un fil qui repart au travail n’attend plus l’utilisateur, échec compris', () => {
    const suivi = creerSuiviMascotte()
    suivi.finDeTour('chef', 'prete')
    suivi.finDeTour('lot-1', 'echec')
    suivi.finDeTour('lot-2', 'prete')
    suivi.repart('chef')
    suivi.repart('lot-1')
    expect(suivi.filsEnAttente()).toEqual(['lot-2'])
    expect(suivi.filsEnEchec()).toEqual([])
    suivi.repart('lot-2')
    expect(
      etatDeLaMascotte({
        ...VIDE,
        toursEnCours: 3,
        filsEnAttente: suivi.filsEnAttente(),
        filsEnEchec: suivi.filsEnEchec()
      })
    ).toEqual({ etat: 'travail', pastille: '3', fil: null })
  })

  it('même règle que la carte de fin de tour : arrêté, de fond ou regardé ne compte pas', () => {
    const fin = { ok: true, cancelled: false, text: 'fini' }
    expect(issuePourLaMascotte(fin, false)).toBe('prete')
    expect(issuePourLaMascotte({ ...fin, ok: false, error: 'boom' }, false)).toBe('echec')
    expect(issuePourLaMascotte({ ...fin, cancelled: true }, false)).toBeNull()
    expect(issuePourLaMascotte({ ...fin, tourDeFond: true }, false)).toBeNull()
    expect(issuePourLaMascotte(fin, true)).toBeNull()
  })

  it('posée dans le coin de la zone de travail, donc au-dessus de l’horloge', () => {
    const zone = { x: 0, y: 0, width: 1920, height: 1032 }
    const rect = placerMascotte(zone)
    expect(rect.width).toBe(LARGEUR_MASCOTTE)
    expect(rect.height).toBe(HAUTEUR_MASCOTTE)
    expect(rect.x + rect.width).toBeLessThanOrEqual(zone.width)
    expect(rect.y + rect.height).toBeLessThanOrEqual(zone.height)
    expect(rect.x + rect.width).toBeGreaterThan(zone.width - 20)
  })

  it('les cartes sortent à sa gauche, au ras du personnage sans le recouvrir (conv-1195, conv-1227)', () => {
    const zone = { x: 0, y: 0, width: 1920, height: 1032 }
    const bille = placerMascotte(zone)
    const cartes = disposerPopups(zoneDesCartes(bille, zone), [140, 200])
    // « snap ensemble » : le bord droit de chaque carte touche le bord du dessin (bras, sorts).
    for (const carte of cartes) expect(carte.x + carte.width).toBe(bille.x + RETRAIT_COTE)
    // La plus récente a son bas au niveau du bas du halo.
    expect(cartes[0].y + cartes[0].height).toBe(bille.y + HALO.y + HALO.taille)
  })

  describe('les cartes suivent la bille glissée ailleurs (conv-1142)', () => {
    const ecran = { x: 0, y: 0, width: 1920, height: 1032 }
    const bille = (x: number, y: number): Rect => ({
      x,
      y,
      width: LARGEUR_MASCOTTE,
      height: HAUTEUR_MASCOTTE
    })
    const recouvre = (a: Rect, b: Rect): boolean =>
      a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
    /** Le halo de la bille, dans sa fenêtre. */
    const halo = (b: Rect): Rect => ({
      x: b.x + HALO.x,
      y: b.y + HALO.y,
      width: HALO.taille,
      height: HALO.taille
    })
    /** Le dessin du personnage : seule la bande transparente des côtés peut passer sous une carte. */
    const dessin = (b: Rect): Rect => ({
      x: b.x + RETRAIT_COTE,
      y: b.y,
      width: b.width - 2 * RETRAIT_COTE,
      height: b.height
    })
    /** Quatre cartes (le maximum de la pile), de la plus récente à la plus ancienne. */
    const cartes = (b: Rect, zone: Rect = ecran): Rect[] =>
      disposerPopups(zoneDesCartes(b, zone), [159, 101, 159, 101])

    it('en haut à gauche : à sa droite, la plus récente au niveau de son haut, la pile descend', () => {
      const b = bille(20, 30)
      const [recente, ...autres] = cartes(b)
      expect(recente.x).toBe(20 + LARGEUR_MASCOTTE - RETRAIT_COTE)
      expect(recente.y).toBe(30 + HALO.y)
      for (const carte of autres) expect(carte.y).toBeGreaterThan(recente.y)
    })

    it('en bas à gauche : à sa droite, la plus récente au niveau de son bas, la pile monte', () => {
      const b = bille(20, 900)
      const [recente, ...autres] = cartes(b)
      expect(recente.x).toBe(20 + LARGEUR_MASCOTTE - RETRAIT_COTE)
      expect(recente.y + recente.height).toBe(900 + HALO.y + HALO.taille)
      for (const carte of autres) expect(carte.y).toBeLessThan(recente.y)
    })

    it('en haut au milieu : à sa gauche, et la pile descend', () => {
      const b = bille(1000, 200)
      const [recente] = cartes(b)
      expect(recente.x + recente.width).toBe(1000 + RETRAIT_COTE)
      expect(recente.y).toBe(200 + HALO.y)
    })

    it('aucune carte ne recouvre le personnage, ni ne sort de l’écran, où que soit la bille', () => {
      for (const [x, y] of [
        [0, 0],
        [20, 30],
        [20, 900],
        [1000, 200],
        [1000, 700],
        [1920 - LARGEUR_MASCOTTE, 0],
        [1920 - LARGEUR_MASCOTTE, 1032 - HAUTEUR_MASCOTTE],
        [500, 476]
      ]) {
        const b = bille(x, y)
        for (const carte of cartes(b)) {
          expect(recouvre(carte, halo(b)), `bille en ${x},${y}`).toBe(false)
          expect(recouvre(carte, dessin(b)), `personnage en ${x},${y}`).toBe(false)
          expect(carte.x).toBeGreaterThanOrEqual(0)
          expect(carte.x + carte.width).toBeLessThanOrEqual(1920)
          expect(carte.y).toBeGreaterThanOrEqual(0)
          expect(carte.y + carte.height).toBeLessThanOrEqual(1032)
        }
      }
    })

    it('sur un second écran : les cartes restent sur cet écran', () => {
      const second = { x: 1920, y: 0, width: 1280, height: 984 }
      for (const carte of cartes(bille(2000, 100), second)) {
        expect(carte.x).toBeGreaterThanOrEqual(1920)
        expect(carte.x + carte.width).toBeLessThanOrEqual(1920 + 1280)
      }
    })
  })

  it('la page n’a aucun script, et sa politique de contenu les interdit (conv-1142)', () => {
    const html = htmlDeMascotte()
    // `\son…=` : un attribut de gestionnaire (`onclick=`), pas le `content=` de la politique.
    expect(html).not.toMatch(/<script|javascript:|\son\w+=/iu)
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">`
    )
  })

  it('chaque état allume son halo, son chiffre et ses gestes (conv-1227)', () => {
    const travail = cssDeLEtat({ etat: 'travail', pastille: '3', fil: null })
    // Le 3 dans l'étoile, et la baguette qui écrit CE 3.
    expect(travail).toContain('body .v3{display:inline}')
    expect(travail).toContain('body .t3{display:inline}')
    expect(travail).toContain('body .ET{display:inline}')
    // Le glyphe : couronne et étoile tournent en sens contraires.
    expect(travail).toMatch(/body \.h \.ge\{animation:ot [\d.]+s linear infinite\}/u)
    expect(travail).toMatch(/body \.h \.gi\{animation:ot [\d.]+s linear infinite reverse\}/u)
    const attente = cssDeLEtat({ etat: 'attente', pastille: '1', fil: 'c' })
    expect(attente).toContain('#f0c75e')
    expect(attente).toContain('body .EA{display:inline}')
    expect(attente).toContain('body .v1{display:inline}')
    const probleme = cssDeLEtat({ etat: 'probleme', pastille: '!', fil: 'c' })
    expect(probleme).toContain('body .vx{display:inline}')
    expect(probleme).toContain('#e5534b')
    const calme = cssDeLEtat({ etat: 'calme', pastille: null, fil: null })
    expect(calme).not.toMatch(/\.v[0-9px]\{/u)
    expect(calme).toContain('.z{display:block}')
    expect(calme).toContain('body .fR{display:inline}')
    // Opaque au repos : aucune opacité réduite sur le personnage.
    expect(calme).not.toMatch(/opacity/u)
  })

  it('le halo est un grand glyphe de runes, qui tient dans la fenêtre (conv-1227)', () => {
    // L'ancien cercle avait un rayon de 30 px ; « je le veux plus gros ».
    expect(RAYON_GLYPHE).toBeGreaterThanOrEqual(44)
    // Avec son trait (1,1 px), il reste hors de la bande des cartes et dans la fenêtre.
    const bord = RAYON_GLYPHE + 1
    expect(CENTRE_BILLE.x - bord).toBeGreaterThanOrEqual(RETRAIT_COTE)
    expect(CENTRE_BILLE.x + bord).toBeLessThanOrEqual(LARGEUR_MASCOTTE - RETRAIT_COTE)
    expect(CENTRE_BILLE.y - bord).toBeGreaterThanOrEqual(0)
    expect(CENTRE_BILLE.y + bord).toBeLessThanOrEqual(HAUTEUR_MASCOTTE)
    const html = htmlDeMascotte()
    const glyphe = /<svg class="h"[^>]*>(.*?)<\/svg>/su.exec(html)?.[1] ?? ''
    expect(glyphe).toContain('class="ge"')
    expect(glyphe).toContain('class="gi"')
    expect(glyphe).toContain(`r="${RAYON_GLYPHE}"`)
    // 24 signes autour : 20 runes et 4 losanges.
    expect(glyphe.match(/translate\(32 /gu)?.length).toBe(24)
  })

  it('les règles d’état pèsent plus que la page (une feuille insertCSS perd à poids égal)', () => {
    for (const etat of ['calme', 'travail', 'attente', 'probleme'] as const) {
      const css = cssDeLEtat({ etat, pastille: etat === 'calme' ? null : '1', fil: null })
      for (const regle of css.split('\n'))
        for (const selecteur of regle.slice(0, regle.indexOf('{')).split(','))
          expect(selecteur.startsWith('body ')).toBe(true)
    }
  })

  it('toutes les couches de la bille gardent l’ordre de la page, même celle qui tourne', () => {
    // Une couche transformée passe sinon DEVANT ses sœurs : la bille qui tourne cachait le reflet.
    expect(htmlDeMascotte()).toMatch(/\.ob>\*\{[^}]*transform:rotate\(0deg\)/u)
  })

  it('le nombre est le chiffre qui brille dans l’étoile du chapeau, pas l’étoile (conv-1227)', () => {
    const html = htmlDeMascotte()
    // Un chiffre dessiné par chiffre possible, centré sur l'étoile (x = 25 de la boîte de la bille) ;
    // un nombre à deux chiffres allume une dizaine et une unité, 0 compris.
    for (const v of ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'])
      expect(html).toContain(`>${v}</text>`)
    expect(html).not.toContain('>9+</text>')
    expect(cssDeLEtat({ etat: 'travail', pastille: '47', fil: null })).toContain(
      'body .vd4{display:inline}'
    )
    expect(cssDeLEtat({ etat: 'travail', pastille: '47', fil: null })).toContain(
      'body .vu7{display:inline}'
    )
    expect(html).toMatch(/<text class="ch nb v3" x="25"/u)
    // C'est le chiffre qui a la lueur animée ; l'étoile, jaune et pleine (« l'étoile
    // du chapeau fais-la jaune »), n'a ni classe ni lueur.
    expect(html).toMatch(/\.p \.nb\{animation:nb /u)
    expect(html).toMatch(/<path d="M25 -13\.5[^"]*" fill="#ffd23f" stroke="#fff0a8"[^>]*\/>/u)
  })

  it('aucune zone de glisser Windows : elle mangerait le clic de la bille (conv-1142)', () => {
    const html = htmlDeMascotte()
    expect(html).not.toContain('app-region')
    expect(html).not.toContain('class="g"')
    expect(html).toMatch(/\.ob\{[^}]*cursor:pointer/u)
  })

  it('se ferme par sa croix, lue sur la navigation interne, posée devant la bille (conv-1142)', () => {
    expect(htmlDeMascotte()).toContain('<a class="f" href="#fermer"')
    expect(htmlDeMascotte()).toMatch(/\.f\{position:absolute;z-index:2/u)
    expect(estLaFermeture('file:///C:/x/mascotte.html#fermer')).toBe(true)
    expect(estLaFermeture('file:///C:/x/mascotte.html#ailleurs')).toBe(false)
  })

  it('clic ou glisser : tranché par la distance du curseur entre l’appui et le lâcher', () => {
    const geste = creerGlisserMascotte()
    const fenetre = { x: 1000, y: 800 }
    // Un tremblement sous le seuil reste un clic, et la fenêtre ne bouge pas.
    geste.appui({ x: 50, y: 50 }, fenetre)
    expect(geste.bouge({ x: 50 + SEUIL_GLISSER_PX, y: 50 - SEUIL_GLISSER_PX })).toBeNull()
    expect(geste.lache({ x: 52, y: 51 })).toEqual({ type: 'clic' })
    // Au-delà, la fenêtre suit le curseur, et le lâcher la pose au lieu d'ouvrir Autowin.
    geste.appui({ x: 50, y: 50 }, fenetre)
    expect(geste.bouge({ x: 50 + SEUIL_GLISSER_PX + 1, y: 50 })).toEqual({ x: 1005, y: 800 })
    // Revenu près du départ, c'est toujours un glisser.
    expect(geste.bouge({ x: 51, y: 50 })).toEqual({ x: 1001, y: 800 })
    expect(geste.lache({ x: -250, y: -300 })).toEqual({
      type: 'pose',
      position: { x: 700, y: 450 }
    })
    // Un glisser éclair, sans aucun « bouge » reçu : le lâcher seul suffit à le voir.
    geste.appui({ x: 0, y: 0 }, fenetre)
    expect(geste.lache({ x: 40, y: 0 })).toEqual({ type: 'pose', position: { x: 1040, y: 800 } })
  })

  it('sans appui, rien ; un pointeur perdu n’ouvre jamais Autowin mais pose un glisser', () => {
    const geste = creerGlisserMascotte()
    expect(geste.bouge({ x: 9, y: 9 })).toBeNull()
    expect(geste.lache({ x: 9, y: 9 })).toBeNull()
    geste.appui({ x: 0, y: 0 }, { x: 10, y: 10 })
    expect(geste.annule({ x: 1, y: 0 })).toBeNull()
    expect(geste.lache({ x: 1, y: 0 })).toBeNull()
    geste.appui({ x: 0, y: 0 }, { x: 10, y: 10 })
    expect(geste.annule({ x: 30, y: 0 })).toEqual({ type: 'pose', position: { x: 40, y: 10 } })
  })

  it('seuls les quatre gestes connus passent, avec une position en nombres finis', () => {
    for (const nom of ['appui', 'bouge', 'lache', 'annule'])
      expect(gesteDeMascotte(nom, 10, 20)).toEqual({ geste: nom, curseur: { x: 10, y: 20 } })
    for (const autre of ['clic', '', null, 1, { geste: 'appui' }])
      expect(gesteDeMascotte(autre, 10, 20)).toBeNull()
    for (const [x, y] of [
      [Number.NaN, 0],
      [0, Infinity],
      ['1', 2],
      [undefined, 3]
    ])
      expect(gesteDeMascotte('appui', x, y)).toBeNull()
  })

  it('le préchargement n’envoie que le geste et la position du pointeur, pour la bille seulement', () => {
    class FausseCible {
      constructor(private readonly classe: string) {}
      closest(selecteur: string): FausseCible | null {
        return selecteur === `.${this.classe}` ? this : null
      }
      captures = 0
      setPointerCapture(): void {
        this.captures++
      }
    }
    const ecouteurs = new Map<string, (e: unknown) => void>()
    const envois: unknown[][] = []
    const fenetre = {
      addEventListener: (type: string, f: (e: unknown) => void) => ecouteurs.set(type, f)
    }
    const exiger = (nom: string): unknown => {
      expect(nom).toBe('electron')
      return { ipcRenderer: { send: (...args: unknown[]) => envois.push(args) } }
    }
    new Function('require', 'window', 'Element', PRELOAD_MASCOTTE)(exiger, fenetre, FausseCible)
    const bille = new FausseCible('ob')
    const croix = new FausseCible('f')
    const evt = (type: string, e: Record<string, unknown>): void =>
      ecouteurs.get(type)?.({
        pointerId: 1,
        button: 0,
        buttons: 1,
        screenX: 300,
        screenY: 200,
        preventDefault: () => undefined,
        ...e
      })

    // La croix garde son lien ; le bouton droit et un pointeur jamais appuyé ne font rien.
    evt('pointerdown', { target: croix })
    evt('pointerdown', { target: bille, button: 2 })
    evt('pointermove', { target: bille })
    expect(envois).toEqual([])

    evt('pointerdown', { target: bille })
    evt('pointermove', { target: bille, screenX: 340, screenY: 210 })
    evt('pointermove', { target: bille, pointerId: 2 })
    evt('pointerup', { target: bille })
    evt('lostpointercapture', { target: bille })
    evt('pointerdown', { target: bille })
    evt('pointercancel', { target: bille })
    evt('pointerdown', { target: bille })
    // Bouton relâché hors de la fenêtre, sans « pointerup » : le premier mouvement vaut lâcher.
    evt('pointermove', { target: bille, buttons: 0 })
    expect(envois).toEqual(
      [
        ['appui', 300, 200],
        ['bouge', 340, 210],
        ['lache', 300, 200],
        ['appui', 300, 200],
        ['annule', 300, 200],
        ['appui', 300, 200],
        ['lache', 300, 200]
      ].map((geste) => [CANAL_GESTE_MASCOTTE, ...geste])
    )
    // Chaque appui capture le pointeur : le lâcher arrive même si le curseur a quitté la bille.
    expect(bille.captures).toBe(3)
    expect(croix.captures).toBe(0)
  })

  it('revient à la place où on l’a laissée, entière, tant qu’elle est sur un écran', () => {
    const principal = { x: 0, y: 0, width: 1920, height: 1040 }
    const second = { x: 1920, y: 0, width: 1280, height: 984 }
    const bord = { width: LARGEUR_MASCOTTE, height: HAUTEUR_MASCOTTE }
    expect(placerMascotteGardee({ x: 300, y: 200 }, [principal, second], principal)).toEqual({
      x: 300,
      y: 200,
      ...bord
    })
    expect(placerMascotteGardee({ x: 2500, y: 100 }, [principal, second], principal)).toEqual({
      x: 2500,
      y: 100,
      ...bord
    })
    // Débordant du bord : ramenée dedans.
    expect(placerMascotteGardee({ x: 1840, y: 960 }, [principal], principal)).toEqual({
      x: 1920 - LARGEUR_MASCOTTE,
      y: 1040 - HAUTEUR_MASCOTTE,
      ...bord
    })
    // Écran débranché, ou rien de gardé : le coin d'origine.
    expect(placerMascotteGardee({ x: 2500, y: 100 }, [principal], principal)).toEqual(
      placerMascotte(principal)
    )
    expect(placerMascotteGardee(null, [principal], principal)).toEqual(placerMascotte(principal))
  })

  it('le liseré arc-en-ciel ne change que le bord de la carte, et passe après la page', () => {
    const page = htmlDePopup({ title: 't', body: 'b', fil: 'conv-1145', issue: 'prete' }, '14:32')
    const decoree = avecLisereArcEnCiel(page)
    const ajout = decoree.slice(
      decoree.indexOf('</style>') + '</style>'.length,
      decoree.indexOf('</head>')
    )
    // Une seule règle ajoutée, sur `.cadre` seulement : fond, texte et boutons gardent le thème.
    expect(ajout).toMatch(
      /^<style>\.cadre\{background-image:linear-gradient\(90deg,[^}]*\)\}<\/style>$/u
    )
    expect(ajout).toContain('#2f91c7')
    expect(ajout).toContain('#f9c512')
    // Le reste de la page est intact.
    expect(decoree.replace(ajout, '')).toBe(page)
  })

  it('rien d’autre qu’un compte n’entre dans la feuille de l’état', () => {
    const css = cssDeLEtat({ etat: 'travail', pastille: '"}*{display:none', fil: null })
    expect(css).not.toContain('"')
    expect(css).not.toContain('*')
    // Sans compte lisible, la baguette ne trace rien : le bras droit reste au repos, visible.
    expect(css).toContain('body .rD{display:inline}')
    // Un compte inconnu de la page (« 10 ») n'allume rien non plus.
    expect(cssDeLEtat({ etat: 'travail', pastille: '10', fil: null })).not.toMatch(/\.[vt]10/u)
  })

  it('seule la bille (et sa croix) prend les clics ; le reste du personnage les laisse passer', () => {
    expect(pointSurLaBille({ x: CENTRE_BILLE.x, y: CENTRE_BILLE.y })).toBe(true)
    expect(pointSurLaBille({ x: CENTRE_BILLE.x + 30, y: CENTRE_BILLE.y })).toBe(true)
    // Le chapeau, au-dessus de la bille, et les coins vides de la fenêtre.
    expect(pointSurLaBille({ x: CENTRE_BILLE.x, y: CENTRE_BILLE.y - 50 })).toBe(false)
    expect(pointSurLaBille({ x: 2, y: 2 })).toBe(false)
    expect(pointSurLaBille({ x: LARGEUR_MASCOTTE - 2, y: HAUTEUR_MASCOTTE - 2 })).toBe(false)
    // La croix, en haut à droite du halo.
    const croix = /\.f\{[^}]*left:(\d+)px;top:(\d+)px/u.exec(htmlDeMascotte())
    expect(croix).not.toBeNull()
    expect(pointSurLaBille({ x: Number(croix?.[1]) + 9, y: Number(croix?.[2]) + 9 })).toBe(true)
  })
})

describe('mascotte du bureau — style basique (conv-1249)', () => {
  const ECRAN: Rect = { x: 0, y: 0, width: 1920, height: 1040 }

  it('la page basique est la bille seule : nombre au milieu, halo en cercle, sans personnage', () => {
    const html = htmlDeMascotte('basique')
    expect(html).toContain('<i class="n"></i>')
    expect(html).toContain('<circle cx="20" cy="20" r="19"/>')
    expect(html).not.toContain('class="p"')
    expect(html).not.toContain('class="cps"')
    // Mêmes calques que le magicien pour le glisser et la croix.
    expect(html).toContain('<i class="ob"')
    expect(html).toContain('<a class="f" href="#fermer"')
    // Le magicien reste la page par défaut.
    expect(htmlDeMascotte()).toContain('class="cps"')
  })

  it('l’état allume le nombre au milieu de la bille, pas un chiffre du chapeau', () => {
    const travail = cssDeLEtat({ etat: 'travail', pastille: '3', fil: null }, 'basique')
    expect(travail).toContain('body .n::after{content:"3"}')
    expect(travail).toContain('body .h circle{stroke:#8d98bd;stroke-dasharray:3 4}')
    expect(travail).not.toMatch(/.v3|.t3/u)
    const calme = cssDeLEtat({ etat: 'calme', pastille: null, fil: null }, 'basique')
    expect(calme).not.toContain('.n')
    expect(calme).toContain('body .z{display:block}')
    // Une pastille douteuse n'entre pas dans le CSS.
    expect(cssDeLEtat({ etat: 'travail', pastille: '"}*{', fil: null }, 'basique')).not.toContain(
      'content'
    )
  })

  it('fenêtre de 80 px au coin de l’horloge ; la bille entière prend les clics', () => {
    const g = geometrieMascotte('basique')
    expect(placerMascotte(ECRAN, 'basique')).toEqual({ x: 1834, y: 954, width: 80, height: 80 })
    expect(pointSurLaBille({ x: g.centre.x, y: g.centre.y }, 'basique')).toBe(true)
    expect(pointSurLaBille({ x: g.croix.x + 9, y: g.croix.y + 9 }, 'basique')).toBe(true)
    expect(pointSurLaBille({ x: 1, y: 79 }, 'basique')).toBe(false)
  })

  it('les cartes se collent au halo de la bille basique (8 px de bande)', () => {
    const fenetre = placerMascotte(ECRAN, 'basique')
    const zone = zoneDesCartes(fenetre, ECRAN, 'basique')
    expect(zone.bord).toBe('droite')
    expect(zone.x + zone.width).toBe(fenetre.x + 8 + 12)
    expect(zone.y + zone.height).toBe(fenetre.y + 72 + 12)
  })

  it('changer de style garde le centre de la bille au même point de l’écran', () => {
    const magicien = { x: 1000, y: 500 }
    const basique = positionPourLeStyle(magicien, 'magicien', 'basique')
    const cm = geometrieMascotte('magicien').centre
    const cb = geometrieMascotte('basique').centre
    expect({ x: basique.x + cb.x, y: basique.y + cb.y }).toEqual({
      x: magicien.x + cm.x,
      y: magicien.y + cm.y
    })
    expect(positionPourLeStyle(basique, 'basique', 'magicien')).toEqual(magicien)
    // Une place gardée en basique reste sur l'écran avec la fenêtre de 80 px.
    expect(placerMascotteGardee(basique, [ECRAN], ECRAN, 'basique')).toEqual({
      ...basique,
      width: 80,
      height: 80
    })
  })
})

describe('mascotte du bureau — style machine (conv-346)', () => {
  it('la page embarque ses 4 planches, sans script, et ne rejoue que la planche du repos par défaut', () => {
    const html = htmlDeMascotte('machine')
    expect(html.match(/data:image\/webp;base64,/gu)).toHaveLength(4)
    expect(html).toContain('img-src data:')
    expect(html).not.toMatch(/<script/iu)
    expect(html).toMatch(/\.bw\{[^}]*var\(--calme\)[^}]*steps\(16\)/u)
  })

  it('chaque état change de planche et allume ses effets', () => {
    const css = (etat: 'calme' | 'travail' | 'attente' | 'probleme') =>
      cssDeLEtat({ etat, pastille: etat === 'calme' ? null : '1', fil: null }, 'machine')
    expect(css('calme')).toContain('body .z{display:block}')
    expect(css('calme')).not.toContain('var(--')
    expect(css('travail')).toContain('var(--travail)')
    expect(css('travail')).toContain('body .et{display:block}')
    expect(css('attente')).toContain('var(--attente)')
    expect(css('attente')).toContain('content:"✓"')
    expect(css('probleme')).toContain('var(--probleme)')
    expect(css('probleme')).toContain('content:"!"')
  })

  it('le corps et la croix restent cliquables, le vide sous elle laisse passer', () => {
    const g = geometrieMascotte('machine')
    expect(pointSurLaBille({ x: g.centre.x, y: g.centre.y }, 'machine')).toBe(true)
    expect(pointSurLaBille({ x: g.croix.x + 9, y: g.croix.y + 9 }, 'machine')).toBe(true)
    expect(pointSurLaBille({ x: 2, y: 130 }, 'machine')).toBe(false)
  })
})

describe('mascotte du bureau — style panda boss', () => {
  const css = (
    etat: 'calme' | 'travail' | 'attente' | 'probleme',
    pastille: string | null = null
  ) => cssDeLEtat({ etat, pastille, fil: null }, 'panda')

  it('la page embarque ses 8 planches (boucle et entrée de chaque état), sans script', () => {
    const html = htmlDeMascotte('panda')
    expect(html.match(/data:image\/webp;base64,/gu)).toHaveLength(8)
    expect(html).toContain('img-src data:')
    expect(html).not.toMatch(/<script/iu)
    // À l'ouverture, il soupire (l'entrée du repos), puis somnole en boucle de 4,4 s.
    expect(html).toMatch(
      /\.bw\{[^}]*var\(--repos\)[^}]*animation:er 0\.96s steps\(16\) 1,br 4\.4s steps\(16\) 0\.96s infinite\}/u
    )
    expect(html).toContain(
      '@keyframes er{from{background-image:var(--e-repos);background-position:0 0}'
    )
    // Plus rien de la panda en kimono : ni ses autres gestes, ni sa lueur, ni ses pétales roses.
    for (const ancien of ['--grignote', '--salut', '--lueur', 'class="lu"', '#ff9fc2'])
      expect(html).not.toContain(ancien)
    // Mêmes accroches que les autres styles : la fenêtre y pose le nombre, la croix et les clics.
    for (const accroche of ['class="ob"', 'class="bw"', 'class="n"', 'class="bu"', 'class="f"'])
      expect(html).toContain(accroche)
  })

  it('chaque planche est une planche de 16 images : le WebP annonce 3072 x 192', () => {
    const planches = [
      ...htmlDeMascotte('panda').matchAll(/data:image\/webp;base64,([A-Za-z0-9+/=]+)/gu)
    ]
    for (const [, donnees] of planches) {
      const octets = Buffer.from(donnees, 'base64')
      const vp8x = octets.indexOf('VP8X')
      expect(vp8x).toBeGreaterThan(0)
      // VP8X : largeur - 1 puis hauteur - 1, sur 24 bits petit-boutistes, 12 octets après le nom.
      expect(octets.readUIntLE(vp8x + 12, 3) + 1).toBe(3072)
      expect(octets.readUIntLE(vp8x + 15, 3) + 1).toBe(192)
    }
  })

  it('chaque changement d’état joue son entrée puis sa boucle ; le compte suit le médaillon', () => {
    expect(css('calme')).toBe('')
    expect(css('travail', '3')).toContain(
      'body .bw{background-image:var(--travail);animation:et 0.96s steps(16) 1,bt 1.6s steps(16) 0.96s infinite}'
    )
    expect(css('travail', '3')).toContain('body .n::after{content:"3"}')
    expect(css('attente', '2')).toContain(
      'body .bw{background-image:var(--attente);animation:ea 0.96s steps(16) 1,ba 1.6s steps(16) 0.96s infinite}'
    )
    expect(css('attente', '2')).toContain('body .n::after{content:"2"}')
    expect(css('probleme')).toContain(
      'animation:es 0.96s steps(16) 1,bs 2.4s steps(16) 0.96s infinite'
    )
    // Aucun nom d'animation partagé entre deux états : un nom qui survit au changement de feuille
    // continuerait sa course, et l'entrée du nouvel état ne se jouerait pas.
    const noms = (feuille: string): string[] =>
      [...feuille.matchAll(/animation:([^;}]+)/gu)].flatMap(([, liste]) =>
        liste.split(',').map((a) => a.trim().split(' ')[0])
      )
    const html = htmlDeMascotte('panda')
    const parEtat = [
      noms(/\.bw\{[^}]*\}/u.exec(html)?.[0] ?? ''),
      noms(css('travail', '3')),
      noms(css('attente', '2')),
      noms(css('probleme')).filter((n) => n !== 'tr')
    ]
    for (const [i, a] of parEtat.entries())
      for (const b of parEtat.slice(i + 1)) expect(a.filter((n) => b.includes(n))).toEqual([])
    // Le chiffre suit l'écran du médaillon : une étape par image, entrée puis boucle, à son rythme.
    expect(css('travail', '3')).toContain(
      'body .n{display:grid;animation:net 0.96s step-end 1,nt 1.6s step-end 0.96s infinite;'
    )
    for (const nom of ['nr', 'ner', 'nt', 'net', 'na', 'nea', 'ns', 'nes'])
      expect(
        new RegExp(`@keyframes ${nom}\\{([^{}]*\\{translate:[^}]+\\}){16}\\}`, 'u').test(html)
      ).toBe(true)
    expect(css('attente')).toContain('content:"✓"')
    expect(css('probleme')).toContain('var(--souci)')
    expect(css('probleme')).toContain('content:"!"')
    // En échec, le médaillon peint son « ! » rouge : aucun compte par-dessus, quel qu'il soit.
    expect(css('probleme', '!')).not.toContain('.n')
    expect(css('probleme', '2')).not.toContain('.n')
    // Le chiffre vit DANS le panda (.ob) : il grossit avec lui au survol.
    expect(html).toContain('<i class="bw"></i><i class="n"></i></i>')
    // Le chiffre remplit l'écran du médaillon (≈ 18 px de large, 21 px quand un fil attend) : à 11 px il
    // était trop petit (retour utilisateur). Deux chiffres se serrent pour tenir dans le cercle.
    const taille = (feuille: string): number[] =>
      [...feuille.matchAll(/body \.n\{[^}]*font-size:(\d+)px/gu)].map(([, px]) => Number(px))
    expect(taille(css('travail', '3')).at(-1)).toBe(16)
    expect(taille(css('travail', '12')).at(-1)).toBe(13)
    expect(taille(css('attente', '2')).at(-1)).toBe(18)
    expect(taille(css('attente', '10')).at(-1)).toBe(15)
    // La case du chiffre (22 px) reste centrée sur l'écran du médaillon.
    expect(html).toMatch(/\.n\{[^}]*width:22px;height:22px/u)
    // Paillettes d'or : deux, lentes, au repos ; une pluie quand un fil attend ; aucune en échec.
    expect(html.match(/class="ps"/gu)).toHaveLength(2)
    expect(html.match(/class="pl"/gu)).toHaveLength(7)
    expect(html).toMatch(/\.ps\{display:block;[^}]*pe 9s/u)
    expect(css('attente')).toContain('body .pl{display:block}')
    expect(css('attente')).toContain('body .ps{display:none}')
    expect(css('probleme')).toContain('body .ps{display:none}')
    expect(css('travail')).not.toContain('.pl')
  })

  it('sur l’accueil : il dort au repos, travaille en lecture, et son éveil est sa page nue', () => {
    expect(cssDeLAccueil('sommeil', 0, 'panda')).toBe(css('calme'))
    expect(cssDeLAccueil('lecture', 0, 'panda')).toBe(css('travail'))
    expect(cssDeLAccueil('eveil', 0, 'panda')).toBe('')
    expect(cssDeLAccueil('coucou', 0, 'panda')).toBe(css('attente'))
    expect(cssDeLAccueil('eveil', 2, 'panda')).toBe(css('travail', '2'))
  })

  it('le ventre et la croix restent cliquables, le vide autour laisse passer', () => {
    const g = geometrieMascotte('panda')
    expect(pointSurLaBille({ x: g.centre.x, y: g.centre.y }, 'panda')).toBe(true)
    expect(pointSurLaBille({ x: g.croix.x + 9, y: g.croix.y + 9 }, 'panda')).toBe(true)
    expect(pointSurLaBille({ x: 2, y: 130 }, 'panda')).toBe(false)
  })
})

describe('mascotte du bureau — style Claude (le crabe pixel)', () => {
  const css = (
    etat: 'calme' | 'travail' | 'attente' | 'probleme',
    pastille: string | null = null
  ) => cssDeLEtat({ etat, pastille, fil: null }, 'claude')

  it('la page dessine le crabe en pixels nets, sans script ni image', () => {
    const html = htmlDeMascotte('claude')
    expect(html).not.toMatch(/<script/iu)
    expect(html).not.toContain('data:image')
    expect(html).toContain('shape-rendering="crispEdges"')
    // Deux yeux et quatre pattes, comme le vrai.
    expect(html.match(/class="pt[^"]*"/gu)).toHaveLength(4)
    expect(html.match(/class="oe"/gu)).toHaveLength(2)
    expect(html).toContain('href="#fermer"')
  })

  it('chaque état a son geste, et le compte ne s’affiche que s’il y en a un', () => {
    expect(css('calme')).toContain('body .z{display:block}')
    expect(css('calme')).not.toContain('.n{')
    expect(css('travail', '2')).toContain('content:"2"')
    expect(css('travail')).toContain('body .pt')
    expect(css('attente')).toContain('content:"✓"')
    expect(css('probleme')).toContain('content:"!"')
  })

  it('le corps et la croix restent cliquables, le vide sous lui laisse passer', () => {
    const g = geometrieMascotte('claude')
    expect(pointSurLaBille({ x: g.centre.x, y: g.centre.y }, 'claude')).toBe(true)
    expect(pointSurLaBille({ x: g.croix.x + 9, y: g.croix.y + 9 }, 'claude')).toBe(true)
    expect(pointSurLaBille({ x: 2, y: g.hauteur - 2 }, 'claude')).toBe(false)
  })

  it('sur l’accueil, il lit comme il travaille et s’éveille sans feuille', () => {
    expect(cssDeLAccueil('lecture', 0, 'claude')).toBe(css('travail'))
    expect(cssDeLAccueil('eveil', 0, 'claude')).toBe('')
  })
})
