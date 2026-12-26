// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Conv } from './chat-view-types'
import { DecisionsEnAttente } from './DecisionsEnAttente'
import { ecouterLesReponses, oublierLesDecisions } from './decisions-en-attente'

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

const fil = (id: string, depuis: number): Conv => ({
  id,
  title: `Fil ${id}`,
  provider: 'claude',
  updatedAt: depuis,
  messageCount: 2,
  lastMessageRole: 'assistant',
  lastAssistantStatus: 'completed',
  lastAssistantAsksUser: true,
  questionOuverte: {
    question: `Question ${id} ?`,
    depuis,
    decision: { question: `Question ${id} ?`, options: [{ libelle: 'Oui' }, { libelle: 'Non' }] }
  }
})

let fils: Conv[]
let hote: HTMLDivElement
let racine: Root
let couper: () => void
const envoi = vi.fn<(id: string, texte: string) => Promise<void>>()

const q = <T extends HTMLElement>(s: string): T | null => document.querySelector<T>(s)
const bouton = (): HTMLButtonElement | null => q('[data-testid="decisions-bouton"]')
const lignes = (): (string | undefined)[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid="decisions-fil"]')].map(
    (l) => l.dataset.convId
  )
const touche = async (key: string): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }))
  })
}
const monter = async (onOuvrirLeChat?: () => void): Promise<void> => {
  await act(async () => racine.render(<DecisionsEnAttente onOuvrirLeChat={onOuvrirLeChat} />))
}

beforeEach(() => {
  oublierLesDecisions()
  fils = [fil('b', 2), fil('a', 1)]
  ;(window as unknown as { api: unknown }).api = { conversations: vi.fn(async () => fils) }
  // Le tour lancé par la réponse dure : la question doit partir de la liste tout de suite.
  envoi.mockReset().mockImplementation(() => new Promise(() => undefined))
  couper = ecouterLesReponses((id, texte) => envoi(id, texte))
  hote = document.body.appendChild(document.createElement('div'))
  racine = createRoot(hote)
})
afterEach(async () => {
  await act(async () => racine.unmount())
  hote.remove()
  couper()
})

describe('DecisionsEnAttente', () => {
  it('rien à zéro question', async () => {
    fils = []
    await monter()
    expect(bouton()).toBeNull()
  })

  it('répond sur place : au bon fil, une fois, et la ligne disparaît', async () => {
    await monter()
    expect(q('[data-testid="decisions-compte"]')?.textContent).toBe('2')
    await act(async () => bouton()!.click())
    expect(lignes()).toEqual(['a', 'b'])
    // La plus ancienne est dépliée d'office, sans l'invite à écrire dans une saisie absente d'ici.
    expect(q('[data-testid="ask-decision"]')?.textContent).not.toContain('composer')
    const non = document.querySelectorAll<HTMLButtonElement>('button.askd-choix')[1]
    await act(async () => {
      non.click()
      non.click()
    })
    expect(envoi.mock.calls).toEqual([['a', 'Non']])
    expect(lignes()).toEqual(['b'])
    expect(q('[data-testid="decisions-compte"]')?.textContent).toBe('1')
    expect(q('.decisions-avis')?.textContent).toContain('Fil a')
    expect(document.activeElement?.className).toBe('decisions-ligne')
  })

  it('envoi impossible : la question revient, sans se dire envoyée', async () => {
    envoi.mockReset().mockResolvedValue(undefined)
    await monter()
    await act(async () => bouton()!.click())
    await act(async () => q<HTMLButtonElement>('button.askd-choix')!.click())
    // Le fil porte toujours sa question : rien n'y a été écrit.
    expect(lignes()).toEqual(['a', 'b'])
    expect(q('.decisions-avis')?.textContent).toBe('')
  })

  it('au clavier : flèches entre les questions et leurs réponses, Échap rend le focus', async () => {
    await monter()
    await act(async () => bouton()!.click())
    expect(document.activeElement?.textContent).toContain('Fil a')
    await touche('ArrowDown')
    expect(document.activeElement?.textContent).toContain('Oui')
    await touche('ArrowUp')
    await touche('ArrowUp')
    expect(document.activeElement?.textContent).toContain('Fil b')
    await touche('Escape')
    expect(q('[data-testid="decisions-panneau"]')).toBeNull()
    expect(document.activeElement).toBe(bouton())
  })

  it('plusieurs questions dans un tour : la ligne ouvre le fil', async () => {
    fils = [{ ...fil('c', 1), questionOuverte: { question: 'Deux ?', depuis: 1 } }]
    const chat = vi.fn()
    const ouvertes: unknown[] = []
    const ecoute = (e: Event): void => void ouvertes.push((e as CustomEvent).detail)
    window.addEventListener('autowin:open-conversation', ecoute)
    await monter(chat)
    await act(async () => bouton()!.click())
    await act(async () => q<HTMLButtonElement>('.decisions-ligne')!.click())
    window.removeEventListener('autowin:open-conversation', ecoute)
    expect(ouvertes).toEqual(['c'])
    expect(chat).toHaveBeenCalledTimes(1)
  })
})
