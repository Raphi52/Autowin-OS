import { describe, expect, it } from 'vitest'
import { ciblesNommees } from './root-execution-contract'

/**
 * UN CHEMIN:LIGNE CITÉ ENTRE PARENTHÈSES COMME PREUVE D'UN ÉTAT PASSÉ N'EST PAS UN FICHIER À MODIFIER
 * (2026-12-21, lot 25 d'un plan de tests, run build-juge-final-refuse-plan-tests-mxxauvwu).
 *
 * La demande prouvait un état passé par une notice : « étaient VERTS à la réunion du lot 22
 * (D:\…\phase-3-reunion-origin.md:51, arbre ee802df2) ». Seule cible ancrée de la demande, cette
 * notice était lue, jamais à modifier : le contrôle final a refusé le run (« Cible nommee dans la
 * demande reellement modifiee »).
 *
 * La phrase citée est celle de la demande, chemin du projet neutralisé ; le reste est reconstruit.
 */
const DEMANDE_LOT_25 = [
  'Rejoue la suite complète et donne son bilan.',
  'Les bancs EchangesCheck et EditionsCheck étaient VERTS à la réunion du lot 22 (D:\\Sources\\Projet\\docs\\reconstruction\\phase-3-reunion-origin.md:51, arbre ee802df2) : trouve le commit qui les a fait passer au rouge et répare la cause.'
].join('\n')

const AUCUN_FICHIER = (): boolean => false

describe('ciblesNommees : une preuve d’un état passé entre parenthèses n’est pas une cible', () => {
  it('demande du lot 25 : la notice qui prouve l’état passé n’est pas exigée', () => {
    expect(ciblesNommees(DEMANDE_LOT_25, AUCUN_FICHIER)).toEqual([])
  })

  it('« was / were » vaut de même en anglais', () => {
    expect(
      ciblesNommees(
        'Both benches were green at the last merge (docs/report.md:51, tree ee802df2).',
        AUCUN_FICHIER
      )
    ).toEqual([])
  })

  it('jumeau : une cible demandée dans une autre phrase reste exigée', () => {
    expect(
      ciblesNommees(`${DEMANDE_LOT_25}\nCorrige \`src/app/echanges.ts:40\`.`, AUCUN_FICHIER)
    ).toEqual(['src/app/echanges.ts'])
  })

  it('jumeau : un verbe de correction dans la même proposition garde la cible', () => {
    expect(
      ciblesNommees('Corrige le calcul qui était faux (src/app/calcul.ts:12).', AUCUN_FICHIER)
    ).toEqual(['src/app/calcul.ts'])
  })

  it('jumeau : un état présent entre parenthèses garde la cible', () => {
    expect(
      ciblesNommees(
        'Le calcul est faux (src/app/calcul.ts:12), il ignore la remise.',
        AUCUN_FICHIER
      )
    ).toEqual(['src/app/calcul.ts'])
  })

  it('jumeau : un état passé hors parenthèses garde la cible', () => {
    expect(
      ciblesNommees(
        'Les totaux étaient justes dans src/app/total.ts:12 avant la fusion.',
        AUCUN_FICHIER
      )
    ).toEqual(['src/app/total.ts'])
  })
})
