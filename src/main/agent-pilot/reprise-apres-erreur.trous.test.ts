import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProviderCallError, type ExecutionEvidence } from '../providers/types'
import type { ContexteDuTour } from './contexte-du-tour'
import { poserLeReleveDuTour, reprendreApresErreur } from './reprise-apres-erreur'

type Evenement = { kind: string; text?: string; data?: Record<string, unknown> }

function tour(champs: object = {}, etat: object = {}) {
  const evenements: Evenement[] = []
  const contexte = {
    etat: { repliApresRefusTente: false, tracesDuTour: [], textesDuTour: [], ...etat },
    emit: (e: Evenement) => evenements.push(e),
    provider: 'claude',
    convo: [],
    ...champs
  } as unknown as ContexteDuTour
  return { contexte, evenements }
}
const envoi = (error: unknown, champs: object = {}) => {
  const repartirSansSession = vi.fn()
  return {
    repartirSansSession,
    envoi: {
      error,
      i: 0,
      attempt: 0,
      streamId: 's',
      attemptStreamedPrefix: '',
      options: {},
      prompt: {},
      promptObserve: true,
      callStartedAt: 0,
      relais: {
        refusees: new Set(),
        confiees: new Set(),
        premierEssai: 0,
        preuves: [],
        textes: []
      },
      repartirSansSession,
      partirSurLeRelais: () => undefined,
      ...champs
    } as never
  }
}
afterEach(() => vi.useRealTimers())

describe('le relevé laissé au relais, à la longueur près', () => {
  const geste = (command: string): ExecutionEvidence =>
    ({ type: 'x', kind: 'verification', ok: true, summary: '', command }) as never
  const releve = (preuves: ExecutionEvidence[], textes: string[]): string => {
    const { contexte } = tour()
    poserLeReleveDuTour(contexte, { preuves, textes })
    return contexte.convo[0]
  }

  it('un geste tient 300 caractères, un texte 4 000 ; coupés au-delà', () => {
    expect(releve([geste('x'.repeat(300))], [])).toMatch(/^- x{300}$/m)
    expect(releve([geste('x'.repeat(301))], [])).toMatch(/^- x{300}…$/m)
    expect(releve([], ['y'.repeat(4_000)])).toMatch(/\ny{4000}$/)
    expect(releve([], ['y'.repeat(4_001)])).toMatch(/\n\[début omis\] …y{4000}$/)
  })

  it('un geste répété se compte, une lecture ne se liste pas', () => {
    const texte = releve([geste('x a'), geste('x a'), { ...geste('x lu'), kind: 'inspection' }], [])
    expect(texte).toMatch(/^- x a \(×2\)$/m)
    expect(texte).not.toContain('x lu')
  })
})

describe('reprendreApresErreur : arrêt, session, attente', () => {
  it('un tour annulé remonte l’erreur et sa raison, « user » par défaut', async () => {
    const raison = async (reason?: unknown): Promise<unknown> => {
      const { contexte, evenements } = tour({ signal: { aborted: true, reason } })
      const erreur = new Error('coupé')
      await expect(reprendreApresErreur(contexte, envoi(erreur).envoi)).rejects.toBe(erreur)
      expect(evenements.map((e) => e.kind)).toEqual(['cancellation'])
      return evenements[0].data?.reason
    }
    expect(await raison()).toBe('user')
    expect(await raison('fermeture')).toBe('fermeture')
  })

  it('prompt trop long : la session est lâchée et le même essai repart ; sans session, non', async () => {
    const trop = new ProviderCallError('Prompt is too long', { retryable: false })
    const { contexte, evenements } = tour({}, { sessionEnCours: 'S' })
    const e = envoi(trop, { attemptStreamedPrefix: 'début' })
    await expect(reprendreApresErreur(contexte, e.envoi)).resolves.toBe(0)
    expect(e.repartirSansSession).toHaveBeenCalledOnce()
    expect(evenements.map((x) => x.kind)).toEqual(['prompt-call', 'stream-reset', 'retry'])
    const seul = envoi(trop)
    await expect(reprendreApresErreur(tour().contexte, seul.envoi)).rejects.toBe(trop)
    expect(seul.repartirSansSession).not.toHaveBeenCalled()
  })

  it('panne du serveur : attend avant de repartir ; un arrêt pendant l’attente rend la main', async () => {
    vi.useFakeTimers()
    const panne = new ProviderCallError('API Error: 529 Overloaded', { retryable: true })
    const { contexte, evenements } = tour()
    let essai: number | undefined
    void reprendreApresErreur(contexte, envoi(panne).envoi).then((n) => (essai = n))
    await vi.advanceTimersByTimeAsync(0)
    expect(essai).toBeUndefined()
    expect(evenements.at(-1)?.text).toMatch(/panne serveur temporaire, nouvel essai dans \d+ s$/)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(essai).toBe(1)

    const arret = new AbortController()
    const coupe = reprendreApresErreur(tour({ signal: arret.signal }).contexte, envoi(panne).envoi)
    const issue = expect(coupe).rejects.toThrow('stop')
    arret.abort(new Error('stop'))
    await issue
  })
})
