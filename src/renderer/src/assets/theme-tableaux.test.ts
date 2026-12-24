import { readFileSync, statSync } from 'node:fs'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import { APP_DESTINATIONS } from '../../../shared/navigation'
import { JEUX_DESSINES, OBJETS, OBJETS_DE_LA_BARRE, TRACES } from '../apparence/dessins-icones'
import { HOME_WIDGET_IDS } from '../components/home-layout'

/**
 * THÈME « TABLEAUX VIVANTS » : une peinture derrière toute l'app, des cartes au choix par-dessus.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une règle non confinée au thème (elle repeindrait l'app
 * de tous), une couleur écrite dans la feuille (elle ne suivrait plus le fond choisi), une couche
 * retouchée sans régénérer, un verre qui floute en direct, ou une entrée du menu sans son icône.
 */
const lire = (fichier: string): string => readFileSync(new URL(fichier, import.meta.url), 'utf8')
const COUCHES = ['tableaux-clair', 'tableaux-sombre'] as const
const main = lire('./theme-tableaux.css')

function selecteurs(css: string): string[] {
  const trouves: string[] = []
  postcss.parse(css).walkRules((regle) => {
    if (regle.parent?.type === 'atrule' && /keyframes/i.test((regle.parent as postcss.AtRule).name))
      return
    trouves.push(...regle.selectors.map((s) => s.trim()))
  })
  return trouves
}

describe('thème Tableaux vivants : confiné à lui-même', () => {
  it('chaque sélecteur, écrit ou généré, porte le thème', () => {
    const ecrit = /^(:where\()?:root\[data-theme\^='tableaux-'\]\[data-tableau\]/
    expect(selecteurs(main).filter((s) => !ecrit.test(s))).toEqual([])
    const palettes = selecteurs(lire('./theme-tableaux.palettes.css'))
    expect(palettes.filter((s) => !/^:root\[data-theme(\^?)='tableaux-/.test(s))).toEqual([])
    for (const id of COUCHES) {
      const couche = selecteurs(lire(`./theme-${id}.genere.css`))
      expect(couche.length).toBeGreaterThan(100)
      expect(couche.filter((s) => !s.startsWith(`:root[data-theme='${id}']`))).toEqual([])
    }
  })

  it('les feuilles sont chargées dans l ordre : couleurs, couches, puis la main', () => {
    const app = lire('../App.tsx')
    const rangs = [
      'theme-tableaux.palettes.css',
      'theme-tableaux-clair.genere.css',
      'theme-tableaux-sombre.genere.css',
      'theme-tableaux.css'
    ].map((nom) => app.indexOf(`import './assets/${nom}'`))
    expect(rangs.every((r) => r > -1)).toBe(true)
    expect([...rangs].sort((a, b) => a - b)).toEqual(rangs)
  })

  it('les deux couches sur disque sont celles du générateur', async () => {
    const generateur = await import('../../../../scripts/theme-nebuleuse-verre.mjs')
    for (const id of COUCHES)
      expect(generateur.genererTableaux(id).css).toBe(lire(`./theme-${id}.genere.css`))
  })
})

describe('thème Tableaux vivants : il suit le fond choisi', () => {
  it('la feuille n écrit aucune teinte : seulement des jetons, du blanc et du noir translucides', () => {
    const teintes: string[] = []
    postcss.parse(main).walkDecls((d) => {
      const sansNeutres = d.value.replace(/rgba\((255, 255, 255|0, 0, 0), [\d.]+\)/g, '')
      if (/#[0-9a-f]{3,8}\b|rgba?\(\d/i.test(sansNeutres)) teintes.push(`${d.prop}: ${d.value}`)
    })
    expect(teintes).toEqual([])
  })

  it('le verre peint l image déjà floue du fond, calée sur la fenêtre', () => {
    expect(main).toMatch(/\[data-panneaux='verre'\][^}]*var\(--tv-flou\) center \/ cover fixed/)
    expect(main).not.toMatch(/backdrop-filter|blur\(/)
  })

  it('sur l Accueil, le verre montre le village flou, pas la peinture des autres vues', () => {
    const regles: Record<string, Record<string, string>> = {}
    postcss.parse(main).walkRules((regle) => {
      for (const selecteur of regle.selectors) {
        const cible = selecteur.trim().split("[data-panneaux='verre'] ")[1]
        if (!cible) continue
        const lues = (regles[cible] ??= {})
        regle.walkDecls((d) => {
          lues[d.prop] = d.value
        })
      }
    })
    expect(regles[".shell[data-zone='accueil']"]).toEqual({
      '--tv-flou': "url('./apparence/flous/quartier.webp')",
      '--tv-part-de-verre': 'var(--tv-part-de-verre-accueil)'
    })
    // Un jeton se calcule là où il est écrit : sans cette reprise, les cartes gardent la peinture.
    expect(regles['.shell']?.['--tv-panneau']).toContain('var(--tv-flou)')
    expect(regles['.shell']?.['--tv-page']).toContain('var(--tv-part-de-verre)')
  })
})

describe('thème Tableaux vivants : le fil et la saisie sont deux panneaux', () => {
  /** Dernière valeur écrite par la feuille pour ce sélecteur du chat, à précision égale. */
  function valeur(cible: string, propriete: string): string | undefined {
    let lue: string | undefined
    postcss.parse(main).walkRules((regle) => {
      if (!regle.selectors.some((s) => s.trim().endsWith(` .cosmic-outline ${cible}`))) return
      regle.walkDecls(propriete, (d) => {
        lue = d.value
      })
    })
    return lue
  }

  it('la colonne reste transparente : peinte, elle remplit l écart au-dessus de la saisie', () => {
    expect(valeur('.chat', 'background')).toBe('transparent')
    expect(valeur('.chat', 'box-shadow')).toBe('none')
  })

  it('le panneau du fil est peint par `::after`, qui s arrête au-dessus de la saisie', () => {
    expect(valeur('.chat::after', 'background')).toBe('var(--tv-panneau)')
    expect(valeur('.chat::after', 'display')).toBeUndefined()
  })

  it('la barre du haut et la saisie ont le liseré et l arrondi des cartes', () => {
    expect(valeur('.chat::after', 'box-shadow')).toContain('inset 0 0 0 1px var(--tv-lisere)')
    expect(valeur('.composer-field', 'border')).toBe('1px solid var(--tv-lisere)')
    expect(main).toMatch(/\.barre-fil-capsule::after {\s*background: var\(--tv-lisere\);/)
    const arrondi = main.match(/--container-radius-panel: (\d+px)/)?.[1]
    expect(valeur('.composer-field', 'border-radius')).toBe(arrondi)
    expect(lire('../components/BarreDuFil.css')).toMatch(
      /\.barre-fil-capsule {[^}]*border-radius: var\(--container-radius-panel\);/
    )
  })
})

describe('les jeux d icônes', () => {
  it('couvrent chaque entrée du menu et chaque tuile de l Accueil', () => {
    for (const nom of [...APP_DESTINATIONS.map((d) => d.id), ...HOME_WIDGET_IDS])
      expect(OBJETS, nom).toContain(nom)
  })

  it('chaque jeu dessiné a ses deux planches, branchées dans la feuille', () => {
    const feuille = lire('../apparence/apparence.css')
    for (const planche of JEUX_DESSINES.flatMap((jeu) => [jeu, `${jeu}-barre`])) {
      const fichier = new URL(`./apparence/icones/${planche}.webp`, import.meta.url)
      expect(statSync(fichier).size, planche).toBeGreaterThan(10_000)
      expect(feuille).toContain(`url('../assets/apparence/icones/${planche}.webp')`)
    }
  })

  it('chaque objet a son tracé : le corps, et une deuxième matière à la couleur d accent', () => {
    for (const nom of [...OBJETS, ...OBJETS_DE_LA_BARRE]) {
      const roles = TRACES[nom].map(([role]) => role)
      expect(roles, nom).toContain('p')
      expect(
        roles.some((role) => role === 's' || role === 'd'),
        nom
      ).toBe(true)
    }
  })
})
