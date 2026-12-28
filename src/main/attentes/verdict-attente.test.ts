import { describe, expect, it, vi } from 'vitest'
import { lireReglagesAttentes } from './reglages-attentes'
import {
  fautIlSonder,
  jugerAttente,
  noterAvancement,
  noterFin,
  noterMesure,
  nouvelleAttente,
  type Attente,
  type Mesure,
  type MesureReussie,
  type QuiOnAttend
} from './verdict-attente'

const R = lireReglagesAttentes({})
const T0 = 1_000_000_000
const S = 1000

const attente = (qui: QuiOnAttend = 'commande', plus: object = {}): Attente =>
  nouvelleAttente({ id: 'appel-1', qui, nom: 'npm test', pid: 10, ...plus }, T0)

const mesure = (
  s: number,
  { cpu = 0, lus = 0, ecrits = 0, pid = 10 } = {},
  reste: Partial<MesureReussie> = {}
): MesureReussie => ({
  a: T0 + s * S,
  processus: [
    { pid, creeA: T0, nom: 'node.exe', processeurMs: cpu, octetsLus: lus, octetsEcrits: ecrits }
  ],
  connexions: 0,
  reconnue: null,
  ...reste
})

/** Regarde toutes les 10 s, comme l'app, et note au passage les mesures données. */
function suivre(depart: Attente, jusqua: number, mesures: (s: number) => Mesure | undefined) {
  let courante = depart
  let verdict = jugerAttente(courante, courante.vuA, R)
  const etats: string[] = []
  for (let s = (courante.vuA - T0) / S + 10; s <= jusqua; s += 10) {
    const lue = mesures(s)
    if (lue) courante = noterMesure(courante, lue, R)
    verdict = jugerAttente(courante, T0 + s * S, R)
    courante = verdict.attente
    etats.push(verdict.etat)
  }
  return { ...verdict, etats }
}

const immobile = (s: number): Mesure | undefined => (s >= 60 ? mesure(s) : undefined)
const rien = (): undefined => undefined

describe('commande', () => {
  it('sans sortie, processeur ni disque : figée avant 2 min, mais pas avant 105 s', () => {
    expect(suivre(attente(), 100, immobile).etats).not.toContain('fige')
    expect(suivre(attente(), 110, immobile)).toMatchObject({
      etat: 'fige',
      motif: 'ni sortie, ni processeur, ni disque'
    })
  })

  it.each([
    ['calcule', (s: number) => mesure(s, { cpu: s * 50 })],
    ['lit', (s: number) => mesure(s, { lus: s })],
    ['écrit', (s: number) => mesure(s, { ecrits: s })],
    ['relance des enfants', (s: number) => mesure(s, { pid: 100 + s })]
  ])('muette 25 min mais elle %s : jamais figée', (_quoi, mesures) => {
    const { etats, attente: fin } = suivre(attente(), 25 * 60, mesures)
    expect(new Set(etats)).toEqual(new Set(['avance']))
    expect(fin.dernierAvancement.nature).not.toBe('debut')
  })

  it('un shell au repos consomme sans avancer ; un shell qui calcule avance', () => {
    const avecShell = (msParSeconde: number) => (s: number) => {
      const m = mesure(s)
      const [programme] = m.processus
      const shell = { ...programme!, pid: 9, nom: 'bash.exe', relais: true }
      return { ...m, processus: [programme!, { ...shell, processeurMs: s * msParSeconde }] }
    }
    expect(suivre(attente(), 200, avecShell(3)).etat).toBe('fige')
    expect(suivre(attente(), 200, avecShell(12)).etats).not.toContain('fige')
  })

  it('un filet de processeur s’additionne entre deux mesures', () => {
    // 20 ms par regard : chaque écart est négligeable, leur somme ne l'est pas.
    const { etats } = suivre(attente(), 15 * 60, (s) => mesure(s, { cpu: s * 2 }))
    expect(etats).not.toContain('fige')
  })

  it('les minuteurs d’un programme au repos ne comptent pas pour un avancement', () => {
    expect(suivre(attente(), 120, (s) => mesure(s, { cpu: s / 10 })).etat).toBe('fige')
  })

  it('un calcul qui s’arrête finit figé', () => {
    const { etat } = suivre(attente(), 600, (s) => mesure(s, { cpu: Math.min(s, 300) * 50 }))
    expect(etat).toBe('fige')
  })

  it('sonde en échec : inconnu, même après une heure', () => {
    const { etats, motif } = suivre(attente(), 3600, (s) => ({ a: T0 + s * S, echec: 'refusée' }))
    expect(etats).not.toContain('fige')
    expect(etats.at(-1)).toBe('inconnu')
    expect(motif).toContain('refusée')
  })

  it('un échec après des mesures immobiles rend inconnu, pas figé', () => {
    const { etat } = suivre(attente(), 120, (s) =>
      s === 120 ? { a: T0 + s * S, echec: 'délai dépassé' } : immobile(s)
    )
    expect(etat).toBe('inconnu')
  })

  it('aucune mesure, une seule, ou une mesure périmée : inconnu', () => {
    expect(suivre(attente(), 600, rien).etat).toBe('inconnu')
    expect(suivre(attente(), 130, (s) => (s === 120 ? mesure(s) : undefined)).etat).toBe('inconnu')
    expect(suivre(attente(), 200, (s) => (s <= 120 ? immobile(s) : undefined)).etat).toBe('inconnu')
  })

  it('sans processus à observer : inconnu', () => {
    expect(suivre(attente('commande', { pid: undefined }), 600, rien).etat).toBe('inconnu')
  })

  it('un sleep reconnu et une connexion ouverte sont des attentes légitimes', () => {
    const pause = { reconnue: { motif: 'pause volontaire (sleep)', dureeMs: null } }
    expect(suivre(attente(), 1500, (s) => mesure(s, {}, pause)).etat).toBe('attente-legitime')
    expect(suivre(attente(), 1500, (s) => mesure(s, {}, { connexions: 1 })).etat).toBe(
      'attente-legitime'
    )
  })

  it('une pause annoncée ne protège que sa durée', () => {
    const pause = { reconnue: { motif: 'pause volontaire (sleep)', dureeMs: 300 * S } }
    const mesures = (s: number): Mesure | undefined => (s >= 60 ? mesure(s, {}, pause) : undefined)
    expect(suivre(attente(), 400, mesures).etat).toBe('attente-legitime')
    expect(suivre(attente(), 410, mesures).etat).toBe('fige')
  })

  it('lancée en tâche de fond : jamais figée', () => {
    const serveur = attente('commande', { enArrierePlan: true })
    expect(suivre(serveur, 3600, immobile).etat).toBe('attente-legitime')
    expect(fautIlSonder(serveur, T0 + 600 * S, R)).toBe(false)
  })

  it.each(['Continuer ? [o/N] ', 'Proceed? (y/n)', "Password for 'https://x': "])(
    'attend une saisie après « %s » : figée, avec ce motif',
    (question) => {
      const posee = noterAvancement(attente(), T0, question)
      expect(suivre(posee, 120, immobile)).toMatchObject({
        etat: 'fige',
        motif: 'attend une saisie au clavier'
      })
    }
  )

  it('une sortie remet le silence à zéro et oublie les mesures', () => {
    const muette = suivre(attente(), 110, immobile).attente
    const reprise = noterAvancement(muette, T0 + 115 * S, 'ok')
    expect(reprise.derniereMesure).toBeUndefined()
    // Une sonde partie avant cette sortie ne compte plus.
    expect(noterMesure(reprise, mesure(112), R)).toBe(reprise)
    expect(jugerAttente(reprise, T0 + 120 * S, R).etat).toBe('avance')
  })
})

describe('sonde demandée seulement quand il le faut', () => {
  it('pas avant 60 s de silence, puis pas à chaque regard', () => {
    expect(fautIlSonder(attente(), T0 + 59 * S, R)).toBe(false)
    expect(fautIlSonder(attente(), T0 + 60 * S, R)).toBe(true)
    const mesuree = noterMesure(attente(), mesure(60), R)
    expect(fautIlSonder(mesuree, T0 + 79 * S, R)).toBe(false)
    expect(fautIlSonder(mesuree, T0 + 80 * S, R)).toBe(true)
  })

  it.each(['modele', 'outil-app', 'fichier-reserve', 'humain'] as const)('jamais pour %s', (qui) =>
    expect(fautIlSonder(attente(qui), T0 + 3600 * S, R)).toBe(false)
  )
})

describe('autres attentes', () => {
  it('modèle muet : figé avant 4 min, mais pas avant 3 min 50', () => {
    expect(suivre(attente('modele'), 220, rien).etat).toBe('avance')
    expect(suivre(attente('modele'), 230, rien).etat).toBe('fige')
  })

  it('humain et fichier réservé : légitimes sans limite', () => {
    expect(suivre(attente('humain'), 7200, rien).etat).toBe('attente-legitime')
    expect(suivre(attente('fichier-reserve'), 7200, rien).etat).toBe('attente-legitime')
  })

  it('outil de l’app muet : inconnu, jamais figé', () => {
    const { etats } = suivre(attente('outil-app'), 3600, rien)
    expect(etats).not.toContain('fige')
    expect(etats.at(-1)).toBe('inconnu')
  })
})

describe('fin constatée', () => {
  it.each(['processus-mort', 'resultat-ecrit'] as const)('%s : mort à 30 s, pas avant', (cause) => {
    const finie = noterFin(attente(), cause, T0 + 5 * S)
    expect(jugerAttente(finie, T0 + 34 * S, R).etat).toBe('attente-legitime')
    expect(jugerAttente(finie, T0 + 35 * S, R).etat).toBe('mort')
    // Constatée deux fois : la première compte, le délai ne repart pas.
    expect(noterFin(finie, cause, T0 + 30 * S)).toBe(finie)
  })

  it('arbre vide à la sonde : mort 30 s plus tard ; un descendant vivant l’évite', () => {
    const vide = noterMesure(attente(), mesure(60, {}, { processus: [] }), R)
    expect(jugerAttente(vide, T0 + 90 * S, R).etat).toBe('mort')
    const survivant = noterMesure(attente(), mesure(60, { pid: 11 }), R)
    expect(jugerAttente(survivant, T0 + 90 * S, R).etat).not.toBe('mort')
  })

  it('une sortie encore en route repousse la clôture', () => {
    const finie = noterFin(attente(), 'processus-mort', T0)
    const bavarde = noterAvancement(finie, T0 + 20 * S, 'suite')
    expect(jugerAttente(bavarde, T0 + 40 * S, R).etat).toBe('attente-legitime')
    expect(jugerAttente(bavarde, T0 + 50 * S, R).etat).toBe('mort')
  })
})

describe('horloge, répétition, redémarrage', () => {
  it.each([
    ['recule', -3600],
    ['saute (sortie de veille)', 8 * 3600]
  ])('l’horloge %s : compteurs remis à zéro', (_quoi, saut) => {
    const presque = suivre(attente(), 110, immobile).attente
    const { etat, attente: apres } = jugerAttente(presque, T0 + saut * S, R)
    expect(etat).toBe('avance')
    expect(apres.dernierAvancement).toEqual({ a: T0 + saut * S, nature: 'reprise' })
    expect(apres.reference).toBeUndefined()
    expect(apres.depuis).toBeLessThanOrEqual(T0 + saut * S)
  })

  it('le même silence signalé deux fois garde sa clé ; un nouveau silence en change', () => {
    const premier = suivre(attente(), 120, immobile)
    const second = jugerAttente(premier.attente, T0 + 125 * S, R)
    expect(second.etat).toBe('fige')
    expect(second.cle).toBe(premier.cle)
    const reprise = noterAvancement(second.attente, T0 + 130 * S)
    expect(jugerAttente(reprise, T0 + 131 * S, R).cle).not.toBe(premier.cle)
  })

  it('relue du disque, l’attente reprend et rend le même verdict', () => {
    const avant = suivre(attente(), 110, immobile).attente
    const relue = JSON.parse(JSON.stringify(avant)) as Attente
    expect(suivre(relue, 120, immobile).etat).toBe('fige')
  })
})

describe('réglages', () => {
  const V = 'AUTOWIN_ATTENTE_COMMANDE_FIGEE_MS'

  it('défauts du cadrage', () => {
    expect(R).toMatchObject({
      commandeFigeeMs: 105_000,
      modeleMuetMs: 230_000,
      processusMortMs: 30_000,
      silenceAvantSondeMs: 60_000
    })
  })

  it.each([[''], ['  '], [null], [undefined], [0], ['0'], [-5], ['-5'], ['abc'], [NaN], [true]])(
    'valeur invalide %j : défaut, sans rien dire',
    (valeur) => {
      const dire = vi.fn()
      expect(lireReglagesAttentes({ [V]: valeur }, dire).commandeFigeeMs).toBe(105_000)
      expect(dire).not.toHaveBeenCalled()
    }
  )

  it('valeur valide gardée ; énorme ramenée au maximum et dite au journal', () => {
    const dire = vi.fn()
    expect(lireReglagesAttentes({ [V]: '1200000' }, dire).commandeFigeeMs).toBe(1_200_000)
    expect(dire).not.toHaveBeenCalled()
    expect(lireReglagesAttentes({ [V]: '1200001' }, dire).commandeFigeeMs).toBe(1_200_000)
    expect(lireReglagesAttentes({ [V]: '1e999' }, dire).commandeFigeeMs).toBe(1_200_000)
    expect(dire).toHaveBeenCalledTimes(2)
    expect(dire.mock.calls[0][0]).toContain(V)
  })
})
