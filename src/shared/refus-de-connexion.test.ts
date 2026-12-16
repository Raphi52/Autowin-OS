import { describe, expect, it } from 'vitest'
import { estRefusDeConnexion } from './refus-de-connexion'

/** Message exact du CLI Claude quand la session a atteint sa durée maximale. */
const DUREE_MAXIMALE =
  'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again, or use `claude setup-token` and set CLAUDE_CODE_OAUTH_TOKEN for unattended jobs'

describe('estRefusDeConnexion', () => {
  it.each([
    ['durée maximale atteinte', DUREE_MAXIMALE],
    ['message du tour', `Claude a interrompu l'appel : ${DUREE_MAXIMALE}`],
    [
      'jeton expiré',
      'Failed to authenticate. API Error: 401 OAuth access token has expired. Re-authenticate to continue.'
    ],
    [
      'renouvellement refusé',
      'Failed to authenticate: OAuth session expired and could not be refreshed'
    ]
  ])('%s : reconnu', (_cas, texte) => {
    expect(estRefusDeConnexion(texte)).toBe(true)
  })

  it.each([
    ['quota épuisé', "You've hit your session limit · resets 2am"],
    ['tests rouges', '401 tests en 38 s, 2 en échec'],
    ['message vide', '']
  ])('%s : pas un refus de connexion', (_cas, texte) => {
    expect(estRefusDeConnexion(texte)).toBe(false)
  })
})
