import { describe, expect, it } from 'vitest'
import {
  IDENTITE_NEUTRE,
  VARIABLE_IDENTITE,
  identiteBrain,
  identiteEntreprise
} from './identite-entreprise'

describe('identité d’entreprise — profil transmis illisible', () => {
  it('un profil abîmé rend l’identité neutre, à chaque lecture', () => {
    const env: NodeJS.ProcessEnv = { [VARIABLE_IDENTITE]: '{"brain": tronqué' }
    expect(identiteEntreprise(env)).toEqual(IDENTITE_NEUTRE)
    // La seconde lecture sort de la mémoire : elle ne doit pas garder un échec.
    expect(identiteEntreprise(env)).toEqual(IDENTITE_NEUTRE)
    expect(identiteBrain(env)).toEqual(IDENTITE_NEUTRE.brain)
  })
})
