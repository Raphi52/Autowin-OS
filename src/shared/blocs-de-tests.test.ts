import { describe, expect, it } from 'vitest'
import {
  CARACTERES_PAR_BLOC,
  decouperEnBlocs,
  FICHIERS_PAR_BLOC,
  lireListeDeFichiers
} from './blocs-de-tests'

const serie = (dossier: string, n: number): string[] =>
  Array.from({ length: n }, (_, i) => `${dossier}/f${String(i).padStart(4, '0')}.test.ts`)

describe('decouperEnBlocs', () => {
  it('garde un dossier entier tant qu’il tient, sous-dossiers compris', () => {
    const blocs = decouperEnBlocs([...serie('src/a', 40), ...serie('src/b/c', 40)])
    expect(blocs.map((b) => [b.id, b.fichiers.length, b.cibles])).toEqual([
      ['src/a', 40, ['src/a/']],
      ['src/b', 40, ['src/b/']]
    ])
  })

  it('coupe un gros dossier plat, et ne perd ni ne double aucun fichier', () => {
    const chemins = [...serie('src/vues', 150), ...serie('src/vues/sous', 5), 'racine.test.ts']
    const blocs = decouperEnBlocs(chemins)
    expect(blocs.map((b) => b.id)).toEqual([
      '.#1',
      'src/vues#1',
      'src/vues#2',
      'src/vues#3',
      'src/vues/sous'
    ])
    expect(blocs.slice(1, 4).map((b) => b.fichiers.length)).toEqual([50, 50, 50])
    expect(blocs[2].partie).toEqual({ n: 2, total: 3 })
    expect(blocs.flatMap((b) => b.fichiers).sort()).toEqual([...chemins].sort())
    for (const b of blocs) expect(b.fichiers.length).toBeLessThanOrEqual(FICHIERS_PAR_BLOC)
  })

  it('des chemins longs ne dépassent jamais la ligne de commande de Windows', () => {
    const blocs = decouperEnBlocs(serie(`src/${'x'.repeat(200)}`, 100))
    for (const b of blocs)
      expect(b.cibles.join('" "').length).toBeLessThanOrEqual(CARACTERES_PAR_BLOC)
  })

  it('un fichier listé deux fois (deux groupes vitest) ne compte qu’une fois', () => {
    expect(decouperEnBlocs(['t/a.test.ts', 't/a.test.ts'])[0].fichiers).toEqual(['t/a.test.ts'])
  })
})

describe('lireListeDeFichiers', () => {
  it('lit vitest et jest, malgré le bruit et la casse du disque', () => {
    expect(lireListeDeFichiers('npm [warn] x\n[{"file":"c:/P/src/a.test.ts"}]\n', 'C:\\p')).toEqual(
      ['src/a.test.ts']
    )
    expect(lireListeDeFichiers('["C:\\\\p\\\\b.test.js"]', 'C:\\p')).toEqual(['b.test.js'])
  })

  it('une sortie sans liste n’est pas un projet sans test', () => {
    expect(lireListeDeFichiers('Error: boom', 'C:/p')).toBeNull()
    expect(lireListeDeFichiers('[]', 'C:/p')).toEqual([])
  })
})
