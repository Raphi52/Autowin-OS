import { describe, expect, it } from 'vitest'
import { CoordinateurDesPlans, type DepsPlans } from './plans-de-lots-app'
import { ecrireAUnFil, type ContexteFils } from '../conversations/messages-entre-fils-app'
import { lignesDuJournal, type IoJournalFils } from '../../shared/messages-entre-fils'
import { PARALLELE_MAX, RAISON_PAUSE_ABANDONNEE } from '../../shared/plan-de-lots'

/*
 * SUPER CONVERSATION — le coordinateur côté app, sur de faux fils : aucun appel de
 * modèle. Les comptes rendus passent par le VRAI `ecrireAUnFil` sur un journal en mémoire : c'est
 * le journal que lit le fil chef en tête de tour.
 */

interface Banc {
  coord: CoordinateurDesPlans
  lancements: Array<{ fil: string; prompt: string }>
  actifs: Set<string>
  fils: Set<string>
  journal: () => Array<Record<string, unknown>>
  stockage: { contenu: string }
  deps: DepsPlans
}

function banc(
  options: {
    lancer?: DepsPlans['lancer']
    contenu?: string
    premierFil?: number
    extra?: Partial<DepsPlans>
  } = {}
): Banc {
  const lancements: Array<{ fil: string; prompt: string }> = []
  const actifs = new Set<string>()
  const fils = new Set<string>(['conv-1'])
  let prochain = options.premierFil ?? 100
  let texteJournal = ''
  const io: IoJournalFils = {
    lire: () => texteJournal,
    ajouter: (_p, ligne) => {
      texteJournal += `${ligne}\n`
    }
  }
  const contexte: ContexteFils = {
    dossierDe: (f) => (fils.has(f) ? 'D:/depot' : undefined),
    estActif: (f) => fils.has(f),
    filsActifs: () => [...fils]
  }
  const stockage = { contenu: options.contenu ?? '' }
  let horloge = 1_000
  let id = 0
  const deps: DepsPlans = {
    jugerPlan: async () => ({ ok: true, detail: 'Le plan tient ses critères.' }),
    creerFil: () => {
      const fil = `conv-${prochain++}`
      fils.add(fil)
      return fil
    },
    lancer:
      options.lancer ??
      (async (fil, prompt) => {
        lancements.push({ fil, prompt })
        return { ok: true, turnId: `tour-${fil}-${lancements.length}` }
      }),
    tourActif: (fil) => actifs.has(fil),
    existe: (fil) => fils.has(fil),
    ecrire: (de, a, texte) => {
      ecrireAUnFil({ destinataire: a, texte }, { fil: de }, contexte, {
        journal: 'mem',
        io,
        maintenant: horloge
      })
    },
    stockage: {
      lire: () => stockage.contenu,
      ecrire: (c) => {
        stockage.contenu = c
      }
    },
    maintenant: () => ++horloge,
    nouvelId: () => `p${++id}`,
    ...options.extra
  }
  return {
    coord: new CoordinateurDesPlans(deps),
    lancements,
    actifs,
    fils,
    journal: () => lignesDuJournal(texteJournal).filter((l) => l.type === 'message'),
    stockage,
    deps
  }
}

/** Ce que le chef a constaté : la preuve de sa réception (`validerLot`). */
const PREUVE = 'capture lue : l’écran rendu tient son critère'

/** Le chef reçoit le lot par son outil, comme l'agent du fil chef. */
const recevoir = (b: Banc, rang: number, chef = 'conv-1'): Promise<Record<string, unknown>> =>
  b.coord.outil(chef, { action: 'valider', lot: rang, ecart: 'aucun', preuve: PREUVE })

const plan4 = {
  titre: 'Traduction',
  parallele: 2,
  lots: [1, 2, 3, 4].map((n) => ({
    titre: `Écrans ${n}`,
    demande: `/build traduis le groupe ${n}`,
    critere: 'le résultat se constate et ses tests passent',
    fichiers: [`src/groupe-${n}.tsx`]
  }))
}

describe('un plan enregistré avant les critères de réception', () => {
  it('ne consomme aucun tour sans preuve et garde le jugement unique après relecture', async () => {
    const ancien = {
      id: 'plan-historique',
      chef: 'conv-1',
      titre: 'Historique',
      cle: 'abc',
      creeLe: 10,
      parallele: 2,
      toursLances: 1,
      statut: 'en-cours',
      lots: [
        { rang: 1, titre: 'A', demande: 'Lire', fichiers: [], etat: 'a-recevoir', fil: 'conv-99' },
        { rang: 2, titre: 'B', demande: 'Écrire', fichiers: [], etat: 'a-faire', apres: [1] }
      ]
    }
    let jugements = 0
    const b = banc({
      contenu: JSON.stringify({ version: 1, plans: [ancien] }),
      extra: {
        jugerPlan: async () => {
          jugements++
          return { ok: true, detail: 'Vérifié ensemble.' }
        }
      }
    })
    expect(JSON.parse(b.stockage.contenu)).toEqual({
      version: 1,
      plans: [{ ...ancien, avertissements: [] }]
    })
    const avant = b.stockage.contenu
    await expect(recevoir(b, 1, 'conv-99')).rejects.toThrow(/seul le fil chef/)
    for (const action of ['valider', 'clore']) {
      await expect(b.coord.outil('conv-1', { action, lot: 1, ecart: 'aucun' })).rejects.toThrow(
        /preuve/
      )
      await expect(b.coord.outil('conv-1', { action, lot: 1, preuve: PREUVE })).rejects.toThrow(
        /ecart/
      )
    }
    expect(b.stockage.contenu).toBe(avant)
    expect(b.lancements).toEqual([])
    expect(jugements).toBe(0)
    await recevoir(b, 1)
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100'])
    const fin = { ok: true, orchestrationReussie: true }
    await Promise.all([
      b.coord.surFinDeTour('conv-100', fin),
      b.coord.surFinDeTour('conv-100', fin)
    ])
    const relu = new CoordinateurDesPlans(b.deps)
    await relu.lancerApresDemarrage()
    await relu.surFinDeTour('conv-100', fin)
    expect(jugements).toBe(1)
    expect(relu.plans()[0]).toMatchObject({
      statut: 'termine',
      toursLances: 2,
      jugementFinal: { etat: 'accepte', detail: 'Vérifié ensemble.' }
    })
    expect(JSON.parse(b.stockage.contenu)).toEqual({ version: 1, plans: relu.plans() })
  })
})

describe('CoordinateurDesPlans — dépôt et accord', () => {
  it('deposer() seul enregistre sans lancer : c’est l’outil qui lance', () => {
    const b = banc()
    const r = b.coord.deposer('conv-1', plan4)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.statut).toBe('attente-accord')
    expect(b.lancements).toEqual([])
  })

  /*
   * 2026-10-27 : « je ne veux pas avoir à confirmer, je veux que ça se lance tout seul ».
   * Le dépôt par l’outil de l’agent lance le plan : pas de clic « Lancer le plan ».
   */
  it('l’outil dépose ET lance : les premiers lots partent sans clic, une seule fois', async () => {
    const b = banc()
    const r = (await b.coord.outil('conv-1', { plan: plan4 })) as {
      plan: { id: string; statut: string }
      detail: string
    }
    expect(r.plan.statut).toBe('en cours')
    expect(r.detail).toMatch(/LANCÉ/)
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    // Le même plan redéposé ne relance rien.
    await b.coord.outil('conv-1', { plan: plan4 })
    expect(b.lancements).toHaveLength(2)
    expect(b.coord.plans()).toHaveLength(1)
  })

  it('refus de lecture : rien n’est enregistré', () => {
    const b = banc()
    const r = b.coord.deposer('conv-1', { lots: [] })
    expect(r.ok).toBe(false)
    expect(b.coord.plans()).toEqual([])
  })

  it('le même plan déposé deux fois rend le même plan ; un double clic ne crée pas un second jeu de fils', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', plan4)
    const c = b.coord.deposer('conv-1', plan4)
    expect(a.ok && c.ok && a.plan.id === c.plan.id).toBe(true)
    if (!a.ok) return
    await Promise.all([
      b.coord.accepter('conv-1', a.plan.id),
      b.coord.accepter('conv-1', a.plan.id)
    ])
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    expect(b.coord.plans()).toHaveLength(1)
  })

  it('accepter depuis un autre fil que le chef : refusé', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', plan4)
    if (!a.ok) throw new Error('dépôt refusé')
    const r = await b.coord.accepter('conv-2', a.plan.id)
    expect(r.ok).toBe(false)
    expect(b.lancements).toEqual([])
  })
})

describe('CoordinateurDesPlans — 4 lots, 2 en parallèle', () => {
  async function demarre(extra?: Partial<DepsPlans>): Promise<Banc & { planId: string }> {
    const b = banc({ extra })
    const a = b.coord.deposer('conv-1', plan4)
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    return { ...b, planId: a.plan.id }
  }

  it('l’accord crée 2 fils et y lance la demande de chaque lot, demande en tête', async () => {
    const b = await demarre()
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    expect(b.lancements[0].prompt.startsWith('/build traduis le groupe 1')).toBe(true)
    expect(b.lancements[1].prompt).toMatch(/Lot 2 sur 4 du plan « Traduction »/)
  })

  it('une fin d’enfant : le 3e lot part, un compte rendu va de l’enfant au chef, le chef est réveillé', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-conv-100-1',
      texte: 'Groupe 1 traduit. npx vitest run → code 0.'
    })
    const fils = b.lancements.map((l) => l.fil)
    expect(fils).toEqual(['conv-100', 'conv-101', 'conv-102', 'conv-1'])
    const messages = b.journal()
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ a: 'conv-1', de: { fil: 'conv-100' } })
    expect(String(messages[0].texte)).toMatch(
      /Lot 1\/4 « Écrans 1 » : à recevoir par le chef dans conv-100/
    )
    expect(String(messages[0].texte)).toMatch(/code 0/)
    expect(b.lancements[3].prompt).toMatch(/message de l’app, pas de l’utilisateur/)
    const plan = b.coord.plans()[0]
    expect(plan.lots.map((l) => l.etat)).toEqual(['a-recevoir', 'en-cours', 'en-cours', 'a-faire'])
  })

  it('fin en double, ou fin d’un fil hors plan : aucun effet', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const apres = b.lancements.length
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-777', { ok: true })
    expect(b.lancements).toHaveLength(apres)
    expect(b.journal()).toHaveLength(1)
  })

  it('chef occupé : le compte rendu attend, puis le chef est réveillé UNE seule fois à la fin de son tour', async () => {
    const b = await demarre()
    b.actifs.add('conv-1')
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: false, annule: true, erreur: 'tests rouges' })
    const reveils = (): number => b.lancements.filter((l) => l.fil === 'conv-1').length
    expect(reveils()).toBe(0)
    expect(b.journal()).toHaveLength(2)
    b.actifs.delete('conv-1')
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toBe(1)
    const reveil = b.lancements.filter((l) => l.fil === 'conv-1')[0].prompt
    expect(reveil).toMatch(/lot 1 « Écrans 1 » : à recevoir par le chef/)
    expect(reveil).toMatch(/lot 2 « Écrans 2 » : échec \(tour arrêté avant la fin\)/)
    // Le réveil a fini sans recevoir le lot 1 : UN rappel, puis plus rien — pas de boucle.
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toBe(2)
    expect(b.lancements.filter((l) => l.fil === 'conv-1')[1].prompt).toMatch(
      /À RECEVOIR, leurs dépendants attendent ton geste : lot 1 « Écrans 1 »/
    )
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toBe(2)
  })

  it('jumeau : un réveil qui a reçu ses lots ne déclenche aucun rappel', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const reveils = (): number => b.lancements.filter((l) => l.fil === 'conv-1').length
    expect(reveils()).toBe(1)
    await recevoir(b, 1)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toBe(1)
  })

  /*
   * Vu sur plan-d314ed3a (14/11) : le lot 3 finit pendant le réveil du lot 1 ; le chef les reçoit
   * TOUS LES DEUX dans ce réveil, puis un second réveil arrive pour le lot 3 déjà validé — un tour
   * payé pour rien.
   */
  it('un lot reçu par le chef pendant son réveil ne relance pas de réveil pour lui', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const reveils = (): number => b.lancements.filter((l) => l.fil === 'conv-1').length
    expect(reveils()).toBe(1)
    // Pendant le réveil du lot 1, le lot 2 finit ; le chef reçoit les deux dans ce même tour.
    await b.coord.surFinDeTour('conv-101', { ok: true })
    await recevoir(b, 1)
    await recevoir(b, 2)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toBe(1)
  })

  it('jumeau : un lot fini pendant le réveil et PAS reçu garde son réveil', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    await recevoir(b, 1)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    const reveils = b.lancements.filter((l) => l.fil === 'conv-1')
    expect(reveils).toHaveLength(2)
    expect(reveils[1].prompt).toMatch(/lot 2 « Écrans 2 » : à recevoir par le chef/)
  })

  it('pendant un réveil, une autre fin de lot attend la fin de ce tour au lieu d’en lancer un second', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(1)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(b.lancements.filter((l) => l.fil === 'conv-1')).toHaveLength(2)
  })

  it('limite de quota et plus aucun compte : aucun lot ne part, le chef est prévenu, rien ne reprend seul', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', {
      ok: false,
      erreur: "You've hit your session limit · resets 2am"
    })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101', 'conv-1'])
    expect(b.coord.plans()[0].statut).toBe('suspendu-quota')
    await b.coord.surFinDeTour('conv-101', { ok: true })
    expect(b.lancements.filter((l) => l.fil.startsWith('conv-10'))).toHaveLength(2)
    // L'agent du chef ne peut pas relancer après le quota ; l'utilisateur, si.
    await expect(b.coord.outil('conv-1', { action: 'relancer', lot: 1 })).rejects.toThrow(
      /limite de quota/
    )
    const repris = await b.coord.reprendre('conv-1', b.planId)
    expect(repris.ok).toBe(true)
    expect(b.lancements.map((l) => l.fil)).toContain('conv-102')
  })

  describe('un lot coupé par le quota, quand un autre compte répond', () => {
    const coupe = {
      ok: false,
      erreur: "Claude a interrompu l'appel : You've hit your session limit · resets 2am"
    }
    const duLot = (b: Banc, fil: string): number => b.lancements.filter((l) => l.fil === fil).length

    it('repart dans son fil sans suspendre le plan ni réveiller le chef, et garde ses tours', async () => {
      const b = await demarre({ comptesLibres: async () => 1 })
      await b.coord.surFinDeTour('conv-100', coupe)

      expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101', 'conv-100'])
      expect(b.lancements[2].prompt.startsWith('/build traduis le groupe 1')).toBe(true)
      expect(b.coord.plans()[0]).toMatchObject({ statut: 'en-cours', toursLances: 2 })
      expect(b.coord.plans()[0].lots[0].etat).toBe('en-cours')
      expect(b.journal()).toEqual([])
    })

    it('ne repart pas plus de fois qu’il n’y avait de comptes libres, puis suspend le plan', async () => {
      const b = await demarre({ comptesLibres: async () => 2 })
      for (let i = 0; i < 4; i++) await b.coord.surFinDeTour('conv-100', coupe)
      expect(duLot(b, 'conv-100')).toBe(3)
      expect(b.coord.plans()[0].statut).toBe('suspendu-quota')
      // « Reprendre » est un geste de l'utilisateur : il rend au lot toutes ses relances.
      await b.coord.reprendre('conv-1', b.planId)
      await b.coord.surFinDeTour('conv-100', coupe)
      expect(duLot(b, 'conv-100')).toBe(5)
    })

    it('JUMEAU : plus aucun compte, ou comptes illisibles, le plan se suspend et le chef est prévenu', async () => {
      const illisible = (): Promise<number> => Promise.reject(new Error('magasin illisible'))
      for (const comptesLibres of [async () => 0, illisible]) {
        const b = await demarre({ comptesLibres })
        await b.coord.surFinDeTour('conv-100', coupe)
        expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101', 'conv-1'])
        expect(b.coord.plans()[0].statut).toBe('suspendu-quota')
      }
    })

    it('deux lots coupés au même moment repartent chacun une fois', async () => {
      const b = await demarre({ comptesLibres: async () => 1 })
      await Promise.all([
        b.coord.surFinDeTour('conv-100', coupe),
        b.coord.surFinDeTour('conv-101', coupe)
      ])
      expect([duLot(b, 'conv-100'), duLot(b, 'conv-101'), duLot(b, 'conv-1')]).toEqual([2, 2, 0])
      expect(b.coord.plans()[0].statut).toBe('en-cours')
    })

    it('un arrêt demandé pendant la recherche d’un compte l’emporte', async () => {
      let repondre!: (libres: number) => void
      const b = await demarre({ comptesLibres: () => new Promise((r) => (repondre = r)) })
      const fin = b.coord.surFinDeTour('conv-100', coupe)
      b.coord.arreter('conv-1', b.planId)
      repondre(1)
      await fin
      expect(duLot(b, 'conv-100')).toBe(1)
      expect(b.coord.plans()[0].statut).toBe('arrete')
    })
  })

  it('connexion expirée : les lots en attente ne partent pas sur le même refus, leur tour reste dû', async () => {
    const b = await demarre()
    const erreur =
      "Claude a interrompu l'appel : Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again"
    await b.coord.surFinDeTour('conv-100', { ok: false, erreur })
    await b.coord.surFinDeTour('conv-101', { ok: false, erreur })
    expect(b.lancements.filter((l) => l.fil.startsWith('conv-10'))).toHaveLength(2)
    expect(b.coord.plans()[0].toursLances).toBe(0)
    const { plan } = (await b.coord.outil('conv-1', { action: 'etat' })) as {
      plan: { statut: string }
    }
    expect(plan.statut).toBe('suspendu : connexion à rétablir')
    await expect(b.coord.outil('conv-1', { action: 'relancer', lot: 1 })).rejects.toThrow(
      /connexion du modèle est à rétablir/
    )
    expect((await b.coord.reprendre('conv-1', b.planId)).ok).toBe(true)
    expect(b.coord.plans()[0]).toMatchObject({ statut: 'en-cours', toursLances: 2 })
  })

  it('un lancement refusé compte comme un lot en échec, et le suivant part', async () => {
    let n = 0
    const b = banc({
      lancer: async (fil) => {
        n++
        return n === 1
          ? { ok: false, error: 'conversation introuvable' }
          : { ok: true, turnId: `t-${fil}` }
      }
    })
    const a = b.coord.deposer('conv-1', plan4)
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    const plan = b.coord.plans()[0]
    expect(plan.lots[0]).toMatchObject({ etat: 'echec' })
    expect(plan.lots[0].raison).toMatch(/lancement refusé : conversation introuvable/)
    expect(plan.lots.filter((l) => l.etat === 'en-cours')).toHaveLength(2)
  })

  it('fil chef supprimé : plus aucun lot ne part', async () => {
    const b = await demarre()
    b.fils.delete('conv-1')
    await b.coord.surFinDeTour('conv-100', { ok: true })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    expect(b.coord.plans()[0].statut).toBe('arrete')
    expect(b.coord.plans()[0].raison).toMatch(/fil chef/)
  })

  it('tous les lots finis : plan terminé et dernier réveil du chef avec le bilan', async () => {
    const b = await demarre()
    let derniere: Record<string, unknown> = {}
    for (const [i, fil] of ['conv-100', 'conv-101', 'conv-102', 'conv-103'].entries()) {
      await b.coord.surFinDeTour(fil, { ok: true })
      derniere = await recevoir(b, i + 1)
      await b.coord.surFinDeTour('conv-1', { ok: true })
    }
    const plan = b.coord.plans()[0]
    expect(plan.statut).toBe('termine')
    // Le dernier réveil annonçait le lot 4 à recevoir ; la réception rend le bilan final au chef.
    const dernier = b.lancements.filter((l) => l.fil === 'conv-1').at(-1)?.prompt ?? ''
    expect(dernier).toMatch(/3 faits, 0 en échec, 0 en cours, 0 à faire, 1 à recevoir sur 4/)
    expect(String(derniere.detail)).toMatch(/4 faits, 0 en échec, 0 en cours, 0 à faire sur 4/)
    expect(derniere.plan).toMatchObject({ statut: 'terminé' })
  })

  it('le lot dépendant ne part qu’à la réception de son prérequis ; un refus le renvoie avec son motif', async () => {
    const b = banc()
    const deps = {
      ...plan4,
      lots: [plan4.lots[0], { ...plan4.lots[1], apres: [1] }]
    }
    await b.coord.outil('conv-1', { plan: deps })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100'])
    await b.coord.surFinDeTour('conv-100', { ok: true, texte: 'Groupe 1 traduit.' })
    // Rendu, pas reçu : le lot 2 ne part pas, seul le chef est réveillé.
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-1'])
    const motif = 'le groupe 1 garde 3 chaînes en dur dans src/groupe-1.tsx (lignes 12, 40, 41)'
    const r = await b.coord.outil('conv-1', { action: 'refuser', lot: 1, motif })
    expect(String(r.detail)).toMatch(/lot 1 refusé : il repart dans conv-100 avec ton motif/)
    const relance = b.lancements.at(-1)
    expect(relance?.fil).toBe('conv-100')
    expect(relance?.prompt).toContain(`REFUSÉ par le chef. Son motif : ${motif}`)
    await b.coord.surFinDeTour('conv-100', { ok: true, texte: 'Chaînes retirées.' })
    expect(b.coord.plans()[0].lots[1].etat).toBe('a-faire')
    await recevoir(b, 1)
    expect(b.coord.plans()[0].lots.map((l) => l.etat)).toEqual(['fait', 'en-cours'])
    expect(b.lancements.at(-1)?.fil).toBe('conv-101')
  })

  /*
   * Vu sur plan-d1422f81 (10/12/2026) : le chef refuse le lot 4, qui repart puis finit en ÉCHEC
   * (contrôle final). Son motif de refus restait sur le lot, et le réveil le prenait pour un lot
   * « déjà reçu » : aucun réveil, le lot 5 bloqué derrière lui près d'une heure, sans un mot.
   */
  it('un lot refusé qui repart puis finit en échec réveille le chef', async () => {
    const b = banc()
    const deps = { ...plan4, lots: [plan4.lots[0], { ...plan4.lots[1], apres: [1] }] }
    await b.coord.outil('conv-1', { plan: deps })
    await b.coord.surFinDeTour('conv-100', { ok: true, texte: 'Groupe 1 traduit.' })
    const reveils = (): Array<{ fil: string; prompt: string }> =>
      b.lancements.filter((l) => l.fil === 'conv-1')
    expect(reveils()).toHaveLength(1)
    await b.coord.outil('conv-1', {
      action: 'refuser',
      lot: 1,
      motif: 'il manque la sonde du parcours complet'
    })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(reveils()).toHaveLength(1)
    await b.coord.surFinDeTour('conv-100', {
      ok: false,
      annule: true,
      erreur: 'refusé par le contrôle final'
    })
    expect(b.coord.plans()[0].lots[0].etat).toBe('echec')
    expect(reveils()).toHaveLength(2)
    expect(reveils()[1].prompt).toMatch(/lot 1 « Écrans 1 » : échec/)
  })

  it('un ordre ne contourne pas les refus antérieurs, même après relecture du plan', async () => {
    const b = banc()
    const motif = 'La mesure dépasse encore le seuil demandé.'
    await b.coord.outil('conv-1', {
      plan: { ...plan4, lots: [plan4.lots[0], { ...plan4.lots[1], apres: [1] }] }
    })
    for (let i = 0; i < 2; i++) {
      await b.coord.surFinDeTour('conv-100', { ok: true })
      await b.coord.outil('conv-1', { action: 'refuser', lot: 1, motif })
      await b.coord.surFinDeTour('conv-1', { ok: true })
    }
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const suite = new CoordinateurDesPlans(b.deps)
    const avant = b.lancements.length
    for (let i = 0; i < 2; i++) {
      const r = await suite.lancerParOrdre('conv-1', 'conv-100', motif, b.deps.lancer)
      expect(r.ok).toBe(false)
      expect(r.error).toContain('Relancer')
    }
    expect(suite.plans()[0].lots.map((l) => l.etat)).toEqual(['echec', 'a-faire'])
    expect(suite.plans()[0].toursLances).toBe(3)
    expect(b.lancements).toHaveLength(avant)
    const copie = { ...plan4.lots[0], titre: 'Nouvelle piste' }
    await expect(suite.outil('conv-1', { action: 'ajouter', lots: [copie] })).rejects.toThrow(
      /lot 1.*sans relance/
    )
  })

  it('jumeau : un lot refusé pendant le tour du chef, pas encore refini, ne le réveille pas', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const reveils = (): number => b.lancements.filter((l) => l.fil === 'conv-1').length
    expect(reveils()).toBe(1)
    await b.coord.outil('conv-1', {
      action: 'refuser',
      lot: 1,
      motif: 'il manque la sonde du parcours complet'
    })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    expect(['a-faire', 'en-cours']).toContain(b.coord.plans()[0].lots[0].etat)
    expect(reveils()).toBe(1)
  })

  it('refuser : seul le chef, et un motif qui dit ce qui manque', async () => {
    const b = await demarre()
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await expect(
      b.coord.outil('conv-100', { action: 'refuser', lot: 1, motif: 'il manque les coffres' })
    ).rejects.toThrow(/seul le fil chef refuse/)
    await expect(
      b.coord.outil('conv-1', { action: 'refuser', lot: 1, motif: 'non' })
    ).rejects.toThrow(/« motif » attendu/)
    await expect(b.coord.outil('conv-1', { action: 'refuser', motif: 'x' })).rejects.toThrow(
      /numéro du lot à refuser/
    )
  })
})

describe('CoordinateurDesPlans — outil du chat et redémarrage', () => {
  it('l’outil dépose, rend l’état et relance un lot en échec', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan4 })
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    const etat = (await b.coord.outil('conv-1', { action: 'etat' })) as { tableau: string }
    expect(etat.tableau).toMatch(/1\. Écrans 1 — échec \(tour arrêté avant la fin\) — conv-100/)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    await b.coord.outil('conv-1', { action: 'relancer', lot: 1 })
    // Deux lots tournent (2 et 3) : le lot relancé attend une place, il ne double pas le parallélisme.
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-faire')
    await b.coord.surFinDeTour('conv-101', { ok: true })
    expect(b.coord.plans()[0].lots[0].etat).toBe('en-cours')
    // Relancé dans SON fil, pas dans un nouveau.
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(2)
  })

  it('action inconnue ou sans fil : refus lisible', async () => {
    const b = banc()
    await expect(b.coord.outil('conv-1', { action: 'detruire' })).rejects.toThrow(
      /deposer, etat, relancer/
    )
    await expect(b.coord.outil('', { plan: plan4 })).rejects.toThrow(/fil/)
  })

  it('redémarrage : le plan relu du disque a ses lots en cours interrompus, et sa lecture ne lance rien', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', plan4)
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    const relu = banc({ contenu: b.stockage.contenu })
    const plan = relu.coord.plans()[0]
    expect(plan.statut).toBe('interrompu')
    expect(plan.lots.map((l) => l.etat)).toEqual(['interrompu', 'interrompu', 'a-faire', 'a-faire'])
    expect(relu.lancements).toEqual([])
  })

  it('à la relecture, consulte le registre des tours et adopte le seul fil encore occupé', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan4 })
    const registre = {
      ...b.deps,
      actifs: new Set(['conv-101']),
      tourActif(fil: string) {
        return this.actifs.has(fil)
      }
    }
    const relu = new CoordinateurDesPlans(registre)
    await relu.lancerApresDemarrage()
    const plan = relu.plans()[0]
    expect(plan.lots.map((l) => l.etat)).toEqual(['interrompu', 'en-cours', 'a-faire', 'a-faire'])
    expect(plan.toursLances).toBe(2)
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
  })

  it('un identifiant fourni à l’outil ne donne pas les droits du bouton « Relancer »', async () => {
    const b = banc()
    const lots = [plan4.lots[0], { ...plan4.lots[1], apres: [1] }]
    await b.coord.outil('conv-1', { plan: { lots } })
    await b.coord.surFinDeTour('conv-100', { ok: true, texte: 'Les contrôles ont réussi.' })
    await b.coord.outil('conv-1', {
      action: 'bloquer',
      lot: 1,
      motif: 'La preuve attendue manque toujours.'
    })
    const avant = b.stockage.contenu
    const { id } = b.coord.plans()[0]
    await expect(
      b.coord.outil('conv-1', { action: 'relancer', lot: 1, planId: id, origine: 'tableau' })
    ).rejects.toThrow(/Seul l’utilisateur/)
    expect(b.stockage.contenu).toBe(avant)
    expect(b.coord.plans()[0].toursLances).toBe(1)
    expect((await b.coord.relancer('conv-1', 1, id)).ok).toBe(true)
    expect(b.coord.plans()[0].toursLances).toBe(2)
    expect(b.coord.plans()[0].lots.map((l) => l.etat)).toEqual(['en-cours', 'a-faire'])
  })

  /*
   * Agents qui ont SURVÉCU au redémarrage (objection du juge) : l'app reprend leur tour
   * (`reprendreAppelChat`, index.ts) et annonce leur fin avec `repris`. Ici, les lots 1 et 2
   * tournaient au moment du redémarrage.
   */
  async function redemarre(): Promise<Banc & { planId: string }> {
    const b = banc()
    const a = b.coord.deposer('conv-1', plan4)
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    const relu = banc({ contenu: b.stockage.contenu, premierFil: 102 })
    relu.fils.add('conv-100')
    relu.fils.add('conv-101')
    return { ...relu, planId: a.plan.id }
  }

  it('redémarrage : l’agent repris du lot 1 finit — lot noté, compte rendu au chef, réveil, rien ne repart seul', async () => {
    const r = await redemarre()
    await r.coord.surFinDeTour('conv-100', { ok: true, repris: true, texte: 'Groupe 1 traduit.' })
    const plan = r.coord.plans()[0]
    expect(plan.lots.map((l) => l.etat)).toEqual(['a-recevoir', 'interrompu', 'a-faire', 'a-faire'])
    expect(plan.statut).toBe('interrompu')
    expect(r.journal()).toHaveLength(1)
    expect(r.journal()[0]).toMatchObject({ a: 'conv-1', de: { fil: 'conv-100' } })
    expect(r.lancements.map((l) => l.fil)).toEqual(['conv-1'])
  })

  it('« Reprendre » pendant que l’agent repris du lot 2 tourne : aucun second agent dans son fil', async () => {
    const r = await redemarre()
    r.actifs.add('conv-101')
    const rep = await r.coord.reprendre('conv-1', r.planId)
    expect(rep.ok).toBe(true)
    expect(r.lancements.filter((l) => l.fil === 'conv-101')).toEqual([])
    // Lot 1 repart dans son fil libre ; le lot 2 est adopté (il garde sa place) : rien d'autre.
    expect(r.lancements.map((l) => l.fil)).toEqual(['conv-100'])
    expect(r.coord.plans()[0].lots.map((l) => l.etat)).toEqual([
      'en-cours',
      'en-cours',
      'a-faire',
      'a-faire'
    ])
    // Sa fin, une fois le fil relâché, note le lot 2 et lance le lot suivant.
    r.actifs.delete('conv-101')
    await r.coord.surFinDeTour('conv-101', { ok: true, repris: true })
    expect(r.coord.plans()[0].lots[1].etat).toBe('a-recevoir')
    expect(r.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-102', 'conv-1'])
  })

  it('jumeau : « Reprendre » avec des fils libres relance les lots interrompus dans LEUR fil', async () => {
    const r = await redemarre()
    await r.coord.reprendre('conv-1', r.planId)
    expect(r.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
  })

  it('un lot relancé dont le fil est occupé attend la fin de ce tour, puis repart dans son fil', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', { ...plan4, lots: plan4.lots.slice(0, 2) })
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    // Quelqu'un tape pendant que le chef relance le lot 1.
    b.actifs.add('conv-100')
    const avant = b.lancements.length
    await b.coord.relancer('conv-1', 1)
    expect(b.lancements.slice(avant).filter((l) => l.fil === 'conv-100')).toEqual([])
    b.actifs.delete('conv-100')
    await b.coord.surFinDeTour('conv-100', { ok: true })
    expect(b.lancements.slice(avant).map((l) => l.fil)).toEqual(['conv-100'])
    expect(b.coord.plans()[0].lots[0].etat).toBe('en-cours')
  })

  /*
   * Lot 3 : l'utilisateur relance au bouton du tableau, qui nomme le plan qu'il voit.
   * Même règle que l'agent : le lot repart dans SON fil et compte un tour.
   */
  it('relance par l’utilisateur (plan nommé) : le lot repart dans son fil et compte un tour', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', { ...plan4, lots: plan4.lots.slice(0, 2) })
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    await recevoir(b, 2)
    await b.coord.surFinDeTour('conv-1', { ok: true })
    const avant = b.coord.plans()[0]
    expect(avant.statut).toBe('bloque')
    expect(avant.jugementFinal).toBeUndefined()
    const r = await b.coord.relancer('conv-1', 1, a.plan.id)
    expect(r.ok).toBe(true)
    const apres = b.coord.plans()[0]
    expect(apres.lots[0]).toMatchObject({ etat: 'en-cours', fil: 'conv-100' })
    expect(apres.toursLances).toBe(avant.toursLances + 1)
    expect(apres.statut).toBe('en-cours')
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(2)
  })

  it('relance par l’utilisateur : refusée pour un autre fil, permise au-delà de l’ancien plafond', async () => {
    const b = banc()
    const a = b.coord.deposer('conv-1', { ...plan4, lots: plan4.lots.slice(0, 2) })
    if (!a.ok) throw new Error(a.erreur)
    await b.coord.accepter('conv-1', a.plan.id)
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    // Un tableau périmé ou un autre fil ne relance pas le lot d'un plan qui n'est pas le sien.
    const ailleurs = await b.coord.relancer('conv-2', 1, a.plan.id)
    expect(ailleurs).toMatchObject({ ok: false, erreur: expect.stringMatching(/inconnu/) })
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(1)
    expect(b.coord.plans()[0].lots[0].etat).toBe('echec')
    // 2 tours pour 2 lots : l'ancien plafond donné à 2 refusait cette relance.
    expect(b.coord.plans()[0].toursLances).toBe(2)
    const relance = await b.coord.relancer('conv-1', 1, a.plan.id)
    expect(relance.ok).toBe(true)
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(2)
    expect(b.coord.plans()[0]).toMatchObject({ toursLances: 3, lots: [{ etat: 'en-cours' }, {}] })
  })

  it('un fichier de plans illisible ne bloque pas le démarrage', () => {
    const b = banc({ contenu: '{pas du json' })
    expect(b.coord.plans()).toEqual([])
  })

  /*
   * Plafond de tours retiré (2026-12-19) : un plan enregistré avant, sur ce poste ou dans le paquet
   * d'un poste pas encore à jour, porte encore `plafondTours`, et peut-être « plafond atteint ».
   */
  const auPlafond = {
    id: 'plan-ancien',
    chef: 'conv-1',
    cle: 'abc',
    titre: 'Ancien',
    creeLe: 10,
    parallele: 2,
    plafondTours: 2,
    toursAccordes: 1,
    toursLances: 2,
    statut: 'plafond-atteint',
    raison: 'plafond de 2 tours atteint : 1 lot restant.',
    avertissements: [],
    lots: [
      { rang: 1, titre: 'A', demande: 'Lire', fichiers: [], etat: 'fait', fil: 'conv-99' },
      { rang: 2, titre: 'B', demande: 'Écrire', fichiers: [], etat: 'a-faire' }
    ]
  }

  it('un plan enregistré au plafond se recharge « arrêté », sans plafond, et « Reprendre » le relance', async () => {
    const b = banc({ contenu: JSON.stringify({ version: 1, plans: [auPlafond] }) })
    expect(b.coord.plans()[0]).toMatchObject({ statut: 'arrete', toursLances: 2 })
    expect(b.stockage.contenu).not.toMatch(/plafondTours|toursAccordes|plafond-atteint/)
    expect(b.lancements).toEqual([])
    const repris = await b.coord.reprendre('conv-1', 'plan-ancien')
    expect(repris.ok).toBe(true)
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100'])
    expect(b.coord.plans()[0]).toMatchObject({ statut: 'en-cours', toursLances: 3 })
  })

  it('le plan d’un paquet venu d’un poste pas à jour s’importe, même arrêté au plafond', () => {
    const b = banc()
    const pose = b.coord.importer(auPlafond as unknown as Parameters<Banc['coord']['importer']>[0])
    expect(pose).toMatchObject({ id: 'plan-ancien', statut: 'arrete', toursLances: 2 })
    expect(pose).not.toHaveProperty('plafondTours')
  })
})

/*
 * Plus aucun plan n'attend un redémarrage d'Autowin : chaque changement du moteur arrêtait les plans à
 * la fin de leur lot jusqu'au redémarrage suivant. Seule la fermeture retient encore un lancement.
 */
describe('CoordinateurDesPlans — un redémarrage n’arrête plus les plans', () => {
  it('un lot fini lance aussitôt le suivant', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan4 })
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    await recevoir(b, 1)
    const plan = b.coord.plans()[0]
    expect(plan.lots.map((l) => l.etat)).toEqual(['fait', 'en-cours', 'en-cours', 'a-faire'])
    expect(plan.raison).toBeUndefined()
  })

  it('un poste plein ne laisse tourner qu’un lot à la fois ; dès qu’il se libère, le reste part', async () => {
    let plein = true
    const b = banc({ extra: { prendrePlace: () => !plein } })
    const etats = (): string[] => b.coord.plans()[0].lots.map((l) => l.etat)
    const libres = { ...plan4, parallele: 4 }
    await b.coord.outil('conv-1', { plan: libres })
    expect(etats()).toEqual(['en-cours', 'a-faire', 'a-faire', 'a-faire'])
    plein = false
    await b.coord.lancerApresDemarrage()
    expect(etats()).toEqual(['en-cours', 'en-cours', 'en-cours', 'en-cours'])
  })

  it('pendant la fermeture, même un plan sans lot terminé ne démarre plus', async () => {
    const b = banc({ extra: { fermetureEngagee: () => true } })
    await b.coord.outil('conv-1', { plan: plan4 })
    expect(b.lancements).toHaveLength(0)
    expect(b.coord.plans()[0].lots.every((lot) => lot.etat === 'a-faire')).toBe(true)
  })

  it('enregistré pendant une ancienne pause, le plan repart au démarrage sans la montrer ; un plan interrompu ne part pas avec lui', async () => {
    const ferme = { oui: false }
    const b = banc({ extra: { fermetureEngagee: () => ferme.oui } })
    await b.coord.outil('conv-1', { plan: plan4 })
    ferme.oui = true
    for (const fil of ['conv-100', 'conv-101']) await b.coord.surFinDeTour(fil, { ok: true })
    await b.coord.surFinDeTour('conv-1', { ok: true })
    await recevoir(b, 1)
    await recevoir(b, 2)
    const enregistre = JSON.parse(b.stockage.contenu)
    enregistre.plans[0].raison = RAISON_PAUSE_ABANDONNEE
    const relu = banc({ contenu: JSON.stringify(enregistre), premierFil: 102 })
    expect(relu.coord.plans()[0].statut).toBe('en-cours')
    expect(relu.coord.plans()[0].raison).toBeUndefined()
    expect(relu.lancements).toEqual([])
    await relu.coord.lancerApresDemarrage()
    expect(relu.lancements.map((l) => l.fil)).toEqual(['conv-102', 'conv-103'])
    // Jumeau : des lots tournaient au redémarrage. Ils attendent que les agents survivants soient
    // connus (`reprendreApresRedemarrage`), ce passage-ci ne les lance pas.
    const coupe = banc()
    await coupe.coord.outil('conv-1', { plan: plan4 })
    const reluCoupe = banc({ contenu: coupe.stockage.contenu, premierFil: 102 })
    await reluCoupe.coord.lancerApresDemarrage()
    expect(reluCoupe.lancements).toEqual([])
    expect(reluCoupe.coord.plans()[0].statut).toBe('interrompu')
  })
})

/*
 * 2026-10-29 — les gestes repris des threads de claude.exe, au niveau du coordinateur :
 * un lot ne lance pas de plan (claude.exe refuse qu'une session lancée par une autre en démarre
 * une), une décision notée par un lot atteint les lots suivants, le chef ajoute des lots à son plan
 * lancé, et le modèle d'un lot part avec son tour.
 */
describe('CoordinateurDesPlans — décisions, ajouts, modèle et garde des lots (conv-1284)', () => {
  const plan2 = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    titre: 'Chantier',
    parallele: 1,
    lots: [
      {
        titre: 'Cœur',
        demande: '/build le cœur',
        critere: 'le résultat se constate et ses tests passent',
        fichiers: ['src/coeur.ts']
      },
      {
        titre: 'Écran',
        demande: '/build l’écran',
        critere: 'le résultat se constate et ses tests passent',
        fichiers: ['src/ecran.tsx']
      }
    ],
    ...extra
  })

  it('le fil d’un lot ne dépose pas de plan tant que le sien vit ; le chef le peut après la fin', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    const r = b.coord.deposer('conv-100', plan4)
    expect(r).toMatchObject({
      ok: false,
      erreur: expect.stringMatching(
        /lot 1 du plan plan-p1 \(chef conv-1\).*un lot ne lance pas de plan/
      )
    })
    await expect(b.coord.outil('conv-100', { plan: plan4 })).rejects.toThrow(/un lot ne lance pas/)
    // Jumeau : plan fini, le fil redevient libre de mener un chantier à lui.
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    await recevoir(b, 1)
    await recevoir(b, 2)
    expect(b.coord.plans()[0].statut).toBe('termine')
    expect(b.coord.deposer('conv-100', plan4).ok).toBe(true)
  })

  it('une décision notée par un lot part dans le message du lot suivant et dans le réveil du chef', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    const note = (await b.coord.outil('conv-100', {
      action: 'noter',
      decision: 'le module s’appelle carte-du-plan.ts'
    })) as { detail: string }
    expect(note.detail).toMatch(/décision notée \(lot 1\)/)
    expect(b.coord.plans()[0].decisions).toEqual([
      { texte: 'le module s’appelle carte-du-plan.ts', de: 'lot 1', le: expect.any(Number) }
    ])
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const suivant = b.lancements.find((l) => l.fil === 'conv-101')
    expect(suivant?.prompt).toContain('- le module s’appelle carte-du-plan.ts (lot 1)')
    const reveil = b.lancements.find((l) => l.fil === 'conv-1')
    expect(reveil?.prompt).toContain(
      'Décisions notées par les lots : « le module s’appelle carte-du-plan.ts » (lot 1).'
    )
    // Un fil hors de tout plan n'a rien où noter.
    await expect(b.coord.outil('conv-9', { action: 'noter', decision: 'x' })).rejects.toThrow(
      /aucun plan dans ce fil/
    )
  })

  it('le chef ajoute des lots à son plan lancé ; un lot ne le peut pas', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2({ parallele: 2 }) })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    await expect(
      b.coord.outil('conv-100', {
        action: 'ajouter',
        plan: { lots: [{ demande: 'x', critere: 'le résultat se constate et ses tests passent' }] }
      })
    ).rejects.toThrow(/seul le fil chef/)
    const r = (await b.coord.outil('conv-1', {
      action: 'ajouter',
      plan: JSON.stringify({
        lots: [
          {
            titre: 'Tests',
            demande: '/build les tests',
            critere: 'le résultat se constate et ses tests passent',
            fichiers: ['src/x.test.ts'],
            apres: [1]
          }
        ]
      })
    })) as { detail: string }
    expect(r.detail).toMatch(/1 lot ajouté \(rang 3\)\./)
    expect(r.detail).not.toMatch(/plafond/)
    const plan = b.coord.plans()[0]
    expect(plan.lots[2]).toMatchObject({ rang: 3, etat: 'a-faire', apres: [1] })
    // Il attend le lot 1 : sa fin ne suffit pas, il part à la réception du chef.
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const partiAvant = b.lancements.some((l) => l.fil === 'conv-102')
    expect(partiAvant).toBe(false)
    await recevoir(b, 1)
    expect(
      b.lancements.some((l) => l.fil === 'conv-102' && l.prompt.startsWith('/build les tests'))
    ).toBe(true)
  })

  it('le modèle d’un lot part avec son tour ; un lot sans modèle n’en impose aucun', async () => {
    const appels: Array<{ fil: string; modele?: string; args: number }> = []
    const b = banc({
      lancer: async (...args) => {
        appels.push({ fil: args[0], modele: args[2], args: args.length })
        return { ok: true, turnId: `t-${args[0]}` }
      }
    })
    const avecModele = plan2({ parallele: 2 })
    ;(avecModele.lots as Array<Record<string, unknown>>)[1].modele = 'haiku'
    await b.coord.outil('conv-1', { plan: avecModele })
    expect(appels).toEqual([
      { fil: 'conv-100', modele: undefined, args: 2 },
      { fil: 'conv-101', modele: 'haiku', args: 3 }
    ])
  })

  /*
   * 2026-10-29, demande de l'utilisateur : une décision notée part AUSSI par message aux
   * lots déjà en cours — avant, seuls les lots partis ensuite la recevaient.
   */
  it('une décision notée part par message aux lots EN COURS : ni à son auteur, ni aux lots finis', async () => {
    const b = banc()
    const plan3 = plan2({ parallele: 3 })
    ;(plan3.lots as unknown[]).push({
      titre: 'Tests',
      demande: '/build les tests',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: ['src/t.test.ts']
    })
    await b.coord.outil('conv-1', { plan: plan3 })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101', 'conv-102'])
    await b.coord.surFinDeTour('conv-100', { ok: true })
    const avant = b.journal().length
    // Le lot 2 note : seul le lot 3, encore en cours, est prévenu — pas le lot 1 (fini) ni le lot 2 lui-même.
    const parLot = (await b.coord.outil('conv-101', {
      action: 'noter',
      decision: 'les états restent en français côté moteur'
    })) as { detail: string }
    const duLot = b.journal().slice(avant)
    expect(duLot.map((m) => [(m.de as { fil: string }).fil, m.a])).toEqual([
      ['conv-101', 'conv-102']
    ])
    expect(String(duLot[0].texte)).toMatch(
      /^Décision notée dans le plan « Chantier » \(plan-p1\) par lot 2 : les états restent en français côté moteur\n/
    )
    expect(parLot.detail).toMatch(/envoyée aux lots en cours : conv-102/)
    // Le chef note : les deux lots en cours sont prévenus, de la part du chef.
    const parChef = (await b.coord.outil('conv-1', {
      action: 'noter',
      decision: 'en anglais, « lot » se dit « batch »'
    })) as { detail: string }
    const duChef = b.journal().slice(avant + 1)
    expect(duChef.map((m) => [(m.de as { fil: string }).fil, m.a])).toEqual([
      ['conv-1', 'conv-101'],
      ['conv-1', 'conv-102']
    ])
    expect(parChef.detail).toMatch(/envoyée aux lots en cours : conv-101, conv-102/)
    // La même décision notée deux fois ne repart pas.
    await b.coord.outil('conv-1', {
      action: 'noter',
      decision: 'en anglais, « lot » se dit « batch »'
    })
    expect(b.journal().length).toBe(avant + 3)
  })

  it('aucun lot en cours : la décision est notée sans message, le détail le dit', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    await b.coord.surFinDeTour('conv-100', { ok: true })
    await b.coord.surFinDeTour('conv-101', { ok: true })
    const avant = b.journal().length
    const r = (await b.coord.outil('conv-1', { action: 'noter', decision: 'x vaut y' })) as {
      detail: string
    }
    expect(b.journal().length).toBe(avant)
    expect(r.detail).toMatch(/aucun lot en cours à prévenir/)
  })

  /*
   * 2026-10-29, demande de l'utilisateur : la réponse du chef à un lot bloqué part en
   * ORDRE et relance elle-même le fil du lot ; le coordinateur le suit comme une relance.
   */
  const bloque = async (b: Banc): Promise<void> => {
    await b.coord.outil('conv-1', { plan: plan2() })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      texte: 'Il me manque le nom du module.\n\n⛔ Bloqué : j’attends la réponse du chef'
    })
  }
  const ordre =
    'Ordre de conv-1 (message msg-1, écrit par l’agent de ce fil) :\n\nle module s’appelle carte.ts'

  it('après un refus, la réponse du chef relance le lot même après redémarrage', async () => {
    const b = banc()
    await bloque(b)
    const plan = b.coord.plans()[0]
    const refus = 'Attendre le contrôle déjà programmé avant de reprendre.'
    const sauvegarde = {
      ...plan,
      toursLances: 11,
      lots: [
        { ...plan.lots[0], refus },
        { ...plan.lots[1], etat: 'fait' }
      ]
    }
    const relu = banc({ contenu: JSON.stringify({ version: 1, plans: [sauvegarde] }) })
    relu.fils.add('conv-100')
    await relu.coord.lancerApresDemarrage()
    const avant = relu.coord.plans()[0]
    expect(await relu.coord.relancer('conv-1', 1, plan.id)).toMatchObject({
      ok: false,
      erreur: expect.stringMatching(/réponse du chef/)
    })
    await expect(relu.coord.outil('conv-1', { action: 'relancer', lot: 1 })).rejects.toThrow(
      /réponse du chef/
    )
    expect(relu.lancements).toHaveLength(0)
    expect(relu.coord.plans()[0]).toEqual(avant)
    const appels: string[] = []
    await relu.coord.lancerParOrdre('conv-1', 'conv-100', ordre, async (_fil, prompt) => {
      appels.push(prompt)
      return { ok: true, turnId: 'dernier' }
    })
    expect(appels).toHaveLength(1)
    expect(appels[0]).toContain(ordre)
    expect(appels[0]).toContain('répond à ta question')
    expect(appels[0]).not.toContain('motif du refus')
    expect(relu.coord.plans()[0].toursLances).toBe(12)
    expect(relu.coord.plans()[0].lots[0]).toMatchObject({
      etat: 'en-cours',
      refus,
      tour: 'dernier'
    })
  })

  it('l’ordre du chef relance le lot bloqué dans SON fil : en cours, un tour compté, sa fin notée', async () => {
    const b = banc()
    await bloque(b)
    const avantOrdre = b.coord.plans()[0]
    expect(avantOrdre.lots[0]).toMatchObject({ etat: 'attend-chef', fil: 'conv-100' })
    const lances: Array<{ fil: string; prompt: string }> = []
    const r = await b.coord.lancerParOrdre('conv-1', 'conv-100', ordre, async (fil, prompt) => {
      lances.push({ fil, prompt })
      return { ok: true, turnId: 'tour-ordre' }
    })
    expect(r).toEqual({ ok: true, turnId: 'tour-ordre' })
    expect(lances).toHaveLength(1)
    expect(lances[0].fil).toBe('conv-100')
    expect(lances[0].prompt.startsWith(ordre)).toBe(true)
    expect(lances[0].prompt).toMatch(/Ce fil fait le lot 1 sur 2 du plan « Chantier »/)
    expect(lances[0].prompt).toMatch(/inutile de lui écrire en plus/)
    const pendant = b.coord.plans()[0]
    expect(pendant.lots[0]).toMatchObject({ etat: 'en-cours', fil: 'conv-100', tour: 'tour-ordre' })
    expect(pendant.toursLances).toBe(avantOrdre.toursLances + 1)
    // Aucun second tour : l'app n'a pas relancé le lot elle-même.
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(1)
    const avant = b.journal().length
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      tour: 'tour-ordre',
      texte: 'Fait : carte.ts créé.'
    })
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-recevoir')
    const cr = b.journal().slice(avant)
    expect(cr.map((m) => [(m.de as { fil: string }).fil, m.a])).toEqual([['conv-100', 'conv-1']])
    expect(String(cr[0].texte)).toMatch(/^Lot 1\/2 « Cœur » : à recevoir par le chef dans conv-100/)
  })

  it('l’ordre du chef à un lot RENDU vaut refus : son texte est le motif, sa fin le rend à recevoir', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    await b.coord.surFinDeTour('conv-100', { ok: true, texte: 'Cœur écrit.' })
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-recevoir')
    const corrige = 'le cœur ne gère pas le plan vide : ajoute ce cas et son test'
    const lances: Array<{ fil: string; prompt: string }> = []
    const r = await b.coord.lancerParOrdre('conv-1', 'conv-100', corrige, async (fil, prompt) => {
      lances.push({ fil, prompt })
      return { ok: true, turnId: 'tour-refus' }
    })
    expect(r.ok).toBe(true)
    expect(lances[0].prompt.startsWith(corrige)).toBe(true)
    expect(lances[0].prompt).toMatch(/l’ordre ci-dessus est le motif du refus de ton lot/)
    expect(b.coord.plans()[0].lots[0]).toMatchObject({
      etat: 'en-cours',
      refus: corrige,
      tour: 'tour-refus'
    })
    await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-refus' })
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-recevoir')
  })

  /*
   * Course vue sur le lot 2 du plan-9817a640 (13/11) : le lot en échec est relancé (bouton
   * « Relancer ») sans place libre, il attend « à faire » dans son fil ; 25 s plus tard, l'ordre du
   * chef à ce fil partait HORS du plan — tour non suivi, et le lot serait reparti de zéro ensuite.
   */
  it('l’ordre du chef à un lot relancé qui attend une place le reprend : en cours, suivi, sans second départ', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    // Le lot 2 a pris l'unique place ; le lot 1, relancé, attend.
    expect(b.coord.plans()[0].lots[1].etat).toBe('en-cours')
    await b.coord.relancer('conv-1', 1)
    const enAttente = b.coord.plans()[0]
    expect(enAttente.lots[0]).toMatchObject({ etat: 'a-faire', fil: 'conv-100' })
    const lances: Array<{ fil: string; prompt: string }> = []
    const r = await b.coord.lancerParOrdre(
      'conv-1',
      'conv-100',
      'reprends ton travail dans ta copie',
      async (fil, prompt) => {
        lances.push({ fil, prompt })
        return { ok: true, turnId: 'tour-ordre' }
      }
    )
    expect(r.ok).toBe(true)
    expect(b.coord.plans()[0].lots[0]).toMatchObject({ etat: 'en-cours', tour: 'tour-ordre' })
    expect(b.coord.plans()[0].toursLances).toBe(enAttente.toursLances + 1)
    expect(lances[0].prompt).toMatch(/Ce fil fait le lot 1 sur 2/)
    expect(lances[0].prompt).toMatch(/relance ton lot après son échec/)
    expect(lances[0].prompt).not.toMatch(/répond à ta question/)
    // La fin du lot 2 libère la place : le lot 1, déjà en cours, ne repart pas une seconde fois.
    await b.coord.surFinDeTour('conv-101', { ok: true })
    expect(b.lancements.filter((l) => l.fil === 'conv-100')).toHaveLength(1)
    await b.coord.surFinDeTour('conv-100', { ok: true, tour: 'tour-ordre' })
    expect(b.coord.plans()[0].lots[0].etat).toBe('a-recevoir')
  })

  /*
   * 2026-10-29, demande de l'utilisateur : « attend le chef » est un état à part — le
   * tableau, le compte rendu et le réveil du chef le disent, et le plan ne se clôt pas sans réponse.
   */
  it('un lot qui pose sa question au chef « attend le chef » : compte rendu, réveil, plan ouvert', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2({ parallele: 2 }) })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      texte: 'Quel nom pour le module ?\n\n⛔ Bloqué : j’attends la réponse du chef'
    })
    const plan = b.coord.plans()[0]
    expect(plan.lots[0]).toMatchObject({ etat: 'attend-chef', fil: 'conv-100' })
    const cr = b.journal().at(-1)
    expect(String(cr?.texte)).toMatch(
      /^Lot 1\/2 « Cœur » : attend le chef dans conv-100 \(question posée au chef/
    )
    const reveil = b.lancements.filter((l) => l.fil === 'conv-1').at(-1)
    expect(reveil?.prompt).toMatch(/lot 1 « Cœur » : attend le chef/)
    expect(reveil?.prompt).toMatch(/un lot qui attend ta réponse \(état « attend le chef »\)/)
    // L'autre lot finit : le plan reste ouvert, il attend la réponse du chef.
    await b.coord.surFinDeTour('conv-101', { ok: true })
    expect(b.coord.plans()[0]).toMatchObject({
      statut: 'en-cours',
      raison: expect.stringMatching(/le lot 1 attend la réponse du chef/)
    })
    // Le relu du disque garde l'état (un état inconnu ferait sauter tout le plan).
    expect(banc({ contenu: b.stockage.contenu }).coord.plans()[0].lots[0].etat).toBe('attend-chef')
  })

  it('l’ordre du chef relance le lot avec SON modèle (pas celui du fil par défaut)', async () => {
    const b = banc()
    const avecModele = plan2()
    ;(avecModele.lots as Array<Record<string, unknown>>)[0].modele = 'sonnet'
    await b.coord.outil('conv-1', { plan: avecModele })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      texte: '⛔ Bloqué : j’attends la réponse du chef'
    })
    const appels: Array<{ fil: string; modele?: string }> = []
    await b.coord.lancerParOrdre('conv-1', 'conv-100', ordre, async (fil, _prompt, modele) => {
      appels.push({ fil, modele })
      return { ok: true }
    })
    expect(appels).toEqual([{ fil: 'conv-100', modele: 'sonnet' }])
  })

  it('jumeaux : ordre d’un autre fil, ou vers un lot qui n’est pas en échec — lancement inchangé, plan intact', async () => {
    const b = banc()
    await bloque(b)
    const plan = b.coord.plans()[0]
    const lances: string[] = []
    const lancer = async (_fil: string, prompt: string): Promise<{ ok: boolean }> => {
      lances.push(prompt)
      return { ok: true }
    }
    await b.coord.lancerParOrdre('conv-9', 'conv-100', ordre, lancer)
    await b.coord.lancerParOrdre('conv-1', 'conv-101', ordre, lancer)
    expect(lances).toEqual([ordre, ordre])
    expect(b.coord.plans()[0]).toEqual(plan)
  })

  it('au-delà de l’ancien plafond, l’ordre du chef relance encore le lot qui l’attend', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: plan2() })
    await b.coord.surFinDeTour('conv-100', {
      ok: true,
      texte: '⛔ Bloqué : j’attends la réponse du chef'
    })
    // 2 tours pour 2 lots : un plafond donné à 2 refusait cet ordre.
    expect(b.coord.plans()[0].toursLances).toBe(2)
    let appele = false
    const r = await b.coord.lancerParOrdre('conv-1', 'conv-100', ordre, async () => {
      appele = true
      return { ok: true }
    })
    expect(appele).toBe(true)
    expect(r).toMatchObject({ ok: true })
    expect(b.coord.plans()[0]).toMatchObject({ toursLances: 3, lots: [{ etat: 'en-cours' }, {}] })
  })

  /*
   * 2026-10-29, demande de l'utilisateur : une relance compte un tour AVANT de lancer
   * (la place est réservée). Si le tour ne démarre pas, ce tour n'a rien coûté : il est décompté,
   * que la relance vienne du chef, de l'utilisateur ou d'un ordre.
   */
  const bancARefus = (): { b: Banc; refuser: (oui: boolean) => void } => {
    let refus = false
    const b = banc({
      lancer: async (fil) =>
        refus ? { ok: false, error: 'conversation introuvable' } : { ok: true, turnId: `t-${fil}` }
    })
    return { b, refuser: (oui) => (refus = oui) }
  }
  const enEchec = async (b: Banc): Promise<number> => {
    await b.coord.outil('conv-1', { plan: plan2({ parallele: 2 }) })
    await b.coord.surFinDeTour('conv-100', { ok: false, annule: true, erreur: 'build rouge' })
    expect(b.coord.plans()[0].lots[0].etat).toBe('echec')
    return b.coord.plans()[0].toursLances
  }

  it('relance du chef qui ne démarre pas : lot en échec, tour décompté', async () => {
    const { b, refuser } = bancARefus()
    const tours = await enEchec(b)
    refuser(true)
    await b.coord.outil('conv-1', { action: 'relancer', lot: 1 })
    const plan = b.coord.plans()[0]
    expect(plan.lots[0]).toMatchObject({ etat: 'echec' })
    expect(plan.lots[0].raison).toMatch(/lancement refusé : conversation introuvable/)
    expect(plan.toursLances).toBe(tours)
    // Jumeau : la relance qui démarre garde son tour.
    refuser(false)
    await b.coord.outil('conv-1', { action: 'relancer', lot: 1 })
    expect(b.coord.plans()[0].lots[0].etat).toBe('en-cours')
    expect(b.coord.plans()[0].toursLances).toBe(tours + 1)
  })

  it('relance de l’utilisateur (bouton du tableau) qui ne démarre pas : tour rendu', async () => {
    const { b, refuser } = bancARefus()
    const tours = await enEchec(b)
    refuser(true)
    const r = await b.coord.relancer('conv-1', 1, b.coord.plans()[0].id)
    expect(r.ok).toBe(true)
    expect(b.coord.plans()[0].lots[0].etat).toBe('echec')
    expect(b.coord.plans()[0].toursLances).toBe(tours)
  })

  it('ordre du chef dont le tour ne démarre pas : lot en échec, tour rendu', async () => {
    const { b } = bancARefus()
    const tours = await enEchec(b)
    const r = await b.coord.lancerParOrdre(
      'conv-1',
      'conv-100',
      'Ordre de conv-1 : vas-y',
      async () => ({
        ok: false,
        error: 'session introuvable'
      })
    )
    expect(r.ok).toBe(false)
    const plan = b.coord.plans()[0]
    expect(plan.lots[0].etat).toBe('echec')
    expect(plan.lots[0].raison).toMatch(
      /réveil par l’ordre du chef non lancé : session introuvable/
    )
    expect(plan.toursLances).toBe(tours)
  })

  it('le premier lancement d’un lot qui ne démarre pas ne compte pas non plus de tour', async () => {
    const { b, refuser } = bancARefus()
    refuser(true)
    await b.coord.outil('conv-1', { plan: plan2() })
    const plan = b.coord.plans()[0]
    expect(plan.lots.map((l) => l.etat)).toEqual(['echec', 'echec'])
    expect(plan.toursLances).toBe(0)
  })

  it('un plan enregistré à 3 (l’ancien maximum) est relu au maximum d’aujourd’hui ; 2 reste 2', async () => {
    // plan-fa346ed4 : déposé avant le 2026-11-20, il portait 3 et gardait 10 lots prêts en file.
    for (const [enregistre, relu] of [
      [3, PARALLELE_MAX],
      [2, 2]
    ] as const) {
      const b = banc()
      await b.coord.outil('conv-1', { plan: plan2() })
      const disque = JSON.parse(b.stockage.contenu) as { plans: Array<Record<string, unknown>> }
      disque.plans[0].parallele = enregistre
      expect(banc({ contenu: JSON.stringify(disque) }).coord.plans()[0].parallele).toBe(relu)
    }
  })

  it('le contexte et les décisions survivent au disque ; une décision abîmée est sautée', async () => {
    const b = banc()
    await b.coord.outil('conv-1', {
      plan: plan2({
        contexte:
          'Refondre le tableau des lots. Décidé : aucune couleur en dur, les textes passent par textes-ecrans.'
      })
    })
    await b.coord.outil('conv-1', { action: 'noter', decision: 'on garde le nom TableauDesLots' })
    const disque = JSON.parse(b.stockage.contenu) as { plans: Array<Record<string, unknown>> }
    ;(disque.plans[0].decisions as unknown[]).push({ texte: 42 })
    const relu = banc({ contenu: JSON.stringify(disque) })
    const plan = relu.coord.plans()[0]
    expect(plan.contexte).toMatch(/^Refondre le tableau des lots/)
    expect(plan.decisions).toEqual([
      { texte: 'on garde le nom TableauDesLots', de: 'chef', le: expect.any(Number) }
    ])
  })
})

/*
 * LE BOUTON DU WORKFLOW INTELLIGENT PASSE PAR LE PLAN (2026-10-30). Depuis le 22/10, 4
 * sélections ont prévu 12 lots dans la file en mémoire de la vue : 4 sont partis, aucun lot 2 n'a
 * jamais quitté cette file, sans une trace. Le clic dépose donc un plan : durable, en parallèle,
 * repris après un redémarrage, et le lot coupé par le quota suspend les autres.
 */
describe('CoordinateurDesPlans — le bouton du workflow intelligent', () => {
  const selection = (n = 4, nom = 'Piste'): unknown => ({
    titre: 'Sélection du scout : 4 pistes',
    contexte:
      'Pistes cochées par l’utilisateur dans le panneau des candidats du scout. Chaque lot ne traite que ses pistes.',
    lots: Array.from({ length: n }, (_, i) => ({
      titre: `${nom} ${i + 1}`,
      demande: `Traite ce candidat issu du scout interne d'Autowin :\n\n1. ${nom} ${i + 1}`,
      critere: 'le résultat se constate et ses tests passent',
      fichiers: [`src/${nom.toLowerCase()}-${i + 1}.ts`]
    }))
  })

  it('un clic lance le plan : toutes les pistes partent ensemble, chacune dans son fil', async () => {
    // Depuis le 2026-11-20, plus de file de 3 : des pistes sans fichier commun partent toutes.
    const b = banc()
    const r = await b.coord.lancerSelection('conv-1', selection())
    expect(r.ok).toBe(true)
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101', 'conv-102', 'conv-103'])
  })

  it('le lot garde sa demande EN TÊTE : un /build y reste reconnu', async () => {
    const b = banc()
    const plan = selection(2) as { lots: Array<{ demande: string }> }
    plan.lots[0]!.demande = `/build\n${plan.lots[0]!.demande}`
    await b.coord.lancerSelection('conv-1', plan)
    expect(b.lancements[0]!.prompt.split('\n')[0]).toBe('/build')
  })

  it('un second clic sur la même sélection ne relance rien', async () => {
    const b = banc()
    await b.coord.lancerSelection('conv-1', selection())
    const r = await b.coord.lancerSelection('conv-1', selection())
    expect(r.ok && r.deja).toBe(true)
    expect(b.lancements).toHaveLength(4)
  })

  it('une AUTRE sélection pendant le plan s’ajoute à lui, au lieu d’être refusée', async () => {
    const b = banc()
    await b.coord.lancerSelection('conv-1', selection())
    const r = await b.coord.lancerSelection('conv-1', selection(2, 'Autre'))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.plan.lots.map((l) => l.titre).slice(-2)).toEqual(['Autre 1', 'Autre 2'])
  })

  it('le plan survit au redémarrage : les lots restants sont sur disque, « Reprendre » les relance', async () => {
    const b = banc()
    await b.coord.lancerSelection('conv-1', selection())
    const apres = new CoordinateurDesPlans(b.deps)
    const vu = apres.planDuFil('conv-1')
    expect(vu?.plan.statut).toBe('interrompu')
    expect(vu?.plan.lots.map((l) => l.etat)).toEqual([
      'interrompu',
      'interrompu',
      'interrompu',
      'interrompu'
    ])
    const r = await apres.reprendre('conv-1', vu!.plan.id)
    expect(r.ok).toBe(true)
    expect(apres.planDuFil('conv-1')?.plan.lots.filter((l) => l.etat === 'en-cours')).toHaveLength(
      4
    )
  })

  it('dans le fil d’un lot, le plan est refusé et l’écran sait qu’il peut enchaîner dans ce fil', async () => {
    const b = banc()
    await b.coord.lancerSelection('conv-1', selection())
    const r = await b.coord.lancerSelection('conv-100', selection(2, 'Sous'))
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.repli).toBe(true)
  })

  it('un plan suspendu par le quota refuse l’ajout : la sélection n’entre pas dans le mur', async () => {
    const b = banc()
    await b.coord.lancerSelection('conv-1', selection())
    await b.coord.surFinDeTour('conv-100', {
      ok: false,
      erreur: "Claude a interrompu l'appel : You've hit your session limit · resets 11:30am"
    })
    const r = await b.coord.lancerSelection('conv-1', selection(2, 'Autre'))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.repli).toBeUndefined()
      expect(r.erreur).toContain('un plan est déjà en cours')
    }
  })
})

describe('CoordinateurDesPlans — lots sur le même dossier', () => {
  const memeDossier = {
    titre: 'Familles d’écrans',
    lots: [1, 2].map((n) => ({
      titre: `Famille ${n}`,
      demande: `/build branche la famille ${n}`,
      critere: 'les écrans de la famille lisent la base et leurs gestes sont relus',
      fichiers: ['Serveur/Socle/EcransGeneres/']
    }))
  }

  it('la réussite des contrôles libère le dossier une seule fois', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: memeDossier })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100'])

    await b.coord.surFinDeTour('conv-100', { ok: true, orchestrationReussie: true })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100', 'conv-101'])
    const lots = b.coord.plans()[0].lots
    expect(lots.map((l) => l.etat)).toEqual(['fait', 'en-cours'])

    await b.coord.surFinDeTour('conv-100', { ok: true, orchestrationReussie: true })
    expect(b.lancements).toHaveLength(2)
  })

  it('un fil qui ne fait aucun lot ne lance rien', async () => {
    const b = banc()
    await b.coord.outil('conv-1', { plan: memeDossier })
    await b.coord.surFinDeTour('conv-999', { ok: true, orchestrationReussie: true })
    expect(b.lancements.map((l) => l.fil)).toEqual(['conv-100'])
  })
})

/*
 * Un message qui cite un autre dépôt range le fil chef dans ce dépôt (`alignerDossierSurLaDemande`).
 * Les lots suivants s'ouvraient alors dans ce projet, et leur code n'entrait jamais dans le bon main.
 */
describe('CoordinateurDesPlans — le projet du plan ne suit pas le chef', () => {
  const CHANTIER = 'D:/Chantier'
  const AUTRE = 'D:/AutreProjet'
  const suivi = {
    titre: 'Suite',
    lots: [1, 2].map((n) => ({
      titre: `Étape ${n}`,
      demande: `/build étape ${n}`,
      critere: 'le résultat se constate et ses tests passent',
      fichiers: [`src/etape-${n}.ts`],
      ...(n > 1 ? { apres: [n - 1] } : {})
    }))
  }
  const bancRange = (
    contenu?: string
  ): { b: Banc; dossiers: Map<string, string>; ouverts: Array<string | undefined> } => {
    const dossiers = new Map([['conv-1', CHANTIER]])
    const ouverts: Array<string | undefined> = []
    let prochain = 100
    const b: Banc = banc({
      contenu,
      extra: {
        dossierDuFil: (fil) => dossiers.get(fil),
        creerFil: (chef, _titre, dossier) => {
          const fil = `conv-${prochain++}`
          b.fils.add(fil)
          ouverts.push(dossier)
          dossiers.set(fil, dossier ?? dossiers.get(chef) ?? '')
          return fil
        }
      }
    })
    return { b, dossiers, ouverts }
  }

  it('un lot lancé après la bascule du chef s’ouvre dans le projet du dépôt du plan', async () => {
    const { b, dossiers, ouverts } = bancRange()
    await b.coord.outil('conv-1', { plan: suivi })
    dossiers.set('conv-1', AUTRE)
    await b.coord.surFinDeTour('conv-100', { ok: true, orchestrationReussie: true })
    expect(ouverts).toEqual([CHANTIER, CHANTIER])
  })

  it('un plan déposé avant cette règle suit le projet de son premier lot ouvert', async () => {
    const premier = bancRange()
    await premier.b.coord.outil('conv-1', { plan: suivi })
    const ancien = JSON.parse(premier.b.stockage.contenu)
    delete ancien.plans[0].dossier
    ancien.plans[0].lots[0].etat = 'a-recevoir'
    const { b, dossiers, ouverts } = bancRange(JSON.stringify(ancien))
    b.fils.add('conv-100')
    dossiers.set('conv-100', CHANTIER)
    dossiers.set('conv-1', AUTRE)
    await recevoir(b, 1)
    expect(ouverts).toEqual([CHANTIER])
  })

  it('un plan importé d’un autre poste prend le projet de son chef d’ici', async () => {
    const premier = bancRange()
    await premier.b.coord.outil('conv-1', { plan: suivi })
    const recu = { ...premier.b.coord.plans()[0], dossier: 'E:/PosteDUnCollegue' }
    const { b } = bancRange()
    expect(b.coord.importer(recu).dossier).toBe(CHANTIER)
  })
})
