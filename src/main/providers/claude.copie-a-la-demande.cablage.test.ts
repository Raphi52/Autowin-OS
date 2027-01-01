import { beforeEach, describe, expect, it, vi } from 'vitest'
import { lancements, lancerClaude, type Lancement } from './claude-lance.test-helpers'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/**
 * LE GUET DE LA COPIE À LA DEMANDE, posé par chaque lancement du CLI Claude. L'effet est joué pour de
 * vrai dans copies/copie-a-la-demande.hook.test.ts (vrai script du contrôle, vrai guet) ; ici, ce que
 * `send` lui remet et le moment où il l'arrête.
 */
const guet = vi.hoisted(() => ({ armer: vi.fn(), arreter: vi.fn() }))
vi.mock('../copies/copie-a-la-demande-app', async (original) => ({
  ...(await original<typeof import('../copies/copie-a-la-demande-app')>()),
  armerCopieALaDemande: guet.armer
}))

beforeEach(() => {
  guet.arreter.mockReset()
  guet.armer.mockReset().mockResolvedValue(guet.arreter)
})

describe('claude.ts — la copie du fil à sa première écriture', () => {
  it('arme le guet à côté du script du contrôle, avec le dossier de travail du lancement', async () => {
    let armeAvantLeLancement = false
    const auLancement = (_l: Lancement): void => {
      armeAvantLeLancement = guet.armer.mock.calls.length === 1
    }
    const lance = await lancerClaude(
      { conversationId: 'conv-7', workspaceCwd: __dirname },
      { auLancement }
    )
    expect(armeAvantLeLancement).toBe(true)
    expect(guet.armer.mock.calls).toEqual([
      [{ dossier: lance.dossierReglages, conversationId: 'conv-7', cwd: __dirname }]
    ])
    // Le contrôle lit la réservation et la conf du guet dans le même dossier que son script.
    expect(Object.keys(lance.fichiers)).toEqual(
      expect.arrayContaining(['garde-git-destructeur.mjs', 'reservation.json'])
    )
  })

  it('un run surveille le dossier de son exécution', async () => {
    await lancerClaude({ execution: { cwd: __dirname, sandbox: 'read-only' } })
    expect(guet.armer.mock.calls[0]![0]).toMatchObject({ cwd: __dirname })
  })

  it('arrête le guet à la fin du lancement, pas avant', async () => {
    let arretsAuLancement = -1
    await lancerClaude(
      {},
      { auLancement: () => (arretsAuLancement = guet.arreter.mock.calls.length) }
    )
    expect(arretsAuLancement).toBe(0)
    expect(guet.arreter).toHaveBeenCalledTimes(1)
  })

  it('arrête le guet quand la préparation échoue, sans lancer le CLI', async () => {
    const avant = lancements.length
    // Un journal demandé sans dossier de journaux : l'appel s'arrête avant le lancement.
    await expect(lancerClaude({ onJournal: () => undefined })).rejects.toThrow('Journal')
    expect(lancements).toHaveLength(avant)
    expect(guet.arreter).toHaveBeenCalledTimes(1)
  })
})
