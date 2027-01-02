import { describe, expect, it, vi } from 'vitest'
import { controlerRetourDuLot } from './controle-lot-direct'
import { issueDuResultat } from './run-pilot-chat'
import type { AutoCloseReport } from '../runs/run-autoclose'
import { promesseOuverte } from '../../shared/promesse-ouverte'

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
    const attente = promesseOuverte<AutoCloseReport>()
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
    expect(r.rougeALEntree).toMatchObject({ controle: 'tests-rouges', noms: ['A'] })
  })

  it.each([
    ['tests-rouges', { testsEnEchec: ['a.test.ts'] }, ['a.test.ts']],
    ['typage-rouge', { erreursDeTypage: ['a.ts: TS2322: x'] }, ['a.ts: TS2322: x']],
    ['tests-rouges', undefined, []]
  ] as const)('un refus %s dit ce qui est rouge', async (reason, obstacles, noms) => {
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve({
        ...rapport,
        project: { status: 'skipped', reason, detail: '1 en échec', obstacles }
      }),
      vi.fn()
    )
    expect(r.rougeALEntree).toEqual({ controle: reason, noms, detail: '1 en échec' })
    expect(issueDuResultat(r).rougeALEntree).toEqual(r.rougeALEntree)
  })

  it.each(['controle-indisponible', 'porte-refusee'] as const)(
    'un refus %s n’est pas un rouge',
    async (reason) => {
      const r = await controlerRetourDuLot(
        retour,
        Promise.resolve({
          ...rapport,
          project: { status: 'skipped', reason, detail: '3 tests en échec' }
        }),
        vi.fn()
      )
      expect(r.echecOrchestration).toBeTruthy()
      expect(r.rougeALEntree).toBeUndefined()
    }
  )

  const publies = {
    publies: ['abc'],
    nonPublies: [],
    fichiers: ['commite.ts'],
    controlables: true
  }

  it('un fichier du lot resté non commité est un échec, même si ses commits sont publiés', async () => {
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve({
        ...rapport,
        project: { status: 'skipped', reason: 'unattributed' },
        exclus: [{ path: 'oublie.ts', motif: 'autre-fil-en-cours' }]
      }),
      async () => vert,
      async () => publies
    )
    expect(r.echecOrchestration).toContain('oublie.ts')
    expect(r.orchestrationReussie).toBe(false)
  })

  it('commits publiés mais non contrôlables ici : au chef, sans échec ni preuve', async () => {
    const verifier = vi.fn(async () => vert)
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve(undefined),
      verifier,
      async () => ({ ...publies, controlables: false })
    )
    expect(r).toEqual({ ...retour, orchestrationReussie: false })
    expect(verifier).not.toHaveBeenCalled()
  })

  it('les tests rouges des commits publiés sont un échec', async () => {
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve(undefined),
      async () => ({ statut: 'echec', commande: 'vitest', detail: 'rouge B', testsEnEchec: ['B'] }),
      async () => publies
    )
    expect(r.echecOrchestration).toContain('rouge B')
  })

  it('git illisible est un échec, jamais un silence', async () => {
    const r = await controlerRetourDuLot(
      retour,
      Promise.resolve(undefined),
      async () => vert,
      async () => Promise.reject(new Error('git muet'))
    )
    expect(r.echecOrchestration).toContain('git muet')
  })

  it.each([
    { project: { status: 'pushed', files: 1, branch: 'main', mode: 'direct' } as const },
    { project: { status: 'pushed', files: 1, branch: 'main' } as const }
  ])(
    'l’app a envoyé le reste : les commits de l’agent gardent leurs propres contrôles',
    async (envoi) => {
      const envoye = { ...rapport, ...envoi, verification: vert }
      const verifier = vi.fn(async () => ({ statut: 'non-verifie' as const, raison: 'aucun test' }))
      // Un seul commit : celui que l'app vient d'envoyer, déjà testé.
      const seul = await controlerRetourDuLot(
        retour,
        Promise.resolve(envoye),
        verifier,
        async () => publies
      )
      expect(seul.orchestrationReussie).toBe(true)
      expect(verifier).not.toHaveBeenCalled()
      const deux = await controlerRetourDuLot(
        retour,
        Promise.resolve(envoye),
        verifier,
        async () => ({ ...publies, publies: ['abc', 'def'] })
      )
      expect(deux.orchestrationReussie).toBe(false)
    }
  )

  it('un run déjà validé, ou un tour sans commit, garde son issue', async () => {
    const valide = { ...retour, orchestrationReussie: true }
    const lire = vi.fn(async () => ({ ...publies, publies: [], fichiers: [] }))
    expect(await controlerRetourDuLot(valide, Promise.resolve(undefined), vi.fn(), lire)).toBe(
      valide
    )
    expect(lire).not.toHaveBeenCalled()
    expect(await controlerRetourDuLot(retour, Promise.resolve(undefined), vi.fn(), lire)).toBe(
      retour
    )
  })
})
