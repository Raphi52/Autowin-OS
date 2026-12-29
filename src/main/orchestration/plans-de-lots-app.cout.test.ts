import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * Le dépôt n'annonce aucun montant, même avec des lots déjà mesurés sur le poste ; chaque réveil du
 * chef dit la dépense réelle, sans la comparer à rien.
 */

/** Cinq lots déjà faits sur le poste, dans des fils qui ont coûté 40 à 200 $ (médiane 90 $). */
const ANCIEN = {
  id: 'plan-ancien',
  chef: 'conv-9',
  cle: 'ancien',
  titre: 'Ancien chantier',
  parallele: 20,
  toursLances: 5,
  statut: 'termine',
  avertissements: [],
  creeLe: 1,
  lots: [40, 60, 90, 120, 200].map((usd, i) => ({
    rang: i + 1,
    titre: `Ancien ${i + 1}`,
    demande: '/build x',
    critere: 'le résultat se constate et ses tests passent',
    fichiers: [],
    etat: 'fait',
    fil: `conv-a${usd}`
  }))
}

const COUTS: Record<string, number> = {
  'conv-a40': 40,
  'conv-a60': 60,
  'conv-a90': 90,
  'conv-a120': 120,
  'conv-a200': 200
}

const planDeTrois = () => ({
  titre: 'Refonte',
  contexte: 'BUT : chaque écran lit la base et ses gestes écrivent, comme dans l’original.'.repeat(
    2
  ),
  lots: [1, 2, 3].map((n) => ({
    titre: `Lot ${n}`,
    demande: `/build écran ${n}`,
    critere: 'un geste joué puis relu sur au moins 3 écrans',
    fichiers: [`src/e${n}.tsx`],
    ...(n === 3 ? { apres: [1] } : {})
  }))
})

function banc(opts: { avecAncien: boolean; avecRegistre: boolean }) {
  const lancements: Array<{ fil: string; prompt: string }> = []
  const fils = new Set(['conv-1'])
  const couts: Record<string, number> = { ...COUTS }
  let prochain = 100
  let horloge = 1_000
  let stocke = opts.avecAncien ? JSON.stringify({ plans: [ANCIEN] }) : ''
  const deps: DepsPlans = {
    creerFil: () => {
      const fil = `conv-${prochain++}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil, prompt) => {
      lancements.push({ fil, prompt })
      return { ok: true, turnId: `tour-${lancements.length}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.has(fil),
    ecrire: () => {},
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => ++horloge,
    nouvelId: () => 'p1',
    ...(opts.avecRegistre ? { depenseDuFil: (fil: string) => couts[fil] } : {})
  }
  const coord = new CoordinateurDesPlans(deps)
  const plan = () => coord.plans().find((p) => p.id === 'plan-p1')
  return { coord, lancements, plan, couts }
}

describe('plan de lots — la dépense se constate, elle ne s’estime pas', () => {
  it('le dépôt n’annonce aucun montant et n’en garde aucun sur le plan', async () => {
    const b = banc({ avecAncien: true, avecRegistre: true })
    const r = (await b.coord.outil('conv-1', { plan: planDeTrois() })) as { detail: string }
    expect(r.detail).not.toMatch(/COÛT|coût|\$/)
    expect(r.detail).toMatch(/Dis-le-lui en une phrase, puis termine ton tour/)
    expect(b.plan()).toBeDefined()
    expect(b.plan()).not.toHaveProperty('estimationUsd')
  })

  it('le réveil dit la dépense réelle, sans la comparer à rien', async () => {
    const b = banc({ avecAncien: true, avecRegistre: true })
    await b.coord.outil('conv-1', { plan: planDeTrois() })
    b.couts['conv-100'] = 350
    b.couts['conv-101'] = 30
    b.couts['conv-1'] = 12
    await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-1', texte: 'Fait.' })
    const reveil = b.lancements.find((l) => l.fil === 'conv-1')?.prompt ?? ''
    expect(reveil).toContain(
      'Dépensé jusqu’ici : 380 $ dans les fils des lots, plus 12 $ dans ton fil.'
    )
    expect(reveil).not.toMatch(/estimé|DÉPASSÉ/)
  })

  it('sans registre des coûts câblé : le dépôt et le réveil restent ceux d’avant', async () => {
    const b = banc({ avecAncien: true, avecRegistre: false })
    const r = (await b.coord.outil('conv-1', { plan: planDeTrois() })) as { detail: string }
    expect(r.detail).not.toContain('COÛT')
    expect(r.detail).toMatch(/Dis-le-lui en une phrase, puis termine ton tour/)
    await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-1', texte: 'Fait.' })
    const reveil = b.lancements.find((l) => l.fil === 'conv-1')?.prompt ?? ''
    expect(reveil).toContain('RÉVEIL DU PLAN DE LOTS')
    expect(reveil).not.toContain('Dépensé')
  })
})
