import { expect, it } from 'vitest'
import { racineDesCopiesDeTaches } from '../copies/chemins-de-copies'
import { construireLeNoyau } from './noyau-sans-git.test-helpers'

/*
 * Le composant racine construit le gestionnaire des copies et le store de l'état des runs. Les deux
 * doivent recevoir la même racine unique, sinon une copie neuve naît à un endroit et se relit à un
 * autre.
 */
it('le gestionnaire des copies et le store de l’état des runs reçoivent la même racine unique', async () => {
  const { donnees, recu, fermer } = await construireLeNoyau()
  try {
    const racine = racineDesCopiesDeTaches(donnees)
    expect(recu.gestionnaire.racineCopiesDeTaches).toBe(racine)
    expect(recu.etatDesRuns.racineCopiesDeTaches).toBe(racine)
  } finally {
    fermer()
  }
})
