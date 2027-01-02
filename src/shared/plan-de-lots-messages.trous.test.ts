import { describe, expect, it } from 'vitest'
import type { EtatDuLot, LotDuPlan, PlanDeLots } from './plan-de-lots-contrats'
import { COMPTE_RENDU_MAX, normaliserChemin } from './plan-de-lots-contrats'
import {
  consigneDesVoisins,
  fichiersCommuns,
  refusDAttenteSansMotif
} from './plan-de-lots-enchainement'
import { consigneDuTravailGarde, travailGardeDuFil } from './plan-de-lots-travail-garde'
import {
  bilanDuPlan,
  compteRenduDuLot,
  detailDeCloture,
  detailDeDecision,
  detailDeValidation,
  detailDesAjouts,
  detailDuRefus,
  estUnMessageDuPlan,
  etatPourOutil,
  lotSelonSaDemande,
  messageDeDecision,
  messageDeDemandeDeCommit,
  promptDeLenteur,
  promptDeReveil,
  promptDuLot,
  raisonDuTableau,
  reponseOutil,
  suiteDeLOrdreAuLot,
  tableauTexte
} from './plan-de-lots-messages'

const lot = (rang: number, champs: Partial<LotDuPlan> = {}): LotDuPlan => ({
  rang,
  titre: `Lot ${rang}`,
  demande: `/build faire ${rang}`,
  fichiers: [],
  etat: 'a-faire',
  ...champs
})
const plan = (lots: LotDuPlan[], champs: Partial<PlanDeLots> = {}): PlanDeLots => ({
  id: 'plan-1',
  chef: 'conv-1',
  cle: 'k',
  titre: 'Refonte',
  parallele: 3,
  toursLances: 2,
  statut: 'en-cours',
  avertissements: [],
  creeLe: 0,
  lots,
  ...champs
})
const HEURE = 3_600_000

describe('ce que l’app contrôle à l’entrée est dit au lot', () => {
  const regle = 'l’app joue elle-même les tests liés à tes fichiers'

  it('un lot dans sa copie ne rejoue pas les longues listes de tests', () => {
    const p = plan([lot(1)], { copiesSeparees: true })
    const texte = promptDuLot(p, p.lots[0]!)
    expect(texte).toContain(regle)
    expect(texte).toContain('ni `test:cibles`')
  })

  it('un lot que ce contrôle ne voit pas garde ses propres tests', () => {
    const commun = plan([lot(1)])
    expect(promptDuLot(commun, commun.lots[0]!)).not.toContain(regle)
    const branche = plan([lot(1, { branche: 'b', base: 'main' })], { copiesSeparees: true })
    expect(promptDuLot(branche, branche.lots[0]!, 'D:/copie')).not.toContain(regle)
  })
})

describe('l’avancement', () => {
  it('compte chaque état, et ne nomme que ceux qui existent', () => {
    const etats: EtatDuLot[] = ['fait', 'fait', 'echec', 'en-cours', 'a-faire']
    const simple = bilanDuPlan(plan(etats.map((etat, i) => lot(i + 1, { etat }))))
    expect(simple.texte).toBe('2 faits, 1 en échec, 1 en cours, 1 à faire sur 5 — 2 tours')
    const autres: EtatDuLot[] = [
      'a-recevoir',
      'interrompu',
      'attend-chef',
      'attend-chef',
      'attend-publication',
      'attend-publication'
    ]
    const charge = plan([
      lot(1, { etat: 'fait', sousLeBut: 'manque le clair' }),
      ...autres.map((etat, i) => lot(i + 2, { etat }))
    ])
    expect(bilanDuPlan(charge)).toMatchObject({
      aRecevoir: 1,
      interrompus: 1,
      attendChef: 2,
      attendPublication: 2,
      sousLeBut: 1,
      texte:
        '1 fait (dont 1 sous le but), 0 en échec, 0 en cours, 0 à faire, 1 à recevoir, 1 interrompu, ' +
        '2 attendent le chef, 2 attendent leur publication sur 7 — 2 tours'
    })
    const un = plan([lot(1, { etat: 'attend-chef' }), lot(2, { etat: 'attend-publication' })])
    expect(bilanDuPlan(un).texte).toContain('1 attend le chef, 1 attend sa publication')
  })

  it('le tableau dit l’état, la raison et le fil de chaque lot', () => {
    const p = plan([lot(1, { etat: 'echec', raison: 'rouge', fil: 'conv-2' }), lot(2)])
    expect(tableauTexte(p)).toBe('1. Lot 1 — échec (rouge) — conv-2\n2. Lot 2 — à faire')
  })

  it('l’état rendu à l’outil suit le rôle, et l’absence de plan se dit', () => {
    expect(etatPourOutil(undefined)).toMatchObject({ ok: true, plan: null })
    const p = plan([lot(1)], { raison: 'lent' })
    expect(etatPourOutil({ role: 'chef', plan: p } as never)).toEqual({
      ok: true,
      role: 'chef',
      plan: { id: 'plan-1', statut: 'en cours', raison: 'lent', bilan: bilanDuPlan(p).texte },
      tableau: '1. Lot 1 — à faire'
    })
    const juge = plan([lot(1)], { jugementFinal: { etat: 'en-cours' } })
    expect(etatPourOutil({ role: 'lot', rang: 2, plan: juge } as never)).toMatchObject({
      lot: 2,
      plan: { jugementFinal: { etat: 'en-cours' } }
    })
    expect(reponseOutil(p, 'dit')).not.toHaveProperty('clos')
    expect(reponseOutil(p, 'dit', [1])).toMatchObject({ clos: [1], detail: 'dit' })
  })

  it('la raison affichée s’efface devant l’avis du juge, qui la dit déjà', () => {
    const avec = (etat: string | undefined, statut: PlanDeLots['statut']): string | undefined =>
      raisonDuTableau(
        plan([], {
          statut,
          raison: 'R',
          jugementFinal: etat ? ({ etat, detail: 'd' } as never) : undefined
        })
      )
    expect(avec('refuse', 'bloque')).toBeUndefined()
    expect(avec('indisponible', 'bloque')).toBeUndefined()
    expect(avec('accepte', 'bloque')).toBe('R')
    expect(avec('refuse', 'en-cours')).toBe('R')
    expect(avec(undefined, 'bloque')).toBe('R')
  })
})

describe('la demande remise à un lot', () => {
  it('commence par la demande, et l’en-tête du lot se relit', () => {
    const p = plan([lot(1), lot(2)])
    const texte = promptDuLot(p, p.lots[0]!)
    expect(texte.startsWith('/build faire 1\n')).toBe(true)
    expect(lotSelonSaDemande(texte)).toEqual({ rang: 1, total: 2, chef: 'conv-1', plan: 'plan-1' })
    expect(lotSelonSaDemande('/build autre')).toBeNull()
    expect(texte).toContain('Aucun fichier annoncé pour ce lot')
    expect(texte).not.toMatch(/Critère|REFUSÉ|Décisions prises|Contexte commun|REPARS/)
  })

  it('porte critère, refus, contexte, décisions, voisins et travail gardé quand ils existent', () => {
    const complet = lot(1, {
      fichiers: ['src/a.ts'],
      critere: 'Le menu s’ouvre au clic',
      refus: 'il manque le clavier'
    })
    const p = plan(
      [complet, lot(2, { etat: 'en-cours', fil: 'conv-3', fichiers: ['src/A.ts', 'src/b.ts'] })],
      {
        copiesSeparees: true,
        contexte: 'But : un menu',
        decisions: [{ texte: 'module menu.ts', de: 'lot 2', le: 0 }]
      }
    )
    const texte = promptDuLot(p, complet, undefined, { run: 'run-9' })
    for (const attendu of [
      'Fichiers prévus pour ce lot : src/a.ts.',
      'chacun dans sa copie',
      'Critère de réception : Le menu s’ouvre au clic.',
      'Son motif : il manque le clavier',
      'Une fois ce travail réuni',
      'But : un menu',
      '- module menu.ts (lot 2)',
      '- lot 2 « Lot 2 » : en cours, fil conv-3 — fichiers : src/A.ts, src/b.ts',
      'Le lot 2 modifie aussi src/a.ts.',
      'autowin/recovery/run-9'
    ])
      expect(texte).toContain(attendu)
    expect(promptDuLot({ ...p, copiesSeparees: false }, complet)).not.toContain('modifie aussi')
    expect(promptDuLot(p, complet)).toContain('Ton travail d’avant est déjà dans le dossier')
  })

  it('un lot à branche reçoit son dossier ; sans dossier, ses fichiers', () => {
    const b = lot(1, { branche: 'feat/x', base: 'main', fichiers: ['src/a.ts'] })
    expect(promptDuLot(plan([b]), b, 'D:/copie')).toContain('D:/copie')
    expect(promptDuLot(plan([b]), b)).toContain('Fichiers prévus pour ce lot : src/a.ts')
  })

  it('un message du plan se reconnaît, un message ordinaire non', () => {
    const p = plan([lot(1)])
    expect(estUnMessageDuPlan(promptDuLot(p, p.lots[0]!))).toBe(true)
    expect(estUnMessageDuPlan(`\n ${promptDeReveil(p, [1])}`)).toBe(true)
    expect(estUnMessageDuPlan('le lot 1 du plan')).toBe(false)
    expect(estUnMessageDuPlan(undefined)).toBe(false)
  })
})

describe('le compte rendu au chef', () => {
  const p = plan([lot(1, { etat: 'fait', fil: 'conv-2' })])
  it('tient dans sa borne en gardant la FIN de la réponse et le renvoi au fil', () => {
    const court = compteRenduDuLot(p, p.lots[0]!, 'tout est vert')
    expect(court).toContain('« Lot 1 » : fait dans conv-2.')
    expect(court.endsWith('Réponse du fil (fin) :\ntout est vert')).toBe(true)
    const entete = court.length - 'tout est vert'.length
    const juste = 'a'.repeat(COMPTE_RENDU_MAX - entete)
    expect(compteRenduDuLot(p, p.lots[0]!, juste)).toBe(court.slice(0, entete) + juste)
    const long = compteRenduDuLot(p, p.lots[0]!, `début${'a'.repeat(3000)}FIN`)
    expect(long).toHaveLength(COMPTE_RENDU_MAX)
    expect(long).not.toContain('début')
    expect(long.endsWith('FIN\n(suite dans conv-2)')).toBe(true)
  })

  it('sans réponse ni fil, dit l’état et la raison', () => {
    const rate = lot(1, { etat: 'echec', raison: 'rouge' })
    const texte = compteRenduDuLot(plan([rate]), rate)
    expect(texte).toContain('échec dans ? (rouge)')
    expect(texte).not.toContain('Réponse du fil')
    expect(compteRenduDuLot(plan([rate]), rate, 'a'.repeat(3000))).toContain(
      '(suite dans le fil du lot)'
    )
  })
})

describe('les ordres envoyés aux fils', () => {
  it('la suite d’un ordre dit pourquoi le lot reprend', () => {
    const p = plan([lot(1)])
    const suite = (avant?: EtatDuLot, refus?: string): string =>
      suiteDeLOrdreAuLot(p, lot(1, { refus, critere: refus && 'Le menu' }), avant)
    expect(suite()).toContain('répond à ta question')
    expect(suite()).not.toContain('Critère')
    expect(suite('echec', 'il manque')).toContain('motif du refus')
    expect(suite('echec', 'il manque')).toContain('Critère de réception : Le menu.')
    expect(suite('echec')).toContain('relance ton lot après son échec')
    expect(suite()).not.toContain('REPARS')
    expect(suiteDeLOrdreAuLot(p, lot(1), 'echec', { run: 'r9' })).toContain('recovery/r9')
  })

  it('une décision et une demande de commit nomment leur objet', () => {
    const p = plan([lot(1)])
    expect(messageDeDecision(p, { texte: 'menu.ts', de: 'lot 2' })).toContain('par lot 2 : menu.ts')
    expect(messageDeDemandeDeCommit(p, p.lots[0]!, ['a.ts', 'b.ts'])).toContain(
      'a.ts, b.ts y portent'
    )
    expect(messageDeDemandeDeCommit(p, p.lots[0]!, [])).toContain('des fichiers du dossier partagé')
  })
})

describe('le réveil du chef', () => {
  it('nomme les lots finis qui existent, le but, les écarts et les décisions des lots, sans aucun montant', () => {
    const p = plan(
      [
        lot(1, { etat: 'fait', sousLeBut: 'sans le clair', fil: 'conv-2' }),
        lot(2, { etat: 'echec', raison: 'rouge' }),
        lot(3),
        lot(4)
      ],
      {
        raison: 'lent',
        contexte: 'But : un menu\ndétail',
        decisions: [
          { texte: 'du chef', de: 'chef', le: 0 },
          { texte: 'menu.ts', de: 'lot 2', le: 0 }
        ]
      }
    )
    const texte = promptDeReveil(p, [1, 2, 99])
    for (const attendu of [
      'finir : lot 1 « Lot 1 » : fait, fil conv-2 ; lot 2 « Lot 2 » : échec (rouge), fil ?.',
      'Statut du plan : en cours — lent.',
      'But du plan : But : un menu\ndétail',
      'Sous le but, d’après tes propres réceptions',
      'lot 1 « Lot 1 » : sans le clair',
      'Décisions notées par les lots : « menu.ts » (lot 2).',
      'relance-le avec plan_de_lots',
      'Si rien n’est à faire'
    ])
      expect(texte).toContain(attendu)
    expect(texte).not.toMatch(
      /[Dd]épens|\$|premier tiers|À RECEVOIR|maquette|attend sa publication|sans relance\. Rends/
    )
    const calme = promptDeReveil(plan([lot(1), lot(2), lot(3), lot(4)]), [])
    expect(calme).toContain('But du plan : Refonte')
    expect(calme).not.toMatch(
      /viennent de finir|Sous le but, d’après|Décisions notées par|relance-le avec/
    )
  })

  it('un lot à recevoir demande un geste, avec son critère et son dernier refus', () => {
    const recevoir = (champs: Partial<LotDuPlan>): string =>
      promptDeReveil(plan([lot(1, { etat: 'a-recevoir', ...champs }), lot(2), lot(3)]), [1])
    const neuf = recevoir({})
    expect(neuf).toContain('critère : aucun écrit')
    expect(neuf).not.toMatch(/refusé avant pour|prochain refus|Si rien n’est à faire/)
    const refuse = recevoir({ fil: 'conv-2', critere: 'Le clic', refus: `a\n b${'c'.repeat(300)}` })
    expect(refuse).toContain(
      `(fil conv-2) — critère : Le clic — refusé avant pour : a b${'c'.repeat(197)} `.trim()
    )
    expect(refuse).not.toContain('c'.repeat(198))
    expect(recevoir({ renvois: 1 })).not.toContain('prochain refus sans relance')
    expect(recevoir({ renvois: 2 })).toContain('prochain refus sans relance')
  })

  it('le découpage se remet en cause dès le premier tiers rendu, pas avant', () => {
    const avec = (faits: number): string =>
      promptDeReveil(
        plan([1, 2, 3, 4, 5, 6].map((r) => lot(r, r <= faits ? { etat: 'fait' } : {}))),
        []
      )
    expect(avec(1)).not.toContain('premier tiers')
    expect(avec(2)).toContain('premier tiers')
  })

  it('un plan avec maquette exige la comparaison d’écran', () => {
    expect(promptDeReveil(plan([lot(1)], { titre: 'Maquette B' }), [])).toContain(
      'cite une maquette'
    )
  })

  it('une publication en attente et un échec épuisé ont leur consigne', () => {
    const texte = promptDeReveil(
      plan([
        lot(1, { etat: 'attend-publication' }),
        lot(2, { etat: 'echec', relanceManuelle: true })
      ]),
      []
    )
    expect(texte).toContain('un lot qui attend sa publication')
    expect(texte).toContain('le lot 2 en échec sans relance')
    expect(texte).not.toContain('relance-le avec plan_de_lots')
  })

  it.each([
    [undefined, 'la fin de la limite', 'l’heure de fin de la limite'],
    ['connexion' as const, 'qu’il se reconnecte', 'le compte à reconnecter']
  ])('suspendu (%s) : seul l’utilisateur reprend', (suspension, attente, rendu) => {
    const texte = promptDeReveil(plan([lot(1)], { statut: 'suspendu-quota', suspension }), [])
    expect(texte).toContain(attente)
    expect(texte).toContain(rendu)
    expect(texte).not.toContain('les lots suivants partent seuls')
  })

  it('l’avis final défavorable a sa consigne propre', () => {
    const avis = (jugementFinal: object, plus: Partial<PlanDeLots> = {}): string =>
      promptDeReveil(
        plan([lot(1, { etat: 'fait' })], { jugementFinal: jugementFinal as never, ...plus }),
        []
      )
    const suite = 'le juge n’a pas été appelé'
    expect(avis({ etat: 'refuse', avantLeJuge: true })).toContain(suite)
    expect(avis({ etat: 'indisponible', avantLeJuge: true })).toContain(suite)
    expect(avis({ etat: 'refuse' })).toContain('n’a pas pu lancer la correction')
    expect(avis({ etat: 'refuse' }, { correctionsDuJuge: 3 })).toContain(
      'déjà fait corriger 3 fois'
    )
    expect(avis({ etat: 'indisponible' })).toContain('Terminer sans relecture')
    expect(avis({ etat: 'accepte', avantLeJuge: true })).toContain('Ce que tu fais maintenant')
  })
})

describe('un lot qui traîne', () => {
  it('dit depuis quand, qui il retient, et le doublon possible', () => {
    const lent = lot(1, { etat: 'en-cours', fil: 'conv-2', passage: 0, fichiers: ['src/a.ts'] })
    const p = plan([lent, lot(2, { apres: [1] }), lot(3, { apres: [1], etat: 'fait' }), lot(4)])
    const autre = plan([lot(7, { etat: 'en-cours', fichiers: ['src/a.ts'] })], {
      id: 'plan-2',
      chef: 'conv-9',
      titre: 'Autre'
    })
    const seul = promptDeLenteur(p, [lent], 2 * HEURE + 5 * 60_000, [p])
    expect(seul).toContain(
      'lot 1 « Lot 1 », fil conv-2, au travail depuis 2 h 05, retient le lot 2.'
    )
    expect(seul).not.toContain('fait deux fois')
    const double = promptDeLenteur(p, [lent], 2 * HEURE, [p, autre])
    expect(double).toContain(
      'lot 7 « Lot 7 » du plan « Autre » (fil ?, chef conv-9) travaille en même temps que le lot 1 sur src/a.ts'
    )
  })
})

// plan-502d009e, 31/12/2026 : le chef a ordonné au lot 9 de livrer sans rejouer la démonstration ni
// l'essai complet, « j'ajouterai un lot de finition ». Aucun lot n'existait : le contrôle final est parti
// aussitôt et a refusé sur ces deux preuves.
describe('faire livrer un lot qui traîne', () => {
  const p = plan([
    lot(1, { etat: 'en-cours', passage: 0, fil: 'conv-2', critere: 'Déroulé rejoué tel qu’écrit.' })
  ])
  const texte = promptDeLenteur(p, [p.lots[0]], HEURE, [p])

  it('rappelle au chef le critère du lot, ou dit qu’il n’y en a pas', () => {
    expect(texte).toContain('Critère du lot 1 : Déroulé rejoué tel qu’écrit.')
    const sans = lot(1, { etat: 'en-cours', passage: 0, critere: undefined })
    expect(promptDeLenteur(plan([sans]), [sans], HEURE, [])).toContain('aucun écrit, juge-le')
  })

  it('ne dispense d’aucune preuve du critère, et crée le lot du reste avant l’ordre', () => {
    expect(texte).toMatch(/critère est déjà atteint sur le code d’aujourd’hui/)
    expect(texte).toMatch(/ne le dispense jamais d’une preuve que son critère exige/)
    expect(texte).toMatch(/plan_de_lots « ajouter ».*AVANT l’ordre/)
  })

  it('contrôle négatif : une mesure refaite pour rien se coupe toujours', () => {
    expect(texte).toMatch(/recommence une mesure déjà faite sur ce même code/)
    expect(texte).toMatch(/deux essais mesurés : ordonne-lui de livrer/)
  })
})

describe('les réponses de l’outil', () => {
  it('décision : qui la reçoit, laquelle elle remplace', () => {
    expect(detailDeDecision('chef', [])).toContain('aucun lot en cours à prévenir')
    expect(detailDeDecision('chef', [])).not.toContain('remplace')
    const texte = detailDeDecision('chef', ['conv-2', 'conv-3'], 'ancienne')
    expect(texte).toContain('elle remplace « ancienne »')
    expect(texte).toContain('envoyée aux lots en cours : conv-2, conv-3')
  })

  it('ajout : un seul rang, ou une plage', () => {
    const p = plan([lot(1), lot(2), lot(3)])
    expect(detailDesAjouts(p, 2, [])).toBe('1 lot ajouté (rang 3).')
    expect(detailDesAjouts(p, 1, ['même fichier'])).toBe(
      '2 lots ajoutés (rangs 2 à 3). Avertissements : même fichier'
    )
  })

  it('validation : un écart se redit, et l’avis final prend la place de la suite', () => {
    const p = plan([lot(1, { etat: 'fait' }), lot(2, { etat: 'fait', sousLeBut: 'pas de clair' })])
    expect(detailDeValidation(p, 1, 'R ')).toMatch(/^lot 1 validé : « fait ».*R Les lots qui/)
    expect(detailDeValidation(p, 2, '')).toMatch(/SOUS LE BUT.*« pas de clair »/)
    const juge = { ...p, jugementFinal: { etat: 'en-cours' as const }, raison: 'relecture partie' }
    expect(detailDeValidation(juge, 1, '')).toContain('relecture partie')
  })

  it('refus : reparti tout de suite, ou dès qu’une place se libère', () => {
    const dire = (champs: Partial<LotDuPlan>): string => detailDuRefus(plan([lot(1, champs)]), 1)
    expect(dire({ etat: 'en-cours', fil: 'conv-2' })).toContain('il repart dans conv-2')
    expect(dire({ etat: 'en-cours' })).toContain('il repart dans son fil')
    expect(dire({})).toContain('dès qu’une place se libère')
  })

  it('clôture : pluriel, écart et statut', () => {
    const p = plan([lot(1, { etat: 'fait' })], { statut: 'termine' })
    expect(detailDeCloture(p, [1], undefined, '')).toMatch(/^1 lot passé « fait » \(1\).*terminé/)
    expect(detailDeCloture(p, [1], undefined, '')).not.toContain('SOUS LE BUT')
    const deux = detailDeCloture({ ...p, raison: 'relu' }, [1, 2], 'pas de clair', 'R ')
    expect(deux).toMatch(
      /^2 lots passés « fait » \(1, 2\).*SOUS LE BUT \(« pas de clair »\).*R relu/
    )
  })
})

describe('deux lots aux mêmes fichiers', () => {
  it('un même chemin écrit autrement compte, un autre non', () => {
    expect(normaliserChemin(' ././Src\\A//b.ts ')).toBe('src/a/b.ts')
    const de = (...fichiers: string[]): { fichiers: string[] } => ({ fichiers })
    expect(fichiersCommuns(de('src/a.ts', 'src/b.ts'), de('.\\SRC\\a.ts'))).toEqual(['src/a.ts'])
  })

  it('attendre sans motif se refuse, en citant quatre fichiers au plus', () => {
    const f = ['a', 'b', 'c', 'd', 'e'].map((n) => `src/${n}.ts`)
    const refus = (
      n: number,
      champs: Partial<LotDuPlan> = {},
      dejaLa?: number
    ): string | undefined =>
      refusDAttenteSansMotif(
        [lot(1, { fichiers: f }), lot(2, { fichiers: f.slice(0, n), apres: [1], ...champs })],
        dejaLa
      )
    expect(refus(4)).toContain('(src/a.ts, src/b.ts, src/c.ts, src/d.ts) : lot 2 après 1.')
    expect(refus(5)).toContain('src/d.ts…)')
    expect(refus(0)).toBeUndefined()
    expect(refus(1, { motifApres: 'prend le type' })).toBeUndefined()
    expect(refus(1, { branche: 'x' })).toBeUndefined()
    expect(refus(1, { apres: undefined })).toBeUndefined()
    expect(refus(1, { apres: [9] })).toBeUndefined()
    expect(refus(1, {}, 1)).toContain('lot 2')
    expect(refus(1, {}, 2)).toBeUndefined()
  })

  it('le lot apprend qui touche ses fichiers, parmi ceux qui travaillent encore', () => {
    const moi = lot(1, { fichiers: ['src/a.ts'] })
    const voisin = (rang: number, etat: EtatDuLot): LotDuPlan =>
      lot(rang, { etat, fichiers: ['src/a.ts'] })
    expect(consigneDesVoisins(moi, [moi, voisin(2, 'fait'), lot(3)])).toBeUndefined()
    expect(consigneDesVoisins(moi, [moi, voisin(2, 'en-cours')])).toMatch(
      /^Le lot 2 modifie aussi src\/a\.ts\./
    )
    expect(consigneDesVoisins(moi, [moi, voisin(2, 'en-cours'), voisin(3, 'a-faire')])).toMatch(
      /^Les lots 2 et 3 modifient aussi/
    )
  })
})

// plan-30d57fd7, 30/12/2026 : « deux phrases » donnait 18 lignes, et la même question revenait à
// chaque réveil, parce que « 👉 Recommandé » se remplit toujours et qu'elle seule attendait l'utilisateur.
describe('ce que l’utilisateur lit à un réveil qu’il n’a pas demandé', () => {
  const p = plan([lot(1, { etat: 'en-cours', passage: 0, fil: 'conv-2' }), lot(2)])
  const lenteur = promptDeLenteur(p, [p.lots[0]], HEURE, [p])

  it('une réponse courte, rubriques de clôture comprises', () => {
    expect(lenteur).toMatch(/deux phrases simples.*une seule ligne par rubrique de clôture/)
    expect(promptDeReveil(p, [])).toMatch(/dix lignes au plus, rubriques de clôture comprises/)
  })

  it('une question déjà posée ne revient pas, sauf au bilan de fin', () => {
    for (const texte of [lenteur, promptDeReveil(p, [])]) {
      expect(texte).toMatch(/déjà écrit dans ce fil et resté sans réponse ne se réécrit pas/)
      expect(texte).toMatch(/une fois, avec `ask`/)
    }
    expect(promptDeReveil(p, [])).toMatch(/bilan assemblé.*questions restées sans réponse/)
  })

  it('les écarts déjà déclarés se redisent au bilan, pas à chaque réveil', () => {
    const texte = promptDeReveil(plan([lot(1, { etat: 'fait', sousLeBut: 'x' }), lot(2)]), [])
    expect(texte).toMatch(/Sous le but, d’après tes propres réceptions \(.*pas à chaque réveil\)/)
    expect(texte).not.toContain('dans tout bilan')
  })
})

describe('le travail gardé d’un essai précédent', () => {
  const run = (champs: object): never =>
    ({ agentId: 'r1', conversationId: 'conv-2', startedAtMs: 1, ...champs }) as never
  const lire = (...a: never[]): unknown => travailGardeDuFil(a, 'conv-2')

  it('est celui du dernier run de CE fil, s’il n’est pas entré', () => {
    const conflit = { publication: 'conflict', travailNonPublie: true, conflictFile: 'src/a.ts' }
    expect(
      lire(
        run({ ...conflit, agentId: 'vieux' }),
        run({ ...conflit, agentId: 'neuf', startedAtMs: 2 }),
        run({ ...conflit, agentId: 'autre', startedAtMs: 3, conversationId: 'conv-9' })
      )
    ).toEqual({ run: 'neuf', conflit: 'src/a.ts' })
    expect(lire()).toBeUndefined()
  })

  it('entré ou vide, il n’y a rien à reprendre ; sa copie encore là se nomme', () => {
    const copie = { worktreeAvailable: true, worktreePath: 'D:/copie' }
    for (const publication of ['published', 'cleanup-pending', 'complete', 'held', 'not-requested'])
      expect(lire(run({ ...copie, publication }))).toBeUndefined()
    expect(lire(run({ publication: 'conflict' }))).toBeUndefined()
    expect(lire(run({ ...copie }))).toEqual({ run: 'r1', dossier: 'D:/copie' })
    expect(lire(run({ worktreePath: 'D:/copie', travailNonPublie: true }))).toEqual({ run: 'r1' })
  })

  it('la consigne dit où il est et comment le réunir', () => {
    const branche = consigneDuTravailGarde({ run: 'r1' })
    expect(branche).toContain('`git merge autowin/recovery/r1`')
    expect(branche).not.toContain('conflit')
    const copie = consigneDuTravailGarde({ run: 'r1', dossier: 'D:/copie', conflit: 'src/a.ts' })
    expect(copie).toContain('git -C "D:/copie" status')
    expect(copie).toContain('`git merge` du HEAD de cette copie')
    expect(copie).toContain('Un conflit l’a retenu (src/a.ts)')
  })
})
