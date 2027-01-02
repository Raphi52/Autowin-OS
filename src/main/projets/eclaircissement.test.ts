import { describe, expect, it } from 'vitest'
import { ficheInitiale } from '../../shared/fiche-projet'
import { signalFinExplicite } from '../../shared/recommandation'
import { eclaircissement } from './eclaircissement'

const fiche = (exclu: string, promesses: string[]): string =>
  [
    '# Corvées',
    '## Pour qui\n\nMes deux enfants, le soir.',
    '## L’usage\n\nChacun voit sa corvée et la coche.',
    `## Exclu\n\n${exclu}`,
    `## Réussi quand\n\n${promesses.join('\n')}`
  ].join('\n\n')

const PROMESSES = [
  '- R1 (à faire) : Je coche ma corvée → elle passe en vert',
  '- R2 (à faire) : Je rouvre la page → ma coche est toujours là',
  '- R3 (à faire) : Je touche « demain » → la corvée suivante s’affiche'
]

const refus = (texte: string | undefined): { quoi: string[]; message: string } => {
  const lu = eclaircissement(texte)
  if (lu.pret) throw new Error('fiche acceptée à tort')
  return { quoi: lu.manques.map((m) => m.quoi), message: lu.message }
}

describe('eclaircissement', () => {
  it('accepte une fiche complète, et rien d’autre n’est demandé', () => {
    expect(eclaircissement(fiche('- Pas d’argent de poche', PROMESSES))).toEqual({ pret: true })
  })

  it('refuse une fiche incomplète que l’agent déclare finie', () => {
    const reponse = 'Tout est clair, on peut construire !\nAUTOWIN_FIN_V1: {"fini":true}'
    expect(signalFinExplicite(reponse)).toBe(true)

    const { quoi, message } = refus(fiche('_À préciser_', PROMESSES.slice(0, 2)))
    expect(quoi).toEqual(['exclu', 'promesses'])
    expect(message).toContain('ce que le projet ne fera pas')
    expect(message).toContain('il y en a 2')
    // Renvoyé au fil, le message ne doit pas lui-même passer pour une fin.
    expect(signalFinExplicite(message)).toBe(false)
  })

  it('refuse une promesse qu’on ne peut pas essayer, en la nommant', () => {
    const { quoi, message } = refus(
      fiche('- Pas de compte', [...PROMESSES, '- R4 (à faire) : C’est simple et rapide'])
    )
    expect(quoi).toEqual(['promesse-vague'])
    expect(message).toContain('R4 « C’est simple et rapide »')
  })

  it('refuse la fiche qui vient de naître', () => {
    expect(refus(ficheInitiale('un truc pour les corvées', 'Corvées')).quoi).toEqual([
      'pourQui',
      'usage',
      'exclu',
      'promesses'
    ])
  })

  it('dit que le fichier n’existe pas, et seulement dans ce cas', () => {
    expect(refus(undefined).message).toContain('n’existe pas')
    expect(refus('').message).not.toContain('n’existe pas')
  })
})
