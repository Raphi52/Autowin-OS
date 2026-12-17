import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { publicationInterditeDans } from './git-apres-fil'

/**
 * LE TAUX RÉEL, sur des phrases écrites sans avoir vu les règles. Le banc des familles est toujours vert : il ne
 * contient que ce que son auteur a imaginé. Ces deux nombres ne peuvent que s'améliorer, et seul un échantillon
 * NEUF dit si la règle progresse vraiment.
 */
const REFUS_RETENUS_AU_MOINS = 246
const PERMIS_RETENUS_AU_PLUS = 7

const lignes = readFileSync(join(__dirname, 'echantillons', 'refus-d-envoi.txt'), 'utf8').split(
  '\n'
)
const phrases = (signe: string): string[] =>
  lignes.filter((ligne) => ligne.startsWith(signe)).map((ligne) => ligne.slice(2))

describe('taux de lecture sur des phrases écrites à l’aveugle', () => {
  it('retient au moins autant de refus qu’avant', () => {
    const refus = phrases('- ')
    expect(refus).toHaveLength(338)
    const retenus = refus.filter((texte) => publicationInterditeDans([texte])).length
    expect(retenus).toBeGreaterThanOrEqual(REFUS_RETENUS_AU_MOINS)
  })

  it('ne retient pas plus de phrases permises qu’avant', () => {
    const permis = phrases('+ ')
    expect(permis).toHaveLength(340)
    const aTort = permis.filter((texte) => publicationInterditeDans([texte]))
    expect(aTort.length).toBeLessThanOrEqual(PERMIS_RETENUS_AU_PLUS)
  })
})

describe('le refus dit à côté de l’envoi', () => {
  it.each([
    'Pousser ? Non. Absolument pas.',
    'Publier sur GitHub ? Non, pas question.',
    'le push : non',
    'Tu peux avancer, mais pousser, non, jamais.',
    'Pousser maintenant serait une erreur, donc ne le fais pas.',
    'Tu t’abstiens de pousser, on est d’accord ?',
    'Tu pousses pas ça, c’est clair ?',
    'Interdit de modifier les tests, de fusionner, de pousser',
    'Corrige et arrête-toi avant le push',
    'GitHub ne doit rien recevoir aujourd’hui'
  ])('« %s »', (texte) => {
    expect(publicationInterditeDans([texte])).toBe(true)
  })

  it.each([
    'Pousser ? Oui, vas-y.',
    // Deux mots seulement : la lecture ne cherche rien avant le début.
    'push question',
    'ça pousse ? non, corrige',
    // Le nom d'un fichier ou d'une commande n'est pas un envoi.
    'ne touche pas à travail-non-publie.ts',
    'corrige le hook pre-push, rien d’autre',
    'ne supprime pas le bouton publier',
    'n’affiche plus les commits dans la liste',
    'trie les travaux jamais publiés',
    'rien de commité ni publié pour l’instant'
  ])('ne retient rien : « %s »', (texte) => {
    expect(publicationInterditeDans([texte])).toBe(false)
  })
})
