import { describe, expect, it } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import { ROOT_DOD, rootRequirementChecks } from './root-execution-contract'

/**
 * Une commande RACONTÉE dans un constat n'est pas la commande demandée.
 *
 * Défaut vécu (2026-12-31, lot 27 de plan-0a2013f7) : la demande racontait la coupure de la suite
 * entière puis interdisait de la rejouer. Le contrôle final n'acceptait pourtant qu'elle comme
 * preuve : le travail, prouvé par vitest, a été refusé deux fois.
 */
const CONSTAT_REEL =
  "Constat : `npm run test:unit`, joué avec l'Electron de l'app en mode Node (44.11.3), a été coupé " +
  'après 15 min sans une ligne, vers 02:52 le 31/12. Le cache vitest date son dernier résultat de ' +
  "02:37 : hypothèse PROBABLE, NON PROUVÉE, les tests avaient fini et le processus n'a pas rendu la " +
  'main (un descendant garderait la sortie ouverte). À prouver ou à écarter, pas à supposer.'
const REGLES_REELLES =
  "Règles : jamais de délai allongé, de réessai, de skip ni d'assertion affaiblie. Tests ciblés, " +
  "3 fichiers au plus, PAS de suite entière ni de découpage pour la contourner : l'app la rejoue " +
  'après ce lot.'
const VITEST = 'npx vitest run src/main/commands/verification.test.ts'
const CONSTAT_COURT = 'Constat : `npm test` a été coupé après 15 min.'

function caseTests(demande: string, command: string): boolean | undefined {
  const preuve: ExecutionEvidence = {
    type: 'command_execution',
    kind: 'verification',
    status: 'completed',
    ok: true,
    summary: command,
    command,
    exitCode: 0
  }
  return rootRequirementChecks(demande, {
    phases: [{ phase: 'build', text: 'livrable', executionEvidence: [preuve] }]
  }).find((check) => check.label === ROOT_DOD.tests)?.checked
}

describe('une commande racontée au passé dans un constat n’est pas exigée', () => {
  it('coche la case avec vitest sur la demande réelle du lot 27, jamais avec un lint', () => {
    const demande = `/build Corrige la fin de suite.\n\n${CONSTAT_REEL}\n\n${REGLES_REELLES}`
    expect(caseTests(demande, VITEST)).toBe(true)
    expect(caseTests(demande, 'npx eslint src/main/commands/verification.ts')).toBe(false)
  })

  it.each([
    ['sans incise', CONSTAT_COURT],
    ['sans accents graves', 'Constat : npm test a échoué hier.'],
    ['en gras et daté', '**Constat (31/12)** : la commande `npm test` avait dépassé 15 min.'],
    ['à la deuxième phrase du constat', 'Constat : le lot est refusé. `npm test` a été coupé.']
  ])('la lit comme un récit %s', (_cas, constat) => {
    const demande = `Corrige le défaut.\n${constat}\nJoue les tests ciblés.`
    expect(caseTests(demande, VITEST)).toBe(true)
  })
})

describe('un ordre réel reste exigé', () => {
  it.each([
    ['seul', 'Corrige le défaut puis lance `npm test`.'],
    ['avant le constat', `Corrige le défaut et lance npm test.\n${CONSTAT_REEL}`],
    ['plus loin, même commande', `${CONSTAT_REEL}\n\nCorrige, puis lance \`npm run test:unit\`.`],
    ['juste après, même ligne', `${CONSTAT_COURT} Corrige et relance \`npm test\`.`],
    ['dans la même phrase', 'Constat : `npm test` a échoué, corrige et relance `npm test`.'],
    ['par un pronom', `${CONSTAT_COURT} Corrige la cause et relance-la.`],
    ['par un pronom, plus loin', `${CONSTAT_COURT}\nCorrige la cause.\nFais-la passer.`],
    ['par un infinitif', `${CONSTAT_COURT} Corrige ; il faut la rejouer.`],
    ['par « à relancer »', `${CONSTAT_COURT} Corrige. À relancer ensuite.`],
    ['par « la suite »', `${CONSTAT_COURT} Corrige puis relance toute la suite.`],
    ['sans complément', `${CONSTAT_COURT} Corrige la cause et relance.`],
    ['par une obligation', `${CONSTAT_COURT} Corrige : elle doit passer.`],
    ['dans le constat même', 'Corrige.\nConstat : lance `npm test`, il a échoué hier.'],
    ['en complément d’un ordre', 'Corrige.\nConstat : tout est rouge. Lance `npm test`.']
  ])('%s', (_cas, demande) => {
    expect(caseTests(demande, VITEST)).toBe(false)
    expect(caseTests(demande, 'npm run test:unit')).toBe(true)
  })
})

describe('dans le doute, la commande reste exigée', () => {
  it.each([
    ['un critère écrit au passé', 'Corrige.\nCritère : `npm test` a été joué, code 0.'],
    ['un critère après le constat', 'Corrige.\nConstat : rouge. Critère : `npm test` a été joué.'],
    ['un récit hors constat', 'Corrige le défaut. `npm test` a été coupé hier.'],
    ['une demande rapportée', 'Corrige.\nConstat : `npm test` a été demandé par le chef.'],
    ['une commande jamais jouée', "Corrige.\nConstat : `npm test` n'a pas été lancé."],
    ['un constat au présent', 'Corrige.\nConstat : `npm test` est la preuve attendue.'],
    ['un constat au futur', 'Corrige.\nConstat : `npm test` sera joué à la fin.'],
    ['un impératif en incise', 'Corrige.\nConstat : `npm test`, joue deux fois, a échoué.']
  ])('%s', (_cas, demande) => {
    expect(caseTests(demande, VITEST)).toBe(false)
    expect(caseTests(demande, 'npm test')).toBe(true)
  })
})
