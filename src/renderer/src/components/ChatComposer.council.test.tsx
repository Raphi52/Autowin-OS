// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  chatApi,
  conversation,
  installRafShim,
  mountChat,
  type ChatHarness
} from './ChatView.harness'

const catalogue = [
  ['claude', 'claude-opus-4-8', 'Claude Opus 4.8'],
  ['claude', 'claude-sonnet-4-5', 'Claude Sonnet 4.5'],
  ['agy', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
  ['codex', 'gpt-6-luna', 'GPT 6 Luna'],
  ['codex', 'gpt-5.6-luna', 'GPT 5.6 Luna'],
  ['grok', 'grok-4.7', 'Grok 4.7'],
  ['agy', 'default', 'Gemini par défaut'],
  ['codex', 'auto/chat', 'Automatique']
].map(([provider, model, label]) => ({ id: provider + '/' + model, provider, model, label }))
const connexions = ['claude', 'agy', 'codex', 'grok'].map((provider) => ({
  provider,
  status: provider === 'claude' ? 'installed-untested' : 'authenticated'
}))
const compatibles = catalogue.map(({ provider, model }) => ({ provider, model }))

let chat: ChatHarness
beforeAll(installRafShim)
afterEach(async () => {
  await chat?.unmount()
  window.localStorage.clear()
  vi.restoreAllMocks()
})

async function ouvrir(overrides: Record<string, unknown> = {}, mosaique = false) {
  if (mosaique) {
    window.localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
    window.localStorage.setItem('autowin.chat.mosaicOpenIds', '["A"]')
  }
  const pilotChat = vi.fn().mockResolvedValue({ ok: true })
  const api = chatApi({
    conversations: vi.fn().mockResolvedValue([conversation('A'), conversation('B')]),
    conversation: vi.fn(async (id: string) => conversation(id)),
    models: vi.fn().mockResolvedValue(catalogue),
    roles: vi.fn().mockResolvedValue({ orchestrator: compatibles[3] }),
    providerStatus: vi.fn().mockResolvedValue(connexions),
    modelesCouncil: vi.fn().mockResolvedValue(compatibles),
    conversationSetModel: vi.fn(),
    conversationSetSubagentModel: vi.fn(),
    setRole: vi.fn(),
    pilotChat,
    ...overrides
  })
  chat = await mountChat(api)
  if (!mosaique) await chat.click('[data-conversation-id="A"] .conv-pick')
  return { api, pilotChat }
}

const menus = (): HTMLSelectElement[] =>
  Array.from(chat.container.querySelectorAll('.composer select'))
const noms = (): string[] => menus().map((menu) => menu.selectedOptions[0].textContent ?? '')
const bouton = (): HTMLButtonElement => chat.container.querySelector('.council-envoi')!
const explication = (): string =>
  chat.container.querySelector('.council [role="status"]')?.textContent ?? ''

async function choisir(index: number, nom: string): Promise<void> {
  const menu = menus()[index]
  const option = Array.from(menu.options).find((o) => o.textContent === nom)
  expect(option?.disabled).toBe(false)
  await act(async () => {
    menu.value = option!.value
    menu.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

async function entree(): Promise<void> {
  await act(async () => {
    chat.textarea().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function joindreTexte(): Promise<void> {
  const fichier = new File(['texte'], 'avis.txt', { type: 'text/plain' })
  const collage = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(collage, 'clipboardData', { value: { files: [fichier] } })
  await act(async () => {
    chat.textarea().dispatchEvent(collage)
  })
  expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe('avis.txt')
}

describe('Conseil dans le véritable champ du chat', () => {
  describe.each([
    { vue: 'fil', mosaique: false },
    { vue: 'mosaïque', mosaique: true }
  ])('$vue', ({ mosaique }) => {
    it('compte le contexte de @run:a au clic et à Entrée, sans modifier la saisie ni les choix', async () => {
      const { api, pilotChat } = await ouvrir({}, mosaique)
      const mention = ' @run:a'
      const commande = (longueur: number) =>
        '/council ' + 'x'.repeat(longueur - mention.length) + mention
      const contexte = '\n\n[contexte désigné]\n- run a'
      expect((commande(8000) + contexte).slice('/council '.length)).toHaveLength(8028)
      await chat.type(commande(8000))
      await choisir(1, 'Grok 4.7')
      const trio = noms()
      expect.soft(bouton().disabled).toBe(true)
      expect.soft(explication()).toMatch(/8\s?000 caractères/)
      await chat.click('.council-envoi')
      await entree()
      expect(pilotChat.mock.calls).toHaveLength(0)
      expect(api.conversationsCreate).not.toHaveBeenCalled()
      expect(chat.textarea().value).toBe(commande(8000))
      expect(noms()).toEqual(trio)

      await chat.type(commande(7973))
      expect(bouton().disabled).toBe(true)
      await chat.type(commande(7972))
      expect(explication()).toBe('')
      expect(bouton().disabled).toBe(false)
      expect(noms()).toEqual(trio)
      if (mosaique) await entree()
      else await chat.click('.council-envoi')
      const content = commande(7972) + contexte
      expect(content.slice('/council '.length)).toHaveLength(8_000)
      expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
        [
          {
            role: 'user',
            content,
            attachments: [],
            council: [compatibles[0], compatibles[5], compatibles[3]]
          }
        ],
        'A'
      )
      expect(chat.textarea().value).toBe('')
    })

    it.each(['pièce jointe', 'question trop longue'])(
      'bloque clic et Entrée sans perdre le brouillon ni le trio puis autorise la correction (%s)',
      async (cas) => {
        const { pilotChat } = await ouvrir({}, mosaique)
        const piece = cas === 'pièce jointe'
        const valide = '/council  ' + (piece ? 'Quel avis ?' : 'a'.repeat(8_000))
        const brouillon = piece ? valide : valide + 'b'
        await chat.type(brouillon)
        await choisir(1, 'Grok 4.7')
        const trio = noms()
        expect(trio).toEqual(['Claude Opus 4.8', 'Grok 4.7', 'GPT 6 Luna'])
        if (piece) await joindreTexte()
        expect.soft(bouton().disabled).toBe(true)
        expect.soft(explication()).toMatch(piece ? /pièce.*jointe/i : /8\s?000 caractères/)
        await chat.click('.council-envoi')
        await entree()
        expect(pilotChat).not.toHaveBeenCalled()
        expect(chat.textarea().value).toBe(brouillon)
        expect(noms()).toEqual(trio)
        if (piece) {
          expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
            'avis.txt'
          )
          await chat.click('.pending .attachment-chip button')
        } else await chat.type(valide)
        expect(explication()).toBe('')
        expect(bouton().disabled).toBe(false)
        expect(noms()).toEqual(trio)
        if (mosaique) await entree()
        else await chat.click('.council-envoi')
        expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
          [
            {
              role: 'user',
              content: valide,
              attachments: [],
              council: [compatibles[0], compatibles[5], compatibles[3]]
            }
          ],
          'A'
        )
      }
    )
  })

  it('garde la pièce et le texte long pour un envoi ordinaire en quittant /council', async () => {
    const { pilotChat } = await ouvrir()
    await chat.type('/council Décider ?')
    await joindreTexte()
    const texte = 'b'.repeat(8_001)
    await chat.type(texte)
    expect(menus()).toHaveLength(0)
    await entree()
    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [
        {
          role: 'user',
          content: texte,
          attachments: [expect.objectContaining({ name: 'avis.txt', content: 'texte' })]
        }
      ],
      'A'
    )
  })

  it.each(['clic', 'Entrée'])('transmet les trois choix et la question par %s', async (geste) => {
    const { api, pilotChat } = await ouvrir()
    await chat.type('/coun')
    await entree()
    expect(chat.textarea().value).toBe('/council ')
    expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
    expect(chat.container.querySelector('.council')?.textContent).toContain('synthèse')
    expect(bouton().textContent).toBe('Réunir le conseil')
    expect(bouton().disabled).toBe(true)
    await entree()
    expect(explication()).toMatch(/question/i)
    expect(pilotChat).not.toHaveBeenCalled()

    await choisir(0, 'Claude Sonnet 4.5')
    await choisir(1, 'Grok 4.7')
    await choisir(2, 'GPT 5.6 Luna')
    await chat.type('/council Quel')
    const question = '/council Quel plan choisir ?\nEt pourquoi ?'
    await chat.type(question)
    expect(api.modelesCouncil).toHaveBeenCalledTimes(1)
    expect(noms()).toEqual(['Claude Sonnet 4.5', 'Grok 4.7', 'GPT 5.6 Luna'])
    expect(bouton().disabled).toBe(false)
    if (geste === 'clic') await chat.click('.council-envoi')
    else await entree()

    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [
        {
          role: 'user',
          content: question,
          attachments: [],
          council: [compatibles[1], compatibles[5], compatibles[4]]
        }
      ],
      'A'
    )
    expect(chat.textarea().value).toBe('')
    expect(menus()).toHaveLength(0)
    expect(api.conversationSetModel).not.toHaveBeenCalled()
    expect(api.conversationSetSubagentModel).not.toHaveBeenCalled()
    expect(api.setRole).not.toHaveBeenCalled()
  })

  it('reconnaît la commande collée, bloque un doublon et revient à la saisie ordinaire', async () => {
    const { pilotChat } = await ouvrir()
    const champ = chat.textarea()
    await act(async () => {
      const coller = new ClipboardEvent('paste', { bubbles: true, cancelable: true })
      expect(champ.dispatchEvent(coller)).toBe(true)
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set
      setter?.call(champ, '/council Avis ?')
      champ.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste' }))
    })
    expect(menus()).toHaveLength(3)
    await choisir(2, 'Claude Opus 4.8')
    expect(bouton().disabled).toBe(true)
    expect(explication()).toMatch(/distincts|différents/)
    await entree()
    expect(pilotChat).not.toHaveBeenCalled()
    await chat.type('Avis ?')
    expect(menus()).toHaveLength(0)
    await entree()
    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [{ role: 'user', content: 'Avis ?', attachments: [] }],
      'A'
    )
  })

  it('écarte les connexions expirées, les modèles incompatibles et les choix automatiques', async () => {
    const { pilotChat } = await ouvrir({
      providerStatus: vi
        .fn()
        .mockResolvedValue([...connexions.slice(0, 3), { provider: 'grok', status: 'expired' }]),
      modelesCouncil: vi.fn().mockResolvedValue(compatibles.filter((m) => m.provider !== 'agy'))
    })
    await chat.type('/council Avis ?')
    expect(menus()).toHaveLength(3)
    expect(menus()[1].value).toBe('')
    expect(menus()[0].textContent).not.toMatch(/Grok|Gemini|Automatique/)
    expect(bouton().disabled).toBe(true)
    expect(explication()).toMatch(/choisi|disponible/i)
    await entree()
    expect(pilotChat).not.toHaveBeenCalled()
    await choisir(1, 'Claude Sonnet 4.5')
    expect(bouton().disabled).toBe(false)
  })

  it('ne transfère aucun choix à un autre brouillon déjà ouvert en mode conseil', async () => {
    await ouvrir()
    await chat.type('/council Avis A ?')
    await chat.click('[data-conversation-id="B"] .conv-pick')
    await chat.type('/council Avis B ?')
    await choisir(0, 'Grok 4.7')
    await chat.click('[data-conversation-id="A"] .conv-pick')
    expect(chat.textarea().value).toBe('/council Avis A ?')
    expect(noms()[0]).toBe('Claude Opus 4.8')
  })

  it('transmet aussi les trois membres depuis la fenêtre de la mosaïque', async () => {
    const { pilotChat } = await ouvrir({}, true)
    await chat.type('/council Quel avis ?')
    await choisir(1, 'Grok 4.7')
    await entree()
    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [
        {
          role: 'user',
          content: '/council Quel avis ?',
          attachments: [],
          council: [compatibles[0], compatibles[5], compatibles[3]]
        }
      ],
      'A'
    )
  })

  it('refuse un envoi sans confirmation des modèles compatibles', async () => {
    const { pilotChat } = await ouvrir({ modelesCouncil: undefined })
    await chat.type('/council Avis ?')
    expect(bouton().disabled).toBe(true)
    expect(explication()).toMatch(/vérifier/)
    await entree()
    expect(pilotChat).not.toHaveBeenCalled()
  })

  it('refuse de réunir moins de trois modèles disponibles', async () => {
    const { pilotChat } = await ouvrir({
      modelesCouncil: vi.fn().mockResolvedValue(compatibles.slice(0, 2))
    })
    await chat.type('/council Avis ?')
    expect(explication()).toContain('Moins de trois modèles')
    expect(bouton().disabled).toBe(true)
    await entree()
    expect(pilotChat).not.toHaveBeenCalled()
  })

  it('garde la commande dans le champ pendant un tour sans injecter de directive', async () => {
    const enCours = vi.fn(() => new Promise(() => {}))
    const { api } = await ouvrir({ pilotChat: enCours })
    await chat.type('En cours')
    await entree()
    await chat.type('/council Avis ?')
    expect(bouton().disabled).toBe(true)
    expect(explication()).toMatch(/cours|attend/i)
    await entree()
    expect(enCours).toHaveBeenCalledTimes(1)
    expect(api.injectDirective).not.toHaveBeenCalled()
    expect(chat.textarea().value).toBe('/council Avis ?')
  })
})
