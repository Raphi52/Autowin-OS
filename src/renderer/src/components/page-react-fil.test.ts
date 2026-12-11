/**
 * Les pages React d'un fil vues ensemble (page-react-fil.ts) : la fusion d'une ```page-react suite
 * est COMPILÉE et RENDUE avec le vrai React, pour prouver la page que l'utilisateur verra.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une section remplacée qui garde l'ancien contenu ; une
 * section nouvelle posée après `App` ; un commentaire détaché de sa déclaration ; une suite de suite
 * lue sur la page d'origine au lieu de la précédente ; une page encore ouverte comptée parmi les
 * pages du fil ; une mémoire étrangère (clé sans préfixe) jointe au message d'un clic.
 */
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { compilerJsx } from '../../scene-3d/compiler-jsx.mjs'
import { PREFIXE_MEMOIRE } from '../../../shared/ui-generative'
import {
  fusionnerPages,
  memoireLisible,
  pagesReactDesMessages,
  pagesReactDuTexte,
  placeDansLeFil,
  sourcesResolues
} from './page-react-fil'

function rendre(source: string): string {
  const composants = new Function('React', 'autowin', compilerJsx(source).code)(
    React,
    {}
  ) as Record<string, React.ComponentType>
  const App = composants.App
  if (!App) throw new Error('App absent')
  return renderToStaticMarkup(React.createElement(App))
}

const BASE = `// L'en-tête de la page
function SectionEntete() {
  return <h1>Commandes</h1>
}

/* Le détail, avec un commentaire
   sur deux lignes */
function SectionDetail() {
  const lignes = [1, 2]
  return (
    <ul>
      {lignes.map((n) => <li key={n}>ligne {n}</li>)}
    </ul>
  )
}

function App() {
  return (
    <>
      <SectionEntete />
      <SectionDetail />
    </>
  )
}
`

describe('fusionnerPages', () => {
  it('remplace une section à sa place et garde les autres', () => {
    const suite = `function SectionDetail() {
  return <p>détail de la commande 1042</p>
}
`
    const html = rendre(fusionnerPages(BASE, suite))
    expect(html).toBe('<h1>Commandes</h1><p>détail de la commande 1042</p>')
  })

  it('pose une section nouvelle avant App, et une App réécrite la place', () => {
    const suite = `function SectionPied() {
  return <footer>pied</footer>
}

function App() {
  return (
    <>
      <SectionPied />
      <SectionEntete />
    </>
  )
}
`
    const fusion = fusionnerPages(BASE, suite)
    expect(fusion.indexOf('function SectionPied')).toBeLessThan(fusion.indexOf('function App'))
    expect(rendre(fusion)).toBe('<footer>pied</footer><h1>Commandes</h1>')
  })

  it('chaque commentaire suit sa déclaration : gardé avec elle, remplacé avec elle', () => {
    const fusion = fusionnerPages(
      BASE,
      'function SectionEntete() {\n  return <h1>Factures</h1>\n}\n'
    )
    // Le commentaire décrivait l'ancienne version : il part avec elle, sans se coller à une autre.
    expect(fusion).not.toContain("L'en-tête de la page")
    expect(fusion).toContain('sur deux lignes */\nfunction SectionDetail()')
    expect(rendre(fusion)).toBe('<h1>Factures</h1><ul><li>ligne 1</li><li>ligne 2</li></ul>')
    // Sans remplacement, le commentaire reste au-dessus de sa déclaration.
    const intacte = fusionnerPages(BASE, 'function SectionDetail() {\n  return null\n}\n')
    expect(intacte).toContain("// L'en-tête de la page\nfunction SectionEntete()")
  })
})

describe('sourcesResolues', () => {
  it('lit chaque suite sur la page qui la précède, en chaîne', () => {
    const resolues = sourcesResolues([
      { code: BASE, suite: false },
      { code: 'function SectionEntete() {\n  return <h1>Étape 2</h1>\n}\n', suite: true },
      { code: 'function SectionDetail() {\n  return <p>étape 3</p>\n}\n', suite: true }
    ])
    expect(rendre(resolues[2] ?? '')).toBe('<h1>Étape 2</h1><p>étape 3</p>')
    expect(resolues[0]).toBe(BASE)
  })
})

describe('pages du fil', () => {
  it('ne compte que les pages closes des réponses, suite comprise', () => {
    const texte =
      'Voici.\n\n```page-react\nfunction App() {\n  return <p>a</p>\n}\n```\n\n' +
      '```page-react suite\nfunction App() {\n  return <p>b</p>\n}\n```\n\n' +
      '```page-react\nfunction App() {\n  return <p>en cours'
    expect(pagesReactDuTexte(texte)).toEqual([
      { code: 'function App() {\n  return <p>a</p>\n}', suite: false },
      { code: 'function App() {\n  return <p>b</p>\n}', suite: true }
    ])
    expect(
      pagesReactDesMessages([
        { role: 'user', parts: [{ text: '```page-react\nfunction App() {}\n```' }] },
        { role: 'assistant', parts: [{ text: 'Voici.\n\n```page-' }, { text: 'react\nx\n```' }] }
      ])
    ).toEqual([{ code: 'x', suite: false }])
  })

  it('situe une page close par son code, une page en cours après toutes', () => {
    const pages = [
      { code: 'a', suite: false },
      { code: 'b', suite: false }
    ]
    expect(placeDansLeFil(pages, 'a')).toBe(0)
    expect(placeDansLeFil(pages, 'b')).toBe(1)
    expect(placeDansLeFil(pages, 'b en cours')).toBe(2)
  })
})

describe('memoireLisible', () => {
  it('ne joint que la mémoire de la page, lisible et bornée', () => {
    expect(
      memoireLisible({
        [`${PREFIXE_MEMOIRE}filtre`]: '"fini"',
        [`${PREFIXE_MEMOIRE}onglet`]: '1',
        autre: 'secret de la page'
      })
    ).toBe('filtre = "fini" ; onglet = 1')
    expect(memoireLisible({ [`${PREFIXE_MEMOIRE}x`]: 'y'.repeat(5000) })).toBe('')
    expect(memoireLisible({})).toBe('')
  })
})
