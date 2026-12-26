import { describe, expect, it } from 'vitest'
import type { ActionDeTimeline, PaquetDeFil } from '../../../shared/timeline-multi-fils'
import {
  construireLignes,
  fenetreDe,
  fusionnerPage,
  graduations,
  type FilsLus
} from './toutes-conversations-modele'

const H = 3_600_000
const FIN = new Date(2026, 11, 26, 15, 20).getTime()
const fenetre = fenetreDe('24h', 0, FIN)
let n = 0
const action = (plus: Partial<ActionDeTimeline> = {}): ActionDeTimeline => {
  const debut = plus.debut ?? FIN - H
  return {
    cle: `a${n++}`,
    eventId: `e${n}`,
    tourId: 't1',
    famille: 'geste',
    debut,
    fin: debut,
    etat: 'ok',
    resume: 'r',
    ...plus
  }
}
const paquet = (
  id: string,
  actions: ActionDeTimeline[],
  plus: Partial<PaquetDeFil> = {}
): PaquetDeFil => ({
  id,
  version: { generation: 1, rang: 1 },
  complet: true,
  actions,
  tours: [{ id: 't1', debut: FIN - 2 * H, fin: FIN - H / 2 }],
  illisibles: 0,
  ...plus
})
const lus = (...fils: PaquetDeFil[]): FilsLus =>
  fusionnerPage(new Map(), { fils, erreurs: [], reste: [] })
const lignes = (
  fils: FilsLus,
  plus: Partial<Parameters<typeof construireLignes>[0]> = {}
): ReturnType<typeof construireLignes> =>
  construireLignes({
    fils,
    conversations: [...fils.keys()].map((id) => ({ id, title: `Titre ${id}` })),
    fenetre,
    maintenant: FIN,
    largeurPx: 1000,
    ...plus
  })

describe('fusion des pages', () => {
  it('corrige une action, en ajoute, et retire un fil disparu', () => {
    const a = action({ ouverte: true })
    const avant = lus(paquet('conv-1', [a]), paquet('conv-2', [action()]))
    const apres = fusionnerPage(avant, {
      fils: [paquet('conv-1', [{ ...a, ouverte: undefined }, action()], { complet: false })],
      erreurs: [],
      reste: [],
      presents: ['conv-1']
    })
    expect([...apres.keys()]).toEqual(['conv-1'])
    expect(apres.get('conv-1')?.actions.size).toBe(2)
    expect(apres.get('conv-1')?.actions.get(a.cle)?.ouverte).toBeUndefined()
    expect(fusionnerPage(apres, { fils: [], erreurs: [], reste: [] })).toBe(apres)
  })
})

describe('lignes de la timeline', () => {
  it('regroupe les actions trop proches et garde le compte', () => {
    const [ligne] = lignes(
      lus(
        paquet('conv-1', [
          action({ debut: FIN - H }),
          action({ debut: FIN - H + 1000 }),
          action({ debut: FIN - 10 * H })
        ])
      )
    )
    expect(ligne.actions).toBe(3)
    expect(ligne.barres.map((b) => b.nombre).sort()).toEqual([1, 2])
  })

  it('ne cache jamais un échec ni un refus dans une barre normale, et les pose au-dessus', () => {
    const [ligne] = lignes(
      lus(
        paquet('conv-1', [
          action({ etat: 'echec', eventId: 'rate' }),
          action(),
          action(),
          action({ famille: 'agent', etat: 'refus' })
        ])
      )
    )
    expect(ligne.barres.map((b) => b.etat)).toEqual(['ok', 'refus', 'echec'])
    expect(ligne.barres[2].eventId).toBe('rate')
    expect([ligne.echecs, ligne.refus]).toEqual([1, 1])
  })

  it('compte les outils d’un agent avec sa barre', () => {
    const [ligne] = lignes(
      lus(paquet('conv-1', [action({ famille: 'agent', outils: 4, outilsEnEchec: 1 })]))
    )
    expect([ligne.actions, ligne.echecs, ligne.barres[0].outils]).toEqual([5, 1, 4])
  })

  it('garde une barre à cheval sur le bord, et la coupe au bord', () => {
    const [ligne] = lignes(
      lus(paquet('conv-1', [action({ debut: FIN - 30 * H, fin: FIN - 12 * H })]))
    )
    expect(ligne.barres[0]).toMatchObject({ gauche: 0, largeur: 50 })
    expect(lignes(lus(paquet('conv-1', [action({ debut: FIN - 30 * H })])))).toEqual([])
  })

  it('un agent sans fin va jusqu’à maintenant si le fil tourne, sinon jusqu’à la fin du tour', () => {
    const fils = lus(paquet('conv-1', [action({ ouverte: true, famille: 'agent' })]))
    const enCours = lignes(fils, {
      conversations: [{ id: 'conv-1', title: 'x', hasStreamingTurn: true }]
    })
    expect(enCours[0].barres[0]).toMatchObject({ fin: FIN, sansFin: 'en-cours' })
    expect(lignes(fils)[0].barres[0]).toMatchObject({ fin: FIN - H / 2, sansFin: 'non-tracee' })
  })

  it('range les fils en cours d’abord, puis le plus récemment actif, et filtre', () => {
    const fils = lus(
      paquet('conv-1', [action({ debut: FIN - 5 * H })]),
      paquet('conv-2', [action({ debut: FIN - H })]),
      paquet('conv-3', [action({ debut: FIN - 9 * H })])
    )
    const conversations = [1, 2, 3].map((i) => ({
      id: `conv-${i}`,
      title: `Titre ${i}`,
      hasStreamingTurn: i === 3
    }))
    const ids = (plus = {}): string[] => lignes(fils, { conversations, ...plus }).map((l) => l.id)
    expect(ids()).toEqual(['conv-3', 'conv-2', 'conv-1'])
    expect(ids({ recherche: 'titre 2' })).toEqual(['conv-2'])
    expect(ids({ echecsSeulement: true })).toEqual([])
  })

  it('n’affiche pas un fil mis à la corbeille, dont la trace existe encore', () => {
    expect(lignes(lus(paquet('conv-1', [action()])), { conversations: [] })).toEqual([])
  })
})

describe('graduations', () => {
  it.each([
    ['1h', 1000, 4],
    ['6h', 1000, 5],
    ['24h', 1000, 7],
    ['24h', 260, 2],
    ['7j', 1000, 6]
  ] as const)('%s sur %d px tombe sur des heures rondes', (periode, largeur, min) => {
    const reperes = graduations(fenetreDe(periode, 0, FIN), periode, largeur)
    expect(reperes.length).toBeGreaterThanOrEqual(min)
    expect(reperes.length).toBeLessThanOrEqual(Math.max(3, largeur / 72 + 1))
    for (const { a, gauche } of reperes) {
      expect(new Date(a).getMinutes() % 10).toBe(0)
      expect(gauche).toBeGreaterThanOrEqual(0)
      expect(gauche).toBeLessThanOrEqual(100)
    }
  })
})
