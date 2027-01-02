import { describe, expect, it } from 'vitest'
import { formatOrchestrationOutcome } from './orchestration-outcome'
import {
  CONTEXTE_MAX,
  CONTEXTE_MIN,
  CRITERE_MAX,
  DECISIONS_MAX,
  DECISION_MAX,
  DEMANDE_MAX,
  LOTS_MAX,
  ajouterLots,
  attenteDuLot,
  estUnMessageDuPlan,
  issueSelonLaReponse,
  lotSelonSaDemande,
  MARQUEUR_ATTENTE_CHEF,
  noterDecision,
  PARALLELE_MAX,
  bilanDuPlan,
  butDuPlan,
  compteRenduDuLot,
  creerPlan,
  decisionDeDepot,
  empreintePlan,
  interrompreAuDemarrage,
  RAISON_PAUSE_ABANDONNEE,
  libelleDuStatut,
  libelleEtat,
  lirePlanDeLots,
  lotsAPartir,
  marquerEchec,
  marquerLance,
  noterFinDeTour,
  anciensPlansDuChef,
  plansPourLaListe,
  promptDeReveil,
  promptDuLot,
  relancerLot,
  reprendreLotEnAttente,
  reprendrePlan,
  statutApresLancements,
  refuserLot,
  validerLot,
  clorePlan,
  type PlanDeLots,
  type PlanLu
} from './plan-de-lots'
import {
  avanceUtile,
  departDuLotEnAvance,
  noterAvance,
  relireAuDemarrage
} from './plan-de-lots-transitions'
import { estPlanLisible, planSansPlafond, RAISON_ANCIEN_PLAFOND } from './plan-de-lots-contrats'

/*
 * SUPER CONVERSATION (2026-10-26) — le plan de lots d'un fil chef, calcul pur.
 * Cas limites du cadrage : vide, un seul lot, mal typé, hors bornes, répété, fichiers partagés,
 * fin en double, fin hors plan, quota, redémarrage.
 *
 * fix-ok: (2026-10-26) — les ajouts au bloc « redémarrage » suivent des causes mesurées
 * dans plan-de-lots.ts, rouge puis vert : `noterFinDeTour` refusait la fin d'un lot `interrompu`
 * (garde `etat !== 'en-cours'`), `lotsAPartir`/`reprendrePlan` ignoraient un fil encore occupé
 * (5 rouges), et un agent mort avec l'app comptait comme une fin (2 rouges, d'où `perdu`).
 */

/** Un contexte commun valide (au moins `CONTEXTE_MIN` caractères). */
const CONTEXTE =
  'Traduire les 113 écrans de l’app en anglais. Décidé : clés i18n en kebab-case, un fichier par écran, aucune chaîne en dur ne reste.'

const lot = (n: number, fichiers: string[] = [`src/ecran-${n}.tsx`]): Record<string, unknown> => ({
  titre: `Lot ${n}`,
  demande: `/build traduis l'écran ${n}`,
  critere: 'le résultat se constate et ses tests passent',
  fichiers
})

function lu(brut: unknown): Extract<ReturnType<typeof lirePlanDeLots>, { ok: true }> {
  const r = lirePlanDeLots(brut)
  if (!r.ok) throw new Error(`lecture refusée : ${r.erreur}`)
  return r
}

function planAccepte(brut: unknown): PlanDeLots {
  const plan = creerPlan(lu(brut).plan, { id: 'plan-1', chef: 'conv-1', maintenant: 1000 })
  return { ...plan, statut: 'en-cours' }
}

describe('un même plan au fil des transitions', () => {
  it('respecte à la fois les fichiers occupés, le prérequis, la reprise et le dernier tour', () => {
    const plan = planAccepte({
      parallele: 3,
      lots: [lot(1, ['Src/A.ts']), lot(2, ['./src\\a.ts']), { ...lot(3), apres: [1] }]
    })
    expect(lotsAPartir(plan)).toEqual([1])
    const lance = marquerLance(plan, 1, 'f1', 1)
    const echec = noterFinDeTour(lance, 'f1', { ok: false, erreur: 'erreur' }, 2).plan
    expect(lotsAPartir(echec)).toEqual([2])
    const reprise = relancerLot(echec, 1)
    if (!reprise.ok) throw new Error(reprise.erreur)
    expect(lotsAPartir(reprise.plan)).toEqual([1])
    const relance = marquerLance(reprise.plan, 1, 'f1', 3)
    const preuve = { ok: true, orchestrationReussie: true }
    const valide = noterFinDeTour(relance, 'f1', preuve, 4).plan
    expect(lotsAPartir(valide)).toEqual([2, 3])
    const avantDernier = marquerLance(valide, 2, 'f2', 5)
    expect(lotsAPartir(avantDernier)).toEqual([3])
    const dernier = marquerLance(avantDernier, 3, 'f3', 6)
    expect(dernier.toursLances).toBe(4)
    expect(noterFinDeTour(dernier, 'f1', preuve, 7).plan).toBe(dernier)
    expect(plan.toursLances).toBe(0)
  })
})

describe('départ en avance — le prérequis est vérifié et attend seulement d’entrer', () => {
  /** 1 → 2 → 3, le lot 1 en cours, chacun dans sa copie. */
  const chaine = (modif: Partial<PlanDeLots> = {}): PlanDeLots => ({
    ...marquerLance(
      planAccepte({
        parallele: 3,
        lots: [lot(1), { ...lot(2), apres: [1] }, { ...lot(3), apres: [2] }]
      }),
      1,
      'f1',
      1
    ),
    copiesSeparees: true,
    ...modif
  })

  it('le suivant part du travail du premier, et le reste retenu jusqu’à son entrée', () => {
    const plan = chaine()
    expect(lotsAPartir(plan)).toEqual([])
    expect(avanceUtile(plan, 1)).toBe(true)
    const avance = noterAvance(plan, 1, 'c1')
    expect(lotsAPartir(avance)).toEqual([2])
    expect(attenteDuLot(avance, avance.lots[1])).toBeUndefined()
    const parti = marquerLance(avance, 2, 'f2', 2)
    expect(departDuLotEnAvance(parti, parti.lots[1])).toBe('c1')
    expect(promptDuLot(parti, parti.lots[1])).toContain('Tu pars en avance : le travail du lot 1')
    const entre = noterFinDeTour(parti, 'f1', { ok: true, orchestrationReussie: true }, 3).plan
    expect(entre.lots[0].etat).toBe('fait')
    expect(departDuLotEnAvance(entre, entre.lots[1])).toBeUndefined()
  })

  it('un seul niveau : rien ne part d’un lot lui-même en avance', () => {
    const parti = marquerLance(noterAvance(chaine(), 1, 'c1'), 2, 'f2', 2)
    expect(avanceUtile(parti, 2)).toBe(false)
    expect(lotsAPartir(noterAvance(parti, 2, 'c2'))).toEqual([])
    expect(attenteDuLot(parti, parti.lots[2])).toEqual({ genre: 'prerequis', rangs: [2] })
  })

  it('sans copies séparées, sans place ou plan suspendu : aucune avance', () => {
    expect(avanceUtile(chaine({ copiesSeparees: false }), 1)).toBe(false)
    expect(avanceUtile(chaine({ parallele: 1 }), 1)).toBe(false)
    expect(avanceUtile(chaine({ statut: 'suspendu-quota' }), 1)).toBe(false)
  })

  it('le premier échoue ou est renvoyé : son avance ne sert plus à personne', () => {
    const avance = noterAvance(chaine(), 1, 'c1')
    const echec = noterFinDeTour(avance, 'f1', { ok: false, erreur: 'erreur' }, 2).plan
    expect(lotsAPartir(echec)).toEqual([])
    const reprise = relancerLot(echec, 1)
    if (!reprise.ok) throw new Error(reprise.erreur)
    expect(marquerLance(reprise.plan, 1, 'f1', 3).lots[0].avance).toBeUndefined()
  })
})

/**
 * Le plan après autant de tours que l'ancien plafond par défaut lui en donnait (2 par lot) : il s'y
 * arrêtait. Le plafond retiré (2026-12-19, « 7/12 tours, enlève cette limite pour les lots »), plus
 * rien ne doit dépendre du nombre de tours lancés.
 */
const apresLAncienPlafond = (plan: PlanDeLots): PlanDeLots => ({
  ...plan,
  toursLances: Math.max(plan.toursLances, plan.lots.length * 2)
})

/** Lance tout ce qui peut partir, avec des fils `conv-1xx` numérotés par rang. */
function lancerCeQuiPart(plan: PlanDeLots): PlanDeLots {
  let p = plan
  for (const rang of lotsAPartir(p)) p = marquerLance(p, rang, `conv-1${rang}0`, 2000)
  return p
}

/** Le plan tel qu'un dépôt d'avant le critère l'aurait lu : sa clé sur disque ne doit pas changer. */
const sansCritere = (plan: PlanLu): PlanLu => ({
  ...plan,
  lots: plan.lots.map((l) => ({ ...l, critere: '' }))
})

/** Ce que le chef a constaté : la preuve de sa réception. */
const PREUVE = 'capture lue : l’écran rendu tient son critère'

/** La réception par le chef d'un lot dépourvu de preuve automatique. */
function recevoir(plan: PlanDeLots, ...rangs: number[]): PlanDeLots {
  let p = plan
  for (const rang of rangs) {
    const v = validerLot(p, rang, PREUVE, 4000, 'aucun')
    if (!v.ok) throw new Error(v.erreur)
    p = v.plan
  }
  return p
}

describe('lirePlanDeLots — lecture stricte du plan déposé par le chef', () => {
  it('nominal : 4 lots, parallélisme 2, aucun plafond de tours', () => {
    const r = lu({
      titre: 'Traduction',
      contexte: CONTEXTE,
      parallele: 2,
      lots: [lot(1), lot(2), lot(3), lot(4)]
    })
    expect(r.plan.lots).toHaveLength(4)
    expect(r.plan.parallele).toBe(2)
    expect(r.plan).not.toHaveProperty('plafondTours')
    expect(r.plan.contexte).toBe(CONTEXTE)
    expect(r.avertissements).toEqual([])
  })

  it('jumeau (conv-1284) : sans contexte commun, le plan passe mais le dit', () => {
    const r = lu({ lots: [lot(1), lot(2)] })
    expect(r.plan.contexte).toBeUndefined()
    expect(r.avertissements.join(' ')).toMatch(/aucun « contexte » commun/)
  })

  it('accepte un plan écrit en JSON texte (arguments d’outil sérialisés)', () => {
    expect(lu(JSON.stringify({ lots: [lot(1), lot(2)] })).plan.lots).toHaveLength(2)
  })

  it.each([
    [undefined, /plan absent/],
    [null, /plan absent/],
    ['{pas du json', /JSON illisible/],
    [{}, /lots/],
    [{ lots: 'trois lots' }, /lots : liste attendue/],
    [{ lots: [] }, /plan vide/]
  ])('refuse un plan absent, vide ou illisible (%j)', (brut, motif) => {
    const r = lirePlanDeLots(brut)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(motif)
  })

  it('refuse un seul lot : pas besoin de chef', () => {
    const r = lirePlanDeLots({ lots: [lot(1)] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/un seul lot/)
  })

  it.each([
    [{ lots: [lot(1), 'lot deux'] }, /lot 2 : objet attendu/],
    [{ lots: [lot(1), { titre: 'sans demande' }] }, /lot 2 : demande vide/],
    [
      {
        lots: [lot(1), { demande: '   ', critere: 'le résultat se constate et ses tests passent' }]
      },
      /lot 2 : demande vide/
    ],
    [{ lots: [lot(1), { demande: 42 }] }, /lot 2 : demande vide/],
    [
      {
        lots: [
          lot(1),
          { demande: 'ok', critere: 'le résultat se constate et ses tests passent', titre: 7 }
        ]
      },
      /lot 2 : titre/
    ],
    [
      {
        lots: [
          lot(1),
          {
            demande: 'ok',
            critere: 'le résultat se constate et ses tests passent',
            fichiers: 'a.ts'
          }
        ]
      },
      /lot 2 : fichiers/
    ],
    [
      {
        lots: [
          lot(1),
          {
            demande: 'ok',
            critere: 'le résultat se constate et ses tests passent',
            fichiers: ['a.ts', 3]
          }
        ]
      },
      /lot 2 : fichiers/
    ]
  ])('refuse un lot mal typé en nommant le lot et le champ (%j)', (brut, motif) => {
    const r = lirePlanDeLots(brut)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(motif)
  })

  it.each([0, -1, 1.5, 'deux', Number.NaN])('refuse un parallélisme hors bornes (%j)', (p) => {
    const r = lirePlanDeLots({ parallele: p, lots: [lot(1), lot(2)] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/parallélisme/)
  })

  it(`ramène un parallélisme trop grand à ${PARALLELE_MAX}, et le dit`, () => {
    const r = lu({ parallele: PARALLELE_MAX + 1, lots: [lot(1), lot(2), lot(3), lot(4)] })
    expect(r.plan.parallele).toBe(PARALLELE_MAX)
    expect(r.avertissements.join(' ')).toMatch(new RegExp(`ramené à ${PARALLELE_MAX}`))
  })

  it(`refuse plus de ${LOTS_MAX} lots ; accepte exactement ${LOTS_MAX}`, () => {
    const trop = Array.from({ length: LOTS_MAX + 1 }, (_, i) => lot(i + 1))
    const r = lirePlanDeLots({ lots: trop })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/20 lots au plus/)
    expect(lu({ lots: trop.slice(0, LOTS_MAX) }).plan.lots).toHaveLength(LOTS_MAX)
  })

  it(`refuse une demande de plus de ${DEMANDE_MAX} caractères ; accepte la borne`, () => {
    const critere = 'le résultat se constate et ses tests passent'
    const longue = { demande: 'x'.repeat(DEMANDE_MAX + 1), critere }
    const r = lirePlanDeLots({ lots: [lot(1), longue] })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/lot 2 : demande de 4001 caractères/)
    expect(
      lu({ lots: [lot(1), { demande: 'x'.repeat(DEMANDE_MAX), critere }] }).plan.lots
    ).toHaveLength(2)
  })

  it.each([
    [undefined, /lot 2 : critere vide/],
    ['   ', /lot 2 : critere vide/],
    [42, /lot 2 : critere vide/],
    ['ça marche', /lot 2 : critere de 9 caractères, 20 au moins/],
    ['x'.repeat(CRITERE_MAX + 1), /lot 2 : critere de 601 caractères, 600 au plus/]
  ])(
    'refuse un lot sans critère de réception vérifiable (%j) : il se jugerait sur sa seule demande',
    (critere, motif) => {
      const r = lirePlanDeLots({ lots: [lot(1), { demande: '/build b', critere }] })
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.erreur).toMatch(motif)
    }
  )

  it('garde le critère, espaces resserrés, et le porte jusqu’au lot du plan', () => {
    const r = lu({
      lots: [
        lot(1),
        { demande: '/build b', critere: '  l’écran   d’accueil montre\nla mascotte  ' }
      ]
    })
    expect(r.plan.lots[1].critere).toBe('l’écran d’accueil montre la mascotte')
    const plan = creerPlan(r.plan, { id: 'p', chef: 'c', maintenant: 1 })
    expect(plan.lots[1].critere).toBe('l’écran d’accueil montre la mascotte')
  })

  it('« plafondTours » d’un chef d’avant le retrait : ignoré quelle que soit sa valeur, et dit', () => {
    // Les anciennes bornes (au moins un tour par lot, 10 au plus) refusaient 0, 2, 2.5 et 21.
    for (const plafondTours of [0, 2, 2.5, 21]) {
      const r = lu({ plafondTours, lots: [lot(1), lot(2), lot(3)] })
      expect(r.plan).not.toHaveProperty('plafondTours')
      expect(r.avertissements).toContain(
        '« plafondTours » ignoré : un plan n’a plus de plafond de tours.'
      )
    }
    // Jumeau : sans le champ, aucun avertissement à son sujet.
    expect(lu({ lots: [lot(1), lot(2)] }).avertissements.join(' ')).not.toMatch(/plafond/)
  })

  it('signale deux lots qui annoncent le même fichier (ils passeront l’un après l’autre)', () => {
    const r = lu({ lots: [lot(1, ['src/A.tsx']), lot(2, ['src\\a.tsx'])] })
    expect(r.avertissements.join(' ')).toMatch(/lots 1 et 2 .*même fichier/)
  })

  /*
   * Relevé du 18/11 : deux plans ont écrit dans leur contexte « travaille dans TA copie (git worktree
   * add D:\Projet-it4-lot<N> main) ». Chaque lot avait déjà la sienne, ouverte et retirée par l'app :
   * une soixantaine de copies en double sont restées à la racine du disque.
   */
  it('refuse un plan qui fait créer une copie git à ses lots : contexte, demande ou critère', () => {
    const consigne =
      'Méthode, pour chaque lot : travaille dans TA copie (git worktree add D:\\Projet-it4-lot<N> main), commite là, puis intègre sur main.'
    const parContexte = lirePlanDeLots({
      contexte: `${CONTEXTE} ${consigne}`,
      lots: [lot(1), lot(2)]
    })
    const parDemande = lirePlanDeLots({
      lots: [lot(1), { ...lot(2), demande: `/build x. ${consigne}` }]
    })
    const parCritere = lirePlanDeLots({
      lots: [{ ...lot(1), critere: 'git  worktree   add D:/x fait et la copie se voit' }, lot(2)]
    })
    for (const r of [parContexte, parDemande, parCritere]) {
      expect(r.ok).toBe(false)
      if (!r.ok) {
        expect(r.erreur).toMatch(/worktree add/)
        expect(r.erreur).toMatch(/déjà dans sa propre copie/)
      }
    }
    if (!parDemande.ok) expect(parDemande.erreur).toMatch(/^lot 2/)
    // Jumeau : nommer les copies sans en faire créer reste permis.
    expect(
      lu({
        contexte: `${CONTEXTE} Les copies de travail sont gérées par l'app ; git worktree list les montre.`,
        lots: [lot(1), lot(2)]
      }).plan.lots
    ).toHaveLength(2)
  })

  it('refuse aussi des lots ajoutés en route qui font créer une copie git', () => {
    const r = ajouterLots(planAccepte({ lots: [lot(1), lot(2)] }), {
      lots: [{ ...lot(3), demande: '/build reprends dans git worktree add ../Projet-lot3 main' }]
    })
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/lot 3 .*worktree add/)
  })
})

describe('lotsAPartir — parallélisme et fichiers partagés, sans plafond de tours', () => {
  it('ne lance jamais plus de lots que le parallélisme', () => {
    const p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2), lot(3), lot(4)] }))
    expect(p.lots.filter((l) => l.etat === 'en-cours').map((l) => l.rang)).toEqual([1, 2])
    expect(lotsAPartir(p)).toEqual([])
  })

  it('par défaut, tous les lots prêts partent ensemble (plan-fa346ed4 : 13 lots après le lot 2)', () => {
    // Le cas mesuré : 13 lots n'attendaient que le lot 2 ; à sa validation, 3 seulement partaient.
    const lots = [lot(1), ...Array.from({ length: 13 }, (_, i) => ({ ...lot(i + 2), apres: [1] }))]
    let p = lancerCeQuiPart(planAccepte({ lots }))
    expect(p.lots.filter((l) => l.etat === 'en-cours').map((l) => l.rang)).toEqual([1])
    p = recevoir(noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan, 1)
    expect(lotsAPartir(p)).toEqual(Array.from({ length: 13 }, (_, i) => i + 2))
  })

  it(`jamais plus de ${PARALLELE_MAX} en cours, même si le chef en demande plus`, () => {
    const lots = Array.from({ length: LOTS_MAX }, (_, i) => lot(i + 1))
    const p = lancerCeQuiPart(planAccepte({ parallele: LOTS_MAX + 5, lots }))
    expect(p.lots.filter((l) => l.etat === 'en-cours')).toHaveLength(PARALLELE_MAX)
  })

  it('deux lots qui partagent un fichier ne tournent pas ensemble ; le suivant libre passe devant', () => {
    const p = lancerCeQuiPart(
      planAccepte({
        parallele: 3,
        lots: [lot(1, ['src/a.ts']), lot(2, ['./src/A.ts']), lot(3, ['src/c.ts'])]
      })
    )
    expect(p.lots.map((l) => l.etat)).toEqual(['en-cours', 'a-faire', 'en-cours'])
    // Fin du lot 1 : le lot 2 peut partir.
    const fin = noterFinDeTour(p, 'conv-110', { ok: true }, 3000)
    expect(lotsAPartir(fin.plan)).toEqual([2])
  })

  it('rien ne part tant que le plan n’est pas accepté', () => {
    const plan = creerPlan(lu({ lots: [lot(1), lot(2)] }).plan, {
      id: 'plan-1',
      chef: 'conv-1',
      maintenant: 1
    })
    expect(plan.statut).toBe('attente-accord')
    expect(lotsAPartir(plan)).toEqual([])
  })

  it('au-delà de l’ancien plafond (2 tours par lot), le lot suivant part et le plan continue', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2), lot(3)] }))
    p = apresLAncienPlafond(p)
    expect(p.toursLances).toBe(6)
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    expect(lotsAPartir(p)).toEqual([3])
    expect(attenteDuLot(p, p.lots[2])).toBeUndefined()
    p = noterFinDeTour(p, 'conv-120', { ok: true }, 3001).plan
    p = recevoir(p, 1, 2)
    expect(p.statut).toBe('en-cours')
    expect(lotsAPartir(p)).toEqual([3])
    p = marquerLance(p, 3, 'conv-130', 3002)
    expect(p.toursLances).toBe(7)
  })
})

describe('noterFinDeTour — fin d’un fil enfant', () => {
  const deuxEnCours = (): PlanDeLots =>
    lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2), lot(3), lot(4)] }))

  it('fin sans preuve automatique : lot À RECEVOIR, sa place se libère pour un lot libre', () => {
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: true, tour: 't1' }, 3000)
    expect(r.effet).toBe('note')
    expect(r.lot?.etat).toBe('a-recevoir')
    expect(r.lot?.raison).toMatch(/preuve automatique absente, le chef vérifie le critère/)
    expect(lotsAPartir(r.plan)).toEqual([3])
    expect(bilanDuPlan(r.plan).texte).toMatch(
      /^0 fait, 0 en échec, 1 en cours, 2 à faire, 1 à recevoir/
    )
  })

  it('fin en double : la seconde est ignorée', () => {
    const une = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: true }, 3000)
    const deux = noterFinDeTour(une.plan, 'conv-110', { ok: true }, 3001)
    expect(deux.effet).toBe('deja-note')
    expect(deux.plan).toBe(une.plan)
  })

  it('fin d’un fil hors plan : ignorée, sans erreur', () => {
    const p = deuxEnCours()
    const r = noterFinDeTour(p, 'conv-999', { ok: true }, 3000)
    expect(r.effet).toBe('hors-plan')
    expect(r.plan).toBe(p)
  })

  it('fin d’un AUTRE tour du même fil que celui du lot : ignorée', () => {
    const p = { ...deuxEnCours() }
    p.lots = p.lots.map((l) => (l.rang === 1 ? { ...l, tour: 'tour-du-lot' } : l))
    expect(noterFinDeTour(p, 'conv-110', { ok: true, tour: 'autre-tour' }, 3000).effet).toBe(
      'autre-tour'
    )
  })

  it('échec : le lot passe en échec avec sa raison, n’est pas relancé, les autres continuent', () => {
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: false, erreur: 'tests rouges' }, 3000)
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison).toMatch(/tests rouges/)
    expect(r.plan.statut).toBe('en-cours')
    expect(lotsAPartir(r.plan)).toEqual([3])
  })

  it('tour arrêté : échec « tour arrêté »', () => {
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: false, annule: true }, 3000)
    expect(r.lot?.raison).toMatch(/arrêté/)
  })

  it('limite de quota : plus AUCUN lot ne part, plan suspendu, sans reprise automatique', () => {
    const r = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: false, erreur: "You've hit your session limit · resets 2am" },
      3000
    )
    expect(r.lot?.etat).toBe('echec')
    expect(r.plan.statut).toBe('suspendu-quota')
    expect(lotsAPartir(r.plan)).toEqual([])
    // Le lot 2 encore en cours peut finir : il est noté, et rien ne repart pour autant.
    const suite = noterFinDeTour(r.plan, 'conv-120', { ok: true }, 3001)
    expect(suite.lot?.etat).toBe('a-recevoir')
    expect(lotsAPartir(suite.plan)).toEqual([])
    expect(suite.plan.statut).toBe('suspendu-quota')
  })

  /*
   * Le réveil d'un plan suspendu par le quota disait « relance-le » alors que `relancerLot` refuse
   * ce cas : le chef attendait la fin de la limite pour une relance qui ne pouvait pas partir.
   */
  it('limite de quota : le réveil ne demande aucune relance, l’app reprend seule', () => {
    const r = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: false, erreur: "You've hit your session limit · resets 2am" },
      3000
    )
    expect(relancerLot(r.plan, 1).ok).toBe(false)
    const reveil = promptDeReveil(r.plan, [1])
    expect(reveil).not.toContain('relance-le avec plan_de_lots')
    expect(reveil).toMatch(/l’app le reprend seule/)
    expect(reveil).toMatch(/« Reprendre »/)
    expect(reveil).toMatch(/n’attends pas la fin de la limite/)
  })

  /*
   * LIMITE D'USAGE PRISE POUR UN LOT « FAIT » (plan-c21413ba, 2026-10-28). Les lots 1,
   * 2 et 5 du thème Golden ont été notés « fait » sans une ligne écrite, et leurs 3 tours comptés.
   * Deux formes réelles, recopiées de turn-journals/ :
   *  - le tour du lot finit sans erreur, mais son `orchestrate` a buté sur la limite (
   *    tour 5bdd19cc : événement `outcome` « failed », réponse « Échec du workflow : … ») ;
   *  - le tour lui-même échoue sur la limite des 5 heures (tour 98f5030c), une forme que
   *    `estMurDeQuota` ne connaissait pas.
   */
  const murHebdo =
    "Fan-out build (rôle subagent) : aucun modèle n'a produit de sortie\n• claude (claude-opus-5-5) : Claude a interrompu l'appel : You've hit your weekly limit · resets 4am (Europe/Paris)"
  const mur5h =
    "Claude a interrompu l'appel : You've hit your 5-hour limit · resets 11pm (Europe/Paris)"

  it('tour ok dont l’orchestration a buté sur la limite d’usage : échec, plan suspendu, tour rendu', () => {
    const avant = deuxEnCours()
    const r = noterFinDeTour(
      avant,
      'conv-110',
      { ok: true, texte: `Échec du workflow : ${murHebdo}`, echecOrchestration: murHebdo },
      3000
    )
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison).toMatch(/You've hit your weekly limit/)
    expect(r.plan.statut).toBe('suspendu-quota')
    expect(r.plan.toursLances).toBe(avant.toursLances - 1)
  })

  it('tour en échec sur la limite des 5 heures : échec, plan suspendu, tour rendu', () => {
    const avant = deuxEnCours()
    const r = noterFinDeTour(avant, 'conv-110', { ok: false, erreur: mur5h }, 3000)
    expect(r.lot?.etat).toBe('echec')
    expect(r.plan.statut).toBe('suspendu-quota')
    expect(r.plan.toursLances).toBe(avant.toursLances - 1)
  })

  // plan-cf775786, lots 2 et 3 : copie de travail expirée, lots notés « fait », relance refusée.
  it('tour ok dont l’orchestration a échoué hors quota : échec relançable, plan toujours en cours', () => {
    const avant = deuxEnCours()
    const delai = 'WorktreeOperationTimeoutError: Opération worktree interrompue après 182000 ms'
    const r = noterFinDeTour(
      avant,
      'conv-110',
      { ok: true, texte: `Échec du workflow : ${delai}`, echecOrchestration: delai },
      3000
    )
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison).toMatch(/interrompue après 182000 ms/)
    expect(r.plan.statut).toBe('en-cours')
    expect(r.plan.toursLances).toBe(avant.toursLances)
    expect(relancerLot(r.plan, 1).ok).toBe(true)
  })

  // 2026-10-29, demande de l'utilisateur : un tour qui n'a jamais démarré ne coûte rien.
  it('lancement qui n’a pas démarré : échec noté, tour rendu — une seule fois même s’il bute aussi sur la limite', () => {
    const avant = deuxEnCours()
    const r = noterFinDeTour(
      avant,
      'conv-110',
      { ok: false, erreur: 'lancement refusé : conversation introuvable', nonDemarre: true },
      3000
    )
    expect(r.lot).toMatchObject({
      etat: 'echec',
      raison: 'lancement refusé : conversation introuvable'
    })
    expect(r.plan.toursLances).toBe(avant.toursLances - 1)
    const mur = noterFinDeTour(
      avant,
      'conv-110',
      { ok: false, erreur: mur5h, nonDemarre: true },
      3000
    )
    expect(mur.plan.toursLances).toBe(avant.toursLances - 1)
    // Jumeau : un tour qui a démarré puis échoué garde son tour.
    const demarre = noterFinDeTour(avant, 'conv-110', { ok: false, erreur: 'build rouge' }, 3000)
    expect(demarre.plan.toursLances).toBe(avant.toursLances)
  })

  it('cas réel : 3 lots coupés par la limite ne comptent aucun tour, « Reprendre » les relance', () => {
    // Plan Golden : 6 lots, 3 en parallèle.
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 3, lots: [lot(1), lot(2), lot(3), lot(4), lot(5), lot(6)] })
    )
    expect(p.toursLances).toBe(3)
    p = noterFinDeTour(p, 'conv-110', { ok: true, echecOrchestration: murHebdo }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: true, echecOrchestration: mur5h }, 3001).plan
    p = noterFinDeTour(p, 'conv-130', { ok: false, erreur: mur5h }, 3002).plan
    expect(p.lots.filter((l) => l.etat === 'fait')).toEqual([])
    expect(p.toursLances).toBe(0)
    expect(p.statut).toBe('suspendu-quota')
    const repris = reprendrePlan(p)
    expect(repris.ok).toBe(true)
    if (repris.ok) expect(lotsAPartir(repris.plan)).toEqual([1, 2, 3])
  })

  /*
   * CONNEXION EXPIRÉE PRISE POUR UN ÉCHEC DES LOTS : cinq lots coupés en 40 s par la même session
   * expirée, cinq tours comptés pour rien, et le dernier lot privé du sien. Message recopié de
   * turn-journals/.
   */
  const connexionExpiree =
    "Claude a interrompu l'appel : Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs"

  it('connexion expirée : plan suspendu, tour rendu, plus aucun lot ne part', () => {
    const avant = deuxEnCours()
    const r = noterFinDeTour(avant, 'conv-110', { ok: false, erreur: connexionExpiree }, 3000)
    expect(r.lot?.etat).toBe('echec')
    expect(r.plan.toursLances).toBe(avant.toursLances - 1)
    expect(lotsAPartir(r.plan)).toEqual([])
    expect(libelleDuStatut(r.plan)).toBe('suspendu : connexion à rétablir')
    expect(r.plan.raison).toMatch(/reconnecte/i)
    expect(r.plan.raison).not.toMatch(/quota/)
  })

  it('connexion expirée pendant l’orchestration du lot : même suspension', () => {
    const avant = deuxEnCours()
    const echecOrchestration = `Fan-out build : aucun modèle n'a produit de sortie\n• claude (claude-opus-5-5) : ${connexionExpiree}`
    const r = noterFinDeTour(avant, 'conv-110', { ok: true, echecOrchestration }, 3000)
    expect(r.lot?.raison).toMatch(/^claude \(claude-opus-5-5\) : .*Failed to authenticate/)
    expect(libelleDuStatut(r.plan)).toBe('suspendu : connexion à rétablir')
    expect(r.plan.toursLances).toBe(avant.toursLances - 1)
  })

  it('connexion expirée : le réveil et les refus nomment la connexion, jamais le quota', () => {
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: false, erreur: connexionExpiree }, 1)
    const reveil = promptDeReveil(r.plan, [1])
    expect(reveil).toMatch(/connexion/)
    expect(reveil).toMatch(/« Reprendre »/)
    expect(reveil).not.toMatch(/quota|fin de la limite/)
    const relance = relancerLot(r.plan, 1)
    expect(relance.ok).toBe(false)
    if (!relance.ok) expect(relance.erreur).toMatch(/connexion/)
  })

  it('cas réel : reconnecté, « Reprendre » relance les lots coupés, tours rendus', () => {
    let p = deuxEnCours()
    const avant = p.toursLances
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: connexionExpiree }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: false, erreur: connexionExpiree }, 3001).plan
    expect(p.toursLances).toBe(avant - 2)
    const repris = reprendrePlan(p)
    expect(repris.ok).toBe(true)
    if (!repris.ok) return
    expect(repris.plan.statut).toBe('en-cours')
    expect(lotsAPartir(repris.plan)).toEqual([1, 2])
    // La suspension suivante dit SA cause, pas celle d'avant.
    const relance = { ...deuxEnCours(), suspension: p.suspension }
    const quota = noterFinDeTour(relance, 'conv-110', { ok: false, erreur: mur5h }, 4000).plan
    expect(libelleDuStatut(quota)).toBe('suspendu : limite de quota')
  })

  it('une réponse qui CITE la limite sans que le tour y ait buté n’est pas un échec : le lot est rendu', () => {
    // Un lot qui travaille sur la détection du quota écrit ce texte dans son résumé.
    const texte = `J’ai ajouté la forme « ${mur5h} » au détecteur ; tests verts.`
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: true, texte }, 3000)
    expect(r.lot?.etat).toBe('a-recevoir')
    expect(r.plan.statut).toBe('en-cours')
  })

  /*
   * UN TOUR « OK » QUI SE DÉCLARE BLOQUÉ (lot 1 du plan, 2026-10-26) : le tour
   * finit sans erreur, mais l'agent écrit « ⛔ Bloqué » ou « ⚠️ Non résolu » (consigne de
   * `response-style.ts`). Noté « fait », le chef ne le relançait pas. Même lecture que la carte du
   * fil (`carte-du-fil.ts`, BLOCAGE_DECLARE).
   */
  it('tour ok dont la réponse se déclare « ⛔ Bloqué » : échec avec la ligne de blocage, relançable', () => {
    const texte = [
      'J’ai tenté deux corrections.',
      '',
      '⛔ Bloqué — les tests restent rouges : 3 échecs dans src/ecran-1.test.tsx.',
      '',
      'AUTOWIN_FIN_V1: bloqué sur les tests'
    ].join('\n')
    const r = noterFinDeTour(deuxEnCours(), 'conv-110', { ok: true, texte }, 3000)
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison).toBe(
      'le fil se déclare bloqué : ⛔ Bloqué — les tests restent rouges : 3 échecs dans src/ecran-1.test.tsx.'
    )
    expect(r.plan.statut).toBe('en-cours')
    expect(lotsAPartir(r.plan)).toEqual([3])
    expect(relancerLot(r.plan, 1).ok).toBe(true)
    const cr = compteRenduDuLot(r.plan, r.lot!, texte)
    expect(cr).toMatch(/« Lot 1 » : échec dans conv-110 \(le fil se déclare bloqué : ⛔ Bloqué/)
  })

  /*
   * LE MARQUEUR EN GRAS : les agents écrivent « ⛔ **Bloqué » (9 comptes rendus bloqués sur 35 en
   * décembre 2026), souvent collé à la phrase d'avant. Non reconnu, le lot passait « fait » dès que
   * ses contrôles étaient verts, et le plan partait sur un travail incomplet.
   */
  it('un lot qui CITE le marqueur (« ⛔ **Bloqué** ») sans se dire bloqué n’est pas un échec', () => {
    const texte = 'La règle lit maintenant « ⛔ **Bloqué** » et « ⚠️ Non résolu » ; tests verts.'
    const r = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte, orchestrationReussie: true },
      3000
    )
    expect(r.lot?.etat).toBe('fait')
  })

  it('cas réel : « ⛔ **Bloqué » en gras est un échec, même quand les contrôles ont réussi', () => {
    const texte = [
      '✅ Workflow terminé · statut succeeded',
      '',
      "Un contrôle de sécurité d'Autowin vient de refuser ma commande : son fichier a disparu du dossier temporaire. Je réessaie une fois pour voir si c'est passager.⛔ **Bloqué : lot partiel. Reste le contrôle avec Word, la mise à jour d'`editions.md` et les contrôles finaux.** Aucun point gagné, rien n'est commité.",
      '',
      '✅ Fait',
      '1. Les contrôles automatiques du lot ont réussi.'
    ].join('\n')
    const r = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte, orchestrationReussie: true },
      3000
    )
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison).toContain('⛔ Bloqué : lot partiel. Reste le contrôle avec Word')
    expect(lotsAPartir(r.plan)).toEqual([3])
  })

  it('le gras ne change ni « ⚠️ Non résolu », ni le titre seul, ni la question au chef', () => {
    const fin = (texte: string): ReturnType<typeof noterFinDeTour> =>
      noterFinDeTour(
        deuxEnCours(),
        'conv-110',
        { ok: true, texte, orchestrationReussie: true },
        3000
      )
    expect(fin('⚠️ **Non résolu** : le thème clair reste illisible.').lot).toMatchObject({
      etat: 'echec',
      raison: 'le fil se déclare bloqué : ⚠️ Non résolu : le thème clair reste illisible.'
    })
    expect(fin('⛔ **Bloqué**\n\nLe build échoue.').lot?.raison).toBe(
      'le fil se déclare bloqué : ⛔ Bloqué — Le build échoue.'
    )
    expect(fin('⛔ **Bloqué : j’attends la réponse du chef**').lot?.etat).toBe('attend-chef')
    // Le mot sans son marqueur n'est pas un blocage déclaré.
    expect(fin('Le bouton **Bloqué** est traduit.').lot?.etat).toBe('fait')
  })

  it('« ⚠️ Non résolu » compte aussi ; un marqueur seul en titre prend la ligne qui l’explique', () => {
    const nonResolu = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte: 'Fait en partie.\n⚠️ Non résolu : le thème clair reste illisible.' },
      3000
    )
    expect(nonResolu.lot).toMatchObject({
      etat: 'echec',
      raison: 'le fil se déclare bloqué : ⚠️ Non résolu : le thème clair reste illisible.'
    })
    const titre = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte: '## ⛔ Bloqué\n\nLe build échoue : module `x` introuvable.' },
      3000
    )
    expect(titre.lot?.etat).toBe('echec')
    expect(titre.lot?.raison).toBe(
      'le fil se déclare bloqué : ⛔ Bloqué — Le build échoue : module `x` introuvable.'
    )
  })

  it('la raison d’un blocage déclaré reste bornée à 300 caractères', () => {
    const r = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte: `⛔ Bloqué : ${'z'.repeat(1000)}` },
      3000
    )
    expect(r.lot?.etat).toBe('echec')
    expect(r.lot?.raison?.length).toBe(300)
  })

  it('jumeaux : « bloqué » sans le marqueur, ou le marqueur dans une ligne invisible, laissent le lot rendu', () => {
    // L'entrée qui ferait échouer une lecture trop large (/bloqué/i) : un verdict ordinaire.
    const verdict = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      { ok: true, texte: '- Verdict : fait — plus rien n’est bloqué, 12 tests verts.' },
      3000
    )
    expect(verdict.lot?.etat).toBe('a-recevoir')
    expect(verdict.lot?.raison).not.toMatch(/bloqué/)
    // Une suggestion invisible (retirée de l'affichage) n'est pas la réponse du fil.
    const suggestion = noterFinDeTour(
      deuxEnCours(),
      'conv-110',
      {
        ok: true,
        texte: 'Écran traduit.\nAUTOWIN_PROMPT_V1: [80] /build rends lisible le ⛔ Bloqué du carnet'
      },
      3000
    )
    expect(suggestion.lot?.etat).toBe('a-recevoir')
  })

  it('un échec isolé empêche la clôture même après réception des autres lots', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 3, lots: [lot(1), lot(2), lot(3)] }))
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: false, erreur: 'build rouge' }, 3001).plan
    p = noterFinDeTour(p, 'conv-130', { ok: true }, 3002).plan
    // Tous les tours sont finis, mais deux lots n'ont pas été reçus : le plan n'est pas terminé.
    expect(p.statut).toBe('en-cours')
    p = recevoir(p, 1, 3)
    expect(p.statut).toBe('bloque')
    expect(p.raison).toMatch(/lot 2 est en échec/)
    const b = bilanDuPlan(p)
    expect(b).toMatchObject({ total: 3, faits: 2, echecs: 1, enCours: 0, aFaire: 0 })
    expect(b.texte).toBe('2 faits, 1 en échec, 0 en cours, 0 à faire sur 3 — 3 tours')
  })
})

describe('décisions de dépôt, relance, reprise et redémarrage', () => {
  const lecture = (): ReturnType<typeof lu>['plan'] => lu({ lots: [lot(1), lot(2)] }).plan

  it('le même plan déposé deux fois rend le plan existant', () => {
    const p = creerPlan(lecture(), { id: 'plan-1', chef: 'conv-1', maintenant: 1 })
    const d = decisionDeDepot(
      [p],
      'conv-1',
      creerPlan(lecture(), { id: 'x', chef: 'conv-1', maintenant: 2 }).cle
    )
    expect(d).toEqual({ type: 'existant', plan: p })
  })

  it('un autre plan alors qu’un plan tourne dans ce fil : refus avec l’avancement', () => {
    const enCours = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2), lot(3)] }))
    const d = decisionDeDepot([enCours], 'conv-1', 'autre-cle')
    expect(d.type).toBe('refus')
    if (d.type === 'refus') expect(d.raison).toMatch(/un plan est déjà en cours \(0\/3 faits\)/)
  })

  it('un plan corrigé avant l’accord remplace le plan en attente ; un autre fil n’est pas concerné', () => {
    const attente = creerPlan(lecture(), { id: 'plan-1', chef: 'conv-1', maintenant: 1 })
    expect(decisionDeDepot([attente], 'conv-1', 'autre-cle')).toEqual({
      type: 'nouveau',
      remplace: 'plan-1'
    })
    expect(decisionDeDepot([attente], 'conv-2', attente.cle)).toEqual({ type: 'nouveau' })
  })

  it('redémarrage : lots en cours → interrompus, plan interrompu, rien ne repart seul', () => {
    const p = interrompreAuDemarrage(
      lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2), lot(3)] }))
    )
    expect(p.statut).toBe('interrompu')
    expect(p.lots.map((l) => l.etat)).toEqual(['interrompu', 'interrompu', 'interrompu'])
    expect(lotsAPartir(p)).toEqual([])
    // Reprise par l'utilisateur : les lots interrompus repartent, dans LEUR fil.
    const repris = reprendrePlan(p)
    expect(repris.ok).toBe(true)
    if (repris.ok) {
      expect(repris.plan.statut).toBe('en-cours')
      expect(lotsAPartir(repris.plan)).toEqual([1, 2, 3])
      expect(repris.plan.lots[0].fil).toBe('conv-110')
    }
  })

  it('relancer un lot en échec : accepté ; un lot fait ou un plan suspendu par le quota : refusé', () => {
    let p = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2), lot(3)] }))
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: true }, 3001).plan
    // Un lot rendu ne se relance pas : le chef le refuse avec son motif (`refuserLot`).
    const rendu = relancerLot(p, 2)
    expect(rendu.ok).toBe(false)
    if (!rendu.ok) expect(rendu.erreur).toMatch(/lot 2 est à recevoir par le chef/)
    p = recevoir(p, 2)
    const ok = relancerLot(p, 1)
    expect(ok.ok).toBe(true)
    if (ok.ok) expect(lotsAPartir(ok.plan)).toEqual([1])
    const fait = relancerLot(p, 2)
    expect(fait.ok).toBe(false)
    if (!fait.ok) expect(fait.erreur).toMatch(/lot 2 est fait/)
    expect(relancerLot(p, 9).ok).toBe(false)
    const quota = noterFinDeTour(
      p,
      'conv-130',
      { ok: false, erreur: 'session limit reached' },
      3002
    )
    const refus = relancerLot(quota.plan, 1)
    expect(refus.ok).toBe(false)
    if (!refus.ok) expect(refus.erreur).toMatch(/limite de quota/)
  })
})

/*
 * LE CHEF VALIDE UN LOT EN ÉCHEC (2026-11-08) : un lot qui se déclare bloqué par un rouge qui n'est
 * pas le sien a pourtant fini son travail. Le chef le vérifie ; son verdict doit changer le tableau,
 * sinon « Relancer » reste offert à l'utilisateur pour un travail déjà fait.
 */
describe('validerLot — le verdict du chef', () => {
  const PREUVE = '69/69 tests verts dans sa copie, typage code 0 ; le rouge vient d’un autre fil.'
  const bloqueParLeLot1 = (): PlanDeLots => {
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 1, lots: [lot(1), { ...lot(2), apres: [1] }] })
    )
    p = noterFinDeTour(
      p,
      'conv-110',
      { ok: true, texte: 'Fait.\n⚠️ Non résolu : un test de thème reste rouge, sans lien.' },
      3000
    ).plan
    expect(p.statut).toBe('bloque')
    return p
  }

  it('lot en échec validé : fait, la preuve pour raison, aucun tour compté, le dépendant peut partir', () => {
    const p = bloqueParLeLot1()
    const r = validerLot(p, 1, PREUVE, 4000, 'aucun')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.lots[0]).toMatchObject({
      etat: 'fait',
      raison: `validé par le chef : ${PREUVE}`,
      fin: 4000
    })
    expect(r.plan.toursLances).toBe(p.toursLances)
    expect(r.plan.statut).toBe('en-cours')
    expect(lotsAPartir(r.plan)).toEqual([2])
    expect(bilanDuPlan(r.plan).faits).toBe(1)
    expect(relancerLot(r.plan, 1).ok).toBe(false)
  })

  /*
   * LE PLAN DE LA MAQUETTE DU CLIENT (conv-2257, plan-c10e0cd5, 02/12/2026) : lots reçus sur la capture de leur bloc,
   * « écart aucun », jusqu'à « tu peux faire la démo » — l'écran ne ressemblait pas à la maquette. Rejoué ici : la même
   * réception est refusée tant que la preuve ne cite pas l'écran entier posé à côté de la maquette.
   */
  it('plan qui cite une maquette : « aucun » écart refusé sans comparaison côte à côte de l’écran entier', () => {
    const p = {
      ...bloqueParLeLot1(),
      contexte:
        'But : appliquer à SaisieAudienceWeb les 8 modifications demandées par le client dans sa maquette « Audience 16157 ».'
    }
    const blocSeul = validerLot(
      p,
      1,
      'Bloc calendrier capturé et comparé à maquette-04 : conforme ; 45/45 constats.',
      4000,
      'aucun'
    )
    expect(blocSeul.ok).toBe(false)
    if (!blocSeul.ok) expect(blocSeul.erreur).toMatch(/écran ENTIER .*maquette-cote-a-cote\.mjs/)
    expect(
      validerLot(
        p,
        1,
        'cote-a-cote-4.png lue : fiche entière face à maquette-04, aucune différence visible.',
        4000,
        'aucun'
      ).ok
    ).toBe(true)
    expect(
      validerLot(p, 1, 'Lecture par l’API seule, sans écran : 471/471 tests.', 4000, 'aucun').ok
    ).toBe(true)
    expect(
      validerLot(
        p,
        1,
        'Bloc calendrier capturé seul.',
        4000,
        'le reste de la fiche n’a pas été comparé'
      ).ok
    ).toBe(true)
    // Contrôle négatif : un plan sans maquette garde la réception d'avant.
    expect(
      validerLot(bloqueParLeLot1(), 1, 'Bloc calendrier capturé et lu : conforme.', 4000, 'aucun')
        .ok
    ).toBe(true)
  })

  it('le réveil du chef d’un plan à maquette demande l’écran entier côte à côte, et seulement lui', () => {
    const avec = { ...bloqueParLeLot1(), contexte: 'But : appliquer la maquette du client.' }
    expect(promptDeReveil(avec, [1])).toMatch(
      /le plan cite une maquette : pose l’écran ENTIER .*maquette-cote-a-cote\.mjs/
    )
    expect(promptDeReveil(bloqueParLeLot1(), [1])).not.toMatch(/maquette-cote-a-cote/)
  })

  it('refuse un lot qui n’est pas en échec, un lot inconnu, une preuve vide ; borne la preuve', () => {
    const p = bloqueParLeLot1()
    const aFaire = validerLot(p, 2, PREUVE, 4000, 'aucun')
    expect(aFaire.ok).toBe(false)
    if (!aFaire.ok) expect(aFaire.erreur).toMatch(/lot 2 est à faire/)
    expect(validerLot(p, 9, PREUVE, 4000, 'aucun').ok).toBe(false)
    const vide = validerLot(p, 1, '  ', 4000, 'aucun')
    expect(vide.ok).toBe(false)
    if (!vide.ok) expect(vide.erreur).toMatch(/preuve/)
    const longue = validerLot(p, 1, 'x'.repeat(1000), 4000, 'aucun')
    expect(longue.ok).toBe(true)
    if (longue.ok) expect(longue.plan.lots[0].raison?.length).toBe(300)
  })

  it('le réveil du chef lui donne ce geste pour un lot en échec dont le travail est bon', () => {
    const p = bloqueParLeLot1()
    expect(promptDeReveil(p, [1])).toMatch(/action « valider », lot N, preuve/)
  })
})

describe('clorePlan — clôture directe par le chef sans lancer la suite', () => {
  const PREUVE =
    'tous les lots repris directement par le chef : 699/699 tests verts, typecheck et lint code 0.'

  it('prépare le jugement du plan bloqué sans compter de tour et garde les lots déjà faits intacts', () => {
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 2, lots: [lot(1), lot(2), { ...lot(3), apres: [2] }] })
    )
    p = noterFinDeTour(p, 'conv-110', { ok: true, texte: 'Lot 1 fait.' }, 2000).plan
    const v1 = validerLot(
      p,
      1,
      'Lot 1 vérifié individuellement : 42/42 tests verts.',
      2100,
      'aucun'
    )
    expect(v1.ok).toBe(true)
    if (!v1.ok) return
    p = noterFinDeTour(
      v1.plan,
      'conv-120',
      { ok: false, erreur: 'sous-agent en panne : entrée ACP vide' },
      3000
    ).plan
    expect(p.statut).toBe('bloque')

    const r = clorePlan(p, PREUVE, 4000, 'aucun')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.clos).toEqual([2, 3])
    expect(r.plan.statut).toBe('en-cours')
    expect(r.plan.raison).toMatch(/jugement final en attente/i)
    expect(r.plan.jugementFinal).toBeUndefined()
    expect(r.plan.toursLances).toBe(p.toursLances)
    expect(r.plan.lots[0]).toMatchObject({
      etat: 'fait',
      raison: 'validé par le chef : Lot 1 vérifié individuellement : 42/42 tests verts.',
      fin: 2100
    })
    expect(r.plan.lots[1]).toMatchObject({
      etat: 'fait',
      raison: `validé par le chef : ${PREUVE}`,
      fin: 4000
    })
    expect(r.plan.lots[2]).toMatchObject({
      etat: 'fait',
      raison: `validé par le chef : ${PREUVE}`,
      fin: 4000
    })
    expect(bilanDuPlan(r.plan)).toMatchObject({ faits: 3, echecs: 0, aFaire: 0, sousLeBut: 0 })
  })

  it('applique les mêmes garde-fous que validerLot et refuse si un lot tourne ou si le plan est déjà terminé', () => {
    const enCours = lancerCeQuiPart(
      planAccepte({ parallele: 1, lots: [lot(1), { ...lot(2), apres: [1] }] })
    )
    const rEnCours = clorePlan(enCours, PREUVE, 4000, 'aucun')
    expect(rEnCours.ok).toBe(false)
    if (!rEnCours.ok) expect(rEnCours.erreur).toMatch(/en cours/)

    const bloque = noterFinDeTour(enCours, 'conv-110', { ok: false, erreur: 'panne' }, 3000).plan
    expect(clorePlan(bloque, 'ok', 4000, 'aucun').ok).toBe(false)
    expect(clorePlan(bloque, PREUVE, 4000, '').ok).toBe(false)
    expect(clorePlan(bloque, PREUVE, 4000, 'aucun — détail').ok).toBe(false)

    const avecMaquette = {
      ...bloque,
      contexte: 'But : appliquer la maquette du client sur toute la vue.'
    }
    const sansCoteACote = clorePlan(avecMaquette, PREUVE, 4000, 'aucun')
    expect(sansCoteACote.ok).toBe(false)
    if (!sansCoteACote.ok) expect(sansCoteACote.erreur).toMatch(/maquette-cote-a-cote\.mjs/)

    const clos = clorePlan(bloque, PREUVE, 4000, 'une vue secondaire reste à ajuster')
    expect(clos.ok).toBe(true)
    if (!clos.ok) return
    expect(bilanDuPlan(clos.plan).sousLeBut).toBe(2)
    const dejaClos = clorePlan(clos.plan, PREUVE, 5000, 'aucun')
    expect(dejaClos.ok).toBe(false)
    if (!dejaClos.ok) expect(dejaClos.erreur).toMatch(/rien à clore/)
  })
})

/*
 * L'ÉCART AU BUT (kaizen de conv-2153, 2026-11-28). Rejoue plan-676a4b19 : le chef recevait un lot
 * en écrivant « Lot 15 validé. Ce qu'il promettait marche, mais quatre écrans restent des
 * exemples », puis validait ; le tableau comptait « fait » et affichait « 18 faits sur 20 » pendant
 * trois jours, jusqu'à ce que l'utilisateur ouvre l'app et trouve le résultat loin de sa demande.
 */
describe('validerLot — l’écart au but se déclare et se compte à part', () => {
  const ECART = 'quatre écrans restent des exemples : leurs données sont dans des bases absentes'
  const deuxLotsRendus = (): PlanDeLots => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2)] }))
    p = noterFinDeTour(p, 'conv-110', { ok: true, texte: 'Fait.' }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: true, texte: 'Fait.' }, 3001).plan
    expect(p.lots.map((l) => l.etat)).toEqual(['a-recevoir', 'a-recevoir'])
    return p
  }

  it('sans écart déclaré, la validation se refuse : se taire n’est pas « aucun »', () => {
    const p = deuxLotsRendus()
    for (const muet of [undefined, '', '   ', 42]) {
      const r = validerLot(p, 1, PREUVE, 4000, muet)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.erreur).toMatch(/« ecart » attendu .*SOUS LE BUT.*« aucun »/)
    }
  })

  it('un écart déclaré : le lot est fait, compté sous le but, et redit au réveil suivant', () => {
    const r = validerLot(deuxLotsRendus(), 1, PREUVE, 4000, ECART)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.lots[0]).toMatchObject({ etat: 'fait', sousLeBut: ECART })
    const b = bilanDuPlan(r.plan)
    expect(b).toMatchObject({ faits: 1, sousLeBut: 1 })
    expect(b.texte).toMatch(/^1 fait \(dont 1 sous le but\), /)
    const reveil = promptDeReveil(r.plan, [2])
    expect(reveil).toContain(`Sous le but, d’après tes propres réceptions`)
    expect(reveil).toContain(`lot 1 « Lot 1 » : ${ECART}`)
    // Le geste de réception nomme l'écart, pour le lot qui reste à recevoir.
    expect(reveil).toMatch(/« valider » \(lot N, preuve : [^)]*ecart : /)
  })

  it('contrôle négatif : « aucun » laisse l’avancement tel qu’avant, sans ligne d’écart', () => {
    for (const rien of ['aucun', 'Aucune.', 'rien', 'néant']) {
      const r = validerLot(deuxLotsRendus(), 1, PREUVE, 4000, rien)
      expect(r.ok).toBe(true)
      if (!r.ok) return
      expect(r.plan.lots[0].sousLeBut).toBeUndefined()
      expect(bilanDuPlan(r.plan)).toMatchObject({ faits: 1, sousLeBut: 0 })
      expect(bilanDuPlan(r.plan).texte).toMatch(/^1 fait, 0 en échec/)
      expect(promptDeReveil(r.plan, [2])).not.toContain('Sous le but')
    }
  })

  it('« aucun » suivi d’une précision se refuse : le chef tranche entre « aucun » seul et un écart', () => {
    // Mesuré le 2026-12-03 : « aucun — le compteur visible passera de 355 à 2 au prochain
    // redémarrage » a été compté « sous le but » sans un mot, et un lot reçu ne se recorrige pas.
    for (const ambigu of [
      'aucun — le compteur visible passera de 355 à 2 au prochain redémarrage',
      'Aucun : reste à redémarrer',
      'rien (la mesure attend une journée)',
      'aucune, sauf la capture'
    ]) {
      const r = validerLot(deuxLotsRendus(), 1, PREUVE, 4000, ambigu)
      expect(r.ok).toBe(false)
      if (!r.ok) expect(r.erreur).toMatch(/« aucun » seul.*preuve/)
    }
  })

  it('contrôle : un écart qui commence par « aucune page » est un écart, pas une ambiguïté', () => {
    const r = validerLot(deuxLotsRendus(), 1, PREUVE, 4000, 'aucune page n’est encore branchée')
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.lots[0].sousLeBut).toBe('aucune page n’est encore branchée')
  })

  it('un écart trop long est borné, jamais refusé : le chef n’a pas à se censurer', () => {
    const r = validerLot(deuxLotsRendus(), 1, PREUVE, 4000, 'x'.repeat(900))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.lots[0].sousLeBut?.length).toBe(300)
  })
})

/*
 * Un agent qui a SURVÉCU au redémarrage (objection du juge) : l'app reprend son tour
 * (`reprendreAppelChat`, index.ts). Sa fin doit encore compter, et « Reprendre » ne doit jamais
 * lancer un second agent dans un fil encore occupé.
 */
describe('redémarrage : lot dont l’agent a survécu', () => {
  const interrompu = (): PlanDeLots =>
    interrompreAuDemarrage(
      lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2), lot(3)] }))
    )
  const occupe = (fils: string[]) => (fil: string) => fils.includes(fil)

  it('fin du tour repris d’un lot interrompu : notée, le chef aura son compte rendu, rien ne repart seul', () => {
    const r = noterFinDeTour(
      interrompu(),
      'conv-110',
      { ok: true, repris: true, texte: 'fini' },
      5000
    )
    expect(r.effet).toBe('note')
    expect(r.lot?.etat).toBe('a-recevoir')
    expect(r.plan.statut).toBe('interrompu')
    expect(lotsAPartir(r.plan)).toEqual([])
  })

  it('jumeau : la fin d’un tour ORDINAIRE dans le fil d’un lot interrompu ne compte pas', () => {
    const p = interrompu()
    const r = noterFinDeTour(p, 'conv-110', { ok: true }, 5000)
    expect(r.effet).toBe('deja-note')
    expect(r.plan).toBe(p)
  })

  it('agent mort avec l’app (reprise sans signe de vie) : le lot RESTE interrompu, « Reprendre » le relancera', () => {
    const p = interrompu()
    const r = noterFinDeTour(p, 'conv-110', { ok: false, repris: true, perdu: true }, 5000)
    expect(r.effet).toBe('deja-note')
    const repris = reprendrePlan(r.plan)
    expect(repris.ok && repris.plan.lots[0].etat).toBe('a-faire')
  })

  it('jumeau : un lot ADOPTÉ en cours dont l’agent repris est perdu passe en échec, avec sa raison', () => {
    const r0 = reprendrePlan(interrompu(), (f) => f === 'conv-110')
    if (!r0.ok) throw new Error(r0.erreur)
    const r = noterFinDeTour(
      r0.plan,
      'conv-110',
      { ok: false, repris: true, perdu: true, erreur: 'agent perdu' },
      5000
    )
    expect(r.lot).toMatchObject({ etat: 'echec', raison: 'agent perdu' })
  })

  it('un échec à la reprise bloque le jugement même après la dernière réception', () => {
    let p = interrompreAuDemarrage(lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] })))
    p = noterFinDeTour(p, 'conv-110', { ok: true, repris: true }, 5000).plan
    expect(p.statut).toBe('interrompu')
    p = noterFinDeTour(p, 'conv-120', { ok: false, repris: true, erreur: 'rouge' }, 5001).plan
    // Plus aucun agent ne tourne, mais le lot 1 n'est pas reçu : rien n'est encore terminé.
    expect(p.statut).toBe('interrompu')
    p = recevoir(p, 1)
    expect(p.statut).toBe('bloque')
    expect(bilanDuPlan(p)).toMatchObject({ faits: 1, echecs: 1, interrompus: 0 })
  })

  it('« Reprendre » pendant que l’agent repris tourne : le lot est ADOPTÉ en cours, sans nouveau tour', () => {
    const p = interrompu()
    const r = reprendrePlan(p, occupe(['conv-110']))
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.lots[0]).toMatchObject({ etat: 'en-cours', fil: 'conv-110' })
    expect(r.plan.lots[1].etat).toBe('a-faire')
    expect(r.plan.toursLances).toBe(p.toursLances)
    // Le lot adopté prend sa place : un seul autre lot part (parallélisme 2).
    expect(lotsAPartir(r.plan)).toEqual([2])
  })

  it('jumeau : « Reprendre » avec des fils libres remet les lots interrompus à faire', () => {
    const r = reprendrePlan(interrompu(), occupe([]))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.lots.map((l) => l.etat)).toEqual(['a-faire', 'a-faire', 'a-faire'])
  })

  it('un lot à faire dont le fil est occupé attend sans prendre de place ; le suivant libre part', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2), lot(3)] }))
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 3000).plan
    const relance = relancerLot(p, 1)
    expect(relance.ok).toBe(true)
    if (!relance.ok) return
    expect(lotsAPartir(relance.plan, occupe(['conv-110']))).toEqual([3])
    // Jumeau : fil libre, le lot relancé repart en premier.
    expect(lotsAPartir(relance.plan, occupe([]))).toEqual([1])
  })

  it('une relance garde l’heure du premier départ et vide la fin (conv-1353)', () => {
    let p = marquerLance(
      planAccepte({ contexte: CONTEXTE, parallele: 1, lots: [lot(1), lot(2)] }),
      1,
      'conv-110',
      1000
    )
    expect(p.lots[0].debut).toBe(1000)
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 2000).plan
    expect(p.lots[0].fin).toBe(2000)
    const relance = relancerLot(p, 1)
    expect(relance.ok).toBe(true)
    if (!relance.ok) return
    const relance2 = marquerLance(relance.plan, 1, 'conv-111', 5000)
    expect(relance2.lots[0].debut).toBe(1000)
    expect(relance2.lots[0].fin).toBeUndefined()
  })

  it('un lot qui attend son fil occupé laisse le plan en cours', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 1, lots: [lot(1), lot(2)] }))
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 3000).plan
    p = marquerLance(p, 2, 'conv-120', 3001)
    p = noterFinDeTour(p, 'conv-120', { ok: true }, 3002).plan
    const relance = relancerLot(p, 1)
    expect(relance.ok).toBe(true)
    if (!relance.ok) return
    expect(lotsAPartir(relance.plan, occupe(['conv-110']))).toEqual([])
    expect(statutApresLancements(relance.plan).statut).toBe('en-cours')
  })
})

/*
 * DÉPENDANCE EXPLICITE « apres » (lot 2 du plan « Rendre la super conversation
 * parfaite », 2026-10-26). Avant : les lots étaient supposés indépendants, seul un fichier partagé
 * les ordonnait. Un lot qui a besoin du RÉSULTAT d'un autre l'annonce par « apres » : [rangs].
 * Un prérequis en échec met le plan « bloqué », avec le lot fautif à relancer.
 */
describe('apres — dépendances explicites entre lots', () => {
  const dep = (n: number, apres: unknown, fichiers?: string[]): Record<string, unknown> => ({
    ...lot(n, fichiers),
    apres
  })

  it('lecture : « apres » facultatif, trié et dédoublonné ; absent = aucune dépendance', () => {
    const r = lu({ lots: [lot(1), lot(2), dep(3, [2, 1, 2]), dep(4, [])] })
    expect(r.plan.lots.map((l) => l.apres)).toEqual([[], [], [1, 2], []])
    const plan = creerPlan(r.plan, { id: 'plan-1', chef: 'conv-1', maintenant: 1 })
    expect(plan.lots[2].apres).toEqual([1, 2])
  })

  it.each([
    [{ lots: [lot(1), dep(2, 1)] }, /lot 2 : apres — liste de numéros de lots attendue/],
    [{ lots: [lot(1), dep(2, ['1'])] }, /lot 2 : apres — liste de numéros de lots attendue/],
    [{ lots: [lot(1), dep(2, [1.5])] }, /lot 2 : apres — liste de numéros de lots attendue/],
    [{ lots: [lot(1), dep(2, [3])] }, /lot 2 : apres — le lot 3 n’existe pas \(le plan a 2 lots\)/],
    [{ lots: [lot(1), dep(2, [0])] }, /lot 2 : apres — le lot 0 n’existe pas/],
    [{ lots: [lot(1), dep(2, [2])] }, /lot 2 : apres — un lot ne peut pas s’attendre lui-même/],
    [{ lots: [lot(1), { ...lot(2), après: [1] }] }, /lot 2 : « après » .*« apres »/]
  ])('refuse un « apres » mal formé en nommant le lot fautif (%j)', (brut, motif) => {
    const r = lirePlanDeLots(brut)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(motif)
  })

  it('refuse un cycle en nommant le lot fautif et le cycle entier', () => {
    const deux = lirePlanDeLots({ lots: [dep(1, [2]), dep(2, [1])] })
    expect(deux.ok).toBe(false)
    if (!deux.ok)
      expect(deux.erreur).toMatch(/^lot 1 : apres crée un cycle \(1 attend 2, qui attend 1\)/)
    const trois = lirePlanDeLots({ lots: [lot(1), dep(2, [4]), dep(3, [2]), dep(4, [3])] })
    expect(trois.ok).toBe(false)
    if (!trois.ok)
      expect(trois.erreur).toMatch(
        /^lot 2 : apres crée un cycle \(2 attend 4, qui attend 3, qui attend 2\)/
      )
  })

  it('jumeau : un losange (2 et 3 après 1, 4 après 2 et 3) n’est pas un cycle', () => {
    const r = lu({ lots: [lot(1), dep(2, [1]), dep(3, [1]), dep(4, [3, 2])] })
    expect(r.plan.lots[3].apres).toEqual([2, 3])
  })

  it('un lot ne part que quand TOUS ses prérequis sont faits ; un lot libre passe devant', () => {
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 3, lots: [lot(1), lot(2), dep(3, [1, 2]), lot(4)] })
    )
    expect(p.lots.map((l) => l.etat)).toEqual(['en-cours', 'en-cours', 'a-faire', 'en-cours'])
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    expect(lotsAPartir(p)).toEqual([])
    p = noterFinDeTour(p, 'conv-120', { ok: true }, 3001).plan
    // Les deux prérequis sont rendus, pas reçus : le dépendant attend le geste du chef.
    expect(lotsAPartir(p)).toEqual([])
    p = recevoir(p, 1)
    expect(lotsAPartir(p)).toEqual([])
    p = recevoir(p, 2)
    expect(lotsAPartir(p)).toEqual([3])
  })

  it('un prérequis REFUSÉ par le chef repart dans son fil avec le motif ; son dépendant attend toujours', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), dep(2, [1])] }))
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    const motif = 'l’accueil n’a ni mascotte ni coffres, l’original les montre (note4-accueil.png)'
    const r = refuserLot(p, 1, motif)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.lots[0]).toMatchObject({ etat: 'a-faire', refus: motif, fil: 'conv-110' })
    expect(r.plan.lots[0].raison).toMatch(/^refusé par le chef : l’accueil/)
    // Il repart seul (un tour compté au départ), dans son fil ; le lot 2 ne part pas.
    expect(lotsAPartir(r.plan)).toEqual([1])
    p = marquerLance(r.plan, 1, 'conv-110', 3500)
    expect(p.toursLances).toBe(2)
    const message = promptDuLot(p, p.lots[0])
    expect(message.startsWith("/build traduis l'écran 1")).toBe(true)
    expect(message).toContain(`REFUSÉ par le chef. Son motif : ${motif}`)
    // Rendu de nouveau : à recevoir, le motif reste visible au chef ; reçu, il s'efface.
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 4000).plan
    expect(p.lots[0].etat).toBe('a-recevoir')
    expect(promptDeReveil(p, [1])).toMatch(/refusé avant pour : l’accueil n’a ni mascotte/)
    p = recevoir(p, 1)
    expect(p.lots[0]).toMatchObject({ etat: 'fait', refus: undefined })
    expect(lotsAPartir(p)).toEqual([2])
  })

  it('refuserLot : seul un lot à recevoir, avec un motif vérifiable, sur un plan qui peut le relancer', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), lot(2)] }))
    expect(refuserLot(p, 1, 'il manque l’écran des coffres').ok).toBe(false)
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    const court = refuserLot(p, 1, 'non')
    expect(court.ok).toBe(false)
    if (!court.ok) expect(court.erreur).toMatch(/« motif » attendu/)
    const inconnu = refuserLot(p, 9, 'il manque l’écran des coffres')
    expect(inconnu.ok).toBe(false)
    // Jumeau accepté : au-delà de l'ancien plafond, le renvoi part encore.
    expect(refuserLot(apresLAncienPlafond(p), 1, 'il manque l’écran des coffres').ok).toBe(true)
    const arrete = refuserLot({ ...p, statut: 'arrete' }, 1, 'il manque l’écran des coffres')
    expect(arrete.ok).toBe(false)
    if (!arrete.ok) expect(arrete.erreur).toMatch(/Dis à l’utilisateur ce qui manque/)
  })

  it('validerLot sur un lot rendu : une preuve d’un mot ne dit rien de vérifiable', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), dep(2, [1])] }))
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    const vide = validerLot(p, 1, 'ok', 3100, 'aucun')
    expect(vide.ok).toBe(false)
    if (!vide.ok) expect(vide.erreur).toMatch(/contre son critère « le résultat se constate/)
    expect(validerLot(p, 1, PREUVE, 3100, 'aucun').ok).toBe(true)
  })

  it('un redémarrage sans lot en cours n’interrompt pas un plan dont un lot attend sa réception', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 1, lots: [lot(1), dep(2, [1])] }))
    p = noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan
    expect(interrompreAuDemarrage(p)).toBe(p)
  })

  /*
   * Plus aucun plan n'attend un redémarrage d'Autowin : un plan enregistré pendant une ancienne pause
   * ne la montre plus une fois relu, et rien n'y est interrompu.
   */
  it('relu, un plan enregistré pendant une ancienne pause l’oublie, sans rien interrompre', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 1, lots: [lot(1), lot(2)] }))
    p = recevoir(noterFinDeTour(p, 'conv-110', { ok: true }, 3000).plan, 1)
    const relu = relireAuDemarrage({ ...p, raison: RAISON_PAUSE_ABANDONNEE }, () => false)
    expect(relu.raison).toBeUndefined()
    expect(relu.statut).toBe('en-cours')
    expect(relu.lots.map((l) => l.etat)).toEqual(['fait', 'a-faire'])
    // Jumeau : une autre raison reste.
    expect(relireAuDemarrage({ ...p, raison: 'autre raison' }, () => false).raison).toBe(
      'autre raison'
    )
  })

  it('un lot qui attend ne réserve pas ses fichiers', () => {
    const p = planAccepte({
      parallele: 3,
      lots: [lot(1, ['a.ts']), dep(2, [1], ['b.ts']), lot(3, ['b.ts'])]
    })
    expect(lotsAPartir(p)).toEqual([1, 3])
  })

  it('un plan relu du disque sans « apres » (écrit avant ce champ) part comme avant', () => {
    const p = planAccepte({ parallele: 3, lots: [lot(1), lot(2)] })
    // Même forme que le fichier relu : la clé est absente, pas vide.
    const ancien = JSON.parse(
      JSON.stringify({ ...p, lots: p.lots.map((l) => ({ ...l, apres: undefined })) })
    ) as PlanDeLots
    expect(ancien.lots[0]).not.toHaveProperty('apres')
    expect(lotsAPartir(ancien)).toEqual([1, 2])
  })

  it('un prérequis en échec bloque ses dépendants : le plan ne reste pas « en cours » à vide, la raison nomme le lot bloquant', () => {
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 2, lots: [lot(1), dep(2, [1]), dep(3, [2]), lot(4)] })
    )
    expect(p.lots.map((l) => l.etat)).toEqual(['en-cours', 'a-faire', 'a-faire', 'en-cours'])
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'tests rouges' }, 3000).plan
    // Le lot 4 tourne encore : le plan reste en cours, mais rien d'autre ne part.
    expect(p.statut).toBe('en-cours')
    expect(lotsAPartir(p)).toEqual([])
    p = noterFinDeTour(p, 'conv-140', { ok: true }, 3001).plan
    expect(p.statut).toBe('bloque')
    expect(p.raison).toMatch(/le lot 1 \(échec\) bloque les lots 2 et 3/)
    expect(p.raison).toMatch(/relancer/)
    expect(lotsAPartir(p)).toEqual([])
    expect(promptDeReveil(p, [4])).toMatch(/le lot 1 \(échec\) bloque les lots 2 et 3/)
    // Le chef relance le lot bloquant : le plan repart, ses dépendants suivront.
    const r = relancerLot(p, 1)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.plan.statut).toBe('en-cours')
    expect(lotsAPartir(r.plan)).toEqual([1])
  })

  it('jumeau : l’échec d’un lot indépendant laisse les autres finir mais bloque la clôture', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 3, lots: [lot(1), dep(2, [1]), lot(3)] }))
    p = noterFinDeTour(p, 'conv-130', { ok: false, erreur: 'rouge' }, 3000).plan
    p = recevoir(noterFinDeTour(p, 'conv-110', { ok: true }, 3001).plan, 1)
    expect(p.statut).toBe('en-cours')
    expect(lotsAPartir(p)).toEqual([2])
    p = noterFinDeTour(lancerCeQuiPart(p), 'conv-120', { ok: true }, 3002).plan
    p = recevoir(p, 2)
    expect(p.statut).toBe('bloque')
  })

  it('plusieurs lots bloquants : chacun est nommé avec les lots qu’il bloque', () => {
    let p = lancerCeQuiPart(
      planAccepte({ parallele: 2, lots: [lot(1), lot(2), dep(3, [1]), dep(4, [2]), dep(5, [2])] })
    )
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 3000).plan
    p = noterFinDeTour(p, 'conv-120', { ok: false, erreur: 'rouge' }, 3001).plan
    expect(p.statut).toBe('bloque')
    expect(p.raison).toMatch(
      /le lot 1 \(échec\) bloque le lot 3 ; le lot 2 \(échec\) bloque les lots 4 et 5/
    )
  })

  it('un lot qui n’a pas pu partir (fil non créé) bloque aussi ses dépendants', () => {
    const p = marquerEchec(planAccepte({ lots: [lot(1), dep(2, [1])] }), 1, 'fil non créé', 3000)
    expect(p.statut).toBe('bloque')
    expect(p.raison).toMatch(/le lot 1 \(échec\) bloque le lot 2/)
  })

  it('au-delà de l’ancien plafond, un prérequis en échec bloque encore, et le lot fautif se relance', () => {
    let p = lancerCeQuiPart(planAccepte({ parallele: 2, lots: [lot(1), dep(2, [1]), lot(3)] }))
    p = apresLAncienPlafond(p)
    p = noterFinDeTour(p, 'conv-110', { ok: false, erreur: 'rouge' }, 3000).plan
    p = noterFinDeTour(p, 'conv-130', { ok: true }, 3001).plan
    expect(p.statut).toBe('bloque')
    expect(p.raison).toMatch(/le lot 1 \(échec\) bloque le lot 2/)
    p = recevoir(p, 3)
    expect(p.statut).toBe('bloque')
    expect(relancerLot(p, 1).ok).toBe(true)
  })

  it('l’empreinte inclut « apres » ; sans dépendance, elle reste celle d’avant ce champ', () => {
    const sans = sansCritere(lu({ lots: [lot(1), lot(2)] }).plan)
    // Valeur calculée avec la formule d'avant « apres » : les plans déjà sur disque gardent leur clé.
    expect(empreintePlan(sans)).toBe('63880bc3')
    expect(empreintePlan(sansCritere(lu({ lots: [lot(1), dep(2, [])] }).plan))).toBe('63880bc3')
    expect(empreintePlan(sansCritere(lu({ lots: [lot(1), dep(2, [1])] }).plan))).not.toBe(
      '63880bc3'
    )
    // Le critère compte : deux plans qui ne se reçoivent pas sur le même point ne sont pas le même.
    expect(empreintePlan(lu({ lots: [lot(1), lot(2)] }).plan)).not.toBe('63880bc3')
    expect(empreintePlan(lu({ lots: [lot(1), lot(2), dep(3, [2, 1])] }).plan)).toBe(
      empreintePlan(lu({ lots: [lot(1), lot(2), dep(3, [1, 2, 1])] }).plan)
    )
  })
})

describe('textes remis aux fils', () => {
  const p = lancerCeQuiPart(
    planAccepte({ titre: 'Traduction', parallele: 2, lots: [lot(1), lot(2), lot(3)] })
  )

  it('le message d’un lot garde la demande EN TÊTE (une commande /skill doit rester reconnue)', () => {
    const texte = promptDuLot(p, p.lots[0])
    expect(texte.startsWith("/build traduis l'écran 1")).toBe(true)
    expect(texte).toMatch(/Lot 1 sur 3 du plan « Traduction »/)
    expect(texte).toMatch(/conv-1/)
    expect(texte).toMatch(/src\/ecran-1\.tsx/)
  })

  it('un compte rendu tient en 2 000 caractères et renvoie au fil enfant quand il est coupé', () => {
    const fin = noterFinDeTour(p, 'conv-110', { ok: true }, 3000)
    const court = compteRenduDuLot(fin.plan, fin.lot!, 'Écran 1 traduit, 12 tests verts.')
    expect(court).toMatch(/Lot 1\/3 « Lot 1 » : à recevoir par le chef dans conv-110/)
    expect(court).toMatch(/12 tests verts/)
    const long = compteRenduDuLot(fin.plan, fin.lot!, 'y'.repeat(5000))
    expect(long.length).toBeLessThanOrEqual(2000)
    expect(long).toMatch(/suite dans conv-110/)
  })

  /*
   * LIGNES TECHNIQUES INVISIBLES (lot 1 du plan, 2026-10-26). Le texte du lot
   * vient de `issueDuResultat` (`resultat.text` : le texte parlé du tour, commandes `<cmd>` déjà
   * retirées par le pilote, `agent-pilot.ts`). Mesure sur `turn-journals/` : 380 tours sur 471
   * finissent par une ligne `AUTOWIN_…_V1`, aucun ne garde un bloc `<cmd>`. Fin réelle ci-dessous,
   * copiée (tour 6751c52b). Coupé par la FIN, le compte rendu gardait ce bruit.
   */
  const finReelle = [
    'J’ai traduit l’écran 1 et relu les captures dans les deux thèmes.',
    '',
    '📍 Maintenant',
    'Les fichiers sont modifiés dans `D:\\AutoWinOS` mais pas commités.',
    '',
    '⏳ Reste à faire',
    '- Aucune limite connue pour cet affichage.',
    '',
    'AUTOWIN_BESOIN_V1: suite',
    'AUTOWIN_FIN_V1: proposition « Bulles » implémentée et vérifiée'
  ].join('\n')

  it('le compte rendu retire les lignes techniques invisibles de la réponse du fil', () => {
    const fin = noterFinDeTour(p, 'conv-110', { ok: true, texte: finReelle }, 3000)
    const cr = compteRenduDuLot(fin.plan, fin.lot!, finReelle)
    expect(cr).not.toMatch(/AUTOWIN_/)
    expect(cr).toMatch(/⏳ Reste à faire\n- Aucune limite connue pour cet affichage\.$/)
  })

  it('les lignes techniques ne mangent plus la place du résumé dans une réponse longue', () => {
    // Trois suggestions de suite longues : 1 800 caractères de bruit, plus que la place gardée.
    const suggestions = [1, 2, 3].map(
      (n) => `AUTOWIN_PROMPT_V1: [${90 - n}] /build ${'étape suivante détaillée '.repeat(24)}`
    )
    const reponse = `${'Détail du travail. '.repeat(300)}\n\n${finReelle}\n${suggestions.join('\n')}`
    const fin = noterFinDeTour(p, 'conv-110', { ok: true, texte: reponse }, 3000)
    const cr = compteRenduDuLot(fin.plan, fin.lot!, reponse)
    expect(cr.length).toBeLessThanOrEqual(2000)
    expect(cr).not.toMatch(/AUTOWIN_/)
    expect(cr).toMatch(/⏳ Reste à faire\n- Aucune limite connue pour cet affichage\./)
    expect(cr).toMatch(/suite dans conv-110/)
  })

  it('jumeaux : un marqueur cité dans une phrase ou dans un bloc de code reste dans le compte rendu', () => {
    const reponse = [
      'J’ai corrigé la lecture de `AUTOWIN_FIN_V1` dans le pilote.',
      '```',
      'AUTOWIN_FIN_V1: exemple cité',
      '```',
      'AUTOWIN_FIN_V1: fini'
    ].join('\n')
    const fin = noterFinDeTour(p, 'conv-110', { ok: true, texte: reponse }, 3000)
    const cr = compteRenduDuLot(fin.plan, fin.lot!, reponse)
    expect(cr).toMatch(/lecture de `AUTOWIN_FIN_V1` dans le pilote/)
    expect(cr).toMatch(/```\nAUTOWIN_FIN_V1: exemple cité\n```$/)
  })

  it('une réponse faite SEULEMENT de lignes techniques : le compte rendu se réduit à son en-tête', () => {
    const fin = noterFinDeTour(p, 'conv-110', { ok: true }, 3000)
    const cr = compteRenduDuLot(fin.plan, fin.lot!, 'AUTOWIN_BESOIN_V1: suite\nAUTOWIN_FIN_V1: ok')
    expect(cr).not.toMatch(/Réponse du fil/)
    expect(cr).toMatch(/Lot 1\/3 « Lot 1 » : à recevoir par le chef dans conv-110/)
  })

  it('le réveil du chef se présente comme un message de l’app et porte l’avancement', () => {
    const fin = noterFinDeTour(p, 'conv-110', { ok: true }, 3000)
    const texte = promptDeReveil(fin.plan, [1])
    expect(texte).toMatch(/message de l’app, pas de l’utilisateur/)
    expect(texte).toMatch(/0 fait, 0 en échec, 1 en cours, 1 à faire, 1 à recevoir sur 3/)
    expect(texte).toMatch(/lot 1/i)
  })

  it('le réveil donne au chef chaque lot à recevoir avec son critère, et le geste qui libère la suite', () => {
    const fin = noterFinDeTour(p, 'conv-110', { ok: true }, 3000)
    const texte = promptDeReveil(fin.plan, [1])
    expect(texte).toMatch(
      /À RECEVOIR, leurs dépendants attendent ton geste : lot 1 « Lot 1 » \(fil conv-110\) — critère : le résultat se constate et ses tests passent/
    )
    expect(texte).toMatch(
      /action « valider » \(lot N, preuve : ce que tu as constaté, ecart : ce qui reste sous le but dans son périmètre, ou « aucun »\)/
    )
    expect(texte).toMatch(/action « refuser » \(lot N, motif : ce qui manque/)
    expect(texte).toMatch(/Aucun lot ne reste à recevoir à la fin de ton tour/)
    // « Réponds en une ligne » inviterait à passer : il n'est offert que s'il n'y a rien à recevoir.
    expect(texte).not.toMatch(/Si rien n’est à faire/)
    const recu = promptDeReveil(recevoir(fin.plan, 1), [1])
    expect(recu).not.toMatch(/À RECEVOIR/)
    expect(recu).toMatch(/Si rien n’est à faire, réponds en une ligne/)
  })

  it('le message d’un lot lui donne son critère de réception ; un lot d’avant ce champ n’en parle pas', () => {
    const texte = promptDuLot(p, p.lots[0])
    expect(texte).toMatch(
      /Critère de réception : le résultat se constate et ses tests passent\. .*contrôles automatiques.*Un seul juge/
    )
    const ancien = { ...p.lots[0], critere: undefined }
    expect(promptDuLot(p, ancien)).not.toMatch(/Critère de réception/)
  })

  it('tout lot, pas seulement une correction du juge, sait rendre en écart un chiffre hors d’atteinte', () => {
    const texte = promptDuLot(p, p.lots[0])
    expect(texte).toContain('résiste à deux réglages mesurés')
    expect(texte).toContain('Une mesure longue déjà bonne ne se rejoue pas')
  })
})

describe('plansPourLaListe — le geste « tous » du canal os:plansDeLots (conv-1158)', () => {
  it('rend chef, fil, rang et total de chaque lot ouvert ; un plan sans fil ouvert est omis', () => {
    const lance = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2), lot(3)], parallele: 2 }))
    const sansFil = { ...planAccepte({ lots: [lot(1), lot(2)] }), id: 'plan-2', chef: 'conv-2' }
    expect(plansPourLaListe([lance, sansFil])).toEqual([
      {
        id: 'plan-1',
        chef: 'conv-1',
        titre: 'Plan de 3 lots',
        total: 3,
        actuel: true,
        lots: [
          { rang: 1, fil: 'conv-110' },
          { rang: 2, fil: 'conv-120' }
        ]
      }
    ])
  })

  it('« actuel » suit `planDuFil` : le dernier plan non remplacé du chef, même sans fil ouvert', () => {
    const ancien = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const recent = { ...ancien, id: 'plan-2' }
    expect(plansPourLaListe([ancien, recent]).map((p) => [p.id, p.actuel])).toEqual([
      ['plan-1', false],
      ['plan-2', true]
    ])
    // Un plan neuf sans fil n'est pas rendu, mais c'est lui que montre le chef.
    const neuf = { ...planAccepte({ lots: [lot(1), lot(2)] }), id: 'plan-3' }
    expect(plansPourLaListe([ancien, neuf]).map((p) => [p.id, p.actuel])).toEqual([
      ['plan-1', false]
    ])
    // Un plan remplacé n'est plus montré : celui d'avant le redevient.
    const remplace = { ...neuf, statut: 'remplace' as const }
    expect(plansPourLaListe([ancien, remplace]).map((p) => [p.id, p.actuel])).toEqual([
      ['plan-1', true]
    ])
  })

  it('ne transporte que le titre du plan, ni demande ni titre de lot', () => {
    const [plan] = plansPourLaListe([lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))])
    expect(Object.keys(plan).sort()).toEqual(['actuel', 'chef', 'id', 'lots', 'titre', 'total'])
    expect(Object.keys(plan.lots[0]).sort()).toEqual(['fil', 'rang'])
  })

  it('marque « fait » un lot validé dans le plan : la jauge de la liste suit le plan (plan-c10e0cd5)', () => {
    const lance = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)], parallele: 2 }))
    const unFait = {
      ...lance,
      lots: lance.lots.map((l) => (l.rang === 1 ? { ...l, etat: 'fait' as const } : l))
    }
    expect(plansPourLaListe([unFait])[0].lots.map((l) => [l.rang, l.fait ?? false])).toEqual([
      [1, true],
      [2, false]
    ])
  })

  it('transporte les rangs faits sans fil ouvert dans faitsSansFil pour le plan actuel', () => {
    const lance = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2), lot(3)], parallele: 2 }))
    const closAvecSansFil = {
      ...lance,
      statut: 'termine' as const,
      lots: lance.lots.map((l) => ({ ...l, etat: 'fait' as const }))
    }
    expect(plansPourLaListe([closAvecSansFil])).toEqual([
      {
        id: 'plan-1',
        chef: 'conv-1',
        titre: 'Plan de 3 lots',
        total: 3,
        actuel: true,
        lots: [
          { rang: 1, fil: 'conv-110', fait: true },
          { rang: 2, fil: 'conv-120', fait: true }
        ],
        faitsSansFil: [3]
      }
    ])

    // Un plan entièrement clos sans aucun fil ouvert reste rendu pour peindre la jauge à N/N.
    const toutSansFil = {
      ...planAccepte({ lots: [lot(1), lot(2)] }),
      id: 'plan-2',
      chef: 'conv-2',
      statut: 'termine' as const,
      lots: planAccepte({ lots: [lot(1), lot(2)] }).lots.map((l) => ({
        ...l,
        etat: 'fait' as const
      }))
    }
    expect(plansPourLaListe([toutSansFil])).toEqual([
      {
        id: 'plan-2',
        chef: 'conv-2',
        titre: 'Plan de 2 lots',
        total: 2,
        actuel: true,
        lots: [],
        faitsSansFil: [1, 2]
      }
    ])

    // Un ancien plan ne porte pas faitsSansFil : la jauge ne montre que le plan actuel.
    const recent = { ...lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] })), id: 'plan-3' }
    const [ancienPourListe] = plansPourLaListe([closAvecSansFil, recent])
    expect(ancienPourListe.actuel).toBe(false)
    expect(ancienPourListe.faitsSansFil).toBeUndefined()
  })
})

/*
 * 2026-10-31 — « masque aussi les lots des anciens plans d'un même chef, et rends-les
 * accessibles depuis le bloc de la conv chef » : le geste « anciens » rend au bloc du chef les plans
 * qu'il ne montre pas et dont un lot a un fil, seul chemin vers ces fils depuis qu'ils n'ont plus de
 * ligne dans la liste.
 */
describe('anciensPlansDuChef — le geste « anciens » du canal os:plansDeLots (conv-1394)', () => {
  const avecFils = (id: string, chef = 'conv-1'): PlanDeLots => ({
    ...lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] })),
    id,
    chef
  })

  it('rend les plans du chef qu’il ne montre pas, le plus récent d’abord', () => {
    const plans = [avecFils('plan-a'), avecFils('plan-b'), avecFils('plan-c')]
    expect(anciensPlansDuChef(plans, 'conv-1').map((p) => p.id)).toEqual(['plan-b', 'plan-a'])
  })

  it('un plan neuf sans fil est celui que montre le chef : l’ancien, avec ses fils, est rendu', () => {
    const neuf = { ...planAccepte({ lots: [lot(1), lot(2)] }), id: 'plan-neuf' }
    expect(anciensPlansDuChef([avecFils('plan-a'), neuf], 'conv-1').map((p) => p.id)).toEqual([
      'plan-a'
    ])
  })

  it('un plan remplacé n’est pas montré : ses lots ouverts passent dans les anciens', () => {
    const remplace = { ...avecFils('plan-r'), statut: 'remplace' as const }
    expect(anciensPlansDuChef([avecFils('plan-a'), remplace], 'conv-1').map((p) => p.id)).toEqual([
      'plan-r'
    ])
  })

  it('omet un plan sans aucun fil ouvert, et les plans d’un autre chef', () => {
    const sansFil = { ...planAccepte({ lots: [lot(1), lot(2)] }), id: 'plan-vide' }
    const plans = [sansFil, avecFils('plan-autre', 'conv-2'), avecFils('plan-a')]
    expect(anciensPlansDuChef(plans, 'conv-1')).toEqual([])
  })
})

/*
 * 2026-10-29 — le meilleur des threads de claude.exe dans le plan de lots : contexte
 * commun (brief des « side sessions », refusé sous 80 caractères), décisions partagées (mémoire
 * des « Projects »), fratrie dans le message d'un lot (« Linked sessions now »), modèle par lot,
 * et lots ajoutés à un plan lancé (le coordinateur range une nouvelle demande dans le chantier).
 */
describe('contexte commun et modèle par lot (conv-1284)', () => {
  it('refuse un contexte trop court ou trop long, en disant pourquoi il compte', () => {
    const court = lirePlanDeLots({ contexte: 'traduire', lots: [lot(1), lot(2)] })
    expect(court.ok).toBe(false)
    if (!court.ok) expect(court.erreur).toMatch(/80 au moins.*ne sait rien d’autre/)
    const long = lirePlanDeLots({ contexte: 'x'.repeat(CONTEXTE_MAX + 1), lots: [lot(1), lot(2)] })
    expect(long.ok).toBe(false)
    expect(lu({ contexte: 'x'.repeat(CONTEXTE_MIN), lots: [lot(1), lot(2)] }).plan.contexte).toBe(
      'x'.repeat(CONTEXTE_MIN)
    )
    expect(lirePlanDeLots({ contexte: 42, lots: [lot(1), lot(2)] }).ok).toBe(false)
  })

  it('lit un modèle par lot ; refuse un nom qui n’en est pas un', () => {
    const r = lu({ lots: [{ ...lot(1), modele: 'haiku' }, lot(2)] })
    expect(r.plan.lots[0].modele).toBe('haiku')
    expect(r.plan.lots[1]).not.toHaveProperty('modele')
    for (const modele of ['', 'un modèle', 42, '-x', 'a'.repeat(61)]) {
      const refuse = lirePlanDeLots({ lots: [{ ...lot(1), modele }, lot(2)] })
      expect(refuse.ok, String(modele)).toBe(false)
      if (!refuse.ok) expect(refuse.erreur).toMatch(/lot 1 : modele/)
    }
  })

  it('un plan sans contexte ni modèle garde l’empreinte d’avant ces champs', () => {
    // Formule d'avant, recopiée : un plan déjà sur disque ne doit pas changer de clé.
    const avant = (plan: ReturnType<typeof lu>['plan']): string => {
      const texte = JSON.stringify([
        plan.titre,
        plan.parallele,
        // L'ancien plafond par défaut, 2 tours par lot.
        plan.lots.length * 2,
        plan.lots.map((l) => {
          const base = [l.titre, l.demande, l.fichiers.map((f) => f.toLowerCase())]
          return l.apres.length ? [...base, l.apres] : base
        })
      ])
      let h = 0x811c9dc5
      for (let i = 0; i < texte.length; i++) {
        h ^= texte.charCodeAt(i)
        h = Math.imul(h, 0x01000193) >>> 0
      }
      return h.toString(16).padStart(8, '0')
    }
    const simple = sansCritere(lu({ lots: [lot(1), { ...lot(2), apres: [1] }] }).plan)
    // Un plan sur disque d'avant le 2026-11-20 porte le défaut d'alors : 3 fils en parallèle.
    const surDisque = { ...simple, parallele: 3 }
    expect(empreintePlan(surDisque)).toBe(avant(surDisque))
    // Relu aujourd'hui sans « parallele » (défaut PARALLELE_MAX), le même plan garde cette clé.
    expect(simple.parallele).toBe(PARALLELE_MAX)
    expect(empreintePlan(simple)).toBe(avant(surDisque))
    const avecModele = sansCritere(
      lu({ lots: [lot(1), { ...lot(2), apres: [1], modele: 'sonnet' }] }).plan
    )
    expect(empreintePlan(avecModele)).not.toBe(empreintePlan(simple))
    const avecContexte = sansCritere(
      lu({ contexte: CONTEXTE, lots: [lot(1), { ...lot(2), apres: [1] }] }).plan
    )
    expect(empreintePlan(avecContexte)).not.toBe(empreintePlan(simple))
  })
})

describe('promptDuLot — ce que sait le fil d’un lot (conv-1284)', () => {
  it('porte le contexte, les décisions, les autres lots et la règle de la question au chef', () => {
    let plan = lancerCeQuiPart(
      planAccepte({
        contexte: CONTEXTE,
        parallele: 2,
        lots: [lot(1), lot(2), lot(3, ['src/commun.ts'])]
      })
    )
    const note = noterDecision(plan, 'les clés suivent le nom du fichier', 'lot 1', 3000)
    if (!note.ok) throw new Error(note.erreur)
    plan = note.plan
    const texte = promptDuLot(plan, plan.lots[2])
    expect(texte.startsWith("/build traduis l'écran 3")).toBe(true)
    expect(texte).toContain(`Contexte commun du plan (le même pour tous les lots) :\n${CONTEXTE}`)
    expect(texte).toContain('- les clés suivent le nom du fichier (lot 1)')
    expect(texte).toContain(
      '- lot 1 « Lot 1 » : en cours, fil conv-110 — fichiers : src/ecran-1.tsx'
    )
    expect(texte).toContain('- lot 2 « Lot 2 » : en cours, fil conv-120')
    expect(texte).not.toContain('- lot 3 «')
    expect(texte).toMatch(/UNE question courte avec ecrire_a_un_fil \(destinataire conv-1\)/)
    expect(texte).toContain('« ⛔ Bloqué : j’attends la réponse du chef »')
    // 2026-10-29 : la réponse du chef arrive en ordre, les décisions par message.
    expect(texte).toContain('sa réponse arrivera comme un ordre qui relance ce fil')
    expect(texte).toContain('les lots en cours la reçoivent par message')
    expect(texte).toMatch(/action « noter »/)
    // Le message reste reconnu comme composé par le plan (garde des deux lectures).
    expect(estUnMessageDuPlan(texte)).toBe(true)
  })

  it('jumeau : sans contexte ni décision, aucune rubrique vide', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const texte = promptDuLot(plan, plan.lots[0])
    expect(texte).not.toMatch(/Contexte commun/)
    expect(texte).not.toMatch(/Décisions prises en route/)
    expect(estUnMessageDuPlan(texte)).toBe(true)
  })

  it('lotSelonSaDemande relit le rang, le total et le chef dans la demande d’un lot, rien ailleurs', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    expect(lotSelonSaDemande(promptDuLot(plan, plan.lots[1]))).toEqual({
      rang: 2,
      total: 2,
      chef: plan.chef,
      plan: plan.id
    })
    expect(lotSelonSaDemande('Lot 2 sur 2 : un texte tapé à la main')).toBeNull()
    expect(lotSelonSaDemande('')).toBeNull()
  })

  it('issueSelonLaReponse lit la dernière réponse d’un lot comme le plan la note', () => {
    const reponses = {
      fini: '✅ Workflow terminé · statut succeeded · coût 4,96 $\n\nAUTOWIN_BESOIN_V1: suite',
      bloque: 'J’ai essayé deux fois.\n\n⛔ Bloqué : la base de test refuse la connexion.',
      question: `Faut-il garder l’ancien écran ?\n\n${MARQUEUR_ATTENTE_CHEF}`
    }
    expect(issueSelonLaReponse(reponses.fini)).toBe('a-recevoir')
    expect(issueSelonLaReponse(reponses.bloque)).toBe('echec')
    expect(issueSelonLaReponse(reponses.question)).toBe('attend-chef')
    // Un `orchestrate` raté : le tour de chat répond son seul message d'échec, tel que l'écrit l'issue.
    const echec = formatOrchestrationOutcome(false, undefined, 'Phase build — aucun modèle')
    expect(issueSelonLaReponse(echec)).toBe('echec')
    // Même verdict que la fin de tour du plan sur la même réponse.
    for (const texte of Object.values(reponses)) {
      const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
      const fil = plan.lots[0].fil ?? ''
      const note = noterFinDeTour(plan, fil, { ok: true, texte }, 1).lot?.etat
      expect(issueSelonLaReponse(texte)).toBe(note)
    }
  })

  /*
   * 2026-10-29, demande de l'utilisateur : un lot qui a posé sa question au chef
   * « attend le chef » — un état à part. Noté « échec » jusque-là, il passait pour un lot cassé
   * (bilan du chef dans le test réel : « il attendait seulement, il n'avait pas échoué »).
   */
  it('une question bloque la relance simple et réserve la reprise à la réponse du chef', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const fin = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: 'J’ai posé ma question.\n\n⛔ Bloqué : j’attends la réponse du chef' },
      4000
    )
    expect(fin.lot?.etat).toBe('attend-chef')
    expect(fin.lot?.raison).toMatch(/question posée au chef/)
    expect(libelleEtat('attend-chef')).toBe('attend le chef')
    expect(bilanDuPlan(fin.plan)).toMatchObject({ echecs: 0, attendChef: 1 })
    expect(bilanDuPlan(fin.plan).texte).toMatch(
      /0 en échec, 1 en cours, 0 à faire, 1 attend le chef sur 2/
    )
    expect(relancerLot(fin.plan, 1).ok).toBe(false)
    expect(reprendreLotEnAttente(fin.plan, 1).ok).toBe(true)
    expect(promptDeReveil(fin.plan, [1])).toContain('si la réponse permet de reprendre')
    // Apostrophe droite tolérée : le marqueur est réécrit à la main par l'agent.
    const droite = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: "⛔ Bloqué : j'attends la réponse du chef" },
      4000
    )
    expect(droite.lot?.etat).toBe('attend-chef')
  })

  it('un plan dont un lot attend le chef ne se termine pas ; il ne passe pas « bloqué » non plus', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const attente = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: '⛔ Bloqué : j’attends la réponse du chef' },
      4000
    ).plan
    const fin = noterFinDeTour(attente, 'conv-120', { ok: true }, 4001).plan
    expect(fin.statut).toBe('en-cours')
    expect(fin.raison).toMatch(/le lot 1 attend la réponse du chef/)
    // Le lot repart (réponse du chef) : la raison s'efface, et sa fin termine le plan.
    const relance = reprendreLotEnAttente(fin, 1)
    if (!relance.ok) throw new Error(relance.erreur)
    expect(relance.plan.raison).toBeUndefined()
    const repart = marquerLance(relance.plan, 1, 'conv-110', 4002)
    const rendus = noterFinDeTour(repart, 'conv-110', { ok: true }, 4002).plan
    expect(recevoir(rendus, 1, 2)).toMatchObject({
      statut: 'en-cours',
      raison: expect.stringMatching(/jugement final en attente/i)
    })
    // Un lot qui en attend un autre en attente reste à faire, sans « bloqué ».
    const chaine = lancerCeQuiPart(planAccepte({ lots: [lot(1), { ...lot(2), apres: [1] }] }))
    const enAttente = noterFinDeTour(
      chaine,
      'conv-110',
      { ok: true, texte: '⛔ Bloqué : j’attends la réponse du chef' },
      4000
    ).plan
    expect(enAttente.statut).toBe('en-cours')
    expect(enAttente.lots[1].etat).toBe('a-faire')
  })

  // Rien ne tournait, rien n'est interrompu — le plan attend toujours le chef, dont la
  // réponse (un ordre) doit pouvoir relancer le lot sans clic « Reprendre ».
  it('redémarrage pendant que le plan attend le chef : le plan reste en cours, l’ordre relance', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    let p = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: '⛔ Bloqué : j’attends la réponse du chef' },
      4000
    ).plan
    p = noterFinDeTour(p, 'conv-120', { ok: true }, 4001).plan
    const apres = interrompreAuDemarrage(p)
    expect(apres).toBe(p)
    expect(relancerLot(apres, 1).ok).toBe(false)
    expect(reprendreLotEnAttente(apres, 1).ok).toBe(true)
    // Jumeau : un lot qui tournait au moment du redémarrage interrompt toujours le plan.
    const enCours = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: '⛔ Bloqué : j’attends la réponse du chef' },
      4000
    ).plan
    expect(interrompreAuDemarrage(enCours).statut).toBe('interrompu')
  })

  it('au-delà de l’ancien plafond, le lot qui attend le chef garde le plan en cours, et l’ordre le reprend', () => {
    // Le cas de plan-9691af36 : arrêté au plafond quand le lot 1 attendait la réponse du chef.
    const p = apresLAncienPlafond(lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] })))
    const q = noterFinDeTour(p, 'conv-110', { ok: true, texte: MARQUEUR_ATTENTE_CHEF }, 4000)
    const fin = noterFinDeTour(
      q.plan,
      'conv-120',
      { ok: true, orchestrationReussie: true },
      4001
    ).plan
    expect(fin.statut).toBe('en-cours')
    expect(fin.raison).toBe('le lot 1 attend la réponse du chef.')
    expect(promptDeReveil(fin, [1])).not.toMatch(/épuisé ses tours/)
    expect(reprendreLotEnAttente(fin, 1).ok).toBe(true)
  })

  it('jumeau : un blocage qui n’attend pas le chef reste un échec', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const fin = noterFinDeTour(
      plan,
      'conv-110',
      { ok: true, texte: '⛔ Bloqué : le build reste rouge, 3 tests en échec' },
      4000
    )
    expect(fin.lot?.etat).toBe('echec')
  })
})

describe('noterDecision — la mémoire partagée du plan (conv-1284)', () => {
  const plan = (): PlanDeLots => planAccepte({ lots: [lot(1), lot(2)] })

  it('note, dédoublonne sans casse, borne la longueur et le nombre', () => {
    const r = noterDecision(plan(), '  le port   reste 5173 ', 'chef', 10)
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.decisions).toEqual([{ texte: 'le port reste 5173', de: 'chef', le: 10 }])
    expect(noterDecision(r.plan, 'LE PORT RESTE 5173', 'lot 2', 11)).toMatchObject({
      ok: true,
      deja: true
    })
    expect(noterDecision(plan(), '', 'chef', 1).ok).toBe(false)
    expect(noterDecision(plan(), 42, 'chef', 1).ok).toBe(false)
    // La décision réelle du 13/11, qui a fait créer une copie à la racine du disque par chaque lot.
    const copieEnDouble = noterDecision(
      plan(),
      'Chaque lot travaille dans SA copie (git worktree add D:\\Projet-lot<N> main), y commite, puis intègre sur main.',
      'chef',
      1
    )
    expect(copieEnDouble.ok).toBe(false)
    if (!copieEnDouble.ok) expect(copieEnDouble.erreur).toMatch(/déjà dans sa propre copie/)
    // La plus longue des décisions réellement refusées quand la limite était à 300.
    expect(noterDecision(plan(), 'x'.repeat(341), 'chef', 1).ok).toBe(true)
    expect(noterDecision(plan(), 'x'.repeat(DECISION_MAX + 1), 'chef', 1).ok).toBe(false)
    let p = plan()
    for (let i = 0; i < DECISIONS_MAX; i++) {
      const n = noterDecision(p, `décision ${i}`, 'chef', i)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }
    expect(noterDecision(p, 'une de plus', 'chef', 99).ok).toBe(false)
  })

  /*
   * PLAN PLEIN (conv-2205) : six décisions du chef de plan-676a4b19 refusées après la 30e (« 30
   * décisions déjà notées »), dont la tâche des tuiles de l'accueil pour le lot 18. Le plafond
   * borne ce que chaque lot reçoit dans sa demande : le chef y fait place en remplaçant une
   * décision périmée, au lieu de perdre la nouvelle.
   */
  it('plan plein : le chef remplace une décision périmée par la nouvelle ; le refus les numérote', () => {
    let p = plan()
    for (let i = 1; i <= DECISIONS_MAX; i++) {
      const n = noterDecision(p, `décision ${i}`, 'chef', i)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }
    const plein = noterDecision(p, 'tuiles de l’accueil au lot 18', 'chef', 99)
    expect(plein.ok).toBe(false)
    if (!plein.ok) {
      expect(plein.erreur).toMatch(/remplace/)
      expect(plein.erreur).toMatch(/3\. décision 3/)
    }
    const r = noterDecision(p, 'tuiles de l’accueil au lot 18', 'chef', 99, 3)
    if (!r.ok) throw new Error(r.erreur)
    const textes = (r.plan.decisions ?? []).map((d) => d.texte)
    expect(textes).toHaveLength(DECISIONS_MAX)
    expect(textes).not.toContain('décision 3')
    expect(textes.at(-1)).toBe('tuiles de l’accueil au lot 18')
  })

  // Entrées qui doivent faire échouer ce test si la correction était fausse :
  // - 31e décision sans `remplace` quand le lot 1 est « fait » avec deux décisions (le: 4 et le: 5)
  //   et que des décisions plus anciennes viennent du chef (le: 1) ou de lots ouverts (lot 2 en-cours,
  //   lot 3 à recevoir) : doit évincer « décision lot clos ancienne » (le: 4), jamais le chef, jamais
  //   un lot ouvert, jamais la plus récente du lot clos ;
  // - 33e décision quand plus aucune décision de lot « fait » ne reste : doit refuser.
  it('plan plein sans remplace : évince la plus ancienne décision d’un lot clos (fait), puis refuse si aucune n’est libérable', () => {
    let p = planAccepte({ lots: [lot(1), lot(2), lot(3)] })
    p = {
      ...p,
      lots: p.lots.map((l) =>
        l.rang === 1
          ? { ...l, etat: 'fait' as const }
          : l.rang === 2
            ? { ...l, etat: 'en-cours' as const }
            : { ...l, etat: 'a-recevoir' as const }
      )
    }
    const initiales: Array<[string, string, number]> = [
      ['décision chef 1', 'chef', 1],
      ['décision lot ouvert 2', 'lot 2', 2],
      ['décision lot à recevoir 3', 'lot 3', 3],
      ['décision lot clos ancienne', 'lot 1', 4],
      ['décision lot clos récente', 'lot 1', 5]
    ]
    for (let i = 6; i <= DECISIONS_MAX; i++) initiales.push([`décision chef ${i}`, 'chef', i])
    for (const [texte, de, le] of initiales) {
      const n = noterDecision(p, texte, de, le)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }

    // 31e décision sans remplace : évince la plus ancienne du lot clos (le: 4).
    const r31 = noterDecision(p, 'décision 31', 'chef', 100)
    expect(r31.ok).toBe(true)
    if (!r31.ok) throw new Error(r31.erreur)
    expect(r31.remplacee).toBe('décision lot clos ancienne')
    const textes31 = (r31.plan.decisions ?? []).map((d) => d.texte)
    expect(textes31).toHaveLength(DECISIONS_MAX)
    expect(textes31).not.toContain('décision lot clos ancienne')
    expect(textes31).toContain('décision chef 1')
    expect(textes31).toContain('décision lot ouvert 2')
    expect(textes31).toContain('décision lot à recevoir 3')
    expect(textes31).toContain('décision lot clos récente')
    expect(textes31.at(-1)).toBe('décision 31')

    // 32e décision notée par un lot ouvert sans remplace : évince la seconde du lot clos (le: 5).
    const r32 = noterDecision(r31.plan, 'décision 32', 'lot 2', 101)
    expect(r32.ok).toBe(true)
    if (!r32.ok) throw new Error(r32.erreur)
    expect(r32.remplacee).toBe('décision lot clos récente')
    expect(r32.plan.decisions).toHaveLength(DECISIONS_MAX)

    // Jumeau refusé : plus aucune décision de lot clos n'est libérable → refus avec remplace.
    const r33 = noterDecision(r32.plan, 'décision 33', 'chef', 102)
    expect(r33.ok).toBe(false)
    if (!r33.ok) expect(r33.erreur).toMatch(/remplace/)
  })

  /*
   * UNE NOTE ADRESSÉE À UN LOT QUI N'EST PAS PARTI N'EST PAS PÉRIMÉE. Vécu le 2026-12-16 : trois notes de lots
   * finis, écrites POUR les lots 12 et 14 encore à faire, ont été évincées par les notes suivantes ; ces lots
   * ne les auraient jamais reçues. Le plan gardait pourtant « Lot 3 à corriger », lot 3 fini depuis la veille.
   */
  it('plan plein : part la note dont les destinataires ont fini, jamais celle d’un lot encore à faire', () => {
    const etats = ['fait', 'fait', 'a-faire', 'a-faire'] as const
    const base = planAccepte({ lots: [lot(1), lot(2), lot(3), lot(4)] })
    let p: typeof base = { ...base, lots: base.lots.map((l, i) => ({ ...l, etat: etats[i] })) }
    const notes: Array<[string, string]> = [
      ['Lots 2 et 4 — garder la protection', 'lot 1'],
      ['Lots 2 à 4 — garder les droits', 'lot 2'],
      ['Tous les lots — jouer le contrôle', 'lot 1'],
      ['Lot 2 à corriger — ligne 38', 'chef'],
      ['Lots 1, 2 — nom retenu', 'lot 2']
    ]
    for (let i = notes.length; i < DECISIONS_MAX; i++) notes.push([`décision chef ${i}`, 'chef'])
    const noter = (texte: string, le: number): string | undefined => {
      const n = noterDecision(p, texte, 'lot 3', le)
      if (!n.ok) return undefined
      p = n.plan
      return n.remplacee
    }
    notes.forEach(([texte, de], i) => {
      const n = noterDecision(p, texte, de, i)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    })
    expect(noter('nouvelle 1', 100)).toBe('Lot 2 à corriger — ligne 38')
    expect(noter('nouvelle 2', 101)).toBe('Lots 1, 2 — nom retenu')
    // Toutes celles qui restent servent encore : le refus vaut mieux qu'une perte muette.
    expect(noter('nouvelle 3', 102)).toBeUndefined()
    expect((p.decisions ?? []).map((d) => d.texte)).toEqual(
      expect.arrayContaining(notes.slice(0, 3).map(([texte]) => texte))
    )
  })

  it('sous le plafond : aucune éviction même si un lot est déjà clos (fait)', () => {
    let p = planAccepte({ lots: [lot(1), lot(2)] })
    p = { ...p, lots: p.lots.map((l) => (l.rang === 1 ? { ...l, etat: 'fait' as const } : l)) }
    const n1 = noterDecision(p, 'décision lot clos', 'lot 1', 1)
    if (!n1.ok) throw new Error(n1.erreur)
    p = n1.plan
    for (let i = 2; i < DECISIONS_MAX; i++) {
      const n = noterDecision(p, `décision ${i}`, 'chef', i)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }
    const r30 = noterDecision(p, 'décision 30', 'chef', 30)
    expect(r30.ok).toBe(true)
    if (!r30.ok) throw new Error(r30.erreur)
    expect(r30.remplacee).toBeUndefined()
    expect(r30.plan.decisions).toHaveLength(DECISIONS_MAX)
    expect((r30.plan.decisions ?? []).map((d) => d.texte)).toContain('décision lot clos')
  })

  it('remplacer : réservé au chef, numéro existant exigé', () => {
    let p = plan()
    for (let i = 1; i <= 3; i++) {
      const n = noterDecision(p, `décision ${i}`, 'chef', i)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }
    const parUnLot = noterDecision(p, 'autre', 'lot 2', 9, 1)
    expect(parUnLot.ok).toBe(false)
    if (!parUnLot.ok) expect(parUnLot.erreur).toMatch(/seul le chef/)
    for (const mauvais of [0, 4, 1.5, '2'])
      expect(noterDecision(p, 'autre', 'chef', 9, mauvais).ok).toBe(false)
  })

  it('refuse un plan écarté (refusé, remplacé) ; accepte un plan fini', () => {
    expect(noterDecision({ ...plan(), statut: 'remplace' }, 'x', 'chef', 1).ok).toBe(false)
    expect(noterDecision({ ...plan(), statut: 'refuse' }, 'x', 'chef', 1).ok).toBe(false)
    expect(noterDecision({ ...plan(), statut: 'termine' }, 'x', 'chef', 1).ok).toBe(true)
  })

  it('le réveil du chef montre les décisions des LOTS, pas les siennes', () => {
    let p = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    for (const [texte, de] of [
      ['nom retenu : carte-du-plan.ts', 'lot 2'],
      ['on garde le port 5173', 'chef']
    ]) {
      const n = noterDecision(p, texte, de, 1)
      if (!n.ok) throw new Error(n.erreur)
      p = n.plan
    }
    const reveil = promptDeReveil(p, [1])
    expect(reveil).toContain(
      'Décisions notées par les lots : « nom retenu : carte-du-plan.ts » (lot 2).'
    )
    expect(reveil).not.toContain('port 5173')
    expect(reveil).toMatch(/action « ajouter »/)
    // La réponse à un lot bloqué part en ordre, sans « relancer » en plus.
    expect(reveil).toMatch(/réponds-lui avec ecrire_a_un_fil, nature « ordre »/)
    expect(reveil).toContain('ne le relance pas en plus')
  })

  /*
   * Un remake de jeu en 18 lots (2026-11-13) : à chaque réveil, le chef jugeait le lot contre sa
   * seule demande (tests verts, écran « rien n'est coupé, tout se lit ») et concluait « il est bon,
   * rien à faire de ton côté ». Le but du plan n'apparaissait dans aucun réveil ; le jeu refait est
   * sorti moins riche que l'original, et l'utilisateur ne l'a vu qu'à la fin.
   */
  it('le réveil remet le but du plan sous les yeux du chef et lui fait dire tout de suite un écart', () => {
    const p = lancerCeQuiPart({
      ...planAccepte({ lots: [lot(1), lot(2)] }),
      contexte:
        "But : refaire le jeu de cartes de zéro, au niveau des meilleurs jeux et au moins aussi beau que l'ancien.\nDécisions :\n- l'ancien jeu reste en lecture seule."
    })
    const reveil = promptDeReveil(p, [1])
    expect(reveil).toContain(
      "But du plan : refaire le jeu de cartes de zéro, au niveau des meilleurs jeux et au moins aussi beau que l'ancien."
    )
    expect(reveil).not.toContain('Décisions :\n- l')
    expect(reveil).toMatch(
      /mesure-le contre le but du plan, pas seulement contre la demande du lot/
    )
    expect(reveil).toMatch(/compare au même écran de l’original/)
    expect(reveil).toMatch(/un résultat sous ce but se dit à l’utilisateur dès ce tour/)
    expect(reveil).toMatch(/« rien à faire de ton côté » ne s’écrit que si le but est tenu/)
  })

  it('passé le premier tiers des lots, le réveil fait chercher un résultat déjà jugeable', () => {
    const six = planAccepte({ lots: [1, 2, 3, 4, 5, 6].map((n) => lot(n)) })
    const avec = (faits: number): PlanDeLots => ({
      ...six,
      lots: six.lots.map((l) => (l.rang <= faits ? { ...l, etat: 'fait' as const } : l))
    })
    expect(promptDeReveil(avec(1), [1])).not.toMatch(/premier tiers du plan est passé/)
    const reveil = promptDeReveil(avec(2), [2])
    expect(reveil).toMatch(/premier tiers du plan est passé/)
    expect(reveil).toMatch(/c’est le découpage qui repousse le contrôle/)
  })

  it('sans contexte, le but est le titre ; un but trop long est coupé', () => {
    expect(butDuPlan({ ...plan(), contexte: undefined, titre: 'Traduire le guide' })).toBe(
      'Traduire le guide'
    )
    const long = butDuPlan({ ...plan(), contexte: `But : ${'x'.repeat(900)}\nsuite` })
    expect(long.length).toBe(400)
    expect(long.endsWith('…')).toBe(true)
  })
})

describe('ajouterLots — un plan lancé grandit au lieu d’en exiger un second (conv-1284)', () => {
  it('ajoute à la suite, « apres » peut viser un lot déjà là', () => {
    const plan = lancerCeQuiPart(planAccepte({ parallele: 1, lots: [lot(1), lot(2)] }))
    const r = ajouterLots(plan, { lots: [{ ...lot(3), apres: [1], modele: 'haiku' }, lot(4)] })
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.lots.map((l) => [l.rang, l.etat, l.apres])).toEqual([
      [1, 'en-cours', []],
      [2, 'a-faire', []],
      [3, 'a-faire', [1]],
      [4, 'a-faire', []]
    ])
    expect(r.plan.lots[2].modele).toBe('haiku')
    expect(r.plan.statut).toBe('en-cours')
  })

  /*
   * Dogfood du 13/11 : à la réception du lot 1, le chef ajoute un lot qui doit passer AVANT la note
   * finale (lot 6, pas encore partie). Sans « avant », la note partait sans lui.
   */
  it('« avant » : un lot pas encore parti attend le lot ajouté, et ne part qu’à sa réception', () => {
    // Lot 3 = la note, qui attend 1 et 2 ; le lot 1 tourne, le 2 aussi.
    let plan = lancerCeQuiPart(
      planAccepte({ parallele: 2, lots: [lot(1), lot(2), { ...lot(3), apres: [1, 2] }] })
    )
    const r = ajouterLots(plan, { lots: [{ ...lot(4), apres: [1], avant: [3] }] })
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.lots.map((l) => [l.rang, l.apres])).toEqual([
      [1, []],
      [2, []],
      [3, [1, 2, 4]],
      [4, [1]]
    ])
    plan = r.plan
    for (const fil of ['conv-110', 'conv-120'])
      plan = noterFinDeTour(plan, fil, { ok: true }, 5).plan
    plan = recevoir(plan, 1, 2)
    // La note attend le lot ajouté ; lui part.
    expect(lotsAPartir(plan)).toEqual([4])
    plan = recevoir(noterFinDeTour(lancerCeQuiPart(plan), 'conv-140', { ok: true }, 6).plan, 4)
    expect(lotsAPartir(plan)).toEqual([3])
  })

  it('« avant » refusé : lot déjà parti, lot inconnu, cycle, et au dépôt (où « apres » suffit)', () => {
    const plan = lancerCeQuiPart(
      planAccepte({ parallele: 1, lots: [lot(1), lot(2), { ...lot(3), apres: [2] }] })
    )
    const parti = ajouterLots(plan, [{ ...lot(4), avant: [1] }])
    expect(parti.ok).toBe(false)
    if (!parti.ok) expect(parti.erreur).toMatch(/le lot 1 est en cours : il est déjà parti/)
    const inconnu = ajouterLots(plan, [{ ...lot(4), avant: [9] }])
    expect(inconnu.ok).toBe(false)
    if (!inconnu.ok) expect(inconnu.erreur).toMatch(/le lot 9 n’est pas déjà dans le plan/)
    const cycle = ajouterLots(plan, [{ ...lot(4), apres: [3], avant: [2] }])
    expect(cycle.ok).toBe(false)
    if (!cycle.ok) expect(cycle.erreur).toMatch(/cycle/)
    const mauvais = ajouterLots(plan, [{ ...lot(4), avant: '3' }])
    expect(mauvais.ok).toBe(false)
    const depot = lirePlanDeLots({ lots: [lot(1), { ...lot(2), avant: [1] }] })
    expect(depot.ok).toBe(false)
    if (!depot.ok) expect(depot.erreur).toMatch(/lot 2 : « avant » ne sert qu’à l’ajout/)
  })

  it('un plan terminé repart avec les lots ajoutés ; accepte aussi une liste nue en JSON texte', () => {
    let plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    plan = noterFinDeTour(plan, 'conv-110', { ok: true }, 5).plan
    plan = recevoir(noterFinDeTour(plan, 'conv-120', { ok: true }, 6).plan, 1, 2)
    expect(plan.statut).toBe('en-cours')
    plan = statutApresLancements({
      ...plan,
      jugementFinal: { etat: 'accepte', detail: 'Plan conforme.' }
    })
    expect(plan.statut).toBe('termine')
    const r = ajouterLots(plan, JSON.stringify([lot(3)]))
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.jugementFinal).toBeUndefined()
    expect(r.plan.statut).toBe('en-cours')
    expect(lotsAPartir(r.plan)).toEqual([3])
  })

  it('refuse : plan suspendu ou arrêté, cycle, rang inconnu, trop de lots, rien à ajouter', () => {
    const plan = lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] }))
    const suspendu = ajouterLots({ ...plan, statut: 'suspendu-quota' }, [lot(3)])
    expect(suspendu.ok).toBe(false)
    if (!suspendu.ok) expect(suspendu.erreur).toMatch(/Reprendre/)
    expect(ajouterLots({ ...plan, statut: 'arrete' }, [lot(3)]).ok).toBe(false)
    const cycle = ajouterLots(plan, [
      { ...lot(3), apres: [4] },
      { ...lot(4), apres: [3] }
    ])
    expect(cycle.ok).toBe(false)
    if (!cycle.ok) expect(cycle.erreur).toMatch(/cycle/)
    const inconnu = ajouterLots(plan, [{ ...lot(3), apres: [9] }])
    expect(inconnu.ok).toBe(false)
    if (!inconnu.ok) expect(inconnu.erreur).toMatch(/lot 3 : apres — le lot 9 n’existe pas/)
    const trop = ajouterLots(
      plan,
      Array.from({ length: LOTS_MAX - 1 }, (_, i) => lot(i + 3))
    )
    expect(trop.ok).toBe(false)
    expect(ajouterLots(plan, []).ok).toBe(false)
    expect(ajouterLots(plan, { lots: 'non' }).ok).toBe(false)
  })

  /*
   * PLAN PLEIN (conv-2205, plan-676a4b19 de conv-2153) : 20 lots dont 18 reçus ; le chef a voulu
   * ajouter quatre fois le travail qui manquait au but (tuiles de l'accueil, écrans faits main en
   * démonstration…) et l'ajout était refusé sur le TOTAL (« 21 lots au total : 20 au plus »). Le
   * plafond protège les comptes rendus par heure, que seuls les lots encore ouverts envoient.
   */
  it('plan plein : les lots déjà reçus ne comptent plus, le travail manquant s’ajoute', () => {
    const vingt = Array.from({ length: LOTS_MAX }, (_, i) => lot(i + 1))
    let plan = lancerCeQuiPart(planAccepte({ lots: vingt }))
    for (let rang = 1; rang <= 18; rang++)
      plan = noterFinDeTour(plan, `conv-1${rang}0`, { ok: true }, 5).plan
    plan = recevoir(plan, ...Array.from({ length: 18 }, (_, i) => i + 1))
    const r = ajouterLots(plan, [lot(21)])
    if (!r.ok) throw new Error(r.erreur)
    expect(r.plan.lots.length).toBe(LOTS_MAX + 1)
    expect(r.plan.lots.at(-1)).toMatchObject({ rang: 21, etat: 'a-faire' })
    expect(lotsAPartir(r.plan)).toEqual([21])
  })

  it('plan plein : refusé quand les lots encore OUVERTS dépassent le plafond, et le refus le dit', () => {
    const vingt = Array.from({ length: LOTS_MAX }, (_, i) => lot(i + 1))
    const plan = lancerCeQuiPart(planAccepte({ lots: vingt }))
    const r = ajouterLots(plan, [lot(21)])
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toMatch(/20 lots encore ouverts.*reçois d’abord/)
  })

  it('un lot ajouté qui annonce le fichier d’un lot vivant : averti, et jamais en même temps', () => {
    const plan = lancerCeQuiPart(planAccepte({ parallele: 3, lots: [lot(1), lot(2)] }))
    const r = ajouterLots(plan, [lot(3, ['src/ecran-1.tsx'])])
    if (!r.ok) throw new Error(r.erreur)
    expect(r.avertissements.join(' ')).toMatch(/lot 3 annonce un fichier du lot 1/)
    expect(lotsAPartir(r.plan)).toEqual([])
  })
})

/*
 * PLUS DE PLAFOND DE TOURS (2026-12-19). Un plan écrit avant, sur ce poste ou dans un paquet venu
 * d'un poste pas encore à jour, porte encore l'ancien plafond ; `estPlanLisible` ne connaît plus le
 * statut « plafond atteint ».
 */
describe('planSansPlafond — un plan écrit avec l’ancien plafond de tours', () => {
  const ecrit = (plan: PlanDeLots, ancien: Record<string, unknown>): Record<string, unknown> => ({
    ...plan,
    ...ancien
  })

  it('les champs du plafond disparaissent, le plan reste lisible et garde ses tours lancés', () => {
    const plan = apresLAncienPlafond(lancerCeQuiPart(planAccepte({ lots: [lot(1), lot(2)] })))
    const relu = planSansPlafond(ecrit(plan, { plafondTours: 4, toursAccordes: 1 }))
    expect(estPlanLisible(relu)).toBe(true)
    expect(relu).toEqual(plan)
  })

  it('un plan arrêté au plafond passe « arrêté », et « Reprendre » relance ses lots', () => {
    const plan = { ...planAccepte({ lots: [lot(1), lot(2)] }), toursLances: 4 }
    const ancien = ecrit(plan, {
      plafondTours: 4,
      statut: 'plafond-atteint',
      raison: 'plafond de 4 tours atteint : 2 lots restants.'
    })
    // Refusé tel quel : sans la conversion, le plan serait sauté en silence au chargement.
    expect(estPlanLisible(ancien)).toBe(false)
    const relu = planSansPlafond(ancien)
    if (!estPlanLisible(relu)) throw new Error('plan converti illisible')
    expect(relu).toMatchObject({ statut: 'arrete', raison: RAISON_ANCIEN_PLAFOND, toursLances: 4 })
    const repris = reprendrePlan(relu)
    if (!repris.ok) throw new Error(repris.erreur)
    expect(repris.plan.statut).toBe('en-cours')
    expect(lotsAPartir(repris.plan)).toEqual([1, 2])
  })

  it('jumeau : un autre statut reste tel quel ; une entrée abîmée reste refusée', () => {
    const plan = planAccepte({ lots: [lot(1), lot(2)] })
    expect(planSansPlafond(ecrit(plan, { plafondTours: 4 }))).toEqual(plan)
    for (const abime of [null, 'plan', [plan]])
      expect(estPlanLisible(planSansPlafond(abime))).toBe(false)
  })
})

describe('plan dont plus rien ne repart seul — bloqué, plus « plafond atteint »', () => {
  /** Lot 1 interrompu (son agent est mort au redémarrage) ou à faire, lot 2 fait. */
  const planDeDeux = (etat1: 'interrompu' | 'a-faire'): PlanDeLots => {
    const plan = planAccepte({ lots: [lot(1), lot(2)] })
    return {
      ...plan,
      lots: [
        { ...plan.lots[0], etat: etat1, fil: 'conv-110' },
        { ...plan.lots[1], etat: 'fait', fil: 'conv-120' }
      ]
    }
  }

  it('un lot interrompu qu’aucun lot n’attend : plan bloqué, le chef peut le relancer', () => {
    const p = statutApresLancements(planDeDeux('interrompu'))
    expect(p.statut).toBe('bloque')
    expect(p.raison).toBe(
      'le lot 1 ne repart pas seul : relance avec plan_de_lots (action « relancer »), ou clos le plan.'
    )
    expect(relancerLot(p, 1).ok).toBe(true)
  })

  it('jumeau : un lot à faire et libre garde le plan en cours, il part au prochain passage', () => {
    const p = statutApresLancements(planDeDeux('a-faire'))
    expect(p.statut).toBe('en-cours')
    expect(lotsAPartir(p)).toEqual([1])
  })
})
