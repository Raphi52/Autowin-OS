import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/*
 * LE LOT EN ÉCHEC RATTRAPÉ DANS SON PROPRE FIL (2026-11-06).
 *
 * Vécu sur le lot 3 du plan du coffre à clés : refusé par le contrôle final, le lot a été repris à
 * la main dans son fil, et ce second travail a été validé par le contrôle final puis intégré. Le
 * tableau l'affichait pourtant encore « échec » : seule la fin du tour d'un lot EN COURS comptait,
 * et le bouton « Relancer » proposait de refaire 16 $ de travail déjà fait. Ici, un travail validé
 * dans le fil d'un lot en échec le passe « fait » ; une simple réponse dans ce fil ne change rien.
 */

const planDeDeux = {
  titre: 'Coffre',
  parallele: 1,
  lots: [
    {
      titre: 'Masquage',
      demande: '/build masque les valeurs',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: ['src/a.ts']
    },
    {
      titre: 'Revue',
      demande: '/build relis le coffre',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: [],
      apres: [1]
    }
  ]
}

function banc() {
  const lancements: Array<{ fil: string; prompt: string }> = []
  const ecrits: Array<{ de: string; a: string; texte: string }> = []
  const fils = new Set(['conv-1'])
  let prochain = 100
  let horloge = 1_000
  let stocke = ''
  const occupes = new Set<string>()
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
    tourActif: (fil) => occupes.has(fil),
    existe: (fil) => fils.has(fil),
    ecrire: (de, a, texte) => {
      ecrits.push({ de, a, texte })
    },
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => ++horloge,
    nouvelId: () => 'p1'
  }
  const coord = new CoordinateurDesPlans(deps)
  const plan = () => coord.plans()[0]
  const lot = (rang: number) => plan()?.lots.find((l) => l.rang === rang)
  return { coord, lancements, ecrits, plan, lot, occupes }
}

/** Le lot 1 part dans conv-100 et finit refusé par le contrôle final. */
async function lotEnEchec(b: ReturnType<typeof banc>): Promise<void> {
  await b.coord.outil('conv-1', { plan: planDeDeux })
  expect(b.lot(1)?.fil).toBe('conv-100')
  // Arrêté par l'utilisateur : le seul échec que l'app laisse en place.
  await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-1', annule: true })
  expect(b.lot(1)?.etat).toBe('echec')
}

describe('lot en échec rattrapé dans son propre fil', () => {
  it('le rattrapage prouvé libère le lot suivant sans nouveau réveil du chef', async () => {
    const b = banc()
    await lotEnEchec(b)
    expect(b.plan()?.statut).toBe('bloque')
    const toursAvant = b.plan()?.toursLances
    const ecritsAvant = b.ecrits.length
    await b.coord.surFinDeTour('conv-1', { ok: true })

    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-repris-a-la-main',
      texte: '✅ Fait\n1. Lot repris et validé par le contrôle final.',
      orchestrationReussie: true
    })

    expect(b.lot(1)?.raison).toMatch(/contrôles automatiques réussis/)
    expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(1)
    expect(b.plan()?.statut).toBe('en-cours')
    const compteRendu = b.ecrits.slice(ecritsAvant).find((e) => e.a === 'conv-1')
    expect(compteRendu?.de).toBe('conv-100')
    expect(compteRendu?.texte).toMatch(/Lot repris et validé/)
    expect(b.lot(1)?.etat).toBe('fait')
    // Le seul tour en plus est celui du lot 2, qui attendait le lot 1.
    expect(b.plan()?.toursLances).toBe((toursAvant ?? 0) + 1)
    expect(b.lot(2)?.etat).toBe('en-cours')
  })

  it('plan arrêté par l’utilisateur : le lot prouvé est fait, le plan reste arrêté', async () => {
    const b = banc()
    await lotEnEchec(b)
    // Relancé une fois par le chef, refusé de nouveau, puis arrêté par l'utilisateur.
    await b.coord.outil('conv-1', { action: 'relancer', lot: 1 })
    expect(b.lot(1)?.etat).toBe('en-cours')
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      annule: true
    })
    expect(b.lot(1)?.etat).toBe('echec')
    expect(b.coord.arreter('conv-1', b.plan()?.id ?? '').ok).toBe(true)

    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-repris-a-la-main',
      texte: '✅ Fait',
      orchestrationReussie: true
    })

    expect(b.lot(1)?.etat).toBe('fait')
    expect(b.plan()?.statut).toBe('arrete')
    expect(b.plan()?.toursLances).toBe(2)
    expect(b.lot(2)?.etat).toBe('a-faire')
  })

  /** Le lot 1 est remis en file pendant qu'un tour travaille encore dans son fil. */
  async function lotEnFileFilOccupe(b: ReturnType<typeof banc>): Promise<void> {
    await lotEnEchec(b)
    b.occupes.add('conv-100')
    await b.coord.outil('conv-1', { action: 'relancer', lot: 1 })
    expect(b.lot(1)?.etat).toBe('a-faire')
  }

  it('remis en file, puis réussi par le tour déjà en route : il est fait, pas relancé', async () => {
    const b = banc()
    await lotEnFileFilOccupe(b)
    b.occupes.delete('conv-100')
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-en-route',
      texte: '✅ Fait',
      orchestrationReussie: true
    })
    expect(b.lot(1)?.etat).toBe('fait')
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(1)
    expect(b.lot(2)?.etat).toBe('en-cours')
  })

  it('jumeau : remis en file, tour en route fini sans preuve : le lot repart', async () => {
    const b = banc()
    await lotEnFileFilOccupe(b)
    b.occupes.delete('conv-100')
    await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-en-route', texte: 'Réponse.' })
    expect(b.lot(1)?.etat).toBe('en-cours')
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(2)
  })

  it('jumeau : remis en file, travail validé mais déclaré bloqué : le lot repart', async () => {
    const b = banc()
    await lotEnFileFilOccupe(b)
    b.occupes.delete('conv-100')
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-en-route',
      texte: '⛔ Bloqué : il manque une clé.',
      orchestrationReussie: true
    })
    expect(b.lot(1)?.etat).toBe('en-cours')
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(2)
  })

  it('jumeau : une simple réponse dans le fil du lot en échec ne change rien', async () => {
    const b = banc()
    await lotEnEchec(b)
    const avant = JSON.stringify(b.plan())
    const ecritsAvant = b.ecrits.length

    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-question',
      texte: 'Le tableau reste rouge parce que seul le premier essai a compté.'
    })

    expect(JSON.stringify(b.plan())).toBe(avant)
    expect(b.ecrits.length).toBe(ecritsAvant)
  })

  it('jumeau : un travail validé dont la réponse se déclare bloquée ne rattrape pas le lot', async () => {
    const b = banc()
    await lotEnEchec(b)

    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-bloque',
      texte: '⛔ Bloqué : j’attends la réponse du chef',
      orchestrationReussie: true
    })

    expect(b.lot(1)?.etat).toBe('echec')
    expect(b.lot(1)?.raison).toMatch(/tour arrêté/)
  })
})
