import { describe, expect, it } from 'vitest'
import { lireArguments, pageCoteACote } from './maquette-cote-a-cote.mjs'

/**
 * La comparaison d'un écran ENTIER avec sa maquette (conv-2257, 02/12/2026 : lots reçus bloc par bloc, écran jamais
 * posé à côté de la maquette). ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : une paire à une seule image acceptée, ou une
 * page qui ne montre pas les deux images à la même largeur.
 */
describe('lireArguments', () => {
  it('lit les paires, la largeur, le dossier et les titres dans l’ordre', () => {
    const a = lireArguments(['--paire', 'm1.png', 'c1.png', '--paire', 'm2.png', 'c2.png', '--largeur', '700', '--out', 'x', '--titre', 'Fiche'])
    expect(a.erreur).toBeUndefined()
    expect(a.largeur).toBe(700)
    expect(a.out).toBe('x')
    expect(a.paires).toEqual([
      { maquette: 'm1.png', capture: 'c1.png', titre: 'Fiche' },
      { maquette: 'm2.png', capture: 'c2.png', titre: null }
    ])
  })

  it('refuse une paire à une seule image, une ligne sans paire et une largeur absurde', () => {
    expect(lireArguments(['--paire', 'm1.png']).erreur).toMatch(/deux images/)
    expect(lireArguments(['--paire', 'm1.png', '--out', 'x']).erreur).toMatch(/deux images/)
    expect(lireArguments([]).erreur).toMatch(/aucune --paire/)
    expect(lireArguments(['--paire', 'a.png', 'b.png', '--largeur', '50']).erreur).toMatch(/200 à 2400/)
  })
})

describe('pageCoteACote', () => {
  it('pose la maquette puis l’appli, à la même largeur, légendées, sans réseau', () => {
    const html = pageCoteACote({ maquette: 'maquette-01.png', capture: 'fiche.png', titre: 'Fiche <PLASMALEX>' }, 640, () => Buffer.from('x'))
    expect(html.indexOf('<b>Maquette</b> · maquette-01.png')).toBeLessThan(html.indexOf('<b>Appli</b> · fiche.png'))
    expect(html.match(/<img src="data:image\/png;base64,eA==" width="640">/g)).toHaveLength(2)
    expect(html).toContain('Fiche &lt;PLASMALEX&gt;')
    expect(html).not.toMatch(/https?:\/\//)
  })
})
