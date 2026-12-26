// @vitest-environment happy-dom
/**
 * LE FIL D'UN LOT REPRIS APRÈS UN REDÉMARRAGE NE DOIT PAS PARAÎTRE FIGÉ (2026-10-30).
 *
 * Vécu : lot 3 d'une super conv. L'app a redémarré à 14:44 ; le main a rattaché le
 * travail, posé un récapitulatif « Reprise du fil » SOUS la bulle du tour, puis relancé une
 * construction à 14:52. Jusqu'à 15:27 au moins, l'agent travaillait (spinner allumé) et rien ne
 * bougeait dans le fil. Un tour de chat normal pose sa note d'activité (« Bash en cours — 2 min »)
 * dans la bulle par le battement du pilote (`action-progress`) ; une reprise n'a pas de tour de
 * chat, sa note n'arrive que par `orchestrate-delta` — et n'allait qu'au panneau des workflows.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : une note qui ne s'affiche pas dans la bulle de
 * l'orchestration ouverte, une note posée dans le récapitulatif du dessous, ou une note qui passe
 * le fil en « occupé » (la sonde `pilotChatActive` le déclarerait mort 8 s plus tard).
 */
import { act, createElement } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { chatApi, installRafShim, mountChat, type ChatHarness } from './ChatView.harness'
import { oublierTravailDuFil } from './travail-du-fil'

vi.mock('./Markdown', () => ({
  Markdown: ({ text }: { text: string }) => createElement('span', null, text),
  extractRecommendation: (): string | null => null
}))

const TOUR = '42b904ae-202c-4e9e-b73c-f31c5e0917c4'

describe('ChatView — note d’activité d’un run repris sans tour de chat', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | null = null
  afterEach(async () => {
    localStorage.clear()
    oublierTravailDuFil('A')
    oublierTravailDuFil('B')
    await h?.unmount()
    h = null
    vi.restoreAllMocks()
  })

  const monter = async (
    suite: Array<Record<string, unknown>> = [],
    tourDeChatActif = false,
    recapitulatif = true
  ): Promise<(event: Record<string, unknown>) => void> => {
    const abonnes = new Set<(event: Record<string, unknown>) => void>()
    const appEvent = (event: Record<string, unknown>): void => {
      for (const abonne of [...abonnes]) abonne(event)
    }
    h = await mountChat(
      chatApi({
        // Résumé SANS `messages` (comme `listSummaries`) : le fil se lit alors par `conversation`.
        conversations: vi
          .fn()
          .mockResolvedValue([
            { id: 'A', title: 'Conversation A', category: 'codex', provider: 'codex', updatedAt: 3 }
          ]),
        conversation: vi.fn(async () => ({
          id: 'A',
          title: 'A',
          messages: [
            { role: 'user', content: '/build Lot 3/3', messageId: 'm1' },
            {
              role: 'assistant',
              content: '',
              messageId: 'm2',
              turnId: TOUR,
              status: 'streaming',
              parts: [
                {
                  kind: 'action',
                  actionId: 'route:0',
                  name: 'orchestrate',
                  args: { task: 'lot 3' }
                }
              ]
            },
            ...(recapitulatif
              ? [
                  {
                    role: 'assistant',
                    content: 'Reprise du fil — l’agent a continué de travailler.',
                    messageId: 'm3',
                    repriseDuChantier: 'run-7b7d533c318e-1'
                  }
                ]
              : []),
            ...suite
          ]
        })),
        pilotChatActive: vi.fn(async () => ({ active: tourDeChatActif })),
        onAppEvent: vi.fn((listener) => {
          abonnes.add(listener as (event: Record<string, unknown>) => void)
          return () => abonnes.delete(listener as (event: Record<string, unknown>) => void)
        })
      })
    )
    await h.click('.conv-pick')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10))
    })
    return appEvent
  }

  it('pose la note dans la bulle de l’orchestration ouverte, sans passer le fil en occupé', async () => {
    // Aucun tour de CHAT ne tourne : c'est une orchestration reprise par le main.
    const appEvent = await monter()
    await act(async () => {
      appEvent({ type: 'orchestrate-start', convId: 'A', task: 'lot 3' })
      appEvent({
        type: 'orchestrate-delta',
        convId: 'A',
        deltaStep: 'exec',
        delta: '',
        note: 'Bash en cours — 2 min · npx vitest run src/main/bureau/navigateur-integre.test.ts'
      })
    })
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })

    const bulles = [...h!.container.querySelectorAll('.msg.assistant')]
    expect(bulles).toHaveLength(2)
    // La note est dans la bulle du travail en cours…
    expect(bulles[0].textContent).toContain(
      'npx vitest run src/main/bureau/navigateur-integre.test.ts'
    )
    // … pas dans le récapitulatif du dessous.
    expect(bulles[1].textContent).not.toContain('npx vitest run')
    // Et le fil n'est pas pris pour un tour de chat en cours.
    expect(
      h!.container
        .querySelector('.chat-runtime-etat [data-conversation-state]')
        ?.getAttribute('data-conversation-state')
    ).not.toBe('running')
  })

  /*
   * Lot 19, 2026-12-26 : l'utilisateur écrit dans le fil d'un travail repris (« je sais même pas si
   * elle bosse »). Son message ouvre un tour de chat, qui ne porte pas ce travail : la ligne du travail
   * se figeait tant qu'on lui répondait.
   */
  it('la ligne du travail repris avance encore pendant qu’on répond à un message du fil', async () => {
    const appEvent = await monter(
      [
        { role: 'user', content: 'tu bosses ?', messageId: 'm4' },
        {
          role: 'assistant',
          content: '',
          messageId: 'm5',
          turnId: 'b7f0c0de-0000-4000-8000-000000000001',
          status: 'streaming',
          parts: [{ kind: 'text', text: 'Je regarde.' }]
        }
      ],
      true
    )
    expect(h!.container.querySelector('[data-testid="composer-stop"]')).not.toBeNull()
    await act(async () => {
      appEvent({
        type: 'orchestrate-delta',
        convId: 'A',
        deltaStep: 'exec',
        delta: '',
        note: '19 h 5 min · build · Docker est revenu.'
      })
      await new Promise((r) => setTimeout(r, 20))
    })
    const bulles = [...h!.container.querySelectorAll('.msg.assistant')]
    expect(bulles[0].textContent).toContain('Docker est revenu.')
    expect(bulles.at(-1)?.textContent).not.toContain('Docker est revenu.')
  })

  const ligneDuBas = (): string =>
    h!.container.querySelector('[data-testid="chat-travail-du-fil"]')?.textContent ?? ''
  const battre = async (
    appEvent: (event: Record<string, unknown>) => void,
    evenement: Record<string, unknown>
  ): Promise<void> => {
    await act(async () => {
      appEvent({ convId: 'A', ...evenement })
      await new Promise((r) => setTimeout(r, 20))
    })
  }
  const note = (texte: string): Record<string, unknown> => ({
    type: 'orchestrate-delta',
    deltaStep: 'exec',
    delta: '',
    note: texte
  })

  /*
   * Rejeu du 2026-12-26 dans l'app : la ligne avançait, mais dans la bulle du travail, au-dessus du
   * récapitulatif. Le fil ouvert en bas ne montrait qu'un texte figé. Et après une réponse terminée
   * (celle à « tu bosses ? »), la bulle n'était même plus cherchée : plus aucune ligne nulle part.
   */
  it('sous un récapitulatif ou une réponse finie, le bas du fil dit ce que fait le travail', async () => {
    const appEvent = await monter([
      { role: 'user', content: 'tu bosses ?', messageId: 'm4' },
      {
        role: 'assistant',
        content: 'Oui.',
        messageId: 'm5',
        turnId: 'b7f0c0de-0000-4000-8000-000000000002',
        status: 'completed',
        parts: [{ kind: 'text', text: 'Oui.' }]
      }
    ])
    expect(ligneDuBas()).toBe('')
    await battre(appEvent, note('19 h 5 min · build · Docker est revenu.'))
    expect(ligneDuBas()).toContain('19 h 5 min · build · Docker est revenu.')
    await battre(appEvent, note('19 h 6 min · build · Tout est vert.'))
    expect(ligneDuBas()).toContain('19 h 6 min · build · Tout est vert.')
    await battre(appEvent, { ...note('2 min · build · autre fil'), convId: 'B' })
    expect(ligneDuBas()).not.toContain('autre fil')
    await battre(appEvent, { type: 'orchestrate-end', runPath: 'run-1', status: 'green' })
    expect(ligneDuBas()).toBe('')
  })

  it('la bulle du travail est la dernière : elle le dit déjà, le bas du fil ne le répète pas', async () => {
    const appEvent = await monter([], true, false)
    await battre(appEvent, note('2 min · build · Je lis.'))
    expect(h!.container.querySelector('.msg.assistant')?.textContent).toContain('en cours')
    expect(ligneDuBas()).toBe('')
  })
})
