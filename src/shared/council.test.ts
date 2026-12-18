import { describe, expect, it } from 'vitest'
import { questionCouncil } from './council'

describe('questionCouncil', () => {
  it.each(['/council', '/council  ', '  /COUNCIL\n\t'])(
    'reconnaît la commande seule %j',
    (texte) => {
      expect(questionCouncil(texte)).toBe('')
    }
  )
  it('conserve les lignes et les espaces internes de la question', () => {
    expect(questionCouncil('  /council\tQuel  choix ?\nPourquoi ?  ')).toBe(
      'Quel  choix ?\nPourquoi ?'
    )
  })
  it.each(['/conseil avis', '/councils', '/council-test', 'ici /council', '/council?'])(
    'laisse %j au chat',
    (texte) => {
      expect(questionCouncil(texte)).toBeUndefined()
    }
  )
})
