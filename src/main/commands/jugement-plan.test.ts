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

  it('rend les défauts un par un, sans les constats réussis ni la phrase du contrôle', async () => {
    const result = [
      'DEFAUT: deux symboles pour la même statistique.',
      'SCORE: 93',
      'OBJECTIONS:',
      '- MINEUR: Combat a deux symboles selon l’écran.',
      '- OK: but atteint à l’œil.',
      '- MAJEUR: le bouton Vendre ne répond pas.'
    ].join('\n')
    const gateReasons = ['Promis mais pas fait : « Objection du juge : Combat a deux… ».']
    const data = { ...succes, verdictDuJuge: { valide: false }, gateReasons, result }
    const exec = async () => ({ ok: true, data })
    expect(await jugerPlan({ exec }, 'chef', '/judge Vérifie')).toEqual({
      ok: false,
      objections: ['Combat a deux symboles selon l’écran.', 'le bouton Vendre ne répond pas.'],
      detail: '1. Combat a deux symboles selon l’écran.\n2. le bouton Vendre ne répond pas.'
    })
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
