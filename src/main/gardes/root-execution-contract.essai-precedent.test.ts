import { describe, expect, it } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import { ROOT_DOD, rootRequirementChecks } from './root-execution-contract'
import { consigneDeLEssaiPrecedent } from '../../shared/plan-de-lots-travail-garde'

/**
 * LA RAISON DE L'ESSAI PRÉCÉDENT NE CHOISIT PAS LA COMMANDE DE TEST.
 *
 * Vécu le 2026-12-31 (conv-604, run-7273228c8107-1) : un lot relancé recevait « tests coupés par le
 * temps (npm run test:cibles) ». Le contrôle final y lisait `npm test` comme LA commande demandée et
 * refusait `lancer-tests.ps1` (code 0, 30 verts) : « Promis mais pas fait : Tests demandes ».
 */
const COUPE =
  'le travail n’est pas entré : Contrôle de la fusion indisponible : Tests non vérifiés : tests ' +
  'coupés par le temps, aucun test en échec (npm run test:cibles) — 3 reprises automatiques sans succès'
const ROUGE =
  'blocage d’intégration: fusion-rouge — tests en échec (npm run test:cibles)\n  test_a.gd'
const CRITERE = 'Critère de réception : tests verts sur 108 modèles.'

function caseTests(tache: string, command: string, exitCode = 0): boolean | undefined {
  const preuve: ExecutionEvidence = {
    type: 'command_execution',
    kind: 'verification',
    status: 'completed',
    ok: true,
    summary: command,
    command,
    exitCode
  }
  return rootRequirementChecks(tache, {
    phases: [{ phase: 'build', text: 'livrable', executionEvidence: [preuve] }]
  }).find((check) => check.label === ROOT_DOD.tests)?.checked
}

const demande = (raison: string, critere = CRITERE): string =>
  `/build Corrige la conversion des objets.\n\n${consigneDeLEssaiPrecedent(raison)}\n\n${critere}`
const LANCEUR = 'powershell.exe -File ./lancer-tests.ps1 -Cible tests/jeu/test_collections.gd'

describe('la raison de l’essai précédent ne choisit pas la commande de test', () => {
  it.each([COUPE, ROUGE])('coche la case avec le lanceur du dépôt : %s', (raison) => {
    expect(caseTests(demande(raison), LANCEUR)).toBe(true)
  })

  it('jumeau : npm test demandé APRÈS cette raison reste exigé', () => {
    const exige = demande(COUPE, 'Critère de réception : npm test au vert.')
    expect(caseTests(exige, LANCEUR)).toBe(false)
    expect(caseTests(exige, 'npm test')).toBe(true)
  })

  it('frontière : un test en échec ne coche rien', () => {
    expect(caseTests(demande(COUPE), LANCEUR, 1)).toBe(false)
  })
})
