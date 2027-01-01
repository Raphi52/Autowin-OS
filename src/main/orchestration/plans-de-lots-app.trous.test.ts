import { describe, expect, it } from 'vitest'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'

/** Le vrai coordinateur sur de faux fils, sans aucun appel de modèle. */
function banc(deps: Partial<DepsPlans> = {}): {
  coord: CoordinateurDesPlans
  ecrit: () => string
  lances: Array<{ fil: string; prompt: string }>
  fils: Set<string>
  notes: string[]
} {
  const fils = new Set(['conv-1'])
  const lances: Array<{ fil: string; prompt: string }> = []
  const notes: string[] = []
  let contenu = ''
  let n = 0
  return {
    ecrit: () => contenu,
    lances,
    fils,
    notes,
    coord: new CoordinateurDesPlans({
      jugerPlan: async () => ({ ok: true, detail: 'Le plan tient ses critères.' }),
      creerFil: () => 'conv-100',
      lancer: async (fil, prompt) => {
        lances.push({ fil, prompt })
        return { ok: true, turnId: 'tour-1' }
      },
      tourActif: () => false,
      existe: (fil) => fils.has(fil),
      ecrire: () => undefined,
      nouvelId: () => `neuf${++n}`,
      stockage: { lire: () => contenu, ecrire: (c) => void (contenu = c) },
      journaliser: (message) => void notes.push(message),
      ...deps
    })
  }
}

const recu = {
  id: 'plan-recu',
  chef: 'conv-1',
  titre: 'Venu d’un autre poste',
  cle: 'abc',
  creeLe: 10,
  parallele: 2,
  toursLances: 1,
  statut: 'interrompu',
  lots: [{ rang: 1, titre: 'A', demande: 'Lire', fichiers: [], etat: 'a-faire' }]
} as unknown as PlanDeLots

describe('importer un plan venu d’un autre poste', () => {
  it.each([
    ['sans liste de lots', { ...recu, lots: undefined }, /illisible : import refusé/],
    ['au statut inconnu', { ...recu, statut: 'autre' }, /illisible : import refusé/],
    ['dont le chef manque ici', { ...recu, chef: 'conv-9' }, /fil chef conv-9 absent/]
  ])('%s : refusé, rien n’est enregistré', (_nom, plan, motif) => {
    const b = banc()
    expect(() => b.coord.importer(plan as unknown as PlanDeLots)).toThrow(motif)
    expect(b.coord.plans()).toEqual([])
    expect(b.ecrit()).toBe('')
  })

  it('déjà présent : refusé, le plan d’ici reste tel quel ; un identifiant libre est proposé', () => {
    const b = banc()
    b.coord.importer(recu)
    const avant = b.ecrit()
    expect(() => b.coord.importer({ ...recu, titre: 'Doublon' })).toThrow(
      /plan-recu existe déjà sur ce poste/
    )
    expect(b.coord.plans().map((p) => p.titre)).toEqual(['Venu d’un autre poste'])
    expect(b.ecrit()).toBe(avant)
    expect(b.coord.idDePlanLibre('plan-autre')).toBe('plan-autre')
    expect(b.coord.idDePlanLibre('plan-recu')).toBe('plan-neuf1')
  })
  it('un lot déjà rendu réveille le chef à la fin de son prochain tour ; sans lui, rien ne part', async () => {
    const lot = recu.lots[0]
    const rendu = { ...lot, etat: 'a-recevoir', fil: 'conv-1' } as PlanDeLots['lots'][number]
    for (const [lots, attendus] of [
      [[rendu, { ...lot, rang: 2 }], ['conv-1']],
      [[lot], []]
    ] as const) {
      const b = banc()
      b.coord.importer({ ...recu, lots: [...lots] })
      expect(b.lances).toEqual([])
      await b.coord.surFinDeTour('conv-1', { ok: true })
      expect(b.lances.map((l) => l.fil)).toEqual(attendus)
    }
  })
})

describe('le plan suit le sort de son fil chef et de ses successeurs', () => {
  const brut = (titre: string): object => ({
    titre,
    contexte:
      'Un but commun et ses contraintes, dits assez longuement pour qu’un fil neuf comprenne sa part.',
    lots: [1, 2].map((n) => ({
      titre: `${titre} ${n}`,
      demande: `/build ${titre} ${n}`,
      critere: 'le résultat se constate et ses tests passent',
      fichiers: [`src/${n}.ts`]
    }))
  })

  it('un nouveau dépôt avant l’accord : l’ancien plan devient « remplacé » et ne se montre plus', () => {
    const b = banc()
    const [a, c] = [b.coord.deposer('conv-1', brut('A')), b.coord.deposer('conv-1', brut('C'))]
    expect([a.ok, c.ok]).toEqual([true, true])
    expect(b.coord.plans().map((p) => [p.titre, p.statut])).toEqual([
      ['A', 'remplace'],
      ['C', 'attente-accord']
    ])
    expect(b.coord.planDuFil('conv-1')?.plan.titre).toBe('C')
  })

  it('chef supprimé avec un lot à recevoir : le plan s’arrête, aucun tour ne part chez lui', async () => {
    const b = banc()
    const rendu = { ...recu.lots[0], etat: 'a-recevoir', fil: 'conv-50' }
    b.coord.importer({ ...recu, lots: [rendu] } as unknown as PlanDeLots)
    b.fils.delete('conv-1')
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(b.lances).toEqual([])
    expect(b.coord.plans()[0]).toMatchObject({
      statut: 'arrete',
      raison: 'fil chef supprimé : aucun lot ne repart.'
    })
    // Le fil revient : son plan arrêté ne lui relance pas de tour.
    b.fils.add('conv-1')
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(b.lances).toEqual([])
  })
})

/** Un dossier, un fil ou un juge qui lève : l’app le note, et le reste du plan suit son cours. */
describe('un service qui échoue ne casse ni le plan ni les lots voisins', () => {
  const casse = (): never => {
    throw new Error('cassé')
  }
  type Lot = PlanDeLots['lots'][number]
  const lot = (rang: number, champs: Partial<Lot> = {}): Lot => ({
    ...recu.lots[0],
    apres: [],
    rang,
    titre: `T${rang}`,
    ...champs
  })
  const plan = (lots: Lot[], champs: Partial<PlanDeLots> = {}): PlanDeLots => ({
    ...recu,
    statut: 'en-cours',
    avertissements: [],
    decisions: [],
    lots,
    ...champs
  })
  /** Un poste qui vient de s’ouvrir sur ce plan. */
  const ouvert = (p: PlanDeLots, deps: Partial<DepsPlans> = {}): ReturnType<typeof banc> => {
    const b = banc({
      stockage: { lire: () => JSON.stringify({ plans: [p] }), ecrire: () => undefined },
      tourActif: (fil) => fil !== 'conv-1',
      ...deps
    })
    for (const f of ['conv-10', 'conv-20', 'conv-30', 'conv-100']) b.fils.add(f)
    return b
  }
  const enCours = (rang: number, fil: string, champs: Partial<Lot> = {}): Lot =>
    lot(rang, { etat: 'en-cours', fil, tour: `t${rang}`, passage: 0, debut: 0, ...champs })

  it.each([
    ['illisible', casse, 'fichier des plans illisible : aucun plan chargé'],
    [
      'en JSON tronqué',
      () => '{"plans": [',
      'fichier des plans en JSON illisible : aucun plan chargé'
    ],
    ['vide', () => '  ', undefined]
  ])('fichier des plans %s : l’app démarre sans plan', (_nom, lire, note) => {
    const b = banc({ stockage: { lire, ecrire: () => undefined } })
    expect(b.coord.plans()).toEqual([])
    expect(b.notes).toEqual(note ? [note] : [])
  })

  it('un plan qu’on ne peut pas écrire reste en mémoire et le dit', () => {
    const b = banc({ stockage: { lire: () => '', ecrire: casse } })
    b.coord.importer(recu)
    expect(b.coord.plans()).toHaveLength(1)
    expect(b.notes).toContain('plans non enregistrés sur disque')
  })

  it('garde les 50 derniers plans', () => {
    const b = banc()
    const poser = (n: number): void => void b.coord.importer({ ...recu, id: `p${n}` })
    for (let n = 1; n <= 50; n++) poser(n)
    expect(b.coord.plans()[0].id).toBe('p1')
    poser(51)
    expect(b.coord.plans()).toHaveLength(50)
    expect(b.coord.plans()[0].id).toBe('p2')
  })

  it('réservations non cédées : le lot fini est quand même noté', async () => {
    const b = ouvert(plan([enCours(1, 'conv-10'), lot(2, { apres: [1] })]), {
      cederReservations: casse
    })
    await b.coord.surFinDeTour('conv-10', { ok: true, texte: 'fini', repris: true })
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-recevoir')
    expect(b.notes).toContain('fichiers des lots finis du plan plan-recu non cédés')
  })

  it('une fin de tour qui casse se note, sans rejeter', async () => {
    let coupe = false
    const b = ouvert(plan([enCours(1, 'conv-10')]), {
      existe: () => (coupe ? casse() : true)
    })
    coupe = true
    await b.coord.surFinDeTour('conv-10', { ok: true, texte: 'fini', repris: true })
    expect(b.notes).toContain('fin de tour de conv-10 non traitée')
  })

  it('comptes illisibles : le plan reste suspendu, rien ne repart', async () => {
    const mur = { ok: false, erreur: "You've hit your usage limit", repris: true }
    const muet = ouvert(plan([enCours(1, 'conv-10')]), { comptesLibres: async () => casse() })
    await muet.coord.surFinDeTour('conv-10', mur)
    expect(muet.coord.plans()[0].statut).toBe('suspendu-quota')
    expect(muet.notes).toContain('comptes illisibles : le plan plan-recu reste suspendu')
    const libre = ouvert(plan([enCours(1, 'conv-10')]), {
      comptesLibres: async () => 1,
      tourActif: () => false
    })
    libre.coord.agentRepris('conv-10')
    await libre.coord.surFinDeTour('conv-10', mur)
    expect(libre.lances.map((l) => l.fil)).toEqual(['conv-10'])
  })

  it('une décision part aux lots en cours, sauf l’auteur ; un envoi raté n’arrête pas les autres', async () => {
    const ecrits: string[] = []
    const b = ouvert(
      plan([enCours(1, 'conv-10'), enCours(2, 'conv-20'), enCours(3, 'conv-30'), lot(4)]),
      { ecrire: (_de, a) => (a === 'conv-20' ? casse() : void ecrits.push(a)) }
    )
    await b.coord.outil('conv-10', { action: 'noter', decision: 'le module s’appelle carte.ts' })
    expect(ecrits).toEqual(['conv-30'])
    expect(b.notes).toEqual(['décision non envoyée au lot 2 (conv-20)'])
    expect(b.coord.plans()[0].decisions).toMatchObject([
      { texte: 'le module s’appelle carte.ts', de: 'lot 1' }
    ])
  })

  const bloque = {
    ok: false,
    repris: true,
    echecOrchestration:
      'livraison refusée — blocage d’intégration: base-sale — fichiers en cause: src/a.ts, src/b.ts'
  }

  it('compte rendu non écrit au chef : le chef est quand même réveillé', async () => {
    const b = ouvert(plan([enCours(1, 'conv-10')]), { ecrire: casse })
    await b.coord.surFinDeTour('conv-10', { ok: true, texte: 'fini', repris: true })
    expect(b.notes).toContain('compte rendu du lot 1 non écrit au chef conv-1')
    expect(b.lances.map((l) => l.fil)).toEqual(['conv-1'])
  })

  it('activité des runs illisible : la fin du tour est traitée jusqu’au bout', async () => {
    const b = ouvert(plan([enCours(1, 'conv-10')]), { activiteDesRuns: casse })
    b.coord.surActiviteDesRuns(null as never)
    await b.coord.surFinDeTour('conv-10', { ...bloque, echecOrchestration: 'test rouge' })
    expect(b.coord.plans()[0].lots[0].reparation?.raison).toContain('test rouge')
    const attend = ouvert(plan([lot(1, { etat: 'attend-publication', fil: 'conv-10' })]))
    attend.coord.surActiviteDesRuns(null as never)
    expect(attend.notes).toEqual(['activité des runs non suivie'])
  })

  it('réveil du chef refusé : son compte rendu l’attend à la prochaine fin de tour', async () => {
    let refuse = true
    const lances: string[] = []
    const b = ouvert(plan([enCours(1, 'conv-10')]), {
      lancer: async (fil) => {
        lances.push(fil)
        return refuse ? casse() : { ok: true }
      }
    })
    await b.coord.surFinDeTour('conv-10', { ok: true, texte: 'fini', repris: true })
    expect(b.notes).toContain('réveil du chef conv-1 non lancé')
    refuse = false
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(lances).toEqual(['conv-1', 'conv-1'])
  })

  it('un plan illisible n’empêche pas de signaler le lot lent du suivant', async () => {
    const lent = (id: string, chef: string): PlanDeLots =>
      plan([enCours(1, `${chef}0`), lot(2, { apres: [1] })], { id, chef })
    const deux = [lent('p1', 'conv-2'), lent('p2', 'conv-1')]
    const b = ouvert(deux[0], {
      stockage: { lire: () => JSON.stringify({ plans: deux }), ecrire: () => undefined },
      maintenant: () => 3 * 3_600_000,
      existe: (fil) => (fil === 'conv-2' ? casse() : true)
    })
    await b.coord.signalerLesLotsQuiTrainent()
    expect(b.notes).toEqual(['lots qui traînent du plan p1 non examinés'])
    expect(b.lances.map((l) => l.fil)).toEqual(['conv-1'])
    await b.coord.signalerLesLotsQuiTrainent()
    expect(b.lances).toHaveLength(1)
  })

  const fini = (champs: Partial<PlanDeLots> = {}): PlanDeLots =>
    plan([lot(1, { etat: 'fait', fil: 'conv-10' })], champs)

  it.each([
    ['une réponse sans avis', async () => ({ detail: 'ok' }) as never],
    ['une réponse sans texte', async () => ({ ok: true, detail: '  ' })]
  ])('juge : %s rend la relecture indisponible', async (_nom, jugerPlan) => {
    const b = ouvert(fini(), { jugerPlan })
    await b.coord.lancerApresDemarrage()
    expect(b.coord.plans()[0]).toMatchObject({
      statut: 'bloque',
      jugementFinal: {
        etat: 'indisponible',
        detail: 'Le juge n’a pas rendu de réponse exploitable.'
      }
    })
  })

  it('avis favorable impossible à écrire : le plan n’est pas dit terminé', async () => {
    let plein = false
    const b = ouvert(fini(), {
      stockage: {
        lire: () => JSON.stringify({ plans: [fini()] }),
        ecrire: (c) => (c.includes('"accepte"') ? ((plein = true), casse()) : undefined)
      }
    })
    await b.coord.lancerApresDemarrage()
    expect(plein).toBe(true)
    expect(b.coord.plans()[0]).toMatchObject({
      statut: 'bloque',
      jugementFinal: { etat: 'indisponible', detail: 'Écriture du plan impossible.' }
    })
  })

  it('annonce d’accord non écrite : le plan est terminé quand même', async () => {
    const b = ouvert(fini({ correctionsDuJuge: 1 }), { annoncer: casse })
    await b.coord.lancerApresDemarrage()
    expect(b.coord.plans()[0].statut).toBe('termine')
    expect(b.notes).toContain('annonce non écrite dans conv-1')
  })

  it('travail gardé illisible : le lot part quand même', async () => {
    const b = ouvert(plan([lot(1)]), { travailGarde: casse, tourActif: () => false })
    await b.coord.lancerApresDemarrage()
    expect(b.lances.map((l) => l.fil)).toEqual(['conv-100'])
    expect(b.coord.plans()[0].lots[0]).toMatchObject({ etat: 'en-cours', tour: 'tour-1' })
    expect(b.notes).toEqual(['travail gardé de conv-100 illisible'])
  })

  it('fil impossible à créer : le lot échoue, le chef l’apprend', async () => {
    const b = ouvert(plan([lot(1)]), { creerFil: casse, tourActif: () => false })
    await b.coord.lancerApresDemarrage()
    expect(b.coord.plans()[0].lots[0]).toMatchObject({
      etat: 'echec',
      raison: 'fil non créé : cassé'
    })
    expect(b.lances.map((l) => l.fil)).toEqual(['conv-1'])
  })

  it('lancement refusé sans motif, copie de branche en erreur : le lot échoue et le dit', async () => {
    const raison = async (champs: Partial<Lot>, deps: Partial<DepsPlans>): Promise<unknown> => {
      const b = ouvert(plan([lot(1, champs)]), { tourActif: () => false, ...deps })
      await b.coord.lancerApresDemarrage()
      return [b.coord.plans()[0].lots[0].etat, b.coord.plans()[0].lots[0].raison]
    }
    expect(await raison({}, { lancer: async () => ({ ok: false }) })).toEqual([
      'echec',
      'lancement refusé : raison inconnue'
    ])
    const branche = { branche: 'b1', base: 'main' }
    const dossierDeBranche = (): string => 'D:/copie'
    expect(await raison(branche, { dossierDeBranche, ouvrirBranche: casse })).toEqual([
      'echec',
      'copie de la branche b1 non ouverte : cassé'
    ])
    expect(await raison(branche, { dossierDeBranche })).toEqual([
      'echec',
      'lot à branche : l’ouverture de sa copie n’est pas câblée ici.'
    ])
  })
})

describe('un avis final rendu avant un redémarrage', () => {
  const juge = (chefPrevenu?: true): PlanDeLots =>
    ({
      ...recu,
      statut: 'bloque',
      avertissements: [],
      decisions: [],
      lots: [{ ...recu.lots[0], etat: 'fait', apres: [] }],
      jugementFinal: {
        etat: 'refuse',
        detail: 'il manque le menu',
        ...(chefPrevenu ? { chefPrevenu } : {})
      }
    }) as unknown as PlanDeLots
  const toursDuChef = async (plan: PlanDeLots): Promise<string[]> => {
    const b = banc({
      stockage: { lire: () => JSON.stringify({ plans: [plan] }), ecrire: () => undefined }
    })
    expect(b.lances).toEqual([])
    await b.coord.surFinDeTour('conv-1', { ok: true })
    return b.lances.map((l) => l.fil)
  }

  it('jamais annoncé, il réveille le chef à la fin de son prochain tour ; déjà annoncé, il se tait', async () => {
    expect(await toursDuChef(juge())).toEqual(['conv-1'])
    expect(await toursDuChef(juge(true))).toEqual([])
  })
})
