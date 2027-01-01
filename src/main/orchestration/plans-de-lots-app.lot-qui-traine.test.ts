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
  let plans = 0
  const lancements: Array<{ fil: string; prompt: string }> = []
  const occupes = new Set<string>()
  const enEntree = new Set<string>()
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
    filsEnEntree: () => enEntree,
    ecrire: () => undefined,
    stockage: { lire: () => stocke, ecrire: (c) => void (stocke = c) },
    maintenant: () => horloge,
    nouvelId: () => `p${++plans}`
  }
  const coord = new CoordinateurDesPlans(deps)
  await coord.outil('conv-1', { plan: { titre: 'Jeu', lots } })
  return {
    coord,
    lancements,
    occupes,
    enEntree,
    refus,
    reveils: () => lancements.filter((l) => l.fil === 'conv-1').map((l) => l.prompt),
    attendre: (heures: number) => void (horloge += heures * HEURE),
    async apres(heures: number) {
      horloge += heures * HEURE
      await coord.signalerLesLotsQuiTrainent()
    },
    finDuTourDuChef: () => coord.surFinDeTour('conv-1', { ok: true } as never)
  }
}

describe('lot qui travaille longtemps et retient la suite', () => {
  it('le chef est réveillé à 1 h, avec le fil, la durée et les lots retenus', async () => {
    const b = await banc()
    await b.apres(0.9)
    expect(b.reveils()).toEqual([])
    await b.apres(0.2)
    expect(b.reveils()).toHaveLength(1)
    expect(b.reveils()[0]).toContain('conv-100, au travail depuis 1 h 06, retient le lot 2')
  })

  it('un seul réveil par heure de travail', async () => {
    const b = await banc()
    await b.apres(1.1)
    await b.finDuTourDuChef()
    await b.apres(0.5)
    expect(b.reveils()).toHaveLength(1)
    await b.apres(0.5)
    expect(b.reveils()).toHaveLength(2)
  })

  /*
   * plan-8f1671bd, lot 2 (01/01/2027) : fini à 4 h 31, il attendait d'entrer dans le projet derrière d'autres
   * contrôles. Le chef a été réveillé trois fois pour la même attente, une à deux heures d'enquête chaque fois.
   */
  it('un lot fini qui attend son entrée réveille une seule fois, puis de nouveau s’il en est sorti', async () => {
    const b = await banc()
    b.enEntree.add('conv-100')
    await b.apres(1.1)
    await b.finDuTourDuChef()
    await b.apres(1)
    await b.apres(1)
    expect(b.reveils()).toHaveLength(1)
    b.enEntree.clear()
    await b.apres(0.1)
    expect(b.reveils()).toHaveLength(2)
    await b.finDuTourDuChef()
    // Une nouvelle attente, après un refus corrigé, se signale à son tour.
    b.enEntree.add('conv-100')
    await b.apres(1)
    expect(b.reveils()).toHaveLength(3)
  })

  it('l’attente d’un lot ne fait pas taire un autre lot qui travaille', async () => {
    const b = await banc([lot('difficulte'), lot('decor')])
    b.enEntree.add('conv-100')
    await b.apres(1.1)
    await b.finDuTourDuChef()
    await b.apres(1)
    expect(b.reveils()).toHaveLength(2)
    expect(b.reveils()[1]).toContain('conv-101')
    expect(b.reveils()[1]).not.toContain('conv-100')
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

  /*
   * plan-b5c66240, lot 7 « Correction du contrôle final » (29/12/2026) : 8 h de travail, 7 h en commandes
   * longues, aucun réveil. Dernier du plan, aucun lot ne l'attendait : seul le contrôle final était retenu.
   */
  it('le dernier lot d’un plan réveille aussi le chef : il retient le contrôle final', async () => {
    const b = await banc([lot('correction'), lot('voisin')])
    await b.apres(2.1)
    expect(b.reveils()).toHaveLength(1)
    expect(b.reveils()[0]).toContain('au travail depuis 2 h 06, retient le contrôle final du plan')
    await b.finDuTourDuChef()
    await b.apres(6)
    expect(b.reveils()).toHaveLength(2)
  })

  /*
   * plan-b5c66240, lot 1 (28/12/2026) : 51 min, puis 3 h 05, puis 2 h 48 de travail. Chaque relance remettait
   * le compteur à zéro. Et le lot d'un autre plan réglait la même difficulté au même moment.
   */
  it('une relance ne remet pas le compteur à zéro ; l’attente entre deux passages ne compte pas', async () => {
    const b = await banc()
    b.attendre(0.5)
    await b.coord.surFinDeTour('conv-100', {
      ok: false,
      annule: true,
      error: 'tests rouges'
    } as never)
    await b.finDuTourDuChef()
    const avant = b.reveils().length
    b.attendre(3)
    await b.coord.relancer('conv-1', 1)
    await b.apres(0.4)
    expect(b.reveils()).toHaveLength(avant)
    await b.apres(0.2)
    expect(b.reveils()).toHaveLength(avant + 1)
    expect(b.reveils().at(-1)).toContain('au travail depuis 1 h 06')
  })

  it('le réveil nomme le lot d’un autre plan qui travaille sur les mêmes fichiers', async () => {
    const b = await banc()
    await b.coord.outil('conv-2', {
      plan: { titre: 'Boss', lots: [lot('Difficulte'), lot('decor')] }
    })
    await b.apres(2.1)
    const reveil = b.reveils().at(-1)
    expect(reveil).toContain('« Difficulte » du plan « Boss »')
    expect(reveil).toContain('src/difficulte.ts')
    expect(reveil).not.toContain('« decor »')
  })

  /*
   * 29/12/2026 : conv-565 et conv-575, deux corrections de contrôle final, réglaient la même difficulté.
   * Un lot de correction n'annonce aucun fichier : il était invisible, et aucun des deux n'a été prévenu.
   */
  it('un lot sans fichier annoncé compte pour les fichiers de son plan, et l’apprend dès son départ', async () => {
    const b = await banc()
    const correction = { ...lot('Correction'), fichiers: undefined }
    await b.coord.outil('conv-2', {
      plan: { titre: 'Boss', lots: [correction, lot('Difficulte')] }
    })
    await b.coord.outil('conv-3', {
      plan: { titre: 'Musique', lots: [{ ...correction, titre: 'Sons' }, lot('piano')] }
    })
    const depart = (titre: string): string =>
      b.lancements.find((l) => l.prompt.startsWith(`/build ${titre}`))?.prompt ?? ''
    expect(depart('Correction')).toMatch(
      /autre plan[\s\S]*« difficulte » du plan « Jeu »[\s\S]*Ne refais pas/
    )
    expect(b.lancements.filter((l) => l.prompt.includes('Un autre plan travaille'))).toHaveLength(2)
    await b.apres(2.1)
    const reveil = b.reveils().at(-1)
    expect(reveil).toContain('« Correction » du plan « Boss »')
    expect(reveil).not.toContain('Musique')
  })
})
