import { onTestFinished, vi } from 'vitest'
import { demarrerLeMenageDuChat } from './chat-menage'

/**
 * LE MÉNAGE PÉRIODIQUE DU CHAT, DÉMARRÉ POUR DE VRAI sur ce noyau, avec une horloge que le test avance.
 * Le test qui s'en sert double `electron`.
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type -- le type rendu est celui des doubles, déduit
export function menageDemarre(os: Record<string, unknown>) {
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  const poser = vi.spyOn(globalThis, 'setInterval')
  onTestFinished(() => poser.mockRestore())
  demarrerLeMenageDuChat(
    {
      os: { conversations: { listResumes: () => [] }, executionWorkspace: 'depot', ...os },
      activeChatTurns: { isInFlight: () => false },
      publicationsEnVol: { enCours: () => false },
      broadcast: () => undefined,
      appDataRoot: 'racine'
    } as never,
    {
      dossierDesRetours: () => 'retours',
      dossierDesCopiesDeFil: () => 'copies',
      reparationDuRefus: {},
      suiviDesPlans: {}
    } as never
  )
  /** Les minuteurs répétés posés au démarrage. */
  return { minuteurs: poser.mock.results.map(({ value }) => value as NodeJS.Timeout) }
}
