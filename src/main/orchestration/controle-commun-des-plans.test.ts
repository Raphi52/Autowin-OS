import { describe, expect, it } from 'vitest'
import { controleCommun } from './controle-commun-des-plans'

const souffler = (): Promise<void> => new Promise((suite) => setTimeout(suite, 0))

interface Passage {
  demandes: readonly string[]
  finir: (issue: string) => void
  rater: () => void
}

function banc(): {
  demander: (projet: string, demande: string) => Promise<string>
  passages: Passage[]
} {
  const passages: Passage[] = []
  const demander = controleCommun<string, string>(
    (demandes) =>
      new Promise((finir, refuser) => {
        passages.push({ demandes, finir, rater: () => refuser(new Error('panne')) })
      })
  )
  return { demander, passages }
}

describe('un contrôle final sert à tous les plans qui l’attendent', () => {
  it('cinq plans finis ensemble : deux contrôles, pas cinq', async () => {
    const { demander, passages } = banc()
    const issues = ['a', 'b', 'c', 'd', 'e'].map((plan) => demander('jeu', plan))
    await souffler()
    expect(passages.map((p) => p.demandes)).toEqual([['a']])
    passages[0].finir('verte')
    await souffler()
    expect(passages.map((p) => p.demandes)).toEqual([['a'], ['b', 'c', 'd', 'e']])
    passages[1].finir('rouge')
    expect(await Promise.all(issues)).toEqual(['verte', 'rouge', 'rouge', 'rouge', 'rouge'])
  })

  it('un plan arrivé pendant le contrôle du groupe attend le suivant : son travail n’y est pas', async () => {
    const { demander, passages } = banc()
    void demander('jeu', 'a')
    void demander('jeu', 'b')
    passages[0].finir('verte')
    await souffler()
    void demander('jeu', 'c')
    await souffler()
    expect(passages).toHaveLength(2)
    passages[1].finir('verte')
    await souffler()
    expect(passages[2].demandes).toEqual(['c'])
  })

  it('une panne n’arrête pas les suivants, et une file vidée repart aussitôt', async () => {
    const { demander, passages } = banc()
    const premier = demander('jeu', 'a')
    const second = demander('jeu', 'b')
    passages[0].rater()
    await expect(premier).rejects.toThrow('panne')
    await souffler()
    passages[1].finir('verte')
    expect(await second).toBe('verte')
    await souffler()
    void demander('jeu', 'c')
    expect(passages[2].demandes).toEqual(['c'])
  })

  it('deux projets ne s’attendent pas', () => {
    const { demander, passages } = banc()
    void demander('jeu', 'a')
    void demander('site', 'b')
    expect(passages).toHaveLength(2)
  })
})
