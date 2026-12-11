import { describe, expect, it, vi } from 'vitest'
import { bureauDeVerification } from './verification'

/**
 * LA COPIE DE VÉRIFICATION NAÎT DU DÉPÔT DU FIL (kaizen conv-2299, 2026-12-02).
 *
 * Fil rangé sur D:\SaisieAudienceWeb : `verify` a pris le gestionnaire de copies du dossier principal
 * (Autowin), y a recopié les fichiers modifiés du fil, puis lancé `npm run test:unit` d'Autowin —
 * 22 min, 26 570 tests, 8 rouges sans rapport — au lieu de vérifier (ou de refuser) SaisieAudienceWeb.
 * Cause : `bureauDeVerification` lisait `bus.os.worktrees`, figé sur le dossier principal, alors que
 * les runs prenaient déjà le gestionnaire du dépôt de leur dossier (`coordinateurDuDepot`).
 */
const FIL = 'D:/AutoWinOS/.autowin-data/autowin-os/copies-de-taches/conv-2299'

/** Un gestionnaire de copies qui note qui lui demande une copie ; la copie rendue n'existe pas sur disque. */
function gestionnaire(nom: string) {
  return { nom, beginAsync: vi.fn(async () => `Z:/inexistant/${nom}`) }
}

function bus(os: Record<string, unknown>) {
  return { workspaceDuTour: FIL, os } as unknown as Parameters<typeof bureauDeVerification>[0]
}

describe('bureauDeVerification — le dépôt du fil, pas celui d’Autowin', () => {
  it('demande la copie au gestionnaire du dépôt du fil', async () => {
    const principal = gestionnaire('autowin')
    const duFil = gestionnaire('saisie-audience-web')
    const coordinateurDuDepot = vi.fn(() => duFil)
    await bureauDeVerification(bus({ worktrees: principal, coordinateurDuDepot }), 'conv-2299')
    expect(coordinateurDuDepot).toHaveBeenCalledWith(FIL)
    expect(duFil.beginAsync).toHaveBeenCalledTimes(1)
    expect(principal.beginAsync).not.toHaveBeenCalled()
  })

  it('hors de tout dépôt : aucune copie, jamais celle du dossier principal', async () => {
    const principal = gestionnaire('autowin')
    const bureau = await bureauDeVerification(
      bus({ worktrees: principal, coordinateurDuDepot: () => undefined }),
      'conv-2299'
    )
    expect(bureau).toBeUndefined()
    expect(principal.beginAsync).not.toHaveBeenCalled()
  })

  it('un os monté sans `coordinateurDuDepot` garde le gestionnaire unique d’avant (contrôle négatif)', async () => {
    const principal = gestionnaire('autowin')
    await bureauDeVerification(bus({ worktrees: principal }), 'conv-2299')
    expect(principal.beginAsync).toHaveBeenCalledTimes(1)
  })
})
