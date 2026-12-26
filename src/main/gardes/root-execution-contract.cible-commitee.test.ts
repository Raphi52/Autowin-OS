import { describe, expect, it } from 'vitest'
import type { ExecutionEvidence } from '../providers/types'
import { etatDeCloture } from './root-execution-contract'

/**
 * UN FICHIER ÉCRIT PAR UN SCRIPT PUIS COMMITÉ DANS LA MÊME ÉTAPE EST BIEN MODIFIÉ.
 *
 * Le relevé des modifications ne connaît que les outils d'édition et les fichiers encore non
 * commités. Le 26/12/2026, un run a modifié la cible par un script Python lancé au terminal, l'a
 * commitée, et a été refusé : 13 $ de travail juste, puis un second passage pour le faire accepter.
 */
const DEMANDE = 'Corrige `src/main/providers/relance.ts:12`.'
const phases = [
  {
    phase: 'build',
    text: 'fait',
    executionEvidence: [
      { kind: 'mutation', status: 'completed', ok: true, summary: 'edit', paths: ['scripts/a.py'] }
    ] as ExecutionEvidence[]
  }
]
const refus = (commites: readonly string[]): string[] =>
  etatDeCloture(DEMANDE, phases, true, true, undefined, commites)
    .dod.filter((c) => !c.checked && c.label.startsWith('Cible nommee'))
    .map((c) => c.label)

describe('etatDeCloture — cible modifiée par un commit de la copie', () => {
  it('accepte la cible trouvée dans un commit', () => {
    expect(refus(['src/main/providers/relance.ts'])).toEqual([])
  })

  it('refuse toujours quand ni le relevé ni les commits ne touchent la cible', () => {
    expect(refus(['src/main/autre.ts'])).toHaveLength(1)
    expect(refus([])).toHaveLength(1)
  })
})
