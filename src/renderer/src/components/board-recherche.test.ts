import { describe, expect, it } from 'vitest'
import type { DemandeDeLaCarte, StatutDemande } from '../../../shared/carte-des-besoins'
import {
  extraitDe,
  motsDeLaRecherche,
  rechercherDansLeBoard,
  segmentsSurlignes
} from './board-recherche'

/**
 * ONGLET RECHERCHE DU BOARD. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER : un accent ou une majuscule qui
 * cache une demande, un post-it trouvé alors qu'un des mots n'y figure nulle part, un sujet en deux
 * mots perdu parce qu'ils sont dans deux demandes du même post-it, un mot présent seulement dans le
 * TEXTE entier (pas le titre) ignoré, un ancien post-it classé avant un récent, un état posé à la
 * main qui ne suit pas dans le résultat, un surlignage décalé par un accent, une saisie d'un
 * caractère qui rend tout le Board.
 */

const HEURE = 3_600_000

const demande = (
  conversationId: string,
  rang: number,
  titre: string,
  debut: number,
  extra: Partial<DemandeDeLaCarte> = {}
): DemandeDeLaCarte => ({
  conversationId,
  conversationTitre: `Fil ${conversationId}`,
  rang,
  titre,
  statut: 'sans-preuve' as StatutDemande,
  constat: '—',
  debut,
  ...extra
})

const projets = (
  demandes: DemandeDeLaCarte[]
): { cle: string; libelle: string; demandes: DemandeDeLaCarte[] }[] => [
  { cle: 'D:/AutoWinOS', libelle: 'AutoWinOS', demandes }
]

describe('rechercherDansLeBoard', () => {
  it('ignore accents et majuscules, et cherche dans le texte entier', () => {
    const r = rechercherDansLeBoard(
      projets([
        demande('conv-1', 0, 'Saisir le mot de passe', 1 * HEURE, {
          texte: 'Saisir le mot de passe du COFFRE dans le navigateur intégré'
        }),
        demande('conv-2', 0, 'Tri par date', 2 * HEURE)
      ]),
      'coffre integre'
    )
    expect(r.map((x) => x.tache.conversationId)).toEqual(['conv-1'])
  })

  it('exige chaque mot, mais pas dans la même demande du post-it', () => {
    const lots = projets([
      demande('conv-1', 0, 'Ajoute le coffre à clés', 1 * HEURE),
      demande('conv-1', 1, 'Et le navigateur aussi', 2 * HEURE),
      demande('conv-2', 0, 'Le coffre seul', 3 * HEURE)
    ])
    expect(
      rechercherDansLeBoard(lots, 'coffre navigateur').map((x) => x.tache.conversationId)
    ).toEqual(['conv-1'])
    // Les deux demandes du post-it sont rendues, la plus récente d'abord.
    const [seul] = rechercherDansLeBoard(lots, 'coffre navigateur')
    expect(seul.demandes.map((d) => d.demande.rang)).toEqual([1, 0])
    expect(rechercherDansLeBoard(lots, 'coffre absent')).toEqual([])
  })

  // Vu à la capture : le titre du FIL contient le mot, et chaque demande du fil était listée, même
  // « test », avec le début de son texte en guise de passage.
  it('trouve le post-it par le titre de son fil, mais ne liste que les demandes qui en parlent', () => {
    const lots = projets([
      demande('conv-1', 0, 'Saisir depuis le coffre', 1 * HEURE, {
        conversationTitre: 'Mot de passe du coffre'
      }),
      demande('conv-1', 1, 'test', 2 * HEURE, { conversationTitre: 'Mot de passe du coffre' })
    ])
    const [seul] = rechercherDansLeBoard(lots, 'coffre')
    expect(seul.demandes.map((d) => d.demande.titre)).toEqual(['Saisir depuis le coffre'])
    // Le mot n'est QUE dans le titre du fil : le post-it reste trouvé, sans passage à montrer.
    const [parLeFil] = rechercherDansLeBoard(lots, 'passe')
    expect(parLeFil.demandes).toEqual([])
  })

  it('range le plus récemment actif d’abord', () => {
    const r = rechercherDansLeBoard(
      projets([
        demande('conv-ancien', 0, 'Board : recherche', 1 * HEURE),
        demande('conv-recent', 0, 'Board : couleurs', 5 * HEURE)
      ]),
      'board'
    )
    expect(r.map((x) => x.tache.conversationId)).toEqual(['conv-recent', 'conv-ancien'])
  })

  it('trouve par le projet, le demandeur et la task liée', () => {
    const lots = projets([
      demande('conv-1', 0, 'Corrige le tri', 1 * HEURE, {
        demandeur: { cle: 'a@b', nom: 'Alice Martin', origine: 'journal' },
        workItems: [{ sourceId: 'az', id: '4821', titre: 'Fiche en double', origine: 'manuel' }]
      })
    ])
    expect(rechercherDansLeBoard(lots, 'martin')).toHaveLength(1)
    expect(rechercherDansLeBoard(lots, '4821')).toHaveLength(1)
    expect(rechercherDansLeBoard(lots, 'double')).toHaveLength(1)
    expect(rechercherDansLeBoard(lots, 'autowinos tri')).toHaveLength(1)
  })

  it('pose le post-it à l’étage de la rivière, état posé à la main compris', () => {
    const lots = projets([demande('conv-1', 0, 'Recherche dans le Board', 1 * HEURE)])
    expect(rechercherDansLeBoard(lots, 'recherche')[0].etage).toBe('sans-preuve')
    const manuels = { 'conv-1': { etage: 'prouve' as const, a: 2 * HEURE } }
    expect(rechercherDansLeBoard(lots, 'recherche', manuels)[0].etage).toBe('prouve')
    // Posé AVANT la dernière demande : caduc, comme dans la rivière.
    const caduc = { 'conv-1': { etage: 'prouve' as const, a: 0 } }
    expect(rechercherDansLeBoard(lots, 'recherche', caduc)[0].etage).toBe('sans-preuve')
  })

  it('ne cherche rien sur une saisie d’un seul caractère', () => {
    const lots = projets([demande('conv-1', 0, 'a b c', 1 * HEURE)])
    expect(motsDeLaRecherche(' a ')).toEqual([])
    expect(rechercherDansLeBoard(lots, 'a')).toEqual([])
  })
})

describe('segmentsSurlignes', () => {
  it('surligne le texte affiché, accents gardés, sans décalage', () => {
    const segments = segmentsSurlignes('Le Coffre à clés, puis le coffre', ['coffre', 'cles'])
    expect(segments.filter((s) => s.trouve).map((s) => s.texte)).toEqual([
      'Coffre',
      'clés',
      'coffre'
    ])
    expect(segments.map((s) => s.texte).join('')).toBe('Le Coffre à clés, puis le coffre')
  })

  it('fusionne deux mots qui se chevauchent', () => {
    expect(segmentsSurlignes('recherche', ['rech', 'cherche'])).toEqual([
      { texte: 'recherche', trouve: true }
    ])
  })
})

describe('extraitDe', () => {
  it('montre le passage autour du mot, sur une ligne', () => {
    const long = `${'avant '.repeat(40)}\nle COFFRE ici\n${'après '.repeat(60)}`
    const extrait = extraitDe(demande('conv-1', 0, 'titre', 0, { texte: long }), ['coffre'])
    expect(extrait.startsWith('…')).toBe(true)
    expect(extrait.endsWith('…')).toBe(true)
    expect(extrait).toContain('le COFFRE ici')
    expect(extrait).not.toContain('\n')
  })
})
