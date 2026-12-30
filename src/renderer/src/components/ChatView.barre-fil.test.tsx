// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { COMPACT_REQUEST } from '../../../shared/context-gauge'
import { choisirApparence } from '../apparence/apparence'
import { CLE_DERNIERE_CONVERSATION } from './derniere-conversation'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

/**
 * LA BARRE DU HAUT DU FIL (« Avec jauges ») : une capsule au-dessus du panneau, où tout se lit sans
 * cliquer. Entrées qui doivent faire échouer : une info qui disparaît, une étiquette muette, une info
 * sans icône ou dont l'icône ignore le jeu choisi dans l'apparence, la barre
 * qui retourne dans le panneau, ou un cran de la jauge qui ne règle pas l'effort de CE fil.
 */
const opus = {
  id: 'claude:opus',
  provider: 'claude',
  model: 'claude-opus-5-6',
  label: 'Opus 5.6',
  reasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
}

describe('la barre du haut du fil', () => {
  beforeAll(installRafShim)
  let h: ChatHarness | undefined
  afterEach(async () => {
    await h?.unmount()
    h = undefined
    localStorage.removeItem(CLE_DERNIERE_CONVERSATION)
    choisirApparence({ icones: 'autowin' })
    document.body.replaceChildren()
  })

  const regler = vi.fn(async (_id: string, provider: string, model: string, effort?: string) => ({
    provider,
    model,
    reasoningEffort: effort
  }))
  const pilotChat = vi.fn(async () => ({ ok: true }))
  async function monter(): Promise<void> {
    regler.mockClear()
    h = await mountChat(
      chatApi({
        conversations: async () => [
          {
            ...conversation('conv-7'),
            title: 'autowin lagg fix',
            projectPath: 'D:/Projets/Autowin',
            modeleChoisi: { provider: 'claude', model: opus.model, reasoningEffort: 'xhigh' },
            modeleSousAgents: { provider: 'claude', model: opus.model, reasoningEffort: 'low' }
          }
        ],
        models: async () => [{ ...opus }],
        providerStatus: async () => [
          { provider: 'claude', status: 'authenticated', testable: true, fastMode: false }
        ],
        roles: async () => ({ orchestrator: { provider: 'claude', model: opus.model } }),
        getGitBranch: async () => ({ ok: true, branch: 'main', state: { branch: 'main' } }),
        compteEnService: async () => ({
          fournisseur: 'claude',
          compte: 'A',
          nom: 'prenom.nom@exemple.fr'
        }),
        costBreakdown: async () => [
          { key: 'chat', label: 'chat', usd: 30.99, calls: 4, costUsd: 30.99 }
        ],
        conversationSetModel: regler,
        pilotChat
      })
    )
    await h.click('.conv-pick')
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20))
    })
  }
  const infos = (): Record<string, string> =>
    Object.fromEntries(
      [...h!.container.querySelectorAll('.barre-fil-info')].map((info) => [
        info.querySelector('.barre-fil-etiquette')?.textContent ?? '',
        info.querySelector('b, strong, button:not([role="radio"])')?.textContent ?? ''
      ])
    )
  const crans = (): HTMLButtonElement[] => [
    ...h!.container.querySelectorAll<HTMLButtonElement>('.barre-fil-crans [role="radio"]')
  ]

  it('est posée au-dessus du panneau de la conversation, pas dedans', async () => {
    await monter()
    const colonne = h!.container.querySelector('.fil-colonne')!
    expect([...colonne.children].map((e) => e.className.split(' ').at(-1))).toEqual([
      'barre-fil',
      'chat'
    ])
  })

  // « je veux que la top barre englobe le menu burger pour les convs » : posé à côté, il avait sa
  // propre boîte.
  it('porte le ☰ de la liste des fils, en tête de la barre', async () => {
    await monter()
    const capsule = h!.container.querySelector('.barre-fil-capsule')!
    expect(capsule.firstElementChild?.classList.contains('chat-liste-tel-btn')).toBe(true)
    expect(capsule.firstElementChild?.getAttribute('aria-label')).toBe('Conversations')
  })

  it('montre chaque info sous son étiquette, sans rien ouvrir', async () => {
    await monter()
    expect(infos()).toMatchObject({
      'conv-7': 'autowin lagg fix',
      modèle: 'Opus 5.6',
      effort: 'Très élevé',
      vitesse: 'Standard',
      'sous-agents': 'Opus 5.6 · Léger',
      dossier: 'Autowin',
      'compte Claude': 'prenom.nom@exemple.fr'
    })
  })

  it('donne une icône à chaque info, celle du jeu choisi dans l’apparence', async () => {
    await monter()
    const icones = (): Element[] => [
      ...h!.container.querySelectorAll('.barre-fil-info:not(.est-fil) .barre-fil-icone')
    ]
    expect(icones()).toHaveLength(
      h!.container.querySelectorAll('.barre-fil-info:not(.est-fil)').length
    )
    expect(
      icones()
        .map((icone) => icone.textContent)
        .join(' ')
    ).toBe('✨ 🔥 🚀 🤖 🧑 📁 💰 📚')
    await act(async () => choisirApparence({ icones: 'trait' }))
    for (const icone of icones())
      expect(icone.querySelector('svg.icone-jeu')?.getAttribute('data-jeu')).toBe('trait')
    // Les boutons des panneaux suivent le même jeu.
    expect(h!.container.querySelectorAll('.barre-fil-bouton > svg.icone-jeu')).toHaveLength(3)
  })

  it('« Compacter », dans le détail du contexte, envoie la demande de résumé dans ce fil', async () => {
    await monter()
    const contexte = [...h!.container.querySelectorAll<HTMLElement>('.barre-fil-info')].find(
      (info) => info.textContent?.includes('contexte')
    )!
    await act(async () => contexte.querySelector('button')!.click())
    await h!.click('[data-testid="quota-context-compact"]')
    const [messages] = pilotChat.mock.lastCall as unknown as [Array<{ content: string }>]
    expect(messages.at(-1)?.content).toBe(COMPACT_REQUEST)
  })

  it('Détails a la même forme que ses deux voisins, sans capsule, et dit s’il est ouvert', async () => {
    await monter()
    const boutons = [...h!.container.querySelectorAll('button.barre-fil-bouton')]
    expect(boutons.map((bouton) => [...bouton.classList])).toEqual([
      ['barre-fil-bouton'],
      ['barre-fil-bouton'],
      ['barre-fil-bouton', 'workflow-toggle']
    ])
    expect(h!.container.querySelector('.workflow-capsule')).toBeNull()
    const details = boutons[2] as HTMLButtonElement
    expect(details.querySelector('.barre-fil-libelle')?.textContent).toBe('Détails')
    const avant = details.getAttribute('aria-pressed')
    await act(async () => details.click())
    expect(details.getAttribute('aria-pressed')).toBe(avant === 'true' ? 'false' : 'true')
  })

  it('un clic sur un cran de la jauge règle l’effort de ce fil, et de lui seul', async () => {
    await monter()
    expect(crans().filter((c) => c.classList.contains('est-plein'))).toHaveLength(4)
    await act(async () => crans()[1].click())
    expect(regler).toHaveBeenCalledExactlyOnceWith('conv-7', 'claude', opus.model, 'medium')
    expect(infos().effort).toBe('Moyen')
    expect(crans().filter((c) => c.classList.contains('est-plein'))).toHaveLength(2)
  })
})
