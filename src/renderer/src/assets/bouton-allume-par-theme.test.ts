import { Window } from 'happy-dom'
import postcss from 'postcss'
import { describe, expect, it } from 'vitest'
import { feuillesDuDisque, specificite } from '../../../../scripts/couches-theme-ecrasements.mjs'
import { THEMES } from '../theme-mode'

/**
 * UN BOUTON ALLUMÉ SE VOIT ALLUMÉ, SOUS CHAQUE THÈME.
 *
 * La règle générale `.btn` d'un thème porte son préfixe : elle peut peser autant que l'état allumé
 * d'un bouton et passer après lui. Le clic marche alors, mais rien ne change à l'écran. Lire la
 * couleur dans la feuille du bouton ne le voit pas : on rejoue ici la priorité entre les feuilles.
 *
 * Au repos ET sous la souris : juste après le clic, le pointeur est encore sur le bouton.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un thème dont la règle `.btn` recouvre
 * `.composer-auto.actif` ; un thème dont `.btn:hover` habille pareil le bouton allumé et l'éteint.
 */
type Poids = readonly number[]
type Habit = Record<'border-color' | 'background' | 'color', string>
const VIDE: Habit = { 'border-color': '', background: '', color: '' }
const NOM_LONG: Record<string, string> = {
  border: 'border-color',
  'background-color': 'background'
}

const plusLourdOuEgal = (a: Poids, b: Poids): boolean =>
  (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) >= 0

/** `:hover` n'existe pas hors d'un écran : il est lu comme cet attribut, de même poids. */
const SURVOL = 'data-survol'

/** Les classes que le sélecteur exige de l'élément lui-même : une seule absente, il ne s'applique pas. */
function classesExigees(selecteur: string): string[] {
  let sansParentheses = selecteur
  while (/\([^()]*\)/.test(sansParentheses))
    sansParentheses = sansParentheses.replace(/\([^()]*\)/g, '')
  const dernier =
    sansParentheses
      .trim()
      .split(/[\s>+~]+/)
      .at(-1) ?? ''
  return [...dernier.matchAll(/\.([\w-]+)/g)].map(([, classe]) => classe)
}

/**
 * Les règles de l'app qui posent un contour, un fond ou une couleur, dans leur ordre d'import, hors
 * `@media` et `@container`. Lues une fois : leur liste et leur ordre ne dépendent pas du thème.
 */
const REGLES = [...feuillesDuDisque('tableaux-sombre')]
  .sort((a, b) => a.rang - b.rang)
  .flatMap(({ css }) => postcss.parse(css).nodes.filter((noeud) => noeud.type === 'rule'))
  .flatMap((regle) => {
    const declarations = regle.nodes
      .filter((noeud) => noeud.type === 'decl')
      .map((decl) => [NOM_LONG[decl.prop] ?? decl.prop, decl.value] as const)
      .filter(([prop]) => prop in VIDE)
    if (declarations.length === 0) return []
    return regle.selectors.map((selecteur) => ({
      selecteur: selecteur.replaceAll(':hover', `[${SURVOL}]`),
      classes: classesExigees(selecteur),
      poids: specificite(selecteur) as Poids,
      declarations
    }))
  })

function sApplique(element: Element, selecteur: string): boolean {
  try {
    return element.matches(selecteur)
  } catch {
    return false // `::highlight(…)` et autres pseudo-éléments : jamais le bouton lui-même.
  }
}

/** La valeur qui l'emporte sur `element` pour chaque propriété. */
function habit(element: Element): Habit {
  const tenants: Record<string, Poids> = {}
  const porte = { ...VIDE }
  for (const { selecteur, classes, poids, declarations } of REGLES) {
    if (!classes.every((classe) => element.classList.contains(classe))) continue
    if (!sApplique(element, selecteur)) continue
    for (const [prop, valeur] of declarations) {
      if (tenants[prop] && !plusLourdOuEgal(poids, tenants[prop])) continue
      tenants[prop] = poids
      porte[prop as keyof Habit] = valeur
    }
  }
  return porte
}

/** Chaque bouton à deux états, dans le balisage que rend son composant. */
const BOUTONS = [
  {
    nom: 'mode auto',
    allume: 'actif',
    couleur: 'var(--gold-clair)',
    html: `<div class="cosmic-outline"><div class="composer"><div class="composer-field">
      <div class="composer-input-row"><button class="btn composer-auto"></button></div>
      </div></div></div>`
  },
  {
    nom: 'Erreurs (journal des modèles)',
    allume: 'is-on',
    couleur: 'var(--err)',
    html: `<aside class="lisere-dessus runs-pane fade-in"><div class="col grow model-log">
      <div class="model-log-filter"><button class="btn ghost model-log-toggle"></button></div>
      </div></aside>`
  },
  {
    nom: 'Pistes (journal des modèles)',
    allume: 'is-piste',
    couleur: 'var(--gold)',
    html: `<aside class="lisere-dessus runs-pane fade-in"><div class="col grow model-log">
      <div class="model-log-filter"><button class="btn ghost model-log-toggle"></button></div>
      </div></aside>`
  }
] as const

function poserLeBouton(html: string, theme: string, base: string): Element {
  // Une fenêtre à part : dans l'environnement `happy-dom`, l'outil des couches ne retrouve plus le dépôt.
  const document = new Window().document as unknown as Document
  const racine = document.documentElement
  if (theme !== 'sombre') racine.dataset.theme = theme
  if (base === 'clair') racine.dataset.base = 'clair'
  racine.dataset.tableau = 'bouquet'
  racine.dataset.panneaux = 'noir'
  document.body.innerHTML = html
  const bouton = document.querySelector('button')!
  bouton.setAttribute('aria-pressed', 'false')
  return bouton
}

function allumer(bouton: Element, classe: string): void {
  bouton.classList.add(classe)
  bouton.setAttribute('aria-pressed', 'true')
}

function survoler(bouton: Element): void {
  for (let e: Element | null = bouton; e; e = e.parentElement) e.setAttribute(SURVOL, '')
}

describe.each(BOUTONS)('$nom : allumé, il ne ressemble jamais au bouton éteint', (cas) => {
  it.each(THEMES.map((t) => [t.id, t.base] as const))('thème %s', (theme, base) => {
    const bouton = poserLeBouton(cas.html, theme, base)
    const eteint = habit(bouton)
    allumer(bouton, cas.allume)
    const allume = habit(bouton)
    // Le contour ou le fond, pas seulement la teinte du mot : l'écart doit se voir d'un coup d'œil.
    expect(allume['border-color'] + allume.background).not.toBe(
      eteint['border-color'] + eteint.background
    )
  })

  it.each(THEMES.map((t) => [t.id, t.base] as const))(
    'thème %s, la souris encore dessus',
    (theme, base) => {
      const bouton = poserLeBouton(cas.html, theme, base)
      survoler(bouton)
      const eteint = habit(bouton)
      allumer(bouton, cas.allume)
      expect(habit(bouton)).not.toEqual(eteint)
    }
  )

  it.each(['tableaux-clair', 'tableaux-sombre'])(
    'sur les fonds peints (%s), il prend sa couleur',
    (theme) => {
      const bouton = poserLeBouton(cas.html, theme, theme.endsWith('clair') ? 'clair' : 'sombre')
      allumer(bouton, cas.allume)
      expect(habit(bouton).color).toContain(cas.couleur)
    }
  )
})
