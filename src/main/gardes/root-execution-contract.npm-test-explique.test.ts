import { expect, it } from 'vitest'
import { ROOT_DOD, rootRequirementChecks } from './root-execution-contract'

/**
 * Une commande de test citée dans une EXPLICATION n'est pas la commande demandée.
 *
 * Défaut vécu (2026-12-26, lots 7 et 8 de plan-f819c2f8) : la demande se prouvait par `npx vitest run`, mais
 * une mise en garde (« un TEMP … fait lancer le vrai `npm test` par … ») suffisait à n'accepter que
 * `npm test`. Le travail, déjà publié et prouvé, a été refusé et relancé.
 */
const MISE_EN_GARDE =
  'TEMP privé hors du dépôt (un TEMP placé dans une copie fait lancer le vrai `npm test` par `cause-en-cours.test.ts`).'
const CRITERE = 'Critère : `npx vitest run src/main/x.test.ts` rend EXIT=0.'

function caseTests(demande: string, commande: string): boolean | undefined {
  return rootRequirementChecks(demande, {
    phases: [
      {
        phase: 'build',
        text: 'fait',
        executionEvidence: [
          {
            kind: 'verification',
            tool: 'Bash',
            status: 'completed',
            ok: true,
            exitCode: 0,
            summary: commande,
            command: commande
          } as never
        ]
      }
    ]
  }).find((c) => c.label === ROOT_DOD.tests)?.checked
}

it.each([
  ['entre parenthèses', MISE_EN_GARDE],
  [
    'après un deux-points',
    'Mets TEMP hors du dépôt : un TEMP placé dans une copie fait lancer le vrai `npm test` par `cause-en-cours.test.ts`.'
  ]
])('coche la case avec vitest quand « npm test » explique une mise en garde %s', (_cas, garde) => {
  const demande = `Corrige le défaut. Typecheck, lint, ${garde} ${CRITERE}`
  expect(caseTests(demande, 'npm run lint')).toBe(false)
  expect(caseTests(demande, 'npx vitest run src/main/x.test.ts')).toBe(true)
})

it.each([
  ['demandé ailleurs dans la phrase', `Corrige le défaut puis lance npm test. ${MISE_EN_GARDE}`],
  ['demandé entre parenthèses', `Corrige le défaut et joue toute la suite (npm test). ${CRITERE}`],
  [
    'demandé à la suite de l’explication',
    `Corrige le défaut (le TEMP fait lancer vitest deux fois, puis lance npm test). ${CRITERE}`
  ],
  [
    'demandé par un impératif mal orthographié',
    `Corrige le défaut et fait lancer npm test. ${CRITERE}`
  ],
  [
    'demandé à la phrase suivante',
    `Le TEMP fait lancer vitest deux fois. Corrige le défaut et lance npm test. ${CRITERE}`
  ],
  [
    'demandé à la suite, sans virgule',
    `Corrige le défaut (le TEMP fait lancer vitest puis lance npm test). ${CRITERE}`
  ]
])('garde l’exigence quand npm test est %s', (_cas, demande) => {
  expect(caseTests(demande, 'npx vitest run src/main/x.test.ts')).toBe(false)
  expect(caseTests(demande, 'npm test')).toBe(true)
})
