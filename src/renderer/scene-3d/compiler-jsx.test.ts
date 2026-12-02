/**
 * Compilateur JSX de la page React isolée : le code est EXÉCUTÉ avec le vrai React et rendu en HTML,
 * pour prouver ce que l'utilisateur verra, pas la forme du texte produit.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un attribut, un texte ou une expression JSX mal réécrits ;
 * un `import`/`export` laissé dans le code exécuté ; une source coupée en plein milieu qui n'affiche
 * rien alors que des sections sont déjà finies ; une section inachevée affichée.
 */
import * as React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { aAfficher, compilerJsx, prefixeCompilable, texteJsx } from './compiler-jsx.mjs'

type Composants = Record<string, React.ComponentType | undefined>

function executer(code: string): Composants {
  return new Function('React', 'autowin', code)(React, {}) as Composants
}

function rendre(source: string, nom = 'App'): string {
  const composant = executer(compilerJsx(source).code)[nom]
  if (!composant) throw new Error(`composant ${nom} absent`)
  return renderToStaticMarkup(React.createElement(composant))
}

describe('compilerJsx', () => {
  it('rend balises, attributs, expressions, fragments, composants et listes', () => {
    const source = `import React, { useState } from 'react'

function Carte({ titre, children }) {
  return <section className="carte" data-id="c-1">
    <h2>{titre}</h2>
    {children}
  </section>
}

export default function App() {
  const [villes] = useState(['Paris', 'Lyon'])
  const props = { role: 'list' }
  return (
    <>
      <Carte titre="Villes &amp; régions">
        <ul {...props}>
          {villes.map((v) => <li key={v}><a href="#autowin-prompt">Détail de {v}</a></li>)}
        </ul>
        <input disabled value="x" readOnly />
        {/* un commentaire */}
      </Carte>
      <p style={{ color: 'var(--text)' }}>
        Deux    lignes
        jointes
      </p>
    </>
  )
}`
    expect(rendre(source)).toBe(
      '<section class="carte" data-id="c-1"><h2>Villes &amp; régions</h2>' +
        '<ul role="list"><li><a href="#autowin-prompt">Détail de Paris</a></li>' +
        '<li><a href="#autowin-prompt">Détail de Lyon</a></li></ul>' +
        '<input disabled="" readOnly="" value="x"/></section>' +
        '<p style="color:var(--text)">Deux    lignes jointes</p>'
    )
  })

  it('accepte un hook redéclaré par le modèle, un export par défaut anonyme et un composant membre', () => {
    const source = `const { useState } = React
const Ui = { Titre: ({ t }) => <h1>{t}</h1> }
export default () => { const [n] = useState(3); return <Ui.Titre t={\`n = \${n > 2 ? 'grand' : 'petit'}\`} /> }`
    const { code, defaut } = compilerJsx(source)
    expect(defaut).toBe('__defaut')
    expect(code).not.toMatch(/\b(import|export)\b/u)
    expect(rendre(source, '__defaut')).toBe('<h1>n = grand</h1>')
  })

  it('une source invalide lève une erreur de syntaxe', () => {
    expect(() => compilerJsx('function App() { return <div> }')).toThrow(SyntaxError)
  })

  it('rogne le texte comme React', () => {
    expect(texteJsx('\n    Bonjour\n    le monde  \n  ')).toBe('Bonjour le monde')
    expect(texteJsx('  a  ')).toBe('  a  ')
  })
})

describe('affichage au fil de l’écriture', () => {
  const PAGE = `function SectionTitre() {
  return <h1>Ventes 2026</h1>
}

function SectionChiffres() {
  return <p>12 rayons</p>
}

function App() {
  return <main><SectionTitre /><SectionChiffres /></main>
}
`

  it('n’affiche que les sections finies, dans l’ordre, puis App à la fin', () => {
    const coupe = PAGE.slice(0, PAGE.indexOf('12 rayons') + 4)
    const prefixe = prefixeCompilable(coupe)
    expect(prefixe?.noms).toEqual(['SectionTitre'])
    expect(aAfficher(prefixe!, false)).toEqual({ app: null, sections: ['SectionTitre'] })

    const presque = PAGE.slice(0, PAGE.indexOf('<main>'))
    const suivant = prefixeCompilable(presque)!
    expect(aAfficher(suivant, false).sections).toEqual(['SectionTitre', 'SectionChiffres'])
    const composants = executer(suivant.code)
    expect(renderToStaticMarkup(React.createElement(composants['SectionChiffres']!))).toBe(
      '<p>12 rayons</p>'
    )

    const complet = prefixeCompilable(PAGE)!
    expect(aAfficher(complet, true)).toEqual({ app: 'App', sections: [] })
    expect(rendre(PAGE)).toBe('<main><h1>Ventes 2026</h1><p>12 rayons</p></main>')
  })

  it('rien tant qu’aucune déclaration n’est finie', () => {
    expect(prefixeCompilable('function SectionTitre() {\n  return <h1>Ven')).toBeNull()
  })

  it('une page sans sections ni App affiche son dernier composant, à la fin seulement', () => {
    const r = compilerJsx(
      'function Carte() { return <b>x</b> }\nfunction Tableau() { return <i>y</i> }'
    )
    expect(aAfficher(r, false)).toEqual({ app: null, sections: [] })
    expect(aAfficher(r, true)).toEqual({ app: 'Tableau', sections: [] })
  })
})
