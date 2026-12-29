import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { lireFeuille } from '../feuille-resolue.harness'

const lire = (...chemin: string[]): string => readFileSync(join(__dirname, ...chemin), 'utf8')
const feuille = lireFeuille('components/ChatComposerExtras.css')
const extras = feuille.texte

/**
 * BARRE DE PROMPT COMPACTE (2026-10-31). Demandes : « compacte la barre de prompt en
 * hauteur », « le bouton question à côté a un border et pas les autres et met-le en première position
 * et le micro en 2ème ». La mise en page se joue dans `order` et `flex` : le DOM reste celui d'avant,
 * donc seule la feuille de style porte la garantie. Exception du 2026-12-02 (« on met joindre
 * fichier en premier icône ») : le trombone passe en tête par sa place dans le DOM, et le micro est
 * devenu le bouton d'envoi champ vide.
 */
describe('barre de prompt compacte', () => {
  // 2026-10-31 : « je veux qu'elle fasse toute la largeur comme avant », puis « mets-la
  // en dessous des icônes ». Puis : « la barre de quota on peut la mettre au niveau du bord
  // du container, on gagnerait grave de la place en hauteur ». Elle reste de bord à bord sous les
  // icônes, mais SORTIE du flux, posée au pied de la rangée : plus de ligne à elle.
  it('la jauge longe le bas du cadre, de bord à bord, sans ligne à elle', () => {
    const bloc = extras.match(/\.composer-input-row > \.model-quota \{[^}]*\}/)?.[0] ?? ''
    expect(bloc, 'règle de la jauge introuvable').not.toBe('')
    expect(bloc).toMatch(/position:\s*absolute/)
    expect(bloc).toMatch(/bottom:\s*0/)
    expect(bloc).toMatch(/left:\s*0/)
    expect(bloc).toMatch(/right:\s*0/)
    expect(bloc).not.toMatch(/flex:\s*1 0 100%/)
    // « le chiffre du quota il est trop haut, il est plus centré sur la barre », puis
    // « t'as remonté la barre au lieu de baisser le chiffre ». Le trait reste au pied de la rangée et
    // le rond descend sur son milieu (trait de 3 px) : il dépasse donc du cadre.
    const jauge =
      extras.match(/\.composer-input-row > \.model-quota \.model-quota-trigger \{[^}]*\}/)?.[0] ??
      ''
    expect(jauge).toMatch(/align-items:\s*flex-end/)
    const rond =
      extras.match(/\.composer-input-row > \.model-quota \.model-quota-bar-value \{[^}]*\}/)?.[0] ??
      ''
    expect(rond).toMatch(/top:\s*calc\(100% - 1\.5px\)/)
    // Sans cette marge, `.chat` et `.chat-layout` coupent le bas du rond (mesuré : 5,5 px).
    for (const cadre of ['.chat-layout', '.chat']) {
      const marge = feuille.regle(`:root .cosmic-outline ${cadre}`)
      expect(marge, cadre).toMatch(/overflow:\s*clip/)
      expect(marge, cadre).toMatch(/overflow-clip-margin:\s*8px/)
    }
    // La rangée garde sous ses icônes la place du rond, et descend jusqu'au bord du cadre.
    expect(extras).toMatch(
      /\.composer-input-row:has\(> \.model-quota\) \{[^}]*padding-bottom:\s*14px;/
    )
    expect(extras).toMatch(
      /\.composer-field:has\(> \.composer-input-row > \.model-quota\) \{[^}]*padding-bottom:\s*0;/
    )
  })

  // 2026-10-31 : « ya bcp d'espace vide en haut et en bas de cette barre de prompt,
  // réduis tous les padding ». Les marges des thèmes (`:root[data-theme=…] .cosmic-outline
  // .composer-field`, 4 niveaux) battaient celles du compactage (2 niveaux) : la règle doit les
  // dépasser, et ne fixer que le vertical pour garder les marges latérales de chaque thème.
  it('les marges du haut et du bas battent celles des thèmes', () => {
    const cadre =
      extras.match(
        /:root \.cosmic-outline div\.composer\[data-origine='saisie'\] \{[^}]*\}/
      )?.[0] ?? ''
    const champ =
      extras.match(
        /:root \.cosmic-outline \.composer\[data-origine='saisie'\] > \.composer-field \{[^}]*\}/
      )?.[0] ?? ''
    for (const bloc of [cadre, champ]) {
      expect(bloc, 'règle de marge introuvable').not.toBe('')
      expect(bloc).toMatch(/padding-top:\s*\d+(px)?;/)
      expect(bloc).toMatch(/padding-bottom:\s*\d+(px)?;/)
      expect(bloc).not.toMatch(/padding:/)
    }
    // Sans jauge (mosaïque), une marge sous le cadre dessinait un double trait au bas du panneau.
    expect(cadre).toMatch(/padding-bottom:\s*0;/)
    const jauge =
      extras.match(/\.composer-input-row > \.model-quota \.model-quota-trigger \{[^}]*\}/)?.[0] ??
      ''
    expect(jauge).toMatch(/padding:\s*0/)
  })

  // 2026-12-22 : « la barre où je prompte doit pas avoir d'espacement à gauche et à droite de son
  // container ». Le champ porte le cadre visible dans la plupart des thèmes : la marge latérale de
  // `.composer` l'écartait de 12 px des deux bords du panneau.
  it('le cadre de la saisie va d’un bord à l’autre de son panneau', () => {
    const colonne =
      lireFeuille('components/ChatView.css').texte.match(
        /\.chat-layout \.composer \{[^}]*\}/
      )?.[0] ?? ''
    expect(colonne, 'règle de la saisie introuvable').not.toBe('')
    expect(colonne).toMatch(/padding-left:\s*0 !important/)
    expect(colonne).toMatch(/padding-right:\s*0 !important/)
    // Collé au bord, le cadre prend l'arrondi du panneau : sinon ses coins en dépassent ou y
    // laissent un croissant.
    const arrondi = 'border-radius:\\s*inherit'
    expect(lireFeuille('assets/cosmic-outline.css').texte).toMatch(
      new RegExp(`\\.cosmic-outline \\.chat > \\.composer \\{[^}]*${arrondi}`)
    )
    expect(extras).toMatch(
      new RegExp(
        `:root \\.cosmic-outline \\.chat > div\\.composer > \\.composer-field \\{[^}]*${arrondi}`
      )
    )
  })

  // 2026-12-22 : « ya une barre par-dessus, enlève-la, c'est très fin ». Reste de l'ancienne jauge de
  // contexte, passée sous l'en-tête du chat. Les 2 px réservés au trait partent avec lui : sinon le
  // fond de `.composer` dessine un liseré à la même place.
  it('aucun trait au-dessus du cadre, ni la place qu’il occupait', () => {
    for (const css of [
      lireFeuille('components/ChatView.css').texte,
      lireFeuille('assets/cosmic-outline.css').texte
    ])
      expect(css).not.toMatch(/\.composer::after/)
    const cadre =
      extras.match(
        /:root \.cosmic-outline div\.composer\[data-origine='saisie'\] \{[^}]*\}/
      )?.[0] ?? ''
    expect(cadre).toMatch(/padding-top:\s*0;/)
  })

  it('le texte garde sa ligne entière, moins l’envoi', () => {
    const bloc = extras.match(/\.composer-input-row > textarea \{[^}]*\}/)?.[0] ?? ''
    expect(bloc).toMatch(/flex:\s*1 1 calc\(100% - 40px\)/)
  })

  it('le trombone ouvre la rangée, ∞ passe après la question à côté', () => {
    const bloc = extras.match(/\.composer-input-row > \.composer-auto \{[^}]*\}/)?.[0] ?? ''
    expect(bloc).toMatch(/order:\s*1/)
    // Le trombone garde l'ordre 0 des outils : premier dans le DOM (chat-view-saisie.tsx), il passe
    // devant la question à côté sans règle à lui.
    expect(extras).not.toMatch(/attachment-button[^{]*\{[^}]*order:/)
    const saisie = lire('chat-view-saisie.tsx')
    const trombone = saisie.indexOf('className="btn attachment-button"')
    expect(trombone).toBeGreaterThan(0)
    expect(trombone).toBeLessThan(saisie.indexOf('data-testid="composer-auto-toggle"'))
    expect(trombone).toBeLessThan(saisie.indexOf('<BoutonQuestionACote'))
  })

  it('la jauge du micro se pose au bout de la rangée, avec la ligne modèle et Stop', () => {
    for (const piece of ['.composer-meta', '.composer-dictee-niveau'])
      expect(feuille.valeur(`.composer-input-row > ${piece}`, 'order'), piece).toBe('3')
  })

  it.each(['theme-nebuleuse-verre.css', 'theme-holographique-clair.css'])(
    '%s retire le rond de la question à côté comme celui de ses voisins',
    (theme) => {
      const css = lireFeuille(`assets/${theme}`)
      // Les deux listes « icônes nues » (repos, puis survol) nomment chaque bouton : un bouton oublié
      // garde son rond blanc, c'est le défaut constaté.
      // Liste close après `.composer-question-a-cote:not(.actif)` : le micro en est sorti.
      const listes = new Set(
        css
          .selecteurs()
          .flatMap((s) => s.match(/> :is\(\s*\.composer-auto:not\(\.actif\),.*$/)?.[0] ?? [])
      )
      expect(listes.size).toBe(2)
      for (const liste of listes) expect(liste).toContain('.composer-question-a-cote:not(.actif)')
      // Le survol nacré lit ses couleurs sur ces variables, posées bouton par bouton.
      expect(css.texte).toMatch(
        /:is\(\.composer-auto, \.attachment-button, \.composer-question-a-cote\)/
      )
    }
  )

  it('la question à côté a la même opacité que ses voisins au repos', () => {
    const css = lireFeuille('components/QuestionACote.css').texte
    const bloc =
      css.match(
        /\.composer-input-row > \.composer-question-a-cote\.btn:not\(:disabled\) \{[^}]*\}/
      )?.[0] ?? ''
    expect(bloc).toMatch(/opacity:\s*1/)
  })
})
