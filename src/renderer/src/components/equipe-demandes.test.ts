import { describe, expect, it } from 'vitest'
import type { EnvoiSuivi } from '../../../main/board/demandes-entre-postes'
import type { CibleDeLaDemande } from '../../../shared/fils-partages'
import { commenceParUneVoyelle, envoisVers, projetsDesFils } from './equipe-demandes'

/**
 * Les règles de tri des demandes de la vue Équipe (plan « Vue Équipe », lot 4). Entrées qui doivent
 * faire échouer ce fichier : un envoi rangé sous un autre fil ou un autre collègue, un compte comparé
 * à la casse près (Windows ne la distingue pas), un projet proposé deux fois, « de Alice ».
 */

describe('envoisVers', () => {
  const e = (id: string, a: string, cible: CibleDeLaDemande): EnvoiSuivi => ({
    id,
    a,
    cible,
    texte: id,
    creeA: '2026-12-10T08:00:00.000Z',
    statut: 'envoyee'
  })
  const envois = [
    e('1', 'alice', { conversationId: 'conv-10' }),
    e('2', 'ALICE', { conversationId: 'conv-11' }),
    e('3', 'Alice', { nouveauFil: { projet: 'D:\\Compta' } }),
    e('4', 'bruno', { conversationId: 'conv-10' })
  ]

  it('garde les envois vers CE fil de CE collègue', () => {
    expect(envoisVers(envois, 'alice', 'conv-10').map((x) => x.id)).toEqual(['1'])
    expect(envoisVers(envois, 'Alice', 'conv-11').map((x) => x.id)).toEqual(['2'])
  })

  it('sans fil : les fils neufs demandés à ce collègue, quelle que soit la casse du compte', () => {
    expect(envoisVers(envois, 'alice', null).map((x) => x.id)).toEqual(['3'])
    expect(envoisVers(envois, 'bruno', null)).toEqual([])
  })
})

describe('projetsDesFils', () => {
  const p = (cle: string, libelle: string): { projet: { cle: string; libelle: string } } => ({
    projet: { cle, libelle }
  })

  it('propose chaque projet une seule fois, par ordre de libellé', () => {
    expect(projetsDesFils([p('b', 'Beta'), p('a', 'Alpha'), p('b', 'Beta')])).toEqual([
      { cle: 'a', libelle: 'Alpha' },
      { cle: 'b', libelle: 'Beta' }
    ])
    expect(projetsDesFils([])).toEqual([])
  })
})

describe('commenceParUneVoyelle', () => {
  it('« d’ » devant une voyelle (accentuée comprise) ou un h, « de » sinon', () => {
    expect(commenceParUneVoyelle('Alice Martin')).toBe(true)
    expect(commenceParUneVoyelle('Émilie')).toBe(true)
    expect(commenceParUneVoyelle('Hugo')).toBe(true)
    expect(commenceParUneVoyelle('  Yves')).toBe(true)
    expect(commenceParUneVoyelle('Bruno')).toBe(false)
    expect(commenceParUneVoyelle('')).toBe(false)
  })
})
