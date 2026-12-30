import { describe, expect, it, vi } from 'vitest'
import { MOTIF_LAISSE_AU_SUIVANT, RelaisEntreTours, type RelaisDuTour } from './relais-entre-tours'
import { promesseOuverte } from '../../shared/promesse-ouverte'

const laisse = () => ({ direLeRefus: vi.fn(), oublier: vi.fn() })
const rendu = async (): Promise<void> => void (await new Promise((r) => setImmediate(r)))

describe('RelaisEntreTours : un tour sait s’il en existe un plus récent', () => {
  /** Lance un tour qui reste ouvert, et rend sa main et de quoi le finir. */
  function ouvrir(relais: RelaisEntreTours, fil: unknown = 'conv-1') {
    const fin = promesseOuverte<void>()
    let main!: RelaisDuTour
    const tour = relais.suivre(fil, async (m) => {
      main = m
      await fin.promise
    })
    return { main, finir: async () => (fin.resolve(), await tour) }
  }

  it('l’ancien voit le récent, jamais l’inverse, et plus après sa fin', async () => {
    const relais = new RelaisEntreTours()
    const ancien = ouvrir(relais)
    expect(ancien.main.plusRecent()).toBe(false)
    const recent = ouvrir(relais)
    const ailleurs = ouvrir(relais, 'conv-2')
    expect(ancien.main.plusRecent()).toBe(true)
    expect(recent.main.plusRecent()).toBe(false)
    await recent.finir()
    expect(ancien.main.plusRecent()).toBe(false)
    await Promise.all([ancien.finir(), ailleurs.finir()])
  })

  it('sans fil, le tour se joue seul', async () => {
    const relais = new RelaisEntreTours()
    for (const fil of [null, ' ']) {
      const a = ouvrir(relais, fil)
      const b = ouvrir(relais, fil)
      expect(a.main.plusRecent()).toBe(false)
      await Promise.all([a.finir(), b.finir()])
    }
  })

  it('un tour qui envoie compte jusqu’à l’issue de son envoi', async () => {
    const relais = new RelaisEntreTours()
    const ancien = ouvrir(relais)
    const envoi = promesseOuverte<never>()
    await relais.suivre('conv-1', async (m) => m.envoyer(envoi.promise))
    expect(ancien.main.plusRecent()).toBe(true)
    envoi.reject(new Error('réseau'))
    await rendu()
    expect(ancien.main.plusRecent()).toBe(false)
    await ancien.finir()
  })

  const LAISSE = {
    project: { status: 'skipped', reason: MOTIF_LAISSE_AU_SUIVANT }
  } as never

  it('un envoi laissé au suivant est oublié si le suivant juge, dit si personne n’envoie', async () => {
    const relais = new RelaisEntreTours()
    const ancien = laisse()
    const recent = ouvrir(relais)
    await relais.suivre('conv-1', async (m) => m.envoyer(Promise.resolve(LAISSE), ancien))
    await rendu()
    expect(ancien.direLeRefus).not.toHaveBeenCalled()
    recent.main.envoyer(Promise.resolve(undefined))
    await rendu()
    expect(ancien.oublier).toHaveBeenCalledOnce()
    await recent.finir()
    expect(ancien.direLeRefus).not.toHaveBeenCalled()
  })

  it('personne n’enverra plus : le refus se dit, une seule fois', async () => {
    const relais = new RelaisEntreTours()
    const ancien = laisse()
    const recent = ouvrir(relais)
    await relais.suivre('conv-1', async (m) => m.envoyer(Promise.resolve(LAISSE), ancien))
    await rendu()
    await recent.finir()
    expect(ancien.direLeRefus).toHaveBeenCalledOnce()
    await ouvrir(relais).finir()
    expect(ancien.direLeRefus).toHaveBeenCalledOnce()
    expect(ancien.oublier).not.toHaveBeenCalled()
  })

  it('un tour qui échoue libère sa place', async () => {
    const relais = new RelaisEntreTours()
    const ancien = ouvrir(relais)
    await expect(
      relais.suivre('conv-1', async () => {
        throw new Error('raté')
      })
    ).rejects.toThrow('raté')
    expect(ancien.main.plusRecent()).toBe(false)
    await ancien.finir()
  })
})
