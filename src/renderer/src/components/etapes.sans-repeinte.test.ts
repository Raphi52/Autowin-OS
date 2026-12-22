import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * LE SUIVI DES ÉTAPES NE REPEINT PAS LA PAGE. Il est à l'écran pendant tout le travail d'un agent, et ses
 * animations ne s'arrêtent jamais : animer une ombre, un fond ou une largeur force le fil d'affichage à
 * recalculer et repeindre la fenêtre entière à chaque image. Mesuré le 2026-12-22 sur l'app ouverte :
 * 7,6 s de travail sur 8, une peinture de 1920 × 1032 toutes les 20 ms. `transform` et `opacity`, eux, se
 * jouent dans la carte graphique, sans rien repeindre.
 */
const css = readFileSync(join(__dirname, 'ChatView.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')

/** Chaque règle qui lance une animation sans fin : son sélecteur et le nom de l'animation. */
const permanentes = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap(([, selecteur, corps]) => {
  const nom = /animation:\s*([\w-]+)[^;]*\binfinite\b/.exec(corps)?.[1]
  return nom ? [{ selecteur: selecteur.trim(), nom }] : []
})
const desEtapes = permanentes.filter(({ selecteur }) => /\.etapes?-/.test(selecteur))

function proprietesAnimees(nom: string): string[] {
  const debut = css.indexOf(`@keyframes ${nom} `)
  const fin = css.indexOf('\n}', debut)
  return [
    ...new Set(
      [...css.slice(debut, fin).matchAll(/([\w-]+)\s*:/g)].map(([, propriete]) => propriete)
    )
  ]
}

describe('le suivi des étapes — sans repeindre la page', () => {
  it('le rail, la pastille et la jauge restent animés', () => {
    expect(desEtapes.map(({ nom }) => nom).sort()).toEqual([
      'etape-flux',
      'etape-pouls',
      'etape-reflet'
    ])
  })

  it.each(desEtapes)('$nom ne bouge que par transform et opacity', ({ nom }) => {
    expect(proprietesAnimees(nom).filter((p) => !['transform', 'opacity'].includes(p))).toEqual([])
  })

  it('la jauge ne glisse qu’au changement d’étape, pas à chaque seconde du chrono', () => {
    const glissements = [...css.matchAll(/([^{}]+)\{[^{}]*transition:\s*flex-grow/g)].map(([, s]) =>
      s.trim()
    )
    expect(glissements).toEqual(['.etapes-pied-jauge[data-glisse] .etapes-pied-segment'])
  })
})
