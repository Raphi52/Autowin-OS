// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CompteEnService } from '../../../shared/compte-en-service'
import { CompteDuFil } from './CompteDuFil'

/**
 * Le compte écrit en haut d'une conversation. Entrées qui doivent le faire échouer : un compte changé en
 * plein tour qui reste affiché, ou le compte d'un autre fil montré le temps d'une lecture.
 */
type Evenement = { type: string; scope?: string; convId?: string }
const perso: CompteEnService = { fournisseur: 'claude', compte: 'A', nom: 'perso@exemple.fr' }
const pro: CompteEnService = { fournisseur: 'claude', compte: 'B', nom: 'pro@exemple.fr' }

describe('CompteDuFil', () => {
  let racine: Root
  let boite: HTMLDivElement
  let emettre: (evenement: Evenement) => void
  const compteEnService = vi.fn<(f: string, fil?: string) => Promise<CompteEnService | undefined>>()

  const poser = (api: Record<string, unknown>): void => {
    Object.defineProperty(window, 'api', { configurable: true, value: api })
  }
  const montrer = (props: Partial<Parameters<typeof CompteDuFil>[0]> = {}): Promise<void> =>
    act(async () => racine.render(<CompteDuFil fil="conv-1" fournisseur="claude" {...props} />))
  const etiquette = (): string | null | undefined =>
    boite.querySelector('.barre-fil-etiquette')?.textContent
  const puce = (): HTMLElement | null =>
    boite.querySelector<HTMLElement>('[data-testid="chat-runtime-compte"]')

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    boite = document.createElement('div')
    racine = createRoot(boite)
    compteEnService.mockReset().mockResolvedValue(perso)
    poser({
      compteEnService,
      onAppEvent: (ecouter: typeof emettre) => {
        emettre = ecouter
        return () => undefined
      }
    })
  })
  afterEach(() => act(async () => racine.unmount()))

  it('écrit le compte du fil ouvert', async () => {
    await montrer()
    expect(compteEnService).toHaveBeenCalledWith('claude', 'conv-1')
    expect(etiquette()).toBe('compte Claude')
    expect(puce()?.textContent).toBe('perso@exemple.fr')
    expect(puce()?.title).toContain('perso@exemple.fr')
    expect(puce()?.classList.contains('est-un-relais')).toBe(false)
  })

  it('barre serrée : l’adresse perd son domaine, l’étiquette garde le fournisseur', async () => {
    await montrer()
    const courts = [...boite.querySelectorAll('[data-serre]')].map((e) =>
      e.getAttribute('data-serre')
    )
    expect(courts).toEqual(['Claude', 'perso'])
  })

  it('suit une bascule en plein tour, et dit quel compte est remplacé', async () => {
    await montrer()
    compteEnService.mockResolvedValue({ ...pro, remplace: perso.nom })
    await act(async () => emettre({ type: 'refresh', scope: 'compteEnService', convId: 'conv-2' }))
    expect(puce()?.textContent).toBe('perso@exemple.fr')
    await act(async () => emettre({ type: 'refresh', scope: 'compteEnService', convId: 'conv-1' }))
    expect(puce()?.textContent).toBe('⇄ pro@exemple.fr')
    expect(puce()?.title).toMatch(/pro@exemple\.fr.*place de perso@exemple\.fr/)
  })

  it('nomme le fournisseur quand la bascule en a changé', async () => {
    compteEnService.mockResolvedValue({
      fournisseur: 'codex',
      compte: 'X',
      nom: 'x@exemple.fr',
      remplace: perso.nom
    })
    await montrer()
    expect(puce()?.textContent).toBe('⇄ ChatGPT x@exemple.fr')
  })

  it.each(['claudeAccounts', 'codexAccounts', 'agyAccounts'])(
    'relit quand le compte de l’application change (%s)',
    async (scope) => {
      await montrer()
      compteEnService.mockResolvedValue(pro)
      await act(async () => emettre({ type: 'refresh', scope }))
      expect(puce()?.textContent).toBe('pro@exemple.fr')
    }
  )

  it('relit quand le choix de ce fil change', async () => {
    await montrer({ choisi: 'A' })
    compteEnService.mockResolvedValue(pro)
    await montrer({ choisi: 'B' })
    expect(puce()?.textContent).toBe('pro@exemple.fr')
  })

  it('changer de fil n’affiche jamais le compte du précédent', async () => {
    await montrer()
    compteEnService.mockReturnValue(new Promise(() => undefined))
    await montrer({ fil: 'conv-2' })
    expect(puce()).toBeNull()
  })

  it('fil pas encore créé : le compte déjà choisi pour lui', async () => {
    await montrer({
      fil: null,
      choisi: 'B',
      comptes: [
        { id: 'A', displayName: 'perso@exemple.fr' },
        { id: 'B', displayName: 'pro@exemple.fr' }
      ]
    })
    expect(puce()?.textContent).toBe('pro@exemple.fr')
  })

  it('sans compte connu, sur une panne ou devant un Autowin plus ancien : le fournisseur seul', async () => {
    compteEnService.mockResolvedValue(undefined)
    await montrer()
    expect(puce()).toBeNull()
    expect(boite.querySelector('b')?.textContent).toBe('Claude')
    compteEnService.mockRejectedValue(new Error('panne'))
    await montrer({ fil: 'conv-2' })
    expect(puce()).toBeNull()
    poser({})
    await montrer({ fil: 'conv-3' })
    expect(puce()).toBeNull()
  })
})
