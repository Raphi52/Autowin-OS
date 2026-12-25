import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CARACTERES_MAX_RESULTAT_AFFICHE,
  formatOrchestrationOutcome
} from './orchestration-outcome'
import { BLOCAGE_DECLARE } from './blocage-declare'

/**
 * LA LIGNE OÙ L'AGENT SE DIT BLOQUÉ SURVIT À LA COUPE.
 *
 * La bulle garde le DÉBUT du compte rendu : le récit du travail. L'agent se déclare bloqué à la fin
 * de ce récit, donc après la borne. Le plan de lots et la carte du fil lisent la bulle : sans cette
 * ligne, le lot passait « fait » et la demande restait verte (14 blocages sur 41 en décembre 2026).
 *
 * La fixture est le compte rendu RÉEL d'un de ces lots, seuls ses noms propres et ses codes d'écran
 * sont remplacés : mêmes paragraphes, blocage collé à la phrase d'avant, bilan en fin de texte.
 */
const compteRendu = readFileSync(join(__dirname, '__fixtures__', 'lot-conv-3119-sortie.md'), 'utf8')
const afficher = (result: string): string =>
  formatOrchestrationOutcome(true, {
    status: 'succeeded',
    valid: true,
    gateBlocked: false,
    runPath: 'C:/runs/lot-workspace/RUN.md',
    livrableEntier: 'C:/runs/lot-workspace/livrable.md',
    result
  })
const recit = (longueur: number): string => 'Je vérifie. '.repeat(Math.ceil(longueur / 12))
const LONG = recit(CARACTERES_MAX_RESULTAT_AFFICHE + 1_000)

describe('compte rendu raccourci : le blocage déclaré reste visible', () => {
  it('cas réel : la ligne « ⛔ **Bloqué » perdue par la coupe est affichée, le bilan aussi', () => {
    expect(compteRendu.indexOf('⛔')).toBeGreaterThan(CARACTERES_MAX_RESULTAT_AFFICHE)
    const texte = afficher(compteRendu)
    expect(texte).toContain('[tronqué')
    expect(texte).toContain('### Bilan de l')
    expect(BLOCAGE_DECLARE.exec(texte)?.[0]).toBe(
      "⛔ **Bloqué : lot partiel, reste ECRAN_A, ECR_B, l'acceptation des inscriptions reçues (ECRAN_CONTROLE) et la preuve sur un engin.** Le gros du lot est fait : CODE_1 passe à « couvert » (+2,50 points)."
    )
    // Le récit collé devant le signe n'est pas repris : la ligne commence au blocage.
    expect(texte).not.toContain("je vérifie l'état final")
    expect(texte.indexOf('⛔')).toBeLessThan(texte.indexOf('### Bilan de l'))
  })

  it('« ⚠️ Non résolu » après la borne : gardé, sans bilan non plus', () => {
    const texte = afficher(`${LONG}\n\n- ⚠️ Non résolu : le test reste rouge.\n\nFIN`)
    expect(texte).toContain('\n\n- ⚠️ Non résolu : le test reste rouge.')
    expect(texte).not.toContain('FIN')
  })

  it('un marqueur seul sur sa ligne emmène la ligne qui l’explique', () => {
    const texte = afficher(`${LONG}\n\n## ⛔ **Bloqué**\n\nLe serveur ne répond pas.\n\nFIN`)
    expect(texte).toContain('## ⛔ **Bloqué**\n\nLe serveur ne répond pas.')
    expect(texte).not.toContain('FIN')
  })

  it('une coupe qui tombe DANS la ligne de blocage ne la laisse pas à moitié', () => {
    const debut = recit(CARACTERES_MAX_RESULTAT_AFFICHE - 60).slice(
      0,
      CARACTERES_MAX_RESULTAT_AFFICHE - 20
    )
    const ligne = '⛔ Bloqué : la base de test est restée éteinte pendant tout le passage.'
    const texte = afficher(`${debut}\n${ligne}\n\n${LONG}`)
    expect(texte.split('⛔')).toHaveLength(2)
    expect(texte).toContain(ligne)
  })

  it('la ligne gardée est bornée : un paragraphe sans fin ne rallonge pas la bulle', () => {
    const texte = afficher(`${LONG}\n\n⛔ **Bloqué : ${'raison '.repeat(500)}FIN**`)
    expect(texte).toContain('⛔ **Bloqué : raison raison')
    expect(texte).not.toContain('FIN')
    expect(texte.length).toBeLessThan(5_000)
  })

  it('jumeaux : blocage déjà visible, seulement cité, ou absent — rien n’est ajouté', () => {
    const visible = afficher(`⛔ Bloqué : clé absente.\n\n${LONG}`)
    expect(visible.split('⛔')).toHaveLength(2)
    expect(afficher(`${LONG}\n\nLa règle lit « ⛔ **Bloqué** ».`)).not.toContain('⛔')
    expect(afficher(`${LONG}\n\nTout est vert.`)).not.toMatch(/⛔|Tout est vert/u)
  })
})
