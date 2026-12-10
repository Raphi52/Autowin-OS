import { describe, expect, it } from 'vitest'
import {
  FORMAT_DES_DEMANDES,
  FORMAT_DES_FILS,
  FORMAT_DES_REPONSES,
  MESSAGES_PAR_FIL_MAX,
  TEXTE_DE_DEMANDE_MAX,
  TEXTE_DE_MESSAGE_MAX,
  compteLisible,
  demandeLisible,
  filLisible,
  identifiantLisible,
  indexLisible,
  quotaEncoreValable,
  reponseLisible,
  type QuotaDuPoste
} from './fils-partages'

const DATE = '2026-12-10T09:00:00.000Z'

function message(id: string, texte = `texte ${id}`, role = 'user'): Record<string, unknown> {
  return { id, role, texte, date: DATE }
}

function fil(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: FORMAT_DES_FILS,
    conversationId: 'conv-12',
    titre: 'Corrige le bouton',
    projet: { cle: 'D:\\Projet', libelle: 'Projet' },
    poste: { compte: 'alice', nom: 'Alice' },
    enregistreA: DATE,
    messages: [message('m1'), message('m2', 'réponse', 'assistant')],
    ...extra
  }
}

function demande(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    format: FORMAT_DES_DEMANDES,
    id: 'd-1',
    de: { compte: 'alice', nom: 'Alice' },
    a: 'bob',
    creeA: DATE,
    texte: 'Peux-tu relancer les tests ?',
    cible: { conversationId: 'conv-7' },
    ...extra
  }
}

describe('identifiants et comptes', () => {
  it('accepte un id de fil, un UUID, un id de message déterministe', () => {
    for (const id of ['conv-2439', '0f4150c0-c66d-4f1e-9a3b-1c2d3e4f5a6b', 'message-conv-12-3'])
      expect(identifiantLisible(id)).toBe(id)
  })

  it('refuse séparateur de chemin, point en tête, nom réservé, contrôle, vide ou trop long', () => {
    for (const id of [
      '..',
      '../conv-1',
      'a/b',
      'a\\b',
      '.cache',
      'CON',
      'nul',
      'a\u0000b',
      '',
      'x'.repeat(121),
      42
    ])
      expect(identifiantLisible(id)).toBeNull()
  })

  it('accepte un compte Windows ordinaire, refuse ce qui sortirait du partage', () => {
    expect(compteLisible('jean.dupont')).toBe('jean.dupont')
    expect(compteLisible('Élise M')).toBe('Élise M')
    for (const c of ['..', '.', 'a\\b', 'a/b', 'C:', ' alice', 'alice.', 'prn', 'a\u0007', ''])
      expect(compteLisible(c)).toBeNull()
  })
})

describe('filLisible', () => {
  it('relit un fil bien formé, depuis le texte du fichier', () => {
    const lu = filLisible(JSON.stringify(fil()))
    expect(lu).toEqual({
      ...fil(),
      messages: [message('m1'), message('m2', 'réponse', 'assistant')]
    })
  })

  it('rejette un format inconnu, un JSON cassé, un id de fil piégé ou un poste piégé', () => {
    expect(filLisible('{pas du json')).toBeNull()
    expect(filLisible(fil({ format: 'autowin-fils/2' }))).toBeNull()
    expect(filLisible(fil({ conversationId: '..\\..\\Windows' }))).toBeNull()
    expect(filLisible(fil({ poste: { compte: '../bob', nom: 'Bob' } }))).toBeNull()
    expect(filLisible(fil({ messages: 'aucun' }))).toBeNull()
    expect(filLisible(fil({ projet: { cle: 'x'.repeat(1_001), libelle: 'P' } }))).toBeNull()
  })

  it('écarte un à un les messages illisibles, en double ou d’un rôle inconnu', () => {
    const lu = filLisible(
      fil({
        messages: [
          message('m1'),
          message('m1', 'doublon'),
          message('m2', 'outil', 'tool'),
          message('m3', '   '),
          { id: 'm4', role: 'user', texte: 'sans date' },
          null,
          message('m5', 'ok', 'assistant')
        ]
      })
    )
    expect(lu?.messages.map((m) => m.id)).toEqual(['m1', 'm5'])
  })

  it('borne : 200 derniers messages, texte coupé, invisibles retirés, titre sur une ligne', () => {
    const beaucoup = Array.from({ length: MESSAGES_PAR_FIL_MAX + 5 }, (_, i) => message(`m${i}`))
    const lu = filLisible(
      fil({
        titre: 'Titre\nsur\tdeux lignes\u202e',
        messages: [
          ...beaucoup.slice(0, -1),
          message('long', `a\u0000b${'x'.repeat(TEXTE_DE_MESSAGE_MAX)}`)
        ]
      })
    )
    expect(lu?.messages).toHaveLength(MESSAGES_PAR_FIL_MAX)
    expect(lu?.messages[0].id).toBe('m5')
    const dernier = lu?.messages.at(-1)
    expect(dernier?.texte.length).toBe(TEXTE_DE_MESSAGE_MAX)
    expect(dernier?.texte.startsWith('abx')).toBe(true)
    expect(dernier?.texte.endsWith('…')).toBe(true)
    expect(lu?.titre).toBe('Titre sur deux lignes')
  })
})

describe('indexLisible', () => {
  const index = (
    fils: unknown[],
    extra: Record<string, unknown> = {}
  ): Record<string, unknown> => ({
    format: FORMAT_DES_FILS,
    poste: { compte: 'alice', nom: 'Alice' },
    enregistreA: DATE,
    fils,
    ...extra
  })
  const ligne = (conversationId: unknown, nbMessages: unknown = 3): Record<string, unknown> => ({
    conversationId,
    titre: 'Un fil',
    projet: { cle: 'D:\\Projet', libelle: 'Projet' },
    derniereActivite: DATE,
    nbMessages
  })

  it('garde les lignes lisibles, écarte les piégées et les doublons', () => {
    const lu = indexLisible(
      JSON.stringify(
        index([
          ligne('conv-1'),
          ligne('../evil'),
          ligne('conv-1'),
          ligne('conv-2', -1),
          ligne('conv-3', 2.5),
          ligne('conv-4')
        ])
      )
    )
    expect(lu?.fils.map((f) => f.conversationId)).toEqual(['conv-1', 'conv-4'])
    expect(lu?.poste).toEqual({ compte: 'alice', nom: 'Alice' })
  })

  it('le rangement d’un lot est gardé s’il est lisible, écarté seul sinon', () => {
    const lu = indexLisible(
      index([
        ligne('chef'),
        { ...ligne('lot-1'), lot: { chef: 'chef', rang: 1, total: 2 } },
        { ...ligne('lot-2'), lot: { chef: '../x', rang: 2, total: 2 } },
        { ...ligne('lot-3'), lot: { chef: 'chef', rang: 3, total: 2 } },
        { ...ligne('lot-4'), lot: { chef: 'lot-4', rang: 1, total: 1 } }
      ])
    )
    expect(lu?.fils.map((f) => [f.conversationId, f.lot])).toEqual([
      ['chef', undefined],
      ['lot-1', { chef: 'chef', rang: 1, total: 2 }],
      ['lot-2', undefined],
      ['lot-3', undefined],
      ['lot-4', undefined]
    ])
  })

  it('l’état d’un lot est gardé s’il est connu ; inconnu, il part seul et le rang reste', () => {
    const lu = indexLisible(
      index([
        ligne('chef'),
        { ...ligne('lot-1'), lot: { chef: 'chef', rang: 1, total: 3, etat: 'echec' } },
        { ...ligne('lot-2'), lot: { chef: 'chef', rang: 2, total: 3, etat: 'explose' } },
        { ...ligne('lot-3'), lot: { chef: 'chef', rang: 3, total: 3, etat: 'question' } }
      ])
    )
    expect(lu?.fils.map((f) => f.lot)).toEqual([
      undefined,
      { chef: 'chef', rang: 1, total: 3, etat: 'echec' },
      { chef: 'chef', rang: 2, total: 3 },
      { chef: 'chef', rang: 3, total: 3, etat: 'question' }
    ])
  })

  it('un index coupé ne rend aucun fil, même s’il en liste', () => {
    expect(indexLisible(index([ligne('conv-1')], { coupe: true }))).toMatchObject({
      coupe: true,
      fils: []
    })
  })

  it('rejette un format inconnu ou un poste illisible', () => {
    expect(indexLisible(index([], { format: 'autowin-board/1' }))).toBeNull()
    expect(indexLisible(index([], { poste: { compte: 'a/b' } }))).toBeNull()
    expect(indexLisible(index([], { enregistreA: 'hier' }))).toBeNull()
  })

  const quota = {
    restant: 62.4,
    fenetre: '5 h',
    recharge: '2026-12-10T15:40:00.000Z',
    mesureA: DATE
  }

  it('relit le quota de 5 h du poste, arrondi et borné à 0-100', () => {
    expect(indexLisible(index([ligne('conv-1')], { quota }))?.quota).toEqual({
      restant: 62,
      fenetre: '5 h',
      recharge: '2026-12-10T15:40:00.000Z',
      mesureA: DATE
    })
    expect(indexLisible(index([], { quota: { ...quota, restant: 140 } }))?.quota?.restant).toBe(100)
    const { recharge: _sansRecharge, ...sansRecharge } = quota
    expect(indexLisible(index([], { quota: sansRecharge }))?.quota).toEqual({
      restant: 62,
      fenetre: '5 h',
      mesureA: DATE
    })
  })

  it('un quota illisible est écarté seul : l’index et ses fils restent', () => {
    for (const faux of [
      { ...quota, restant: '62' },
      { ...quota, restant: Number.NaN },
      { ...quota, mesureA: 'hier' },
      { ...quota, recharge: 'demain' },
      { ...quota, fenetre: '' },
      'plein'
    ]) {
      const lu = indexLisible(index([ligne('conv-1')], { quota: faux }))
      expect(lu?.quota).toBeUndefined()
      expect(lu?.fils).toHaveLength(1)
    }
  })

  it('un index coupé ne rend pas de quota', () => {
    expect(indexLisible(index([], { coupe: true, quota }))?.quota).toBeUndefined()
  })
})

describe('quotaEncoreValable', () => {
  const MAINTENANT = Date.parse('2026-12-10T12:00:00.000Z')
  const mesure = (ilYA: number, recharge?: string): QuotaDuPoste => ({
    restant: 40,
    fenetre: '5 h',
    ...(recharge ? { recharge } : {}),
    mesureA: new Date(MAINTENANT - ilYA).toISOString()
  })

  it('valable : mesuré il y a moins de 5 h, avant sa recharge', () => {
    expect(quotaEncoreValable(mesure(60_000, '2026-12-10T15:40:00.000Z'), MAINTENANT)).toBe(true)
    expect(quotaEncoreValable(mesure(4 * 3_600_000), MAINTENANT)).toBe(true)
  })

  it('périmé : absent, mesuré il y a 5 h ou plus, ou dont la recharge est passée', () => {
    expect(quotaEncoreValable(undefined, MAINTENANT)).toBe(false)
    expect(quotaEncoreValable(mesure(5 * 3_600_000), MAINTENANT)).toBe(false)
    // La fenêtre s'est rechargée depuis la mesure : le chiffre décrit une fenêtre finie.
    expect(quotaEncoreValable(mesure(60_000, '2026-12-10T11:59:00.000Z'), MAINTENANT)).toBe(false)
  })
})

describe('demandeLisible', () => {
  it('relit une demande vers un fil existant ou vers un fil neuf', () => {
    expect(demandeLisible(JSON.stringify(demande()))).toEqual(demande())
    const neuf = demande({ cible: { nouveauFil: { projet: 'D:\\Projet' } } })
    expect(demandeLisible(neuf)?.cible).toEqual({ nouveauFil: { projet: 'D:\\Projet' } })
  })

  it('tout ou rien : cible ambiguë, destinataire piégé, texte vide ou trop long refusés', () => {
    expect(
      demandeLisible(demande({ cible: { conversationId: 'conv-1', nouveauFil: { projet: 'P' } } }))
    ).toBeNull()
    expect(demandeLisible(demande({ cible: { conversationId: '../conv-1' } }))).toBeNull()
    expect(demandeLisible(demande({ cible: {} }))).toBeNull()
    expect(demandeLisible(demande({ a: '..\\bob' }))).toBeNull()
    expect(demandeLisible(demande({ de: { compte: 'alice/x', nom: 'A' } }))).toBeNull()
    expect(demandeLisible(demande({ texte: '  \n ' }))).toBeNull()
    expect(demandeLisible(demande({ texte: 'x'.repeat(TEXTE_DE_DEMANDE_MAX + 1) }))).toBeNull()
    expect(demandeLisible(demande({ id: 'CON' }))).toBeNull()
    expect(demandeLisible(demande({ format: FORMAT_DES_REPONSES }))).toBeNull()
  })

  it('accepte un texte à la limite exacte, invisibles retirés', () => {
    const t = 'x'.repeat(TEXTE_DE_DEMANDE_MAX)
    expect(demandeLisible(demande({ texte: t }))?.texte).toBe(t)
    expect(demandeLisible(demande({ texte: 'a\u0000b\u202ec' }))?.texte).toBe('abc')
  })
})

describe('reponseLisible', () => {
  const reponse = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    format: FORMAT_DES_REPONSES,
    id: 'd-1',
    statut: 'acceptee',
    conversationId: 'conv-9',
    a: DATE,
    ...extra
  })

  it('relit une réponse acceptée avec son fil, ou refusée sans', () => {
    expect(reponseLisible(JSON.stringify(reponse()))).toEqual(reponse())
    const refus = reponse({ statut: 'refusee', conversationId: undefined })
    expect(reponseLisible(refus)).toEqual({
      format: FORMAT_DES_REPONSES,
      id: 'd-1',
      statut: 'refusee',
      a: DATE
    })
  })

  it('refuse un statut inconnu, un fil piégé, une date illisible', () => {
    expect(reponseLisible(reponse({ statut: 'executee' }))).toBeNull()
    expect(reponseLisible(reponse({ conversationId: 'a\\b' }))).toBeNull()
    expect(reponseLisible(reponse({ a: 'bob' }))).toBeNull()
  })
})
