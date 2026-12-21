import { describe, expect, it, vi } from 'vitest'
import type { ApplyResult, UpdateStatus } from './git-update'
import { creerSuiviMaj, type DependancesSuiviMaj } from './suivi-maj'

/**
 * Vécu le 2026-10-25 (conv-178) : la page qui avait lancé la mise à jour a été RECHARGÉE pendant
 * l'opération, et l'échec n'a jamais été affiché. Le processus principal survit au rechargement :
 * c'est lui qui garde « en cours » et le dernier échec, et la page neuve les relit.
 */

const STATUT: UpdateStatus = { available: true, behind: 318, branch: 'main', strategies: ['merge'] }

function deps(over: Partial<DependancesSuiviMaj> = {}): DependancesSuiviMaj {
  return {
    verifier: vi.fn().mockResolvedValue(STATUT),
    appliquer: vi.fn().mockResolvedValue({ ok: true }),
    signature: vi.fn().mockResolvedValue('tete-1 equipe-1'),
    maintenant: () => 1000,
    ...over
  }
}

describe('suivi de la mise à jour — ce qui survit à un rechargement de la page', () => {
  it('un échec est RELU par la vérification suivante (la page neuve le voit)', async () => {
    const d = deps({
      appliquer: vi.fn().mockResolvedValue({
        ok: false,
        strategy: 'merge',
        conflits: ['a.ts'],
        error: 'conflit sur a.ts'
      } satisfies ApplyResult)
    })
    const suivi = creerSuiviMaj(d)

    await suivi.appliquer('/depot', 'merge')
    const etat = await suivi.verifier('/depot')

    expect(etat).toMatchObject({ available: true, behind: 318 })
    expect(etat.lastFailure).toEqual({
      error: 'conflit sur a.ts',
      strategy: 'merge',
      conflits: ['a.ts'],
      at: 1000
    })
    expect(etat.applying).toBeUndefined()
  })

  it('PENDANT la mise à jour : « en cours », sans relancer git par-dessus', async () => {
    let finir: (r: ApplyResult) => void = () => {}
    const verifier = vi.fn().mockResolvedValue(STATUT)
    const d = deps({
      verifier,
      appliquer: vi.fn(() => new Promise<ApplyResult>((ok) => (finir = ok)))
    })
    const suivi = creerSuiviMaj(d)
    await suivi.verifier('/depot')
    verifier.mockClear()

    const enCours = suivi.appliquer('/depot', 'merge')
    const etat = await suivi.verifier('/depot')

    expect(etat).toMatchObject({ available: true, behind: 318, applying: 'merge' })
    // Aucun `git fetch` / `status` pendant que la fusion écrit dans le dépôt.
    expect(verifier).not.toHaveBeenCalled()
    finir({ ok: false, strategy: 'merge', error: 'conflit' })
    await enCours
    expect((await suivi.verifier('/depot')).applying).toBeUndefined()
  })

  it('un second clic pendant la mise à jour est REFUSÉ, sans écraser le vrai résultat', async () => {
    let finir: (r: ApplyResult) => void = () => {}
    const appliquer = vi.fn(() => new Promise<ApplyResult>((ok) => (finir = ok)))
    const suivi = creerSuiviMaj(deps({ appliquer }))

    const premier = suivi.appliquer('/depot', 'merge')
    const second = await suivi.appliquer('/depot', 'merge')

    expect(second.ok).toBe(false)
    expect(second.error).toMatch(/déjà en cours/)
    expect(appliquer).toHaveBeenCalledTimes(1)
    finir({ ok: false, strategy: 'merge', error: 'le vrai échec' })
    await premier
    expect((await suivi.verifier('/depot')).lastFailure?.error).toBe('le vrai échec')
  })

  it('l’échec s’efface quand il ne décrit plus le dépôt (commit, nouvelle version de l’équipe)', async () => {
    const signature = vi.fn().mockResolvedValue('tete-1 equipe-1')
    const suivi = creerSuiviMaj(
      deps({ signature, appliquer: vi.fn().mockResolvedValue({ ok: false, error: 'conflit' }) })
    )
    await suivi.appliquer('/depot', 'merge')
    expect((await suivi.verifier('/depot')).lastFailure).toBeDefined()

    signature.mockResolvedValue('tete-2 equipe-1')

    expect((await suivi.verifier('/depot')).lastFailure).toBeUndefined()
  })

  it('une nouvelle tentative réussie efface l’échec ; une question (needsChoice) n’en est pas un', async () => {
    const appliquer = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, error: 'conflit' })
      .mockResolvedValueOnce({ ok: true, effect: 'none' })
      .mockResolvedValueOnce({
        ok: false,
        needsChoice: true,
        error: 'choisis',
        strategies: ['merge']
      })
    const suivi = creerSuiviMaj(deps({ appliquer }))

    await suivi.appliquer('/depot', 'merge')
    await suivi.appliquer('/depot', 'merge')
    expect((await suivi.verifier('/depot')).lastFailure).toBeUndefined()

    await suivi.appliquer('/depot')
    expect((await suivi.verifier('/depot')).lastFailure).toBeUndefined()
  })

  it('l’échec d’un AUTRE dépôt n’est pas rendu', async () => {
    const suivi = creerSuiviMaj(
      deps({ appliquer: vi.fn().mockResolvedValue({ ok: false, error: 'conflit' }) })
    )
    await suivi.appliquer('/depot-a', 'merge')

    expect((await suivi.verifier('/depot-b')).lastFailure).toBeUndefined()
  })

  it('une exception de l’application devient un échec retenu, jamais une promesse perdue', async () => {
    const suivi = creerSuiviMaj(
      deps({ appliquer: vi.fn().mockRejectedValue(new Error('git introuvable')) })
    )

    const r = await suivi.appliquer('/depot', 'merge')

    expect(r).toMatchObject({ ok: false, error: 'git introuvable' })
    expect((await suivi.verifier('/depot')).lastFailure?.error).toBe('git introuvable')
  })
})
