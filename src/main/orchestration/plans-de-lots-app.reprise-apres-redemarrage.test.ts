import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'
import type { PlanDeLots } from '../../shared/plan-de-lots'

/*
 * UN PLAN COUPÉ PAR UN REDÉMARRAGE REPART SEUL. Il attendait le bouton « Reprendre » : l'app fermée
 * le soir et rouverte le matin laissait cinq plans à l'arrêt sans que personne le sache. Seul un plan
 * que l'utilisateur a arrêté, ou un plan qui attend autre chose qu'un redémarrage, reste immobile.
 */

const PLAN = {
  titre: 'Traduction',
  parallele: 2,
  lots: [1, 2, 3].map((n) => ({
    titre: `Écrans ${n}`,
    demande: `/build traduis le groupe ${n}`,
    critere: 'le résultat se constate et ses tests passent',
    fichiers: [`src/groupe-${n}.tsx`]
  }))
}

function banc() {
  const lancements: string[] = []
  const actifs = new Set<string>()
  const fils = new Set(['conv-1'])
  let prochain = 100
  let horloge = 1_000
  let stocke = ''
  const deps: DepsPlans = {
    creerFil: () => {
      const fil = `conv-${prochain++}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil) => {
      lancements.push(fil)
      actifs.add(fil)
      return { ok: true, turnId: `tour-${lancements.length}` }
    },
    tourActif: (fil) => actifs.has(fil),
    existe: (fil) => fils.has(fil),
    ecrire: () => undefined,
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => ++horloge,
    nouvelId: () => 'p1'
  }
  let coord = new CoordinateurDesPlans(deps)
  return {
    lancements,
    actifs,
    get coord() {
      return coord
    },
    get plan(): PlanDeLots {
      return coord.plans()[0]
    },
    etats: () => coord.plans()[0].lots.map((l) => l.etat),
    /** L'app redémarre : aucun agent ne survit, sauf ceux nommés. `retouche` modifie le fichier relu. */
    redemarrer(retouche?: (plan: PlanDeLots) => void, survivants: string[] = []) {
      if (retouche) {
        const lu = JSON.parse(stocke) as { plans: PlanDeLots[] }
        lu.plans.forEach(retouche)
        stocke = JSON.stringify(lu)
      }
      lancements.length = 0
      actifs.clear()
      survivants.forEach((fil) => actifs.add(fil))
      coord = new CoordinateurDesPlans(deps)
    }
  }
}

/** Lots 1 et 2 au travail dans conv-100 et conv-101, le lot 3 attend une place. */
async function planLance(): Promise<ReturnType<typeof banc>> {
  const b = banc()
  await b.coord.outil('conv-1', { plan: PLAN })
  expect(b.lancements).toEqual(['conv-100', 'conv-101'])
  return b
}

describe('plan coupé par un redémarrage', () => {
  it('repart seul, chaque lot dans son propre fil', async () => {
    const b = await planLance()
    b.redemarrer()
    expect(b.plan.statut).toBe('interrompu')
    await b.coord.reprendreApresRedemarrage()
    expect(b.lancements).toEqual(['conv-100', 'conv-101'])
    expect(b.plan.statut).toBe('en-cours')
    expect(b.plan.raison).toBeUndefined()
    expect(b.etats()).toEqual(['en-cours', 'en-cours', 'a-faire'])
  })

  it('repart aussi quand il attendait déjà « Reprendre » avant cette version', async () => {
    const b = await planLance()
    b.redemarrer((plan) => {
      plan.statut = 'interrompu'
      plan.raison = 'l’app a redémarré pendant le plan : reprends-le avec le bouton « Reprendre ».'
      for (const lot of plan.lots) if (lot.etat === 'en-cours') lot.etat = 'interrompu'
    })
    await b.coord.reprendreApresRedemarrage()
    expect(b.lancements).toEqual(['conv-100', 'conv-101'])
  })

  it('deux passages de suite ne lancent rien en double', async () => {
    const b = await planLance()
    b.redemarrer()
    await Promise.all([b.coord.reprendreApresRedemarrage(), b.coord.reprendreApresRedemarrage()])
    await b.coord.lancerApresDemarrage()
    expect(b.lancements).toEqual(['conv-100', 'conv-101'])
  })

  it('arrêté par l’utilisateur, il reste arrêté même si un de ses lots tournait encore', async () => {
    const b = await planLance()
    b.redemarrer((plan) => {
      plan.statut = 'arrete'
      plan.raison = 'arrêté par l’utilisateur.'
    })
    await b.coord.reprendreApresRedemarrage()
    await b.coord.lancerApresDemarrage()
    expect(b.lancements).toEqual([])
    expect(b.plan.statut).toBe('arrete')
    expect(b.etats()).toEqual(['interrompu', 'interrompu', 'a-faire'])
  })

  it('suspendu par le quota ou importé d’un autre poste, il attend toujours', async () => {
    for (const [statut, raison] of [
      ['suspendu-quota', 'limite d’usage atteinte.'],
      ['interrompu', 'importé du poste de Paul : reprends-le avec le bouton « Reprendre ».']
    ] as const) {
      const b = await planLance()
      b.redemarrer((plan) => {
        plan.statut = statut
        plan.raison = raison
        for (const lot of plan.lots) if (lot.etat === 'en-cours') lot.etat = 'interrompu'
      })
      await b.coord.reprendreApresRedemarrage()
      expect(b.lancements).toEqual([])
      expect(b.plan.statut).toBe(statut)
    }
  })
})

describe('jamais deux agents dans le même fil', () => {
  it('l’agent qui a survécu garde son lot, seul le lot coupé repart', async () => {
    const b = await planLance()
    b.redemarrer()
    // Reconnu après la relecture des plans, comme par l'inventaire des appels de chat.
    b.actifs.add('conv-100')
    b.coord.agentRepris('conv-100', 'tour-1')
    await b.coord.reprendreApresRedemarrage()
    expect(b.lancements).toEqual(['conv-101'])
    expect(b.etats()).toEqual(['en-cours', 'en-cours', 'a-faire'])
  })

  it('le lot dont la reprise attend (file ou retour du quota) n’est pas lancé une seconde fois', async () => {
    const b = await planLance()
    b.redemarrer()
    b.coord.repriseEnFile('conv-100', 'tour-1')
    await b.coord.reprendreApresRedemarrage()
    expect(b.lancements).toEqual(['conv-101'])
    expect(b.plan.lots[0].repriseEnFile).toBeDefined()
  })

  it('un message tapé entre-temps dans le fil du lot : le lot attend sa fin, puis part', async () => {
    const b = await planLance()
    b.redemarrer()
    b.actifs.add('conv-100')
    await b.coord.reprendreApresRedemarrage()
    expect(b.lancements).not.toContain('conv-100')
    expect(b.plan.lots[0].etat).toBe('a-faire')
    // Une place se libère : le fil est toujours occupé, le lot attend encore.
    b.actifs.delete('conv-101')
    await b.coord.surFinDeTour('conv-101', { ok: false, annule: true, erreur: 'test rouge' })
    expect(b.lancements).not.toContain('conv-100')
    b.actifs.delete('conv-100')
    await b.coord.surFinDeTour('conv-100', { ok: true })
    expect(b.lancements.filter((fil) => fil === 'conv-100')).toHaveLength(1)
    expect(b.plan.lots[0].etat).toBe('en-cours')
  })
})
