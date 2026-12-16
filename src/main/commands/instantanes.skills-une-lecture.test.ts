import { afterEach, describe, expect, it, vi } from 'vitest'

const skillsInvocables = vi.hoisted(() => vi.fn<() => string[]>())
vi.mock('./skills', async (original) => ({
  ...(await original<typeof import('./skills')>()),
  skillsInvocables
}))

import type { AppCommandBus } from './commands'
import { snapshotForPrompt } from './instantanes'

/**
 * UNE SEULE LECTURE DU CATALOGUE DES SKILLS PAR INSTANTANÉ. Chaque lecture relit les fiches et leurs
 * réglages sur le disque ; l'instantané la jouait deux fois, une pour la longueur, une pour la valeur.
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER : rappeler `skillsInvocables()` dans la condition ET dans la valeur.
 */
const bus = {
  snapshot: async () => ({
    tab: 'chat',
    providers: [],
    runs: [],
    conversations: [],
    travauxNonPublies: []
  }),
  travauxNonAnnonces: () => [],
  os: {}
} as unknown as AppCommandBus

describe('instantané du message — skills disponibles', () => {
  afterEach(() => skillsInvocables.mockReset())

  it('lit le catalogue une fois et sert ce qu’il a lu', async () => {
    skillsInvocables.mockReturnValue(['look — regarder'])
    expect((await snapshotForPrompt(bus)).skillsDisponibles).toEqual(['look — regarder'])
    expect(skillsInvocables).toHaveBeenCalledTimes(1)
  })

  it('catalogue vide : une lecture aussi, et le champ est absent', async () => {
    skillsInvocables.mockReturnValue([])
    expect(await snapshotForPrompt(bus)).not.toHaveProperty('skillsDisponibles')
    expect(skillsInvocables).toHaveBeenCalledTimes(1)
  })
})
