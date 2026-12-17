import { describe, expect, it } from 'vitest'
import { comparer, lireOptions } from './textes-coupes.mjs'
import { VUES_CONNUES } from './ui-capture.mjs'

const t = (cle, coupe, lignes = 1, libelle = true) => ({ cle, texte: cle, coupe, lignes, libelle })

describe('comparer', () => {
  it('signale un libellé coupé par le changement, pas celui qui l’était déjà', () => {
    const r = comparer([t('a', 0), t('b', 10)], [t('a', 6), t('b', 11)])
    expect(r.nouveaux).toEqual([{ ...t('a', 6), avant: 0 }])
    expect(r.deja.map((x) => x.cle)).toEqual(['b'])
  })

  it('signale un texte déjà coupé qui perd nettement plus', () => {
    expect(comparer([t('b', 10)], [t('b', 14)]).nouveaux).toHaveLength(1)
  })

  it('un texte qui finit par « … » est prévu par la mise en page : raccourci, pas coupé', () => {
    const r = comparer([t('titre', 0)], [{ ...t('titre', 9), points: true }])
    expect(r.nouveaux).toEqual([])
    expect(r.raccourcis.map((x) => x.cle)).toEqual(['titre'])
  })

  it('compte les textes que le changement a réparés', () => {
    expect(comparer([t('a', 5)], [t('a', 0)]).repares).toEqual([{ ...t('a', 0), avant: 5 }])
  })

  it('un libellé qui passe à la ligne est listé ; un paragraphe ne l’est pas', () => {
    const r = comparer(
      [t('bouton', 0, 1), t('texte', 0, 3, false)],
      [t('bouton', 0, 2), t('texte', 0, 4, false)]
    )
    expect(r.aLaLigne.map((x) => x.cle)).toEqual(['bouton'])
    expect(r.nouveaux).toEqual([])
  })

  it('ignore un texte apparu entre les deux mesures : rien à quoi le comparer', () => {
    expect(comparer([], [t('neuf', 9)]).nouveaux).toEqual([])
  })
})

describe('lireOptions', () => {
  it('exige la feuille qui remet l’ancien style', () => {
    expect(lireOptions([]).erreur).toMatch(/--avant/)
    expect(lireOptions(['--avant', '--tout']).erreur).toMatch(/--avant/)
  })

  it('parcourt toutes les vues par défaut et refuse une vue inconnue', () => {
    expect(lireOptions(['--avant', 'a.css']).vues).toEqual(VUES_CONNUES)
    expect(lireOptions(['--avant', 'a.css', '--vues', 'chat,nulle']).erreur).toBe(
      'vue inconnue : nulle'
    )
  })

  it('lit plusieurs thèmes', () => {
    expect(lireOptions(['--avant', 'a.css', '--theme', 'sombre,clair']).themes).toEqual([
      'sombre',
      'clair'
    ])
  })
})
