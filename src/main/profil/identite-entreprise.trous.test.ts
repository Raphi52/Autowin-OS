import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  IDENTITE_NEUTRE,
  VARIABLE_IDENTITE,
  identiteBrain,
  identiteEntreprise,
  lireIdentiteDuDepot,
  normaliserIdentite,
  publierIdentiteEntreprise,
  racineDeLApplication,
  recopierNomsHistoriques
} from './identite-entreprise'

describe('identité d’entreprise — profil transmis illisible', () => {
  it('un profil abîmé rend l’identité neutre, à chaque lecture', () => {
    const env: NodeJS.ProcessEnv = { [VARIABLE_IDENTITE]: '{"brain": tronqué' }
    expect(identiteEntreprise(env)).toEqual(IDENTITE_NEUTRE)
    // La seconde lecture sort de la mémoire : elle ne doit pas garder un échec.
    expect(identiteEntreprise(env)).toEqual(IDENTITE_NEUTRE)
    expect(identiteBrain(env)).toEqual(IDENTITE_NEUTRE.brain)
  })
})

describe('normaliserIdentite : seul ce qui est valide entre', () => {
  const metier = (champs: object): ReturnType<typeof normaliserIdentite>['metier'] =>
    normaliserIdentite({ metier: { cle: 'droit', libelle: 'Droit', ...champs } }).metier

  it('une catégorie sans un seul mot valide disparaît, les autres gardent leurs mots valides', () => {
    expect(
      metier({ graphe: { motsCles: { a: ['MAJUSCULE', 3], b: ['contrat', 'NON'], c: 'x' } } })
        ?.motsCles
    ).toEqual({ b: ['contrat'] })
  })

  it('un sous-projet sans motif valide est ignoré ; un seul motif suffit', () => {
    expect(metier({ sousProjet: { libelle: 'Neo', motifs: [] } })?.sousProjet).toBeUndefined()
    expect(metier({ sousProjet: { motifs: ['neo'] } })?.sousProjet).toBeUndefined()
    expect(metier({ sousProjet: { libelle: 'Neo', motifs: ['neo'] } })?.sousProjet).toEqual({
      libelle: 'Neo',
      motifs: ['neo']
    })
  })

  it('sans clé ou sans libellé, aucun métier ; un projet incomplet est écarté', () => {
    expect(metier({ cle: 'Pas Valide' })).toBeUndefined()
    expect(metier({ libelle: '' })).toBeUndefined()
    const projets = [{ dossier: 'a', libelle: 'A' }, { dossier: 'b' }, null]
    expect(metier({ graphe: { projets } })?.projets).toEqual([{ dossier: 'a', libelle: 'A' }])
  })

  it('un ancien nom de variable identique au nouveau, ou invalide, n’est pas gardé', () => {
    const variables = { NEUF: 'ANCIEN', MEME: 'MEME', Pas: 'X', AUTRE: 'pas valide' }
    const identite = normaliserIdentite({ brain: { variables, dossierLocal: '..' } })
    expect(identite.brain.variables).toEqual({ NEUF: 'ANCIEN' })
    expect(identite.brain.dossierLocal).toBe(IDENTITE_NEUTRE.brain.dossierLocal)
    const enfant: NodeJS.ProcessEnv = { NEUF: '1' }
    recopierNomsHistoriques(enfant, {
      [VARIABLE_IDENTITE]: JSON.stringify({ brain: { variables: { NEUF: 'ANCIEN', B: 'C' } } })
    })
    expect(enfant).toEqual({ NEUF: '1', ANCIEN: '1' })
  })
})

describe('trouver la racine et le profil sur le disque', () => {
  let base: string
  beforeEach(() => {
    base = mkdtempSync(join(tmpdir(), 'identite-'))
  })
  afterEach(() => rmSync(base, { recursive: true, force: true }))

  it('remonte de sept dossiers, pas de huit', () => {
    writeFileSync(join(base, 'package.json'), '{}')
    const sous = (n: number): string => {
      const dossier = join(base, ...Array.from({ length: n }, () => 'd'))
      mkdirSync(dossier, { recursive: true })
      return dossier
    }
    expect(racineDeLApplication(sous(0))).toBe(base)
    expect(racineDeLApplication(sous(7))).toBe(base)
    expect(racineDeLApplication(sous(8))).toBeUndefined()
  })

  it('un premier profil abîmé ou absent laisse lire le suivant', () => {
    const profil = (nom: string, contenu?: string): void => {
      mkdirSync(join(base, 'entreprise', nom), { recursive: true })
      if (contenu !== undefined)
        writeFileSync(join(base, 'entreprise', nom, 'identite.json'), contenu)
    }
    const env: NodeJS.ProcessEnv = { [VARIABLE_IDENTITE]: ' deja ' }
    expect(lireIdentiteDuDepot(base)).toBeUndefined()
    expect(publierIdentiteEntreprise(base, env)).toBe('deja')
    expect(publierIdentiteEntreprise(base, {})).toBeUndefined()
    profil('a', '{ cassé')
    profil('b')
    expect(lireIdentiteDuDepot(base)).toBeUndefined()
    profil('c', '{ "brain": {} }')
    expect(lireIdentiteDuDepot(base)).toBe('{ "brain": {} }')
    expect(publierIdentiteEntreprise(base, env)).toBe('{"brain":{}}')
    expect(env[VARIABLE_IDENTITE]).toBe('{"brain":{}}')
  })
})
