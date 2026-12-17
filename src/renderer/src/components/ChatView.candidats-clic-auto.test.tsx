// @vitest-environment happy-dom
/**
 * LE MAILLON QUI DEPENSE : ChatView -> CandidatsPickPanel -> envoi du workflow.
 *
 * Le panneau savait s'auto-lancer, mais rien ne testait le CABLAGE — celui qui fait vraiment partir
 * un tour payant. Trois entrees doivent faire echouer ces tests si la regle est fausse :
 *  (a) un scout qui se TERMINE sous nos yeux, mode auto allume, avec un choix ecrit -> le workflow
 *      part sur la seule ligne choisie ;
 *  (b) une conversation ROUVERTE dont le dernier message est deja termine -> rien ne part (le
 *      travail a deja ete paye) ;
 *  (c) mode auto eteint -> rien ne part.
 */
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { deciderRelanceAuto, derniereDemandeHumaine, toursAutoDAffilee } from './chat-auto-mode'
import { demandeDirecte } from './markdown-recommandation'
import { filDeLaVueMontee } from './vue-chat-montee'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

const { chatApi, conversation, installRafShim, mountChat } = await import('./ChatView.harness')
type Harness = Awaited<ReturnType<typeof mountChat>>

const TEXTE_SCOUT = [
  'CIBLE: 2',
  '',
  '| Score | Type | Quoi | Ancrage | Preuve |',
  '| ---: | --- | --- | --- | --- |',
  '| 92 | fix | Ligne ecartee | src/a.ts:1 | aucun appelant |',
  '| 84 | new | Ligne choisie | src/b.ts:2 | NOT wired |'
].join('\n')

const messageTermine = (): unknown[] => [
  { role: 'user', content: 'scout' },
  { role: 'assistant', done: true, parts: [{ kind: 'text', text: TEXTE_SCOUT }] }
]

let h: Harness | null = null
beforeAll(installRafShim)
afterEach(async () => {
  await h?.unmount()
  h = null
  window.localStorage.clear()
  vi.restoreAllMocks()
})

const promptsEnvoyes = (pilotChat: ReturnType<typeof vi.fn>): string =>
  pilotChat.mock.calls
    .flatMap((appel) =>
      Array.isArray(appel[0]) ? (appel[0] as { role: string; content?: string }[]) : []
    )
    .filter((message) => message.role === 'user')
    .map((message) => message.content ?? '')
    .join(String.fromCharCode(10))

async function monter(
  messages: unknown[],
  auto: boolean
): Promise<{
  pilotChat: ReturnType<typeof vi.fn>
  journaliserSaisie: ReturnType<typeof vi.fn>
  emettre: (e: Record<string, unknown>) => void
}> {
  let handler: ((event: unknown) => void) | undefined
  const pilotChat = vi.fn().mockResolvedValue({ ok: true })
  const journaliserSaisie = vi.fn().mockResolvedValue(undefined)
  h = await mountChat(
    chatApi({
      pilotChat,
      journaliserSaisie,
      onPilotEvent: vi.fn((cb: (event: unknown) => void) => {
        handler = cb
        return vi.fn()
      }),
      conversations: vi.fn().mockResolvedValue([conversation('A', messages)]),
      conversation: vi.fn(async (id: string) => conversation(id, messages))
    })
  )
  await h.click('.conv-item .conv-pick')
  if (auto) await h.click('[data-testid="composer-auto-toggle"]')
  const abonne = handler
  return { pilotChat, journaliserSaisie, emettre: (e) => abonne?.(e) }
}

describe('ChatView — le clic automatique sur les candidats', () => {
  it('(a) le workflow complet est demandé pour la ligne choisie, publication comprise', async () => {
    const { pilotChat, journaliserSaisie, emettre } = await monter(
      [{ role: 'user', content: 'Traite et publie le candidat « Ligne choisie ».' }],
      true
    )
    await act(async () => {
      emettre({ conversationId: 'A', kind: 'delta', text: TEXTE_SCOUT, streamId: 's' })
    })
    await act(async () => {
      emettre({ conversationId: 'A', kind: 'done' })
      await Promise.resolve()
    })
    const envoyes = promptsEnvoyes(pilotChat)
    expect(envoyes, 'le workflow doit partir tout seul').toContain(
      'Traite ce candidat issu du scout'
    )
    expect(envoyes).toContain('Ligne choisie')
    expect(envoyes, 'la ligne ecartee par le scout ne doit pas partir').not.toContain(
      'Ligne ecartee'
    )
    // fix-ok: la ligne du chat perdait l'origine du clic avant la journalisation.
    expect(journaliserSaisie).toHaveBeenCalledWith(
      'A',
      expect.stringContaining('Ligne choisie'),
      'message',
      'mode-auto'
    )
  })

  it.each([false, true])('tour reçu dans le fil déjà ouvert, depuis le chat %s', async (humain) => {
    const messages: unknown[] = [
      { role: 'user', content: 'Relis le lecteur', messageId: 'm1' },
      {
        role: 'assistant',
        content: '❓ À éclaircir\n1. Faut-il garder le format ?',
        turnId: 't1',
        messageId: 'm2',
        status: 'completed'
      }
    ]
    const { emettre } = await monter(messages, false)
    const texte = 'Garde le format actuel.'
    const tour = { conversationId: 'A', turnId: 't2' }
    const ts = Date.parse('2026-12-17T09:00:00Z')
    messages.push(
      { role: 'user', content: texte, messageId: 'm3', ts },
      {
        role: 'assistant',
        content: '',
        ...tour,
        parentMessageId: 'm3',
        messageId: 'm4',
        status: 'streaming',
        ts,
        runtime: { provider: 'codex', ...(humain && { ouvertDepuisLeChat: true }) }
      }
    )
    await act(async () =>
      emettre({
        ...tour,
        kind: 'delta',
        text: '✅ Fait\n1. Relu.\n\nAUTOWIN_PROMPT_V1: [90] Relance les tests',
        streamId: 's'
      })
    )
    await act(async () => emettre({ ...tour, kind: 'done' }))
    const fil = filDeLaVueMontee('A') ?? []
    expect(fil.filter((m) => m.messageId === 'm3')).toHaveLength(1)
    expect(fil).toHaveLength(4)
    expect(demandeDirecte(fil)).toBe(humain ? texte : '')
    expect(derniereDemandeHumaine(fil)).toBe(humain ? texte : 'Relis le lecteur')
    expect(toursAutoDAffilee(fil)).toBe(humain ? 0 : 1)
    const decision = deciderRelanceAuto({
      actif: true,
      occupe: false,
      fil,
      dernierTourTraite: null,
      dernierPromptEnvoye: null,
      brouillonPresent: false
    })
    expect(decision).toMatchObject(
      humain ? { action: 'envoyer' } : { action: 'arreter', raison: 'suite-attend-utilisateur' }
    )
  })

  it('le mandat exact de chat_send déjà visible ne lance pas la piste en direct', async () => {
    const messages: unknown[] = [
      { role: 'user', messageId: 'u', content: 'Traite et publie le candidat « Ligne choisie ».' }
    ]
    const { pilotChat, emettre } = await monter(messages, true)
    const tour = { conversationId: 'A', turnId: 't' }
    messages.push({
      ...tour,
      role: 'assistant',
      content: '',
      status: 'streaming',
      parentMessageId: 'u',
      ts: Date.parse('2026-12-17T09:00:00Z'),
      runtime: { provider: 'codex' }
    })
    await act(async () => emettre({ ...tour, kind: 'delta', text: TEXTE_SCOUT, streamId: 's' }))
    await act(async () => emettre({ ...tour, kind: 'done' }))
    expect(h!.container.querySelector('[data-testid="candidats-pick"]')).not.toBeNull()
    expect(filDeLaVueMontee('A')).toHaveLength(2)
    expect(pilotChat).not.toHaveBeenCalled()
  })

  it.each([false, true])(
    'réponse terminée avant de connaître l’auteur du mandat, depuis le chat %s',
    async (humain) => {
      const messages: unknown[] = [
        { role: 'user', messageId: 'u', content: 'Traite et publie le candidat « Ligne choisie ».' }
      ]
      const { pilotChat, emettre } = await monter(messages, true)
      const tour = { conversationId: 'A', turnId: 't' }
      messages.push({
        ...tour,
        role: 'assistant',
        content: '',
        status: 'streaming',
        parentMessageId: 'u',
        ts: Date.parse('2026-12-17T09:00:00Z'),
        runtime: { provider: 'codex', ...(humain && { ouvertDepuisLeChat: true }) }
      })
      let rendre!: () => void
      const lecture = new Promise<void>((fin) => (rendre = fin))
      const lire = vi.mocked(window.api.conversation).getMockImplementation()!
      vi.mocked(window.api.conversation).mockImplementationOnce(async (id) => {
        await lecture
        return lire(id)
      })
      await act(async () => emettre({ ...tour, kind: 'delta', text: TEXTE_SCOUT, streamId: 's' }))
      await act(async () => emettre({ ...tour, kind: 'done' }))
      expect(h!.container.querySelector('[data-testid="candidats-pick"]')).not.toBeNull()
      expect(pilotChat).not.toHaveBeenCalled()
      await act(async () => rendre())
      expect(pilotChat).toHaveBeenCalledTimes(humain ? 1 : 0)
      if (!humain) expect(filDeLaVueMontee('A')?.[0]).toMatchObject({ origine: 'agent' })
    }
  )

  it.each(['scout', 'Oui', 'Traite et publie le candidat « Autre piste ».'])(
    'une case cochée sans mandat pour ce candidat ne lance rien (%s)',
    async (content) => {
      const { pilotChat, emettre } = await monter([{ role: 'user', content }], true)
      await act(async () =>
        emettre({ conversationId: 'A', kind: 'delta', text: TEXTE_SCOUT, streamId: 's' })
      )
      await act(async () => emettre({ conversationId: 'A', kind: 'done' }))
      expect(h!.container.querySelector('[data-testid="candidats-pick"]')).not.toBeNull()
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it('(b) une conversation ROUVERTE ne relance pas un workflow deja paye', async () => {
    const { pilotChat } = await monter(messageTermine(), true)
    // Laisser les effets du panneau se jouer : sans ce tour de boucle, l'absence d'envoi ne
    // prouverait qu'un retard.
    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })
    expect(
      h?.container.querySelector('[data-testid="candidats-pick"]'),
      'le panneau doit bien etre a l ecran — sinon ce test ne prouve rien'
    ).not.toBeNull()
    expect(promptsEnvoyes(pilotChat)).not.toContain('Traite ce candidat issu du scout')
  })

  it('(c) mode auto ETEINT : rien ne part tout seul', async () => {
    const { pilotChat, emettre } = await monter([], false)
    await act(async () => {
      emettre({ conversationId: 'A', kind: 'delta', text: TEXTE_SCOUT, streamId: 's' })
    })
    await act(async () => {
      emettre({ conversationId: 'A', kind: 'done' })
      await Promise.resolve()
    })
    expect(promptsEnvoyes(pilotChat)).not.toContain('Traite ce candidat issu du scout')
  })
})
