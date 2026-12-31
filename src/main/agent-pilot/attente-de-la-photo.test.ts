import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message, SendResult } from '../providers/types'

const photo = vi.hoisted(() => ({ prendre: vi.fn() }))
vi.mock('../activity/trace-workspace-mutation', async (original) => ({
  ...(await original<typeof import('../activity/trace-workspace-mutation')>()),
  captureMutationTraceBase: photo.prendre
}))

import { AgentPilot } from './agent-pilot'
import { direLaPhotoLongue } from './attente-de-la-photo'

/**
 * 31/12/2026, conv-631 et conv-636 : « je vois pas les blocs raisonnement et les actions ». La photo du
 * dossier a retenu l'appel du modèle de 7 à 15 min sans un mot dans le fil.
 */
describe('la photo du dossier se dit quand elle dure', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('se dit après 3 s, compte les minutes, puis se retire', async () => {
    const lignes: string[] = []
    let finir = (_: string): void => {}
    const rendue = direLaPhotoLongue(new Promise<string>((r) => (finir = r)), (l) => lignes.push(l))
    await vi.advanceTimersByTimeAsync(2_900)
    expect(lignes).toEqual([])
    await vi.advanceTimersByTimeAsync(125_000)
    expect(lignes).toEqual([
      "Attente attente-legitime · Autowin relève les fichiers du projet depuis moins d'1 min",
      'Attente attente-legitime · Autowin relève les fichiers du projet depuis 1 min',
      'Attente attente-legitime · Autowin relève les fichiers du projet depuis 2 min'
    ])
    finir('photo')
    expect(await rendue).toBe('photo')
    expect(lignes.at(-1)).toBe('Attente finie · ')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(lignes).toHaveLength(4)
  })

  it('une photo rapide ne dit rien, une photo en échec garde son erreur', async () => {
    const dire = vi.fn()
    expect(await direLaPhotoLongue(Promise.resolve(1), dire)).toBe(1)
    await expect(direLaPhotoLongue(Promise.reject(new Error('git')), dire)).rejects.toThrow('git')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(dire).not.toHaveBeenCalled()
  })

  it('dans un vrai tour : le fil le dit AVANT que le modèle soit appelé', async () => {
    photo.prendre.mockImplementation(
      () => new Promise((r) => setTimeout(() => r(undefined), 10_000))
    )
    const envoyer = vi.fn(async (): Promise<SendResult> => ({ text: 'Bonjour.' }) as SendResult)
    const pilote = new AgentPilot(
      {
        send: envoyer,
        describePrompt: () => ({ provider: 'claude', messages: [], transport: 't' })
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as any,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      { catalog: () => [], snapshotForPrompt: async () => ({ tab: 'chat' }), exec: vi.fn() } as any,
      undefined,
      undefined,
      () => process.cwd()
    )
    const evenements: { kind: string; text?: string }[] = []
    const historique: Message[] = [{ role: 'user', content: 'bonjour' }]
    const tour = pilote.chat(historique, (e) => evenements.push(e as never), undefined, 1, 'conv-A')
    await vi.advanceTimersByTimeAsync(6_000)
    expect(photo.prendre).toHaveBeenCalled()
    expect(envoyer).not.toHaveBeenCalled()
    expect(
      evenements.some(
        (e) => e.kind === 'provider-status' && /relève les fichiers/.test(e.text ?? '')
      )
    ).toBe(true)
    await vi.advanceTimersByTimeAsync(60_000)
    await tour
    expect(envoyer).toHaveBeenCalled()
  })
})
