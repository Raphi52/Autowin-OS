import { describe, expect, it } from 'vitest'
import { chargerLeProcesseur, lireArguments, lireRapport, principal } from './test-sous-charge.mjs'

const VERT = { verts: 2, rouges: [] }
const ROUGE = { verts: 1, rouges: [{ test: 'garde le profil', motif: 'expected 2 to be 1' }] }

async function jouer(resultats, argv = ['x.test.ts', '--passages', String(resultats.length)]) {
  const lignes = []
  const suite = [...resultats]
  let relache = false
  const code = await principal(argv, (l) => lignes.push(l), {
    lancer: async () => suite.shift(),
    charger: () => async () => {
      relache = true
    }
  })
  return { code, texte: lignes.join('\n'), relache }
}

describe('test sous charge', () => {
  it('ne rend 0 que si tous les passages sont verts, et nomme chaque rouge', async () => {
    expect(await jouer([VERT, VERT])).toMatchObject({ code: 0, relache: true })
    const mixte = await jouer([VERT, ROUGE, VERT])
    expect(mixte.code).toBe(1)
    expect(mixte.texte).toContain('garde le profil — expected 2 to be 1')
    expect(mixte.texte).toContain('Bilan : 2 vert(s) sur 3')
  })

  it('un passage sans aucun test n’est jamais un vert', async () => {
    const vide = await jouer([VERT, { verts: 0, rouges: [], echec: 'No test files found' }])
    expect(vide.code).toBe(2)
    expect(vide.texte).toContain('AUCUN TEST')
  })

  it('refuse un mauvais appel sans rien lancer', async () => {
    for (const argv of [[], ['a.test.ts', 'b.test.ts'], ['a.test.ts', '--passages', '0'], ['--x']])
      expect(await jouer([VERT], argv)).toMatchObject({ code: 2, relache: false })
    expect(lireArguments(['a.test.ts'], 8)).toEqual({
      fichier: 'a.test.ts',
      passages: 10,
      charge: 4,
      test: undefined
    })
  })

  it('lit le rapport de vitest, y compris un fichier qui plante au chargement', () => {
    const rapport = {
      testResults: [
        {
          name: 'a',
          status: 'failed',
          assertionResults: [
            { title: 'un', status: 'passed' },
            {
              title: 'deux',
              status: 'failed',
              failureMessages: ['AssertionError: non\n  at C:/x/a.test.ts:12:3']
            }
          ]
        },
        { name: 'b', status: 'failed', assertionResults: [], message: 'SyntaxError: ici\n suite' }
      ]
    }
    expect(lireRapport(rapport)).toEqual({
      verts: 1,
      rouges: [
        { test: 'deux', motif: 'AssertionError: non (a.test.ts:12)' },
        { test: 'b', motif: 'SyntaxError: ici' }
      ]
    })
  })

  it('libère vraiment les cœurs : tous les processus de calcul sont sortis', async () => {
    expect(await chargerLeProcesseur(2)()).toBe(2)
  })
})
