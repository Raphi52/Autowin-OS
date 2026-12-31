import { describe, expect, it } from 'vitest'
import { cibleNommeeTouchee, ciblesNommees } from './root-execution-contract'

/**
 * UN IDENTIFIANT QUI COMMENCE PAR UN CHIFFRE N'EST PAS UN NUMÉRO DE LIGNE.
 *
 * Une demande de tri citait un fichier puis la liste de ses défauts : « `x.ts` : 0e08269e, … ». Le
 * « 0 » était lu comme la ligne 0 ; le contrôle final a exigé la modification d'un fichier juste et
 * refusé deux fois un travail qui ne devait livrer que des tests.
 */
const DEMANDE =
  'Trie les sept défauts laissés sur `src/main/store/conversations-disk.ts` : 0e08269e, 529ebba1, 1f07d4a2.'

describe('ciblesNommees : un identifiant après le chemin n’est pas une ligne', () => {
  it.each([
    DEMANDE,
    'Trie src/app/x.ts : 529ebba1.',
    'Le commit qui a touché src/app/x.ts : 3144622b7.'
  ])('%s', (demande) => {
    expect(ciblesNommees(demande)).toEqual([])
  })

  it('le run qui n’a écrit que des tests n’est plus refusé', () => {
    expect(
      cibleNommeeTouchee(DEMANDE, [
        {
          kind: 'mutation',
          tool: 'Edit',
          ok: true,
          paths: ['src/main/store/conversations-disk.archive.test.ts']
        } as never
      ])
    ).toBe('sans-objet')
  })

  it.each([
    'Corrige `src/app/x.ts` : 12, 14.',
    'Corrige src/app/x.ts:12-18.',
    'Corrige src/app/x.ts:12:5',
    'Corrige src/app/x.ts:0.',
    'Corrige src/app/x.ts:12…'
  ])('jumeau, une vraie ligne reste exigée : %s', (demande) => {
    expect(ciblesNommees(demande)).toEqual(['src/app/x.ts'])
  })
})
