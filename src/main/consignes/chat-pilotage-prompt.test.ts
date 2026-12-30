import { expect, it } from 'vitest'
import {
  composerLaConsigne,
  lirePlancher,
  messageDeRefus,
  partiesTropLourdes
} from '../../../scripts/consigne-servie.mjs'

// Ici et pas seulement dans `scripts/consigne-servie.test.mjs` : avant un envoi, seuls les tests voisins du
// fichier modifié se jouent, et une phrase de trop rendait main rouge jusqu'à la nuit.
it('tient sous son plafond enregistré : une règle ajoutée remplace une redite', () => {
  const { pilotage, ecran } = composerLaConsigne().parties
  const fautes = partiesTropLourdes({ pilotage, ecran }, lirePlancher())
  expect(fautes, messageDeRefus(fautes)).toEqual([])
})
