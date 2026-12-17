import { describe, expect, it } from 'vitest'
import { dureeLisible } from './duree-lisible'
import { gesteDeLaLigne, gestesDuTexte } from './gestes-agent'

/**
 * La ligne de fin écrit sa durée avec `dureeLisible` : « 45 s », puis « 2 min 5 s » et « 3 min ».
 * Seule la forme en secondes était lue : un geste d'une minute ou plus (une suite de tests, un
 * typage) disparaissait des comptes. Mesuré le 2026-12-17 : plus de 1 000 gestes sur 16 307.
 */
describe('gesteDeLaLigne — un geste long compte comme un court', () => {
  it.each([0, 45, 60, 125, 180, 3_725])('relit la durée écrite pour %i s', (secondes) => {
    expect(gesteDeLaLigne(`Bash terminé - ${dureeLisible(secondes)}`)).toEqual({
      nom: 'Bash',
      ok: true,
      dureeMs: secondes * 1_000
    })
  })

  it('garde l’échec d’un geste long', () => {
    expect(gesteDeLaLigne('PowerShell échoué - 1 min 32 s')).toEqual({
      nom: 'PowerShell',
      ok: false,
      dureeMs: 92_000
    })
  })

  it('une ligne sans durée lisible n’est pas un geste fini', () => {
    for (const ligne of ['Bash en cours - 2 min', 'Bash terminé - ', 'Bash terminé - min'])
      expect(gesteDeLaLigne(ligne)).toBeUndefined()
  })

  it('compte le geste long dans un journal brut', () => {
    const ligne = JSON.stringify({ kind: 'provider-status', text: 'Bash terminé - 4 min 2 s' })
    expect(gestesDuTexte(ligne)).toEqual({ Bash: { nombre: 1, echecs: 0, dureeMs: 242_000 } })
  })
})
