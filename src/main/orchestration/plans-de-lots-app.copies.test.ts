import { describe, expect, it, vi } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/** Chaque lot dans sa copie : le vrai coordinateur, sur de faux fils et sans aucun appel de modèle. */
function banc(copiesSeparees: DepsPlans['copiesSeparees'], contenu = '') {
  const lances: string[] = []
  const fils = new Set(['conv-1'])
  const stockage = { contenu }
  let n = 100
  const coord = new CoordinateurDesPlans({
    jugerPlan: async () => ({ ok: true, detail: 'Le plan tient ses critères.' }),
    creerFil: () => {
      const fil = `conv-${n++}`
      fils.add(fil)
      return fil
    },
    lancer: async (fil) => {
      lances.push(fil)
      return { ok: true, turnId: `tour-${fil}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.has(fil),
    ecrire: () => undefined,
    dossierDuFil: () => 'D:/depot',
    copiesSeparees,
    stockage: {
      lire: () => stockage.contenu,
      ecrire: (c) => {
        stockage.contenu = c
      }
    }
  })
  return { coord, lances, stockage }
}

const lot = (n: number, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  titre: `Domaine ${n}`,
  demande: `/build passe le domaine ${n} au modèle neuf`,
  critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
  fichiers: ['Serveur/Import'],
  ...extra
})
const deposer = (b: ReturnType<typeof banc>, lots: Record<string, unknown>[]): Promise<unknown> =>
  b.coord.outil('conv-1', { action: 'deposer', plan: { titre: 'Modèle neuf', lots } })

describe('plan de lots dont chaque fil a sa copie', () => {
  it('lance ensemble les lots qui annoncent le même dossier, sans avertissement trompeur', async () => {
    const vus: string[] = []
    const b = banc((dossier) => {
      vus.push(dossier)
      return true
    })
    const r = await deposer(b, [lot(1), lot(2), lot(3), lot(4)])
    expect(b.lances).toHaveLength(4)
    expect(vus).toContain('D:/depot')
    expect(JSON.stringify(r)).not.toContain('l’un après l’autre')
  })

  it('hors d’un dépôt git, les garde l’un après l’autre et le dit', async () => {
    const b = banc(() => false)
    const r = await deposer(b, [lot(1), lot(2)])
    expect(b.lances).toHaveLength(1)
    expect(JSON.stringify(r)).toContain('l’un après l’autre')
  })

  it('un plan déposé avant cette règle garde sa file après un redémarrage', async () => {
    const avant = banc(() => false)
    await deposer(avant, [lot(1), lot(2), lot(3)])
    const apres = banc(() => true, avant.stockage.contenu)
    const plan = apres.coord.planDuFil('conv-1')?.plan
    expect(plan?.lots).toHaveLength(3)
    expect(plan?.copiesSeparees).toBeUndefined()
  })

  it('le réglage éteint en route remet en file les lots pas encore partis', async () => {
    let copies = true
    const b = banc(() => copies)
    await deposer(b, [lot(1), lot(2)])
    expect(b.lances).toHaveLength(2)
    copies = false
    await b.coord.outil('conv-1', { action: 'ajouter', plan: { lots: [lot(3)] } })
    expect(b.lances).toHaveLength(2)
    expect(b.coord.planDuFil('conv-1')?.plan.copiesSeparees).toBe(false)
  })

  it('refuse une file sans motif avant que rien ne parte ; le motif donné, elle part', async () => {
    const b = banc(() => true)
    await expect(deposer(b, [lot(1), lot(2, { apres: [1] })])).rejects.toThrow('motifApres')
    expect(b.lances).toHaveLength(0)
    await deposer(b, [
      lot(1),
      lot(2, { apres: [1], motifApres: 'lit les tables que le lot 1 crée' })
    ])
    expect(b.lances).toHaveLength(1)
  })

  it('refuse de même une attente sans motif dans un lot ajouté', async () => {
    const b = banc(() => true)
    await deposer(b, [lot(1), lot(2)])
    const ajouter = (l: Record<string, unknown>): Promise<unknown> =>
      b.coord.outil('conv-1', { action: 'ajouter', plan: { lots: [l] } })
    await expect(ajouter(lot(3, { apres: [2] }))).rejects.toThrow('motifApres')
    await ajouter(lot(3))
    expect(b.lances).toHaveLength(3)
  })

  it('« paralleliser » lève la limite ET la file des fichiers communs d’un vieux plan lancé', async () => {
    const avant = banc(() => false)
    const lots = [1, 2, 3, 4].map((n) => lot(n))
    await avant.coord.outil('conv-1', {
      action: 'deposer',
      plan: { titre: 'Modèle neuf', parallele: 1, lots }
    })
    expect(avant.lances).toHaveLength(1)
    const b = banc(() => true, avant.stockage.contenu)
    await b.coord.reprendreApresRedemarrage()
    const deja = b.lances.length
    await b.coord.outil('conv-1', { action: 'paralleliser', parallele: 20 })
    const plan = b.coord.planDuFil('conv-1')?.plan
    expect(plan).toMatchObject({ parallele: 20, copiesSeparees: true })
    expect(plan?.lots.filter((l) => l.etat === 'en-cours')).toHaveLength(4)
    expect(b.lances.length).toBeGreaterThan(deja)
    // Chaque lot ouvre son propre fil : aucun n'est lancé en double.
    expect(new Set(plan?.lots.map((l) => l.fil)).size).toBe(4)
  })

  it('« paralleliser » baisse sans couper un lot, et refuse un nombre hors bornes ou un autre fil', async () => {
    const b = banc(() => true)
    await deposer(b, [lot(1), lot(2)])
    await b.coord.outil('conv-1', { action: 'paralleliser', parallele: 1 })
    await b.coord.outil('conv-1', { action: 'ajouter', plan: { lots: [lot(3)] } })
    expect(b.lances).toHaveLength(2)
    for (const parallele of [0, 21, 1.5, '4', undefined])
      await expect(b.coord.outil('conv-1', { action: 'paralleliser', parallele })).rejects.toThrow(
        'entier de 1 à 20'
      )
    await expect(
      b.coord.outil(b.lances[0], { action: 'paralleliser', parallele: 4 })
    ).rejects.toThrow('seul le fil chef')
  })

  it('un lot part avant l’entrée de son prérequis, dès que l’avance de celui-ci est prête', async () => {
    const b = banc(() => true)
    await deposer(b, [
      lot(1),
      lot(2, { apres: [1], motifApres: 'lit les tables que le lot 1 crée' })
    ])
    const [premier] = b.lances
    expect(b.coord.avanceAttendue(premier)).toBe(true)
    b.coord.avancePrete(premier, 'c1')
    await vi.waitFor(() => expect(b.lances).toHaveLength(2))
    const second = b.lances[1]
    expect(b.coord.planDuFil('conv-1')?.plan.lots.map((l) => l.etat)).toEqual([
      'en-cours',
      'en-cours'
    ])
    expect(b.coord.departEnAvance(second)).toBe('c1')
    expect(b.coord.departEnAvance(premier)).toBeUndefined()
    expect(b.coord.avanceAttendue(premier)).toBe(false)
  })
})
