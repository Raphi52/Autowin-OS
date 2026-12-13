import { describe, expect, it, vi } from 'vitest'
import { jugerPlan } from './jugement-plan'

const succes = {
  status: 'succeeded',
  valid: true,
  gateBlocked: false,
  reused: false,
  verdictDuJuge: { valide: true, note: 94 }
}

describe('lecture de la réponse du juge du plan', () => {
  it('demande une seule relecture au nom du chef', async () => {
    const exec = vi.fn(async () => ({ ok: true, data: succes }))
    const avis = await jugerPlan({ exec }, 'chef', '/judge Examine les interactions')
    expect(avis.ok).toBe(true)
    expect(exec).toHaveBeenCalledExactlyOnceWith(
      'orchestrate',
      expect.objectContaining({ task: '/judge Examine les interactions' }),
      'chef'
    )
  })

  it('conserve le refus même si la relecture elle-même est livrée', async () => {
    const data = { ...succes, verdictDuJuge: { valide: false }, result: 'Le parcours échoue' }
    const exec = async () => ({ ok: true, data })
    const avis = await jugerPlan({ exec }, 'chef', '/judge Vérifie')
    expect(avis).toEqual({ ok: false, detail: data.result })
  })

  it.each([
    { verdictDuJuge: undefined },
    { gateBlocked: true, gateReasons: ['Contrôle local refusé'] },
    { status: 'running', reused: true },
    { workRetained: true }
  ])('une commande réussie ne valide pas le travail relu si %o', async (defaut) => {
    const exec = async () => ({ ok: true, data: { ...succes, ...defaut } })
    await expect(jugerPlan({ exec }, 'chef', '/judge Vérifie')).rejects.toThrow()
  })
})
