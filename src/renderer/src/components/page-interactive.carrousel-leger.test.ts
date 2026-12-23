// @vitest-environment happy-dom
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { STYLE_PAGE_INTERACTIVE } from './page-interactive'

/*
 * Un carrousel /draft contient chaque maquette DEUX fois (la fiche et sa vignette), et cinq fiches
 * sur six sont découpées. Leur verre flouté et leurs animations se recalculaient quand même à chaque
 * image de l'app. Le test part du vrai HTML du script : un renommage de classe là-bas casse ici.
 */
type Carrousel = { carrouselDraft: (spec: unknown) => string }

const cocher = (id: string): void => {
  ;(document.getElementById(id) as HTMLInputElement).checked = true
}

/** Ce que la feuille des pages impose à cet élément, par les seules règles du carrousel. */
function impose(element: Element): string {
  return [...STYLE_PAGE_INTERACTIVE.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selecteurs]) => selecteurs.includes('.dkc-'))
    .filter(([, selecteurs]) =>
      selecteurs
        .split(',')
        .map((s) => s.trim())
        .some((s) => !/::(before|after)$/.test(s) && element.matches(s))
    )
    .map(([, , corps]) => corps)
    .join(';')
}

function maquette(zone: string): Element {
  const trouvee = document.querySelector(`${zone} .essai`)
  if (!trouvee) throw new Error(`maquette absente de ${zone}`)
  return trouvee
}

describe('carrousel /draft : seule la proposition affichée travaille', () => {
  let html = ''

  beforeAll(async () => {
    const script = pathToFileURL(join(process.cwd(), 'scripts/draft-carrousel.mjs')).href
    const { carrouselDraft } = (await import(/* @vite-ignore */ script)) as Carrousel
    html = carrouselDraft({
      titre: 'Essai',
      propositions: [1, 2, 3].map((n) => ({
        nom: `Piste ${n}`,
        html: `<div class="essai">Maquette ${n}</div>`
      }))
    })
  })

  beforeEach(() => {
    document.body.innerHTML = html
  })

  it('une vignette n’a ni verre flouté ni animation en cours', () => {
    for (const n of [1, 2, 3]) {
      const regles = impose(maquette(`.dkc-t${n}`))
      expect(regles).toContain('backdrop-filter:none!important')
      expect(regles).toContain('animation-play-state:paused!important')
      // Figée à zéro, une entrée en fondu laisserait la vignette vide : elle est figée APRÈS coup.
      expect(regles).toMatch(/animation-delay:-\d/)
    }
  })

  it('la proposition affichée garde son verre et ses animations, les autres sont en pause', () => {
    expect(impose(maquette('.dkc-s1'))).toBe('')
    expect(impose(maquette('.dkc-s2'))).toContain('animation-play-state:paused!important')
    cocher('dkp2')
    expect(impose(maquette('.dkc-s2'))).toBe('')
    expect(impose(maquette('.dkc-s1'))).toContain('animation-play-state:paused!important')
  })

  it('« Tout voir » rend leur verre et leurs animations aux vignettes, qui servent à comparer', () => {
    cocher('dkall')
    expect(impose(maquette('.dkc-t2'))).toBe('')
  })

  it('couvre autant de propositions que le carrousel en accepte', () => {
    expect(STYLE_PAGE_INTERACTIVE).toContain('#dkp18:not(:checked)~.dkc-stg .dkc-s18 *')
  })
})
