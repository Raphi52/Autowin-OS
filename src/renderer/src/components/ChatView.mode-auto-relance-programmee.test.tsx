// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DELAI_SONDAGE_FICHIER, DELAI_SONDAGE_FIL } from './chat-auto-mode'

const {
  avancerHorloge: attendre,
  chatApi,
  conversation,
  installRafShim,
  mountChat
} = await import('./ChatView.harness')
type Harness = Awaited<ReturnType<typeof mountChat>>

/**
 * 2026-09-24 : « faudrait que le mode auto gère ce cas au lieu de s'arrêter ». Une suite
 * qui ne peut partir qu'à un moment précis (« dans 20 min ») est PROGRAMMÉE, puis envoyée seule.
 * L'horloge est simulée : les vrais délais (20 min, sondes) s'écoulent sans attendre.
 */
const cloture = (suite: string): string =>
  ['✅ Fait', '1. Le tournoi tourne.', `👉 Recommandé : ${suite}`].join('\n')
const SUITE = 'relever les résultats du tournoi dans 20 min.'

const MINUTE = 60_000
const envoisDe = (pilotChat: ReturnType<typeof vi.fn>, depuis: number): number =>
  pilotChat.mock.calls.slice(depuis).filter((c) => JSON.stringify(c).includes(SUITE)).length

describe('ChatView — une suite différée est programmée, pas abandonnée', () => {
  beforeAll(installRafShim)
  beforeEach(() => void vi.useFakeTimers())
  let h: Harness | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    vi.useRealTimers()
    window.localStorage.clear()
    vi.restoreAllMocks()
  })

  async function monter(): Promise<{
    pilotChat: ReturnType<typeof vi.fn>
    pilote: (e: Record<string, unknown>) => void
  }> {
    const base = [
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: cloture('lancer terrain.') }
    ]
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    let pilote!: (event: Record<string, unknown>) => void
    h = await mountChat(
      chatApi({
        pilotChat,
        conversations: vi
          .fn()
          .mockResolvedValue([conversation('A', base), conversation('B', base)]),
        conversation: vi.fn(async (id: string) => conversation(id, base)),
        onPilotEvent: vi.fn((listener) => {
          pilote = listener as (event: Record<string, unknown>) => void
          return vi.fn()
        })
      })
    )
    return { pilotChat, pilote: (e) => pilote(e) }
  }
  const terminer = async (
    pilote: (e: Record<string, unknown>) => void,
    id: string
  ): Promise<void> => {
    await act(async () =>
      pilote({ conversationId: id, kind: 'delta', text: cloture(SUITE), streamId: 's1' })
    )
    await act(async () => pilote({ conversationId: id, kind: 'done' }))
  }

  it('fil affiché : annonce l’attente, puis envoie la suite UNE seule fois à l’échéance', async () => {
    const { pilotChat, pilote } = await monter()
    await h!.click('.conv-item .conv-pick')
    await h!.click('[data-testid="composer-auto-toggle"]')
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    await terminer(pilote, 'A')
    await attendre(19 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(0)
    expect(h!.container.textContent).toContain('Je la relance seul')
    await attendre(2 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(1)
    await attendre(30 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(1)
  })

  it('la relance programmée survit à un changement de conversation', async () => {
    const { pilotChat, pilote } = await monter()
    const items = () => document.querySelectorAll<HTMLElement>('.conv-item .conv-pick')
    await act(async () => items()[1].click())
    await h!.click('[data-testid="composer-auto-toggle"]')
    await act(async () => items()[0].click())
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    await terminer(pilote, 'B')
    await attendre(19 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(0)
    await attendre(2 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(1)
    expect(JSON.stringify(pilotChat.mock.calls.at(-1))).toContain('"B"')
  })

  it('éteindre ∞ pendant l’attente annule la relance', async () => {
    const { pilotChat, pilote } = await monter()
    await h!.click('.conv-item .conv-pick')
    await h!.click('[data-testid="composer-auto-toggle"]')
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    await terminer(pilote, 'A')
    await attendre(5)
    await h!.click('[data-testid="composer-auto-toggle"]')
    await attendre(30 * MINUTE)
    expect(envoisDe(pilotChat, avant)).toBe(0)
  })
})

/**
 * 2026-09-24 : « quand fin.txt existe » — le mode auto sonde le fichier (lecture seule,
 * processus principal) AVANT de payer un tour : absent → aucun envoi, présent → un envoi.
 */
describe('ChatView — suite « quand X existe » : sonde gratuite avant le tour', () => {
  beforeAll(installRafShim)
  beforeEach(() => void vi.useFakeTimers())
  let h: Harness | null = null
  afterEach(async () => {
    await h?.unmount()
    h = null
    vi.useRealTimers()
    window.localStorage.clear()
    vi.restoreAllMocks()
  })
  const SUITE_FICHIER = 'quand fin.txt existe, relever les résultats du tournoi.'

  it('fichier absent ou réponse inconnue (null) : aucun tour payé ; présent : la suite part une fois', async () => {
    // 38:57 : tout ce qui n'était pas `false` payait un tour. `null` doit attendre aussi.
    let present: boolean | null = null
    const fichierExiste = vi.fn(async () => present)
    const base = [
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: cloture('lancer terrain.') }
    ]
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    let pilote!: (event: Record<string, unknown>) => void
    h = await mountChat(
      chatApi({
        pilotChat,
        fichierExiste,
        conversations: vi.fn().mockResolvedValue([conversation('A', base)]),
        conversation: vi.fn(async (id: string) => conversation(id, base)),
        onPilotEvent: vi.fn((listener) => {
          pilote = listener as (event: Record<string, unknown>) => void
          return vi.fn()
        })
      })
    )
    const envois = (depuis: number): number =>
      pilotChat.mock.calls.slice(depuis).filter((c) => JSON.stringify(c).includes('fin.txt')).length
    await h.click('.conv-item .conv-pick')
    await h.click('[data-testid="composer-auto-toggle"]')
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    await act(async () =>
      pilote({ conversationId: 'A', kind: 'delta', text: cloture(SUITE_FICHIER), streamId: 's1' })
    )
    await act(async () => pilote({ conversationId: 'A', kind: 'done' }))
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    expect(fichierExiste).toHaveBeenCalledWith('fin.txt', undefined)
    expect(envois(avant)).toBe(0)
    present = false
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    expect(envois(avant)).toBe(0)
    present = true
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    expect(envois(avant)).toBe(1)
  })
  it('fichier toujours absent après 48 h : arrêt annoncé, aucun tour payé', async () => {
    const fichierExiste = vi.fn(async () => false)
    const base = [
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: cloture('lancer terrain.') }
    ]
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    let pilote!: (event: Record<string, unknown>) => void
    h = await mountChat(
      chatApi({
        pilotChat,
        fichierExiste,
        conversations: vi.fn().mockResolvedValue([conversation('A', base)]),
        conversation: vi.fn(async (id: string) => conversation(id, base)),
        onPilotEvent: vi.fn((listener) => {
          pilote = listener as (event: Record<string, unknown>) => void
          return vi.fn()
        })
      })
    )
    await h.click('.conv-item .conv-pick')
    await h.click('[data-testid="composer-auto-toggle"]')
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    await act(async () =>
      pilote({ conversationId: 'A', kind: 'delta', text: cloture(SUITE_FICHIER), streamId: 's1' })
    )
    await act(async () => pilote({ conversationId: 'A', kind: 'done' }))
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    expect(fichierExiste).toHaveBeenCalled()
    // Le temps saute de 49 h : la prochaine sonde dépasse la borne.
    vi.setSystemTime(Date.now() + 49 * 60 * MINUTE)
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    const sondes = fichierExiste.mock.calls.length
    await attendre(2 * DELAI_SONDAGE_FICHIER)
    expect(fichierExiste.mock.calls.length).toBe(sondes)
    expect(h.container.ownerDocument.body.textContent).toContain(
      "fin.txt n'existe toujours pas après 48 h de vérification"
    )
    expect(
      pilotChat.mock.calls.slice(avant).filter((c) => JSON.stringify(c).includes('fin.txt')).length
    ).toBe(0)
  })

  /*
   * Candidat 3 : « conv-N a-t-il fini ? » est partie 5 fois (2 tours payés
   * pour lire « pas terminé »), fin vue avec 51 min de retard. La suite attend désormais la fin du
   * fil nommé par une sonde GRATUITE (`pilotChatActive`, l'autorité du processus principal).
   * L'entrée qui ferait échouer ce test si la correction était fausse : l'autre fil encore actif —
   * une suite envoyée tout de suite paierait un tour pour constater qu'il tourne.
   */
  it('« quand le tour de conv-N est terminé » : aucun tour payé tant qu’il tourne, puis UN envoi', async () => {
    const SUITE_FIL = 'quand le tour de conv-1065 est terminé, relis sa conclusion.'
    let actif: boolean | undefined = true
    const pilotChatActive = vi.fn(async () => (actif === undefined ? undefined : { active: actif }))
    const base = [
      { role: 'user', content: 'salut' },
      { role: 'assistant', content: cloture('lancer terrain.') }
    ]
    const pilotChat = vi.fn().mockResolvedValue({ ok: true })
    let pilote!: (event: Record<string, unknown>) => void
    h = await mountChat(
      chatApi({
        pilotChat,
        pilotChatActive,
        conversations: vi.fn().mockResolvedValue([conversation('A', base)]),
        conversation: vi.fn(async (id: string) => conversation(id, base)),
        onPilotEvent: vi.fn((listener) => {
          pilote = listener as (event: Record<string, unknown>) => void
          return vi.fn()
        })
      })
    )
    const envois = (depuis: number): number =>
      pilotChat.mock.calls.slice(depuis).filter((c) => JSON.stringify(c).includes('conv-1065'))
        .length
    await h.click('.conv-item .conv-pick')
    await h.click('[data-testid="composer-auto-toggle"]')
    await attendre(20)
    const avant = pilotChat.mock.calls.length
    // Les sondes du fil ATTENDU seulement : `send` interroge aussi le fil qui envoie
    // (`tourEncoreVivant`, antérieur à ce travail), ce qui n'est pas une attente.
    const sondes = (): number =>
      pilotChatActive.mock.calls.filter((c: unknown[]) => c[0] === 'conv-1065').length
    await act(async () =>
      pilote({ conversationId: 'A', kind: 'delta', text: cloture(SUITE_FIL), streamId: 's1' })
    )
    await act(async () => pilote({ conversationId: 'A', kind: 'done' }))
    // Deux sondes « il tourne » RÉPONDUES (la 2e n'est armée qu'après la 1re) : toujours rien payé.
    await attendre(2 * DELAI_SONDAGE_FIL)
    expect(sondes()).toBeGreaterThanOrEqual(2)
    expect(pilotChatActive).toHaveBeenCalledWith('conv-1065')
    expect(envois(avant)).toBe(0)
    // Réponse inconnue : ne prouve rien, ne paie donc pas de tour.
    actif = undefined
    const avantInconnu = sondes()
    await attendre(2 * DELAI_SONDAGE_FIL)
    expect(sondes()).toBeGreaterThanOrEqual(avantInconnu + 2)
    expect(envois(avant)).toBe(0)
    actif = false
    await attendre(DELAI_SONDAGE_FIL)
    expect(envois(avant)).toBe(1)
    const sondesALEnvoi = sondes()
    await attendre(5 * DELAI_SONDAGE_FIL)
    // UNE seule fois : ni second envoi, ni sonde qui continuerait après la fin du fil.
    expect(envois(avant)).toBe(1)
    expect(sondes()).toBe(sondesALEnvoi)
  })
})
