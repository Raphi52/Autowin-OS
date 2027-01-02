import { createServer } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prendreUnPort, repondreSansAttendreVite } from './dev-rapide.mjs'

const serveurs = []
const nouveauServeur = (repondre) => {
  const serveur = createServer(repondre)
  serveurs.push(serveur)
  return serveur
}
afterEach(() => serveurs.splice(0).forEach((serveur) => serveur.close()))

/** Un service compilé qui ne connaît que `/`, et un Vite qui n'est prêt que sur ordre. */
async function monter({ version, enEchec = false }) {
  let vitePret
  const attente = new Promise((pret) => (vitePret = pret))
  const lancerVite = vi.fn(async () => {
    await attente
    if (enEchec) throw new Error('configuration cassée')
    return (_requete, reponse) => reponse.end('vite')
  })
  const servir = async (requete, reponse) => {
    if (requete.url !== '/') return false
    reponse.end('compilée')
    return true
  }
  const serveur = nouveauServeur(
    repondreSansAttendreVite({ version: Promise.resolve(version), servir, lancerVite })
  )
  const port = await prendreUnPort(serveur, 41730)
  const lire = async (chemin) => (await fetch(`http://localhost:${port}${chemin}`)).text()
  return { lire, lancerVite, vitePret }
}

describe('ouverture sans attendre Vite', () => {
  it('sert la page compilée sans Vite, qui ne démarre qu’à la première demande qu’elle ne couvre pas', async () => {
    const { lire, lancerVite, vitePret } = await monter({ version: { empreinte: 'e1' } })
    expect(await lire('/')).toBe('compilée')
    expect(lancerVite).not.toHaveBeenCalled()
    const client = lire('/@vite/client')
    await vi.waitFor(() => expect(lancerVite).toHaveBeenCalledOnce())
    // Vite doit savoir quelle version est à l'écran, pour la recharger si une source a changé.
    expect(lancerVite).toHaveBeenCalledWith('e1')
    expect(await lire('/')).toBe('compilée')
    vitePret()
    expect(await client).toBe('vite')
    // Prêt, il reprend toutes les demandes : lui seul sait si la version compilée est encore à jour.
    expect(await lire('/')).toBe('vite')
    expect(lancerVite).toHaveBeenCalledOnce()
  })

  it('sans version à jour, Vite démarre aussitôt et la page l’attend', async () => {
    const { lire, lancerVite, vitePret } = await monter({ version: undefined })
    await vi.waitFor(() => expect(lancerVite).toHaveBeenCalledWith(undefined))
    const page = lire('/')
    vitePret()
    expect(await page).toBe('vite')
  })

  it('un Vite qui ne démarre pas laisse la page compilée ouverte', async () => {
    const { lire, vitePret } = await monter({ version: { empreinte: 'e1' }, enEchec: true })
    vitePret()
    await expect(lire('/@vite/client')).rejects.toThrow()
    expect(await lire('/')).toBe('compilée')
  })

  it('prend le port suivant quand le premier est occupé', async () => {
    const premier = await prendreUnPort(nouveauServeur(), 41760)
    expect(await prendreUnPort(nouveauServeur(), premier)).toBeGreaterThan(premier)
  })
})
