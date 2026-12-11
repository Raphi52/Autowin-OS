/*
 * MODÈLES DE RÉPONSE (`modeles-de-reponse.ts`) : la lecture des blocs que reçoit `composer_reponse`
 * et la page qu'elle en écrit.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un modèle, un champ ou un type inconnu accepté en
 * silence ; une erreur qui ne nomme pas le bloc fautif ; un champ obligatoire absent accepté ; un
 * exemple du catalogue refusé par sa propre lecture ; une page sans `App` ou dont un bloc libre
 * imbriqué n'est pas déclaré au premier niveau.
 */
import { describe, expect, it } from 'vitest'
import {
  lireBlocs,
  MODELES_DE_REPONSE,
  pageDesBlocs,
  resumeDesModeles,
  type Bloc
} from './modeles-de-reponse'

describe('lireBlocs', () => {
  it('accepte chaque exemple du catalogue, seul et tous ensemble', () => {
    const exemples = Object.values(MODELES_DE_REPONSE).map((m) => m.exemple)
    for (const exemple of exemples) expect(lireBlocs([exemple])).toMatchObject({ ok: true })
    expect(lireBlocs(exemples)).toMatchObject({ ok: true })
  })

  it('lit aussi la liste écrite en JSON', () => {
    expect(lireBlocs('[{"modele":"texte","texte":"ok"}]')).toMatchObject({ ok: true })
    expect(lireBlocs('[{')).toEqual({
      ok: false,
      erreurs: ['`blocs` n’est ni une liste ni du JSON lisible']
    })
  })

  it('nomme le bloc, le champ et ce qui est attendu', () => {
    const lu = lireBlocs([
      { modele: 'texte', texte: 'a' },
      { modele: 'carte' },
      { modele: 'statuts', lignes: 'pas une liste', couleur: 'or' },
      { modele: 'entete' }
    ])
    expect(lu.ok).toBe(false)
    const erreurs = lu.ok ? [] : lu.erreurs
    expect(erreurs).toContainEqual(
      expect.stringMatching(/^bloc 2 : modèle « carte » inconnu — modèles : entete, /u)
    )
    expect(erreurs).toContain('bloc 3 (statuts) : « lignes » doit être une liste')
    expect(erreurs).toContainEqual(
      expect.stringMatching(/^bloc 3 \(statuts\) : champ « couleur » inconnu/u)
    )
    expect(erreurs).toContain('bloc 4 (entete) : « titre » manque (la phrase qui dit le résultat)')
  })

  it('vérifie les blocs d’un onglet et d’une colonne, et le choix jsx ou code du bloc libre', () => {
    const lu = lireBlocs([
      { modele: 'onglets', onglets: [{ titre: 'A', blocs: [{ modele: 'texte' }] }, { blocs: [] }] },
      { modele: 'colonnes', colonnes: [[{ modele: 'libre' }]] },
      { modele: 'libre', jsx: '<b/>', code: 'function A() {}' }
    ])
    const erreurs = lu.ok ? [] : lu.erreurs
    expect(erreurs).toContain(
      'bloc 1.1 (texte) : « texte » manque (lignes ; « - » en tête fait une liste)'
    )
    expect(erreurs).toContain('bloc 1 (onglets) onglet 2 : { titre, blocs } est attendu')
    expect(erreurs).toContain('bloc 2.1 (libre) : donne soit « jsx », soit « code »')
    expect(erreurs).toContain('bloc 3 (libre) : donne soit « jsx », soit « code »')
  })

  it('refuse une liste vide', () => {
    expect(lireBlocs([])).toMatchObject({ ok: false })
  })
})

describe('pageDesBlocs', () => {
  it('une section par bloc de premier niveau, le premier sans filet, puis App', () => {
    const page = pageDesBlocs(
      [
        { modele: 'entete', titre: 'Fait' },
        { modele: 'texte', texte: 'détail' }
      ],
      () => ''
    )
    expect(page).toContain(
      'function Section1() {\n  return <autowin.Modele bloc={{"modele":"entete","titre":"Fait"}} premier />'
    )
    expect(page).toContain(
      'function Section2() {\n  return <autowin.Modele bloc={{"modele":"texte","texte":"détail"}} />'
    )
    expect(page.trimEnd().endsWith('<Section1 />\n      <Section2 />\n    </>\n  )\n}')).toBe(true)
    expect(page).not.toContain('LIBRES')
  })

  it('déclare chaque bloc libre au premier niveau, même imbriqué, et le désigne par son nom', () => {
    const carte: Bloc = { modele: 'libre', code: 'function Carte() {\n  return <i>c</i>\n}' }
    const page = pageDesBlocs(
      [
        { modele: 'libre', jsx: '<svg width="10" />' },
        { modele: 'colonnes', colonnes: [[carte]] }
      ],
      (b) => (b === carte ? 'Carte' : '')
    )
    expect(page.startsWith('function Libre1() {\n  return (\n<>\n<svg width="10" />\n</>')).toBe(
      true
    )
    expect(page).toContain('\nfunction Carte() {')
    expect(page).toContain('const LIBRES = { Libre1, Carte }')
    expect(page).toContain('{"modele":"libre","ref":"Libre1"}} libres={LIBRES} premier />')
    expect(page).toContain('"colonnes":[[{"modele":"libre","ref":"Carte"}]]')
  })
})

describe('resumeDesModeles', () => {
  it('une ligne par modèle, champs obligatoires marqués', () => {
    const lignes = resumeDesModeles().split('\n')
    expect(lignes).toHaveLength(Object.keys(MODELES_DE_REPONSE).length)
    expect(lignes[0]).toBe(
      'entete (titre*: la phrase qui dit le résultat ; surtitre: sujet, en petites capitales ; sous: date, source, version) — en-tête de la réponse'
    )
  })
})
