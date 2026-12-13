import { describe, expect, it, vi } from 'vitest'
import { controlerRetourDuLot } from './controle-lot-direct'
import type { AutoCloseReport } from '../runs/run-autoclose'

const retour = { ok: true, turnId: 'tour', cancelled: false }
const rapport: AutoCloseReport = {
  runId: 'lot',
  branch: 'base',
  at: '2026-01-02',
  project: { status: 'committed', files: 1, chemins: ['reel.ts'] }
}
const vert = { statut: 'vert' as const, testsJoues: 3, commande: 'vitest run' }

describe('fin du lot modifié directement dans le chat', () => {
  it('attend que les vrais fichiers soient réunis et testés avant de rendre la main', async () => {
    const verifier = vi.fn(async () => vert)
    const attente = Promise.withResolvers<AutoCloseReport>()
    const controle = controlerRetourDuLot(retour, attente.promise, verifier)
    expect(verifier).not.toHaveBeenCalled()
    attente.resolve(rapport)
    expect(await controle).toMatchObject({ orchestrationReussie: true })
    expect(verifier).toHaveBeenCalledExactlyOnceWith(['reel.ts'])
  })

  it('réutilise les tests déjà joués', async () => {
    const verifier = vi.fn()
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve({ ...rapport, verification: vert }),
      verifier
    )
    expect(r.orchestrationReussie).toBe(true)
    expect(verifier).not.toHaveBeenCalled()
  })

  it.each([
    { ...vert, testsJoues: 0 },
    { ...vert, instablesSousCharge: ['fragile'] },
    { ...vert, dejaRouges: ['rouge'] },
    { statut: 'non-verifie' as const, raison: 'pas de test' }
  ])('aucune réception automatique si %o', async (verification) => {
    const r = await controlerRetourDuLot(retour, Promise.resolve(rapport), async () => verification)
    expect(r.orchestrationReussie).toBeFalsy()
  })

  it('un refus d’intégration prime sur une réussite antérieure', async () => {
    const r = await controlerRetourDuLot(
      { ...retour, orchestrationReussie: true },
      Promise.resolve({
        ...rapport,
        project: { status: 'skipped', reason: 'porte-refusee', detail: 'conflit' }
      }),
      vi.fn()
    )
    expect(r.echecOrchestration).toContain('conflit')
    expect(r.orchestrationReussie).toBeFalsy()
  })

  it('fait remonter les vrais tests en échec', async () => {
    const r = await controlerRetourDuLot(retour, Promise.resolve(rapport), async () => ({
      statut: 'echec',
      commande: 'vitest run',
      detail: 'échec du test A',
      testsEnEchec: ['A']
    }))
    expect(r.echecOrchestration).toContain('échec du test A')
    expect(r.orchestrationReussie).toBeFalsy()
  })
})
