import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * LE LOT QUI AVANCE SANS FINIR (plan-39b038a7, lot 23, 28/12/2026) : 6 h 18 de travail, dont 5 h 15 à
 * attendre ses simulations, onze lots derrière lui, aucun réveil du chef. L'utilisateur l'a vu avant.
 */

const HEURE = 60 * 60_000
const lot = (titre: string, apres?: number[]): Record<string, unknown> => ({
  titre,
  demande: `/build ${titre}`,
  critere: 'le résultat se constate et ses tests passent',
  fichiers: [`src/${titre}.ts`],
  ...(apres ? { apres } : {})
})

async function banc(lots = [lot('difficulte'), lot('version', [1])]) {
  const lancements: Array<{ fil: string; prompt: string }> = []
  const occupes = new Set<string>()
  const refus = { actif: false }
  let prochain = 100
  let horloge = 1_000
  let stocke = ''
  const deps: DepsPlans = {
    creerFil: () => `conv-${prochain++}`,
    lancer: async (fil, prompt) => {
      if (refus.actif) return { ok: false, error: 'refusé' }
      lancements.push({ fil, prompt })
      return { ok: true, turnId: `tour-${lancements.length}` }
    },
    tourActif: (fil) => occupes.has(fil),
    existe: () => true,
    ecrire: () => undefined,
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => horloge,
    nouvelId: () => 'p1'
  }
  const coord = new CoordinateurDesPlans(deps)
  await coord.outil('conv-1', { plan: { titre: 'Jeu', lots } })
  return {
    coord,
    occupes,
    refus,
    reveils: () => lancements.filter((l) => l.fil === 'conv-1').map((l) => l.prompt),
    async apres(heures: number) {
      horloge += heures * HEURE
      await coord.signalerLesLotsQuiTrainent()
    },
    finDuTourDuChef: () => coord.surFinDeTour('conv-1', { ok: true } as never)
  }
}

describe('lot qui travaille longtemps et retient la suite', () => {
  it('le chef est réveillé à 2 h, avec le fil, la durée et les lots retenus', async () => {
    const b = await banc()
    await b.apres(1.9)
    expect(b.reveils()).toEqual([])
    await b.apres(0.2)
    expect(b.reveils()).toHaveLength(1)
    expect(b.reveils()[0]).toContain('conv-100, au travail depuis 2 h 06, retient le lot 2')
  })

  it('un seul réveil par tranche de 2 h', async () => {
    const b = await banc()
    await b.apres(2.1)
    await b.finDuTourDuChef()
    await b.apres(0.5)
    expect(b.reveils()).toHaveLength(1)
    await b.apres(1.5)
    expect(b.reveils()).toHaveLength(2)
  })

  it('un chef occupé, ou un tour refusé, est réveillé à la passe suivante', async () => {
    const b = await banc()
    b.occupes.add('conv-1')
    await b.apres(5)
    expect(b.reveils()).toEqual([])
    b.occupes.clear()
    b.refus.actif = true
    await b.apres(0.1)
    b.refus.actif = false
    await b.apres(0.1)
    expect(b.reveils()).toHaveLength(1)
    await b.finDuTourDuChef()
    await b.apres(0.1)
    expect(b.reveils()).toHaveLength(1)
  })

  it('un lot que personne n’attend ne réveille pas le chef', async () => {
    const b = await banc([lot('seul'), lot('autre')])
    await b.apres(9)
    expect(b.reveils()).toEqual([])
  })
})
