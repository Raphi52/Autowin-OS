import { describe, expect, it } from 'vitest'
import { creerPlan, lirePlanDeLots, type PlanDeLots } from './plan-de-lots'
import { promptDeLenteur } from './plan-de-lots-messages'
import {
  LOT_QUI_TRAINE_MS,
  adopterLotRepris,
  attenteDuLot,
  clorePlan,
  interrompreAuDemarrage,
  jugementFinalAttendu,
  lotsQuiTrainent,
  lotsSurLesMemesFichiers,
  marquerEchec,
  marquerLance,
  noterFinDeTour,
  noterLenteur,
  noterRepriseEnFile,
  noterTourDuLot,
  refuserLot,
  relancerLot,
  relireAuDemarrage,
  reparerLot,
  reprendreLotEnAttente,
  reprendrePlan,
  repriseAbandonnee,
  repriseParOrdre,
  statutApresLancements,
  suivreLesPublications,
  travailDuLot,
  validerLot
} from './plan-de-lots-transitions'
import { RAISON_ENVOI_A_REPRENDRE } from './plan-de-lots-preuves'

/* Défauts introduits exprès dans ces fonctions sans qu'aucun test ne rougisse : chaque cas en ferme une. */

const CONTEXTE =
  'Passer chaque domaine au modèle neuf, un lot par domaine. Décidé : chaque lot écrit sa migration et son import.'

function plan(): PlanDeLots {
  const lots = [1, 2].map((n) => ({
    titre: `Domaine ${n}`,
    demande: `/build passe le domaine ${n} au modèle neuf`,
    critere: 'le domaine lit le modèle neuf et son contrôle rend 0',
    fichiers: [`src/domaine-${n}.ts`],
    ...(n === 2 ? { apres: [1] } : {})
  }))
  const lu = lirePlanDeLots({ contexte: CONTEXTE, lots })
  if (!lu.ok) throw new Error(lu.erreur)
  return {
    ...creerPlan(lu.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 0 }),
    statut: 'en-cours'
  }
}

const avec = (p: PlanDeLots, change: Partial<PlanDeLots['lots'][number]>): PlanDeLots => ({
  ...p,
  lots: p.lots.map((l) => (l.rang === 1 ? { ...l, ...change } : l))
})

describe('marquerLance : le temps de travail s’additionne d’un passage à l’autre', () => {
  it('ne compte rien au premier départ, puis le passage fini, jamais l’attente', () => {
    const premier = marquerLance(plan(), 1, 'conv-10', 1_000)
    expect(premier.lots[0].travailAvant).toBeUndefined()
    expect(travailDuLot(premier.lots[0], 1_400)).toBe(400)

    const second = marquerLance(avec(premier, { fin: 1_500 }), 1, 'conv-10', 9_000)
    expect(second.lots[0]).toMatchObject({ debut: 1_000, passage: 9_000, travailAvant: 500 })

    const troisieme = marquerLance(avec(second, { fin: 9_250 }), 1, 'conv-10', 20_000)
    expect(troisieme.lots[0].travailAvant).toBe(750)
    expect(travailDuLot(troisieme.lots[0], 20_010)).toBe(760)
    expect(troisieme.toursLances).toBe(3)
  })

  it('un lot rendu exactement à une heure de travail est signalé, pas une milliseconde avant', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    expect(lotsQuiTrainent(p, 60 * 60_000 - 1)).toEqual([])
    expect(lotsQuiTrainent(p, LOT_QUI_TRAINE_MS).map((l) => l.rang)).toEqual([1])
  })

  it('des lots en file sur une base partagée : le chef cherche ce qui impose l’attente et lève la limite', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    const texte = promptDeLenteur(p, [p.lots[0]], LOT_QUI_TRAINE_MS, [p])
    expect(texte).toContain('au travail depuis 1 h 00')
    expect(texte).toMatch(/un seul à la fois.*lève la limite maintenant/)
  })
})

describe('relancerLot : la reprise en file remplacée ne repart plus', () => {
  const enFile = (tour?: string): PlanDeLots =>
    noterRepriseEnFile(
      avec(marquerLance(plan(), 1, 'conv-10', 0), { etat: 'interrompu' }),
      'conv-10',
      tour,
      100
    )

  it.each([undefined, 'tour-1'])('reprise du tour « %s »', (tour) => {
    const r = relancerLot(enFile(tour), 1)
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.lots[0]).toMatchObject({ etat: 'a-faire', repriseEnFile: undefined })
    expect(repriseAbandonnee(r.plan, 'conv-10', tour)).toBe(true)
    expect(repriseAbandonnee(r.plan, 'conv-10', 'un-autre-tour')).toBe(false)
    expect(repriseAbandonnee(r.plan, 'conv-11', tour)).toBe(false)
  })
})

type Lot = PlanDeLots['lots'][number]
/** Un plan « en cours » dont chaque lot reçoit les champs donnés, dans l’ordre. */
function lots(etats: readonly Partial<Lot>[], champs: Partial<PlanDeLots> = {}): PlanDeLots {
  const modele = plan().lots[0]
  return {
    ...plan(),
    ...champs,
    lots: etats.map((e, i) => ({ ...modele, rang: i + 1, fichiers: [`src/${i + 1}.ts`], ...e }))
  }
}
const erreur = (r: { ok: boolean }): string => (r as { erreur?: string }).erreur ?? ''
const reussi = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(erreur(r))
  return r as Extract<T, { ok: true }>
}
const PREUVE = 'npm test rejoué, code de sortie 0'
const MOTIF = 'il manque l’écran des coffres'

describe('attenteDuLot : pourquoi un lot prêt n’est pas parti', () => {
  it('nomme le prérequis, puis le fichier tenu, puis la place, sinon rien', () => {
    const p = lots(
      [{ etat: 'en-cours' }, { apres: [1] }, { fichiers: ['src/1.ts', 'src/z.ts'] }, {}],
      { parallele: 1 }
    )
    expect(attenteDuLot(p, p.lots[1])).toEqual({ genre: 'prerequis', rangs: [1] })
    expect(attenteDuLot(p, p.lots[2])).toEqual({
      genre: 'fichiers',
      rang: 1,
      fichiers: ['src/1.ts']
    })
    expect(attenteDuLot(p, p.lots[3])).toEqual({ genre: 'place' })
    expect(attenteDuLot({ ...p, parallele: 2 }, p.lots[3])).toBeUndefined()
    expect(attenteDuLot({ ...p, copiesSeparees: true, parallele: 2 }, p.lots[2])).toBeUndefined()
    expect(attenteDuLot(p, p.lots[0])).toBeUndefined()
    expect(attenteDuLot({ ...p, statut: 'arrete' }, p.lots[1])).toBeUndefined()
  })
})

describe('lotsSurLesMemesFichiers : les lots en cours qui touchent aux mêmes fichiers', () => {
  it('même dossier et fichier commun seulement, tous plans confondus, jamais lui-même', () => {
    const p = lots([
      { etat: 'en-cours' },
      { etat: 'en-cours', fichiers: ['src/1.ts'] },
      { etat: 'en-cours' },
      { etat: 'fait', fichiers: ['src/1.ts'] }
    ])
    const autre = { ...lots([{ etat: 'en-cours' }]), id: 'plan-2' }
    const vus = (plans: PlanDeLots[]): unknown =>
      lotsSurLesMemesFichiers(plans, p, p.lots[0]).map((v) => [v.plan.id, v.lot.rang, v.communs])
    expect(vus([p, autre])).toEqual([
      ['plan-1', 2, ['src/1.ts']],
      ['plan-2', 1, ['src/1.ts']]
    ])
    expect(vus([p, { ...autre, dossier: 'D:/ailleurs' }])).toHaveLength(1)
    expect(vus([p, { ...autre, dossier: '' }])).toHaveLength(2)
    expect(vus([p, { ...autre, statut: 'arrete' }])).toHaveLength(1)
  })
})

describe('noterLenteur et noterTourDuLot', () => {
  it('une alerte par tranche de deux heures ; un lot jamais parti ne bouge pas', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    expect(noterLenteur(p, 1, LOT_QUI_TRAINE_MS).lots[0].alertesDeLenteur).toBe(1)
    expect(noterLenteur(p, 1, 2 * LOT_QUI_TRAINE_MS - 1).lots[0].alertesDeLenteur).toBe(1)
    expect(noterLenteur(p, 1, 2 * LOT_QUI_TRAINE_MS).lots[0].alertesDeLenteur).toBe(2)
    expect(noterLenteur(p, 2, LOT_QUI_TRAINE_MS)).toBe(p)
  })

  it('le premier tour reste celui du lot en cours', () => {
    const p = marquerLance(plan(), 1, 'conv-10', 0)
    const note = noterTourDuLot(p, 1, 'tour-1')
    expect(note.lots[0].tour).toBe('tour-1')
    expect(noterTourDuLot(note, 1, 'tour-2')).toBe(note)
    expect(noterTourDuLot(p, 2, 'tour-1')).toBe(p)
    expect(noterTourDuLot(p, 9, 'tour-1')).toBe(p)
  })
})

describe('la phrase d’état du plan, au singulier et au pluriel', () => {
  const raison = (...etats: Partial<Lot>[]): string | undefined =>
    statutApresLancements(lots(etats)).raison

  it('publication attendue', () => {
    const attend: Partial<Lot> = { etat: 'attend-publication' }
    expect(raison(attend)).toMatch(/^le lot 1 attend sa publication/)
    expect(raison(attend, attend)).toMatch(/^les lots 1 et 2 attendent leur publication/)
  })

  it('réception attendue, réponse du chef attendue', () => {
    expect(raison({ etat: 'a-recevoir' })).toMatch(/^le lot 1 attend la réception du chef/)
    expect(raison({ etat: 'a-recevoir' }, { etat: 'a-recevoir' })).toMatch(
      /^les lots 1 et 2 attendent la réception du chef/
    )
    expect(raison({ etat: 'attend-chef' })).toBe('le lot 1 attend la réponse du chef.')
    expect(raison({ etat: 'attend-chef' }, { etat: 'attend-chef' })).toBe(
      'les lots 1 et 2 attendent la réponse du chef.'
    )
  })

  it('lots bloqués par un échec, en remontant les attentes', () => {
    const bloque = { apres: [1] }
    expect(raison({ etat: 'echec' }, bloque, { apres: [2] })).toMatch(
      /^le lot 1 \(.+\) bloque les lots 2 et 3 — relance-le avec plan_de_lots/
    )
    expect(raison({ etat: 'echec' }, { etat: 'interrompu' }, bloque, { apres: [2] })).toMatch(
      /^le lot 1 .+ bloque le lot 3 ; le lot 2 .+ bloque le lot 4 — relance-les avec/
    )
    expect(raison({ etat: 'echec', relanceManuelle: true }, bloque)).toContain(
      'seul le bouton « Relancer »'
    )
  })

  it('tout en échec, un lot qui ne repart pas seul, plan sans lot', () => {
    expect(raison({ etat: 'echec' }, { etat: 'fait' })).toBe(
      'Jugement final impossible tant que le lot 1 est en échec.'
    )
    expect(raison({ etat: 'echec' }, { etat: 'echec' })).toBe(
      'Jugement final impossible tant que les lots 1 et 2 sont en échec.'
    )
    expect(raison({ etat: 'interrompu' })).toMatch(/^le lot 1 ne repart pas seul : relance/)
    expect(raison({ etat: 'interrompu' }, { etat: 'interrompu' })).toMatch(
      /^les lots 1 et 2 ne repartent pas seuls : relance/
    )
    const vide = statutApresLancements(lots([]))
    expect([vide.statut, vide.raison]).toEqual(['bloque', 'plan sans lot : rien à lancer.'])
    expect(jugementFinalAttendu(lots([]))).toBe(false)
    expect(jugementFinalAttendu(lots([{ etat: 'fait' }]))).toBe(true)
  })
})

describe('noterFinDeTour : la suspension et le décompte des départs', () => {
  const lance = (): PlanDeLots => marquerLance(plan(), 1, 'conv-10', 0)

  it('une limite de quota suspend le plan sans compter le départ', () => {
    const r = noterFinDeTour(
      lance(),
      'conv-10',
      { ok: false, texte: '', erreur: "You've hit your usage limit" },
      50
    )
    expect(r.effet).toBe('note')
    expect(r.plan).toMatchObject({ statut: 'suspendu-quota', toursLances: 0 })
    expect(r.plan.raison).toMatch(/^limite de quota atteinte pendant le lot 1/)
    expect(r.lot).toMatchObject({ rang: 1, etat: 'echec', fin: 50 })
  })

  it('un tour jamais parti ne compte pas, un tour échoué si ; jamais sous zéro', () => {
    const fin = (p: PlanDeLots, nonDemarre: boolean): number =>
      noterFinDeTour(p, 'conv-10', { ok: false, texte: '', erreur: 'cassé', nonDemarre }, 50).plan
        .toursLances
    expect(fin(lance(), true)).toBe(0)
    expect(fin(lance(), false)).toBe(1)
    expect(fin({ ...lance(), toursLances: 0 }, true)).toBe(0)
  })

  it('un autre fil, un autre tour, un lot déjà rendu : rien ne bouge', () => {
    const issue = { ok: true, texte: 'fini' }
    const p = noterTourDuLot(lance(), 1, 'tour-1')
    expect(noterFinDeTour(p, 'conv-11', issue, 50)).toEqual({ plan: p, effet: 'hors-plan' })
    expect(noterFinDeTour(p, 'conv-10', { ...issue, tour: 'tour-2' }, 50).effet).toBe('autre-tour')
    const rendu = noterFinDeTour(p, 'conv-10', { ...issue, tour: 'tour-1' }, 50)
    expect(rendu).toMatchObject({ effet: 'note', lot: { etat: 'a-recevoir' } })
    expect(noterFinDeTour(rendu.plan, 'conv-10', issue, 60).effet).toBe('deja-note')
  })
})

describe('suivreLesPublications : le travail gardé de côté qui finit par entrer', () => {
  const attend = (champs: Partial<Lot> = {}): PlanDeLots =>
    lots([{ etat: 'attend-publication', fil: 'conv-10', tour: 'tour-1', ...champs }])
  const run = (agentId: string, champs: object = {}): never =>
    ({ agentId, conversationId: 'conv-10', turnId: 'tour-1', ...champs }) as never

  it('le dernier run du tour décide ; un run sans date est le plus ancien', () => {
    const suivre = (...runs: never[]): number[] => suivreLesPublications(attend(), runs, 70).publies
    expect(suivre(run('a', { publication: 'published', verdict: 'green' }))).toEqual([1])
    expect(suivre(run('a', { publication: 'published' }), run('b', { startedAtMs: 2 }))).toEqual([])
    expect(suivre(run('b', { startedAtMs: 2 }), run('a', { publication: 'published' }))).toEqual([])
    expect(
      suivre(run('a', { publication: 'published', startedAtMs: 3 }), run('b', { startedAtMs: 2 }))
    ).toEqual([1])
    expect(
      suivre(run('a', { startedAtMs: 1 }), run('b', { publication: 'published', startedAtMs: 1 }))
    ).toEqual([])
    expect(suivre(run('a'))).toEqual([])
  })

  it('un run bloqué est retenu, puis sa publication rend le lot', () => {
    const p1 = suivreLesPublications(attend(), [run('a', { publication: 'blocked' })], 70)
    expect(p1).toMatchObject({ publies: [], arretes: [] })
    expect(p1.plan.lots[0].runsAPublier).toEqual(['a'])
    expect(suivreLesPublications(p1.plan, [run('a', { publication: 'blocked' })], 71).plan).toBe(
      p1.plan
    )
    const p2 = suivreLesPublications(
      p1.plan,
      [run('a', { publication: 'published', verdict: 'green', turnId: 'tour-9' })],
      80
    )
    expect(p2.publies).toEqual([1])
    expect(p2.plan.lots[0]).toMatchObject({ etat: 'fait', runsAPublier: undefined, fin: 80 })
  })

  it('plus aucune reprise : le lot échoue avec la cause donnée, ou une phrase par défaut', () => {
    const arrete = (detail?: string): ReturnType<typeof suivreLesPublications> =>
      suivreLesPublications(
        attend(),
        [run('a', { publication: 'blocked', plusDeReprise: true, detail })],
        70
      )
    expect(arrete('conflit').arretes).toEqual([1])
    expect(arrete('conflit').plan.lots[0]).toMatchObject({
      etat: 'echec',
      raison: 'le travail n’est pas entré : conflit',
      fin: 70
    })
    expect(arrete().plan.lots[0].raison).toMatch(/: l’app ne le reprend plus seule$/)
    expect(
      suivreLesPublications(attend(), [run('a', { plusDeReprise: true })], 70).arretes
    ).toEqual([])
  })

  it('l’essai précédent refusé ne met pas en échec le lot dont le nouvel essai vient d’entrer', () => {
    // Le lancement rend la main sans identifiant de tour : seule la fin du tour le donne.
    const enCours = lots([{ etat: 'en-cours', fil: 'conv-10', tour: undefined }])
    const fini = noterFinDeTour(
      enCours,
      'conv-10',
      {
        ok: true,
        tour: 'tour-2',
        echecOrchestration: 'blocage d’intégration: base-dirty — fichiers en cause: a.ts'
      },
      60
    ).plan
    expect(fini.lots[0].etat).toBe('attend-publication')
    const ancien = run('a', {
      publication: 'blocked',
      plusDeReprise: true,
      detail: 'tests rouges',
      startedAtMs: 1
    })
    const nouveau = (publication: string): never =>
      run('b', { turnId: 'tour-2', publication, verdict: 'green', startedAtMs: 2 })
    const attente = suivreLesPublications(fini, [ancien, nouveau('pending')], 70)
    expect(attente).toMatchObject({ publies: [], arretes: [] })
    const entre = suivreLesPublications(attente.plan, [ancien, nouveau('complete')], 80)
    expect(entre).toMatchObject({ publies: [1], arretes: [] })
  })

  it('un envoi à reprendre n’écoute que l’activité de son envoi', () => {
    const p = attend({ raison: RAISON_ENVOI_A_REPRENDRE })
    const publie = { publication: 'published', verdict: 'green' }
    expect(suivreLesPublications(p, [run('a', publie)], 70).publies).toEqual([])
    expect(suivreLesPublications(p, [run('envoi:conv-10', publie)], 70).publies).toEqual([1])
  })
})

describe('après un redémarrage', () => {
  it('les lots en cours sont interrompus, et repris quand leur tour tourne encore', () => {
    const p = lots([{ etat: 'en-cours', fil: 'conv-10' }, { etat: 'fait' }])
    const coupe = relireAuDemarrage(p, () => false)
    expect(coupe).toMatchObject({
      statut: 'interrompu',
      lots: [{ etat: 'interrompu' }, { etat: 'fait' }]
    })
    expect(coupe.raison).toContain('ses lots coupés repartent seuls')
    const repris = relireAuDemarrage(p, (fil) => fil === 'conv-10')
    expect(repris).toMatchObject({
      statut: 'en-cours',
      lots: [{ etat: 'en-cours', agentAdopte: true }, {}]
    })
    const arrete = interrompreAuDemarrage({ ...p, statut: 'arrete', raison: 'stop' })
    expect(arrete).toMatchObject({ statut: 'arrete', raison: 'stop' })
  })

  it('un envoi qui attendait son nouvel essai échoue, daté de sa fin', () => {
    const p = relireAuDemarrage(
      lots([{ etat: 'attend-publication', raison: RAISON_ENVOI_A_REPRENDRE, fin: 33 }]),
      () => false
    )
    expect(p.lots[0]).toMatchObject({ etat: 'echec', fin: 33 })
    expect(p.lots[0].raison).toMatch(/^l’app a redémarré avant le nouvel essai/)
  })

  it('une décision illisible est écartée, les autres restent', () => {
    const bonne = { texte: 'on garde', de: 'chef', le: 1 }
    const p = relireAuDemarrage(
      lots([{}], {
        decisions: [null, { ...bonne, le: '1' }, bonne] as never,
        avertissements: undefined as never
      }),
      () => false
    )
    expect(p.decisions).toEqual([bonne])
    expect(p.avertissements).toEqual([])
  })

  it('une relecture finale coupée se refait ; un avis écrit reste', () => {
    const avis = (jugementFinal: unknown, statut: PlanDeLots['statut'] = 'en-cours'): PlanDeLots =>
      interrompreAuDemarrage(
        lots([{ etat: 'fait' }], { jugementFinal: jugementFinal as never, statut })
      )
    expect(avis({ etat: 'en-cours', detail: '' })).toMatchObject({
      statut: 'en-cours',
      jugementFinal: undefined
    })
    expect(avis({ etat: 'accepte', detail: ' ' }, 'termine')).toMatchObject({
      statut: 'bloque',
      jugementFinal: { detail: expect.stringMatching(/^Décision illisible/) }
    })
    expect(avis({ etat: 'accepte', detail: 'bon' }, 'termine')).toMatchObject({
      statut: 'termine',
      jugementFinal: { etat: 'accepte' }
    })
  })

  it('une reprise en file se lève pour son tour seulement, et ne se note qu’une fois', () => {
    const coupe = avec(marquerLance(plan(), 1, 'conv-10', 0), {
      etat: 'interrompu',
      tour: 'tour-1'
    })
    expect(noterRepriseEnFile(coupe, 'conv-10', 'tour-2', 100)).toBe(coupe)
    const enFile = noterRepriseEnFile(coupe, 'conv-10', 'tour-1', 100)
    expect(enFile.lots[0]).toMatchObject({
      etat: 'en-cours',
      repriseEnFile: { depuis: 100, tour: 'tour-1' }
    })
    expect(noterRepriseEnFile(enFile, 'conv-10', 'tour-1', 200)).toBe(enFile)
    expect(adopterLotRepris(enFile, 'conv-10', 'tour-2')).toBe(enFile)
    expect(adopterLotRepris(enFile, 'conv-10', 'tour-1').lots[0]).toMatchObject({
      raison: undefined,
      repriseEnFile: undefined
    })
  })
})

describe('reprendre, relancer, ordonner', () => {
  it('reprendrePlan : les coupés et les refus de compte repartent, le reste garde son sort', () => {
    const p = lots(
      [
        { etat: 'interrompu', tour: 't', fil: 'conv-10' },
        { etat: 'echec', raison: "You've hit your usage limit" },
        { etat: 'echec', raison: 'test rouge' },
        { etat: 'echec', raison: "You've hit your usage limit", relanceManuelle: true }
      ],
      { statut: 'suspendu-quota', suspension: 'connexion' }
    )
    const etats = (occupe?: (fil: string) => boolean): string[] =>
      reussi(reprendrePlan(p, occupe)).plan.lots.map((l) => l.etat)
    expect(etats()).toEqual(['a-faire', 'a-faire', 'echec', 'echec'])
    expect(etats(() => true)[0]).toBe('en-cours')
    expect(reussi(reprendrePlan(p)).plan).toMatchObject({
      statut: 'en-cours',
      suspension: undefined
    })
    expect(erreur(reprendrePlan(plan()))).toContain('rien à reprendre')
  })

  it('un lot refusé sans relance ne repart que du tableau, par défaut non', () => {
    const p = lots([{ etat: 'echec', relanceManuelle: true, renvois: 2 }])
    expect(erreur(relancerLot(p, 1))).toBe(erreur(relancerLot(p, 1, 'chef')))
    expect(erreur(relancerLot(p, 1))).toContain('refusé sans relance')
    expect(reussi(relancerLot(p, 1, 'tableau')).plan.lots[0]).toMatchObject({
      etat: 'a-faire',
      renvois: 0,
      relanceManuelle: undefined
    })
    expect(erreur(relancerLot(lots([{ etat: 'attend-chef' }]), 1))).toContain('nature « ordre »')
    expect(erreur(relancerLot(p, 3))).toBe('lot 3 inconnu : le plan a 1 lots.')
    expect(erreur(relancerLot({ ...p, statut: 'suspendu-quota' }, 1))).toContain('« Reprendre »')
    expect(erreur(relancerLot({ ...p, statut: 'refuse' }, 1))).toContain('relance impossible')
  })

  it('repriseParOrdre : refus motivé, départ ou relance selon l’état', () => {
    const suite = (etat: Lot['etat']): PlanDeLots =>
      reussi(
        repriseParOrdre(lots([{ etat }], { statut: 'bloque' }), lots([{ etat }]).lots[0], MOTIF)
      ).plan
    expect(suite('a-recevoir').lots[0]).toMatchObject({ etat: 'a-faire', refus: MOTIF, renvois: 1 })
    expect(suite('attend-chef')).toMatchObject({
      statut: 'en-cours',
      lots: [{ etat: 'attend-chef' }]
    })
    expect(suite('a-faire').lots[0]).not.toHaveProperty('refus')
    expect(suite('echec').lots[0]).toMatchObject({ etat: 'a-faire', raison: undefined })
    expect(erreur(reprendreLotEnAttente(lots([{ etat: 'fait' }]), 1))).toContain(
      'n’attend ni place ni réponse'
    )
  })
})

describe('refuserLot : motif, renvois, blocage', () => {
  const rendu = (renvois?: number): PlanDeLots => lots([{ etat: 'a-recevoir', renvois }])

  it('motif de 20 à 1 000 caractères', () => {
    const avecMotif = (n: number): boolean => refuserLot(rendu(), 1, 'm'.repeat(n)).ok
    expect([19, 20, 1_000, 1_001].map(avecMotif)).toEqual([false, true, true, false])
    expect(erreur(refuserLot(rendu(), 1, 42))).toContain('« motif » attendu')
  })

  it('par défaut le lot repart deux fois, puis reste en échec sans relance', () => {
    const premier = reussi(refuserLot(rendu(1), 1, MOTIF))
    expect(premier.blocage).toBeUndefined()
    expect(premier.plan.lots[0]).toMatchObject({
      etat: 'a-faire',
      renvois: 2,
      raison: `refusé par le chef : ${MOTIF}`
    })
    const dernier = reussi(refuserLot(rendu(2), 1, MOTIF))
    expect(dernier.blocage).toContain('sans relance après 2 renvois')
    expect(dernier.plan.lots[0]).toMatchObject({ etat: 'echec', relanceManuelle: true })
    const direct = reussi(refuserLot(rendu(), 1, MOTIF, 'bloquer'))
    expect(direct.blocage).toMatch(/^Lot 1 en échec sans relance\. Seul/)
  })

  it('un lot en échec se relance, sauf s’il a été refusé sans relance', () => {
    const phrase = (champs: Partial<Lot>): string => erreur(refuserLot(lots([champs]), 1, MOTIF))
    expect(phrase({ etat: 'echec' })).toContain('un lot en échec se relance')
    expect(phrase({ etat: 'echec', relanceManuelle: true })).not.toContain('se relance')
    expect(phrase({ etat: 'fait' })).not.toContain('se relance')
  })
})

describe('valider et clore', () => {
  it('validerLot : seulement un lot rendu, avec sa preuve ; un plan bloqué repart', () => {
    const p = lots([{ etat: 'echec', runsAPublier: ['a'] }, {}], { statut: 'bloque' })
    expect(erreur(validerLot(p, 2, PREUVE, 9, 'aucun'))).toContain('se valide')
    expect(erreur(validerLot(p, 1, 'court', 9, 'aucun'))).toContain(
      'contre son critère « le domaine lit'
    )
    const r = reussi(validerLot(p, 1, PREUVE, 9, 'aucun')).plan
    expect(r.statut).toBe('en-cours')
    expect(r.lots[0]).toMatchObject({ etat: 'fait', fin: 9, runsAPublier: undefined })
  })

  it('validerLot : un lot déjà fait reçoit son écart, une fois, sans changer d’issue', () => {
    const p = lots([{ etat: 'fait', fin: 2, raison: 'contrôles verts' }, {}])
    const r = reussi(validerLot(p, 1, PREUVE, 9, '63 % obtenus, 80 % visés')).plan
    expect(r.lots[0]).toEqual({ ...p.lots[0], sousLeBut: '63 % obtenus, 80 % visés' })
    expect(r.statut).toBe(p.statut)
    expect(erreur(validerLot(p, 1, PREUVE, 9, 'aucun'))).toContain('seul un écart')
    expect(erreur(validerLot(p, 1, 'court', 9, 'reste le menu'))).toContain('preuve')
    expect(erreur(validerLot(r, 1, PREUVE, 9, 'autre écart'))).toContain('se valide')
  })

  it('clorePlan : attend les lots en cours, puis marque tous les ouverts', () => {
    const cours: Partial<Lot> = { etat: 'en-cours' }
    expect(erreur(clorePlan(lots([cours, {}]), PREUVE, 9, 'aucun'))).toMatch(/^le lot 1 est encore/)
    expect(erreur(clorePlan(lots([cours, cours]), PREUVE, 9, 'aucun'))).toMatch(
      /^les lots 1 et 2 sont encore/
    )
    const r = reussi(
      clorePlan(lots([{ etat: 'fait', fin: 2 }, {}, { etat: 'echec' }]), PREUVE, 9, 'reste le menu')
    )
    expect(r.clos).toEqual([2, 3])
    expect(r.plan.lots.map((l) => [l.etat, l.fin, l.sousLeBut])).toEqual([
      ['fait', 2, undefined],
      ['fait', 9, 'reste le menu'],
      ['fait', 9, 'reste le menu']
    ])
    expect(
      reussi(clorePlan(lots([{}], { statut: 'arrete' }), PREUVE, 9, 'aucun')).plan.statut
    ).toBe('arrete')
  })

  it('marquerEchec garde 300 caractères de la raison', () => {
    const p = marquerEchec(plan(), 1, 'r'.repeat(301), 5)
    expect(p.lots[0]).toMatchObject({ etat: 'echec', fin: 5, raison: 'r'.repeat(300) })
  })
})

describe('reparerLot : l’échec qui l’a fait repartir reste noté', () => {
  const repare = (change: Partial<PlanDeLots['lots'][number]>): unknown =>
    reparerLot(avec(plan(), { etat: 'echec', fin: 5, ...change }), 1)?.lots[0]

  it('avec sa raison, ou une raison vide quand l’échec n’en donnait pas ; jamais une raison inventée', () => {
    expect(repare({ raison: 'git trop lent' })).toMatchObject({
      etat: 'a-faire',
      reparation: { essai: 1, raison: 'git trop lent' }
    })
    expect(repare({ raison: undefined })).toMatchObject({ reparation: { essai: 1, raison: '' } })
    expect(repare({ raison: 'x', reparation: { essai: 1, raison: 'avant' } })).toMatchObject({
      reparation: { essai: 2, raison: 'x' }
    })
  })

  it('un lot qui n’est pas en échec ne repart pas', () => {
    expect(repare({ etat: 'fait' })).toBeUndefined()
  })
})
