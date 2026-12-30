import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MARGE_APRES_RETOUR_MS } from '../runs/reveil-apres-quota'
import {
  composerMessageDeReprise,
  creerRepriseDesFils,
  type FilLu
} from './reprise-fil-apres-quota'

/** Le tour de reprise d'un fil coupé par le quota : ce qui part, et ce que le journal en dit. */
describe('creerRepriseDesFils : le départ à l’heure du quota', () => {
  const COUPE_A = Date.parse('2026-11-01T10:00:00+01:00')
  const DEPART = Date.parse('2026-11-01T23:00:00+01:00') + MARGE_APRES_RETOUR_MS

  const fil: FilLu = {
    id: 'conv-a',
    messages: [
      { role: 'user', content: 'corrige a.ts', ts: COUPE_A - 1000 },
      {
        role: 'assistant',
        content: 'Je travaille',
        ts: COUPE_A,
        status: 'failed',
        error: "You've hit your 5-hour limit · resets 11pm (Europe/Paris)",
        runtime: { provider: 'claude', ouvertDepuisLeChat: true }
      }
    ]
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(COUPE_A + 60_000)
  })
  afterEach(() => vi.useRealTimers())

  async function jouer(
    issue: { ok: boolean; error?: string },
    lireFil: () => FilLu | undefined = () => fil
  ): Promise<{ journal: string[]; lancerTour: ReturnType<typeof vi.fn> }> {
    const journal: string[] = []
    const lancerTour = vi.fn(async () => issue)
    creerRepriseDesFils({
      lireFils: () => [fil],
      lireFil,
      filOccupe: () => false,
      filDansUnPlan: () => false,
      filsAvecRunAReprendre: () => new Set(),
      mettreEnFile: (tache) => tache(),
      lancerTour,
      journal: (ligne) => journal.push(ligne)
    }).replanifier()
    await vi.advanceTimersByTimeAsync(DEPART - Date.now())
    return { journal, lancerTour }
  }

  const PARTI = "conv-a -> reprise automatique : l'heure du quota est passée"

  it('repart avec tout le fil suivi de la consigne de reprise', async () => {
    const { journal, lancerTour } = await jouer({ ok: true })
    expect(lancerTour.mock.calls).toEqual([
      [
        'conv-a',
        [
          { role: 'user', content: 'corrige a.ts' },
          { role: 'assistant', content: 'Je travaille' },
          { role: 'user', content: composerMessageDeReprise() }
        ]
      ]
    ])
    expect(journal).toEqual([PARTI])
  })

  it('un tour refusé se dit au journal, avec sa cause quand elle est connue', async () => {
    expect((await jouer({ ok: false, error: 'modèle retiré' })).journal).toEqual([
      PARTI,
      'conv-a -> tour de reprise en échec : modèle retiré'
    ])
    vi.setSystemTime(COUPE_A + 60_000)
    expect((await jouer({ ok: false })).journal).toEqual([
      PARTI,
      'conv-a -> tour de reprise en échec : '
    ])
  })

  it('un fil supprimé pendant l’attente ne lance aucun tour et ne lève rien', async () => {
    const { journal, lancerTour } = await jouer({ ok: true }, () => undefined)
    expect(lancerTour).not.toHaveBeenCalled()
    expect(journal).toEqual([PARTI])
  })
})
