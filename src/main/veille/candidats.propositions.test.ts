import { describe, expect, it } from 'vitest'
import { servirCandidats, type CandidatVeille, type LireSource } from './candidats'

/**
 * Les 3 propositions du dernier passage. Mesuré le 2026-12-25 : 513 pistes en 8 passages, aucune prise
 * ni écartée — l'écran les montrait toutes, concurrents et Autowin mêlés.
 */

const JOUR = 24 * 60 * 60 * 1000
const MAINTENANT = Date.parse('2026-12-25T12:00:00.000Z')
const ilYA = (ms: number): string => new Date(MAINTENANT - ms).toISOString()
const LIGNE = 'const fautive = lireToutLeJournal()'

const piste = (nom: string, partiel: Partial<CandidatVeille> = {}): CandidatVeille => ({
  id: nom,
  concurrent: 'Autowin OS',
  titre: nom,
  url: `src/main/${nom}.ts:4`,
  dateSource: '2026-12-21',
  citation: LIGNE,
  type: 'correction',
  pertinence: 50,
  prompt: 'p',
  vuLe: ilYA(4 * JOUR),
  statut: 'nouveau',
  ...partiel
})
const concurrent = (nom: string): CandidatVeille =>
  piste(nom, { concurrent: 'Codex', url: 'https://x.test/releases', pertinence: 99, type: 'ajout' })

/** Un dépôt où chaque fichier porte la ligne citée, sauf ceux nommés absents. */
const depot =
  (...absents: string[]): LireSource =>
  (chemin) =>
    absents.some((nom) => chemin === `src/main/${nom}.ts`) ? undefined : `// tête\n${LIGNE}\n`

const servir = (
  candidats: CandidatVeille[],
  lire: LireSource | undefined = depot()
): ReturnType<typeof servirCandidats> => servirCandidats(candidats, lire, MAINTENANT)
const proposees = (candidats: CandidatVeille[], lire?: LireSource): string[] =>
  servir(candidats, lire).propositions.map((c) => c.id)

describe('servirCandidats — les propositions du dernier passage', () => {
  it('8 pistes valides versées en deux vagues, plus des concurrents → les 3 mieux notées, Autowin', () => {
    const vague1 = [10, 80, 30, 40].map((n) => piste(`a${n}`, { pertinence: n }))
    const vague2 = [90, 20, 70, 60].map((n) =>
      piste(`b${n}`, { pertinence: n, vuLe: ilYA(4 * JOUR - 39_000) })
    )
    expect(proposees([...vague1, concurrent('c1'), concurrent('c2'), ...vague2])).toEqual([
      'b90',
      'a80',
      'b70'
    ])
  })

  it('un passage précédent ne complète pas : une seule piste valide → une seule proposition', () => {
    const avant = piste('avant', { pertinence: 95, vuLe: ilYA(11 * JOUR) })
    expect(proposees([avant, piste('seule'), concurrent('c')])).toEqual(['seule'])
  })

  it('aucune piste Autowin, ou stock vide → aucune proposition', () => {
    expect(proposees([concurrent('c')])).toEqual([])
    expect(proposees([])).toEqual([])
  })

  it('une piste sans note passe après les notées, même notées 0', () => {
    expect(
      proposees([piste('sans', { pertinence: undefined }), piste('zero', { pertinence: 0 })])
    ).toEqual(['zero', 'sans'])
  })

  it('à note égale, l’ordre du stock tranche', () => {
    expect(proposees([piste('x'), piste('y'), piste('z'), piste('w')])).toEqual(['x', 'y', 'z'])
  })

  it('un seul candidat par fichier : le mieux noté', () => {
    const jumelle = piste('jumelle', { url: 'src/main/x.ts:90', pertinence: 70 })
    expect(proposees([piste('x'), jumelle, piste('y')])).toEqual(['jumelle', 'y'])
  })

  it('ligne disparue ou fichier supprimé : jamais proposée, ajout COMPRIS', () => {
    const pistes = [piste('corr'), piste('ajout', { type: 'ajout' }), piste('ici')]
    expect(proposees(pistes, depot('corr', 'ajout'))).toEqual(['ici'])
    // L'ajout garde son statut (il n'est pas « corrigé »), mais il ne peut plus être pris.
    expect(servir(pistes, depot('ajout')).candidats[1]).toMatchObject({
      statut: 'nouveau',
      blocage: 'ligne'
    })
  })

  it('un choix garde sa place : aucune quatrième piste, même si la ligne disparaît ensuite', () => {
    const quatre = [90, 80, 70, 60].map((n) => piste(`p${n}`, { pertinence: n }))
    for (const statut of ['ecarte', 'prompte'] as const) {
      const choisie = quatre.map((c, i) => (i === 0 ? { ...c, statut } : c))
      const { propositions } = servir(choisie, depot('p90'))
      expect(propositions.map((c) => c.id)).toEqual(['p90', 'p80', 'p70'])
      expect(propositions[0]).toMatchObject({ statut, blocage: 'ligne' })
    }
  })

  it('fichier illisible : ni proposée, ni déclarée périmée', () => {
    const rendu = servir([piste('x')], () => {
      throw new Error('EACCES')
    })
    expect(rendu.propositions).toEqual([])
    expect(rendu.candidats[0]).toEqual(piste('x'))
  })

  it('sans dépôt lisible : aucune proposition, et l’âge se juge quand même', () => {
    const rendu = servirCandidats(
      [piste('x'), piste('vieux', { vuLe: ilYA(31 * JOUR) })],
      undefined,
      MAINTENANT
    )
    expect(rendu.propositions).toEqual([])
    expect(rendu.candidats.map((c) => c.statut)).toEqual(['nouveau', 'perime'])
  })

  it.each(['pas une date', '', ilYA(-JOUR)])(
    'date illisible ou future (« %s ») : ni proposée, ni périmée, ni prise pour le dernier passage',
    (vuLe) => {
      const rendu = servir([piste('douteuse', { vuLe, pertinence: 99 }), piste('saine')])
      expect(rendu.propositions.map((c) => c.id)).toEqual(['saine'])
      expect(rendu.candidats[0].statut).toBe('nouveau')
    }
  )

  it('au-delà de 500 pistes : 3 propositions, chaque fichier lu une seule fois', () => {
    const lectures = new Map<string, number>()
    const beaucoup = Array.from({ length: 600 }, (_, i) =>
      piste(`p${i}`, { url: `src/main/f${i % 40}.ts:${i + 1}` })
    )
    const { propositions, candidats } = servir(beaucoup, (chemin) => {
      lectures.set(chemin, (lectures.get(chemin) ?? 0) + 1)
      return LIGNE
    })
    expect(propositions).toHaveLength(3)
    expect(candidats).toHaveLength(600)
    expect(lectures.size).toBe(40)
    expect([...lectures.values()].every((n) => n === 1)).toBe(true)
  })
})

describe('servirCandidats — péremption à 30 jours', () => {
  it('30 jours pile : valable ; une milliseconde de plus : périmée par l’âge et plus proposée', () => {
    const pile = servir([piste('x', { vuLe: ilYA(30 * JOUR) })])
    expect(pile.candidats[0].statut).toBe('nouveau')
    expect(pile.propositions).toHaveLength(1)
    const apres = servir([piste('x', { vuLe: ilYA(30 * JOUR + 1) })])
    expect(apres.candidats[0]).toMatchObject({ statut: 'perime', blocage: 'age' })
    expect(apres.propositions).toEqual([])
  })

  it('vaut aussi pour les concurrents, jamais pour une piste déjà prise ou écartée', () => {
    const vuLe = ilYA(60 * JOUR)
    const { candidats } = servir([
      { ...concurrent('c'), vuLe },
      piste('prise', { vuLe, statut: 'prompte' }),
      piste('ecartee', { vuLe, statut: 'ecarte' })
    ])
    expect(candidats.map((c) => c.statut)).toEqual(['perime', 'prompte', 'ecarte'])
  })

  it('n’altère pas les candidats reçus', () => {
    const entree = [piste('x', { vuLe: ilYA(60 * JOUR) })]
    const avant = structuredClone(entree)
    servir(entree)
    expect(entree).toEqual(avant)
  })
})

describe('servirCandidats — le numéro de ligne suit le code', () => {
  const ailleurs =
    (contenu: string): LireSource =>
    () =>
      contenu
  const prompt = 'Ou : src/main/x.ts:4\nLigne en cause : « … »'

  it('ligne déplacée : l’adresse affichée ET celle du message envoyé donnent la vraie ligne', () => {
    const contenu = ['// tête', '', '// un ajout', '', '', `  ${LIGNE}`, 'fin()'].join('\r\n')
    const { candidats, propositions } = servir([piste('x', { prompt })], ailleurs(contenu))
    for (const c of [candidats[0], propositions[0]])
      expect(c).toMatchObject({
        id: 'x',
        url: 'src/main/x.ts:6',
        prompt: 'Ou : src/main/x.ts:6\nLigne en cause : « … »'
      })
  })

  it('ligne présente plusieurs fois : la plus proche de l’ancienne, et rien ne bouge si elle y est encore', () => {
    const lignes = Array.from({ length: 12 }, () => '//')
    lignes[0] = lignes[5] = lignes[11] = LIGNE
    expect(servir([piste('x')], ailleurs(lignes.join('\n'))).candidats[0].url).toBe(
      'src/main/x.ts:6'
    )
    lignes[3] = LIGNE
    const enPlace = piste('x')
    expect(servir([enPlace], ailleurs(lignes.join('\n'))).candidats[0]).toBe(enPlace)
  })

  it('citation étalée sur plusieurs lignes : le numéro de sa première ligne', () => {
    const contenu = '//\n//\n//\n//\n//\nif (a &&\n    b)\n  partir()\n'
    const etalee = piste('x', { citation: 'if (a && b) partir()' })
    expect(servir([etalee], ailleurs(contenu)).candidats[0].url).toBe('src/main/x.ts:6')
  })

  it('ligne disparue, fichier illisible ou page web : l’adresse d’origine reste', () => {
    expect(servir([piste('x')], depot('x')).candidats[0].url).toBe('src/main/x.ts:4')
    const illisible: LireSource = () => {
      throw new Error('EACCES')
    }
    expect(servir([piste('x')], illisible).candidats[0].url).toBe('src/main/x.ts:4')
    expect(servir([concurrent('c')]).candidats[0].url).toBe('https://x.test/releases')
  })
})
