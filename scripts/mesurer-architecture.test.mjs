import { describe, expect, it } from 'vitest'
import { mesurerArchitecture } from './mesurer-architecture.mjs'

function analyser(sources) {
  return mesurerArchitecture(Object.keys(sources), (chemin) => sources[chemin])
}

describe('mesure de l’architecture TypeScript', () => {
  it('regroupe les cycles imbriqués sans y mêler les appelants ni les imports de types', () => {
    const bilan = analyser({
      'a.ts': "import './b'\nexport * from './c.js'",
      'b/index.ts': "export { x } from '../a'",
      'c.tsx': "import { x, type Y } from './b'\nimport type { Z } from './d'",
      'd.ts': "import './a'\nimport './e'",
      'e.ts': "import { type X } from './d'\nexport type * from './d'\nexport { type Y } from './d'"
    })
    expect(bilan.cycles).toEqual([['a.ts', 'b/index.ts', 'c.tsx']])
  })

  it('sépare deux cycles reliés à sens unique et suit l’alias de l’interface', () => {
    const bilan = analyser({
      'a.ts': "import './b'\nimport './c'",
      'b.ts': "import './a'",
      'c.ts': "import '@renderer/d'",
      'src/renderer/src/d.ts': "import '../../../c'"
    })
    expect(bilan.cycles).toEqual([
      ['a.ts', 'b.ts'],
      ['c.ts', 'src/renderer/src/d.ts']
    ])
  })

  it('attribue chaque décision à sa fonction sans compter deux fois une fonction interne', () => {
    const bilan = analyser({
      'a.ts': [
        'function choisir(x) {',
        '  // if (commentaire) {}',
        '  const f = () => x ? 1 : 0',
        '  if (x) for (const y of x) f(y)',
        '}',
        ''
      ].join('\r\n')
    })
    expect(bilan.cycles).toEqual([])
    expect(bilan.fichiers).toEqual([{ chemin: 'a.ts', lignes: 5, decisions: 3 }])
    expect(bilan.fonctions).toMatchObject([
      { nom: 'choisir', ligne: 1, lignes: 5, decisions: 2 },
      { nom: 'f', ligne: 3, lignes: 1, decisions: 1 }
    ])
  })

  it('écarte aussi les déclarations de modules sans code exécutable', () => {
    const bilan = analyser({ 'types.d.mts': 'export declare const y: number', 'a.ts': 'f()\n' })
    expect(bilan.fichiers).toEqual([{ chemin: 'a.ts', lignes: 1, decisions: 0 }])
  })

  it('refuse une mesure vide ou un fichier illisible', () => {
    expect(() => analyser({})).toThrow(/aucun fichier/i)
    expect(() => analyser({ 'incorrect.ts': 'if (' })).toThrow(/incorrect\.ts/)
  })
})
