/*
 * LA PAGE ENTIERE NE DEFILE JAMAIS (2026-10-11).
 *
 * La regle existait seulement dans l'ecran d'attente de `index.html`, que React efface a son
 * premier rendu : apres le demarrage, un element pose dans <body> suffisait a faire apparaitre la
 * barre de la page et a retrecir toute l'app de sa largeur.
 */
import { describe, expect, it } from 'vitest'
import { lireFeuille } from '../feuille-resolue.harness'

const feuille = lireFeuille('assets/main.css')

describe('main.css — la page ne defile pas', () => {
  it('coupe le defilement de html ET body pour toute la session', () => {
    expect(feuille.valeur('html', 'overflow')).toBe('hidden')
    expect(feuille.valeur('body', 'overflow')).toBe('hidden')
  })

  it('#root reste a la hauteur de la fenetre et coupe ce qui depasse', () => {
    expect(feuille.valeur('#root', 'height')).toBe('100vh')
    expect(feuille.valeur('#root', 'overflow')).toBe('hidden')
  })
})
