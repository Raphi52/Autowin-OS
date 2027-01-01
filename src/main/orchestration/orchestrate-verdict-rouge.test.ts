import { describe, expect, it } from 'vitest'
import { bancOrchestrate } from '../commands/banc-orchestrate.test-helpers'

/**
 * UN RUN BLOQUÉ OU REFUSÉ NE PEUT PAS SORTIR VERT.
 *
 * DÉFAUT MESURÉ, présent dans main jusqu'au 2026-08-26. Le statut terminal se calculait ainsi :
 *
 *     terminalLifecycle && closure.status !== 'open' ? closure.status
 *       : gateBlocked ? 'red' : 'green'
 *
 * Le cycle de vie passait AVANT le gate. Un run dont le gate avait BLOQUÉ, mais dont la clôture
 * portait `green`, ressortait donc VERT — le gate était consulté trop tard pour compter. Et
 * `!r.valid` (le juge a REFUSÉ le livrable) n'était pas regardé du tout, ni dans le statut, ni dans
 * l'événement diffusé.
 *
 * L'ENTRÉE QUI DOIT FAIRE ÉCHOUER : un moteur qui annonce une clôture verte puis rend un livrable bloqué
 * ou refusé. Chaque refus a son jumeau livré, sinon un statut toujours rouge passerait aussi.
 *
 * La fiche se lit sans clôture annoncée : la première clôture écrite y reste, et le vrai moteur
 * n'annonce vert que ce qui est validé.
 *
 * Récupéré du bureau `autowin/recovery/command-edit-21663348-…` (2026-08-15), jamais publié.
 */
const VERTE = { runId: 'run-1', status: 'green' } as const

/** Le statut écrit dans le RUN.md, et celui que l'écran reçoit. */
async function statuts(
  reglages: Parameters<typeof bancOrchestrate>[0]
): Promise<{ fiche?: string; ecran?: string }> {
  const { lancer, evenements } = bancOrchestrate(reglages)
  const { runMd } = await lancer()
  return {
    fiche: /^status: (.+)$/m.exec(runMd)?.[1],
    ecran: evenements.find((e) => e.type === 'orchestrate-end')?.status
  }
}

describe('verdict d’orchestration — le rouge prime', () => {
  it.each([
    ['le contrôle final a bloqué', { gateBlocked: true, gateReasons: ['preuve absente'] }],
    ['le juge a refusé le livrable', { valid: false }]
  ])('%s : rouge sur la fiche et à l’écran, même après une clôture verte', async (_cas, issue) => {
    expect(await statuts({ issue })).toEqual({ fiche: 'red', ecran: 'red' })
    expect(await statuts({ clore: VERTE, issue })).toMatchObject({ ecran: 'red' })
  })

  it('livré : la fiche garde le statut de clôture du moteur, l’écran annonce vert', async () => {
    expect(await statuts({})).toEqual({ fiche: 'green', ecran: 'green' })
    expect(await statuts({ clore: { runId: 'run-1', status: 'degraded-closed' } })).toEqual({
      fiche: 'degraded-closed',
      ecran: 'green'
    })
  })
})
