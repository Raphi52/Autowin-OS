import { describe, expect, it } from 'vitest'
import { defautsDuTitre } from './titres-des-quetes.mjs'

describe('titres-des-quetes — ce que la forme d’un titre trahit', () => {
  it.each([
    ['Vérifie que le lot 8 du plan « Gestion', 'signe jamais refermé'],
    ['Une découpe doit-elle toujours être seule…', 'coupé en pleine phrase'],
    ['Trouver lequel des envois a rendu rouge la', 'fini sur un mot de liaison'],
    ['Ouvrir C:\\Users\\x maintenant avec soin', 'chemin ou adresse'],
    ['/git', 'trop court pour dire quoi']
  ])('« %s » : %s', (titre, defaut) => {
    expect(defautsDuTitre(titre)).toContain(defaut)
  })

  it('un titre lisible ne reçoit aucun reproche', () => {
    expect(defautsDuTitre('Réparer le test du lanceur (Windows)')).toEqual([])
  })
})
