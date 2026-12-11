/*
 * `composer_reponse` (`composer-reponse-command.ts`) : des blocs { modele, …champs } à la page
 * ```page-react posée dans le fil, et son entrée au catalogue des outils du chat.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un JSX libre cassé accepté (la page casserait sous
 * les yeux de l'utilisateur) ; un bloc libre qui redéclare un nom de la page ou d'un autre bloc ;
 * une ligne de clôture Markdown dans le code libre (elle couperait le bloc du fil) ; un outil publié
 * avec `blocs` en texte au lieu d'une liste.
 */
import { describe, expect, it } from 'vitest'
import { schemaEntree } from '../skills/skill-node-mcp'
import { CATALOGUE_FICHIERS_ET_BUREAU } from './catalogue-fichiers-et-bureau'
import { preparerReponseComposee } from './composer-reponse-command'

const refus = (blocs: unknown): string => {
  const r = preparerReponseComposee({ blocs })
  if (r.ok) throw new Error('refus attendu')
  return r.raison
}

describe('preparerReponseComposee', () => {
  it('pose une page-react complète et ne renvoie au modèle que son résumé', () => {
    const r = preparerReponseComposee({
      blocs: [
        { modele: 'entete', titre: 'Les **tests** passent' },
        { modele: 'statuts', lignes: [['Tests', '12/12', 'ok']] },
        {
          modele: 'libre',
          code: 'function Jauge() {\n  const [n] = useState(3)\n  return <b>{n}</b>\n}'
        }
      ]
    })
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.bloc.startsWith('```page-react\n')).toBe(true)
    expect(r.bloc.endsWith('\n```')).toBe(true)
    expect(r.bloc).toContain('const LIBRES = { Jauge }')
    expect(r.resume).toMatchObject({
      pose: true,
      langage: 'page-react',
      blocs: 3,
      modeles: { entete: 1, statuts: 1, libre: 1 }
    })
    expect(JSON.stringify(r.resume)).not.toContain('autowin.Modele')
  })

  it('nomme une faute de JSX ou de code libre, avec sa position', () => {
    expect(refus([{ modele: 'libre', jsx: '<div><b>x</div>' }])).toMatch(
      /^bloc libre n° 1 : JSX illisible — .*\(\d+:\d+\)/u
    )
    expect(refus([{ modele: 'libre', code: 'function Carte( {' }])).toMatch(
      /^bloc libre n° 1 : code illisible — /u
    )
  })

  it('refuse un nom de la page, un nom déclaré deux fois, un composant introuvable', () => {
    expect(refus([{ modele: 'libre', code: 'function App() { return null }' }])).toContain(
      '« App » est un nom de la page'
    )
    expect(
      refus([
        { modele: 'libre', code: 'function Carte() { return 1 }' },
        { modele: 'libre', code: 'function Carte() { return 2 }' }
      ])
    ).toContain('bloc libre n° 2 : « Carte » est déjà déclaré')
    expect(refus([{ modele: 'libre', code: 'const x = 1' }])).toContain(
      'aucun composant à afficher'
    )
    expect(
      refus([{ modele: 'libre', code: 'function Carte() { return 1 }', composant: 'Autre' }])
    ).toContain('« Autre » n’est pas un composant déclaré')
    expect(
      refus([{ modele: 'libre', code: "import x from 'y'\nfunction A() { return x }" }])
    ).toContain('ni import ni export')
  })

  it('refuse une ligne de clôture Markdown dans un bloc libre', () => {
    expect(refus([{ modele: 'libre', jsx: '<pre>\n```\n</pre>' }])).toContain(
      'elle couperait la page'
    )
  })

  it('refuse les blocs mal formés avec les erreurs de la lecture', () => {
    expect(refus([{ modele: 'graphique', type: 'barres' }])).toContain(
      'bloc 1 (graphique) : « categories » manque'
    )
  })

  it('refuse une page au-delà de la taille permise', () => {
    const r = preparerReponseComposee({ blocs: [{ modele: 'texte', texte: 'x'.repeat(500) }] }, 300)
    expect(r).toMatchObject({ ok: false })
  })
})

describe('outil composer_reponse', () => {
  it('est au catalogue, avec `blocs` publié comme une liste et les modèles décrits', () => {
    const spec = CATALOGUE_FICHIERS_ET_BUREAU.find((c) => c.name === 'composer_reponse')
    expect(spec).toBeDefined()
    if (!spec) return
    expect(spec.horsCanalNatif).toBeUndefined()
    expect(schemaEntree(spec.args, spec).properties.blocs).toMatchObject({ type: 'array' })
    expect(spec.description).toContain('entete, chiffres, texte, statuts, tableau, graphique')
    expect(spec.description).toContain('{ modele: "libre", jsx:')
  })

  it('un appel sans blocs rend le détail des champs de chaque modèle', () => {
    for (const vide of [[], undefined, '[]'])
      expect(refus(vide)).toContain(
        'statuts (titre: surtitre de la section ; lignes*: [libellé, valeur, ton?])'
      )
    expect(refus([{ modele: 'texte' }])).not.toContain('Modèles et champs')
  })
})
