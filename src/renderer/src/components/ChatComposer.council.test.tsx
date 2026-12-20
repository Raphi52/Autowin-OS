// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { poserElementCible } from './alt-clic'
import {
  CLE_BROUILLONS,
  lireBrouillonsComplets,
  lireConseilsActifs,
  lireSuitesCouncil
} from './brouillons-persistes'
import * as pieces from './chat-attachments'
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
// La clôture attend deux images avant de libérer le champ puis deux avant de signaler
// la réponse lue. Elle doit finir sur son propre window.api, avant le montage suivant.
async function attendreCloture(): Promise<void> {
  for (let image = 0; image < 4; image++) {
    await new Promise<void>((fin) => requestAnimationFrame(() => fin()))
  }
}
afterEach(async () => {
  await act(attendreCloture)
  await chat?.unmount()
  window.localStorage.clear()
  window.sessionStorage.clear()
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
    pilotChatActive: vi.fn().mockResolvedValue({ active: false, enregistre: false }),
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

async function entree(champ = chat.textarea()): Promise<void> {
  await act(async () => {
    champ.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function taperAuClavier(texte: string): Promise<void> {
  for (const lettre of texte) await chat.type(chat.textarea().value + lettre)
}

async function collerTexte(nom = 'avis.txt'): Promise<void> {
  const fichier = new File(['texte'], nom, { type: 'text/plain' })
  const collage = new Event('paste', { bubbles: true, cancelable: true })
  Object.defineProperty(collage, 'clipboardData', { value: { files: [fichier] } })
  await act(async () => {
    chat.textarea().dispatchEvent(collage)
  })
}

async function joindreTexte(): Promise<void> {
  await collerTexte()
  expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe('avis.txt')
}

const pieceTexte = {
  name: 'avis.txt',
  mimeType: 'text/plain',
  size: 5,
  kind: 'text' as const,
  content: 'texte'
}

const saisie = '/council  Question B @run:a  '
const motif = 'Ce modèle vient de quitter le catalogue.'
const historique = [
  { role: 'user', content: 'Demande ordinaire' },
  { role: 'assistant', content: 'Réponse terminée' }
]

async function conseilEnAttente(mosaique: boolean, neuf = false, inscrit = false) {
  const attente = Promise.withResolvers<unknown>()
  const pilotChat = vi.fn().mockReturnValueOnce(attente.promise).mockResolvedValue({ ok: true })
  const resumePilotChat = vi.fn().mockResolvedValue({ ok: true })
  const modelesCouncil = vi.fn().mockResolvedValue(compatibles)
  const fil = (id: string) =>
    conversation(
      id,
      id === 'A'
        ? [
            historique[0],
            {
              ...historique[1],
              status: 'completed',
              parts: [{ kind: 'text', text: historique[1].content }]
            }
          ]
        : []
    )
  const { api } = await ouvrir(
    {
      conversations: vi.fn().mockResolvedValue([fil('A'), fil('B')]),
      conversation: vi.fn(async (id: string) => fil(id)),
      conversationsCreate: vi.fn().mockResolvedValue(fil('C')),
      pilotChat,
      pilotChatActive: vi.fn(async (_fil: string, tentative?: string) => ({
        active: inscrit && !!tentative,
        enregistre: inscrit && !!tentative
      })),
      resumePilotChat,
      modelesCouncil
    },
    mosaique
  )
  if (neuf) await chat.click('.conv-new-row')
  await chat.type(saisie)
  await choisir(0, 'Claude Sonnet 4.5')
  await choisir(1, 'Grok 4.7')
  await chat.click('.council-envoi')
  expect(pilotChat).toHaveBeenCalledTimes(1)
  expect(pilotChat.mock.calls[0][0].at(-1).council).toEqual([
    compatibles[1],
    compatibles[5],
    compatibles[3]
  ])
  const terminer = async (reponse: unknown): Promise<void> => {
    await act(async () => {
      attente.resolve(reponse)
      await attendreCloture()
    })
  }
  const refuser = async (): Promise<void> => {
    modelesCouncil.mockResolvedValue(compatibles.filter((m) => m !== compatibles[1]))
    await terminer({
      ok: false,
      cancelled: false,
      turnId: 'refus',
      error: motif,
      councilNonEnregistre: true
    })
  }
  return { api, pilotChat, resumePilotChat, modelesCouncil, refuser, terminer }
}

const relances = '.msg-error-action, .msg-terminal-action, [data-mode="reprise"]'
const recuperer = '.council-recuperer'
const trioManuel = ['Claude Sonnet 4.5', 'Grok 4.7', 'GPT 6 Luna']

function verifierRefusEnAttente(): void {
  expect(chat.container.querySelector(recuperer)?.textContent).toBe('Récupérer le conseil')
  expect(chat.container.querySelector('.council-attente')?.textContent).toContain(motif)
  expect(chat.container.querySelector('.council-attente details div')?.textContent).toBe(saisie)
  expect(
    Array.from(chat.container.querySelectorAll('.council-attente li'), (li) => li.textContent)
  ).toEqual(trioManuel)
}

describe('Conseil dans le véritable champ du chat', () => {
  describe('réouverture en mosaïque sans quitter le chat', () => {
    const fermer = () => chat.click('.chat-mosaic-window-close')
    const rouvrir = () => chat.click('[data-conversation-id="A"] .conv-pick')

    describe('saisie après inscription du conseil, pendant les avis', () => {
      const texte = 'Texte pendant les avis  \nDeuxième ligne'
      const pieceVisible = () =>
        chat.container.querySelector('.pending .attachment-name')?.textContent
      const arret = '[data-testid="composer-stop"]'

      async function rechargerEtConfirmer(mosaique = true) {
        const premier = await conseilEnAttente(mosaique)
        const tentative = premier.pilotChat.mock.calls[0][0].at(-1).tentativeCouncil
        await chat.unmount()
        const controle = Promise.withResolvers<{ active: boolean; enregistre: boolean }>()
        let actif = true
        const sonde = vi.fn((fil: string, id?: string) =>
          id ? controle.promise : Promise.resolve({ active: actif && fil === 'A' })
        )
        let recevoir!: (evenement: Record<string, unknown>) => void
        const apres = await ouvrir(
          {
            pilotChatActive: sonde,
            onPilotEvent: (ecouter: typeof recevoir) => {
              recevoir = ecouter
              return vi.fn()
            }
          },
          mosaique
        )
        expect(sonde).toHaveBeenCalledWith('A', tentative)
        expect(lireBrouillonsComplets().get('A')?.attente?.[0]).toMatchObject({
          turnId: tentative,
          enVerification: true
        })
        await act(async () => {
          controle.resolve({ active: true, enregistre: true })
          await attendreCloture()
        })
        expect(lireBrouillonsComplets().has('A')).toBe(false)
        const tour = { conversationId: 'A', streamId: 's1' }
        await act(async () => {
          recevoir({ ...tour, kind: 'status', text: 'Avis en cours' })
          await attendreCloture()
        })
        expect(chat.container.querySelector(arret)).not.toBeNull()
        expect(chat.textarea().placeholder).toBe('Envoyer après le conseil')
        expect(chat.textarea().value).toBe('')
        // L'envoi ordinaire a sa propre clôture, distincte de celle du conseil.
        const ordinaire = Promise.withResolvers<{ ok: boolean }>()
        apres.pilotChat.mockReturnValueOnce(ordinaire.promise)
        const terminer = async () => {
          actif = false
          await act(async () => {
            recevoir({ ...tour, kind: 'done', text: 'Les conclusions du conseil' })
            await attendreCloture()
          })
          await act(async () => {
            if (apres.pilotChat.mock.calls.length) {
              recevoir({
                conversationId: 'A',
                streamId: 's2',
                kind: 'done',
                text: 'Réponse ordinaire'
              })
            }
            ordinaire.resolve({ ok: true })
            await attendreCloture()
          })
          expect(chat.container.querySelector(arret)).toBeNull()
        }
        return { ...apres, terminer }
      }

      it.each([
        { pendant: true, piece: false },
        { pendant: true, piece: true },
        { pendant: false, piece: false },
        { pendant: false, piece: true }
      ])('Entrée pendant le tour : $pendant, pièce : $piece', async ({ pendant, piece }) => {
        const { api, pilotChat, terminer } = await rechargerEtConfirmer()
        await chat.type(texte)
        if (piece) await joindreTexte()
        expect(chat.textarea().value).toBe(texte)
        await fermer()
        await chat.click('[data-conversation-id="B"] .conv-pick')
        expect(chat.textarea().value).toBe('')
        expect(pieceVisible()).toBeUndefined()
        expect(menus()).toHaveLength(0)
        await fermer()
        await rouvrir()
        if (!pendant) await terminer()
        const visible = chat.textarea().value
        expect.soft(visible).toBe(texte)
        expect.soft(pieceVisible()).toBe(piece ? 'avis.txt' : undefined)
        expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).not.toHaveBeenCalled()
        await entree()
        await act(attendreCloture)
        const jointes = piece ? [expect.objectContaining(pieceTexte)] : []
        if (pendant) {
          expect(api.injectDirective).not.toHaveBeenCalled()
          expect(pilotChat).not.toHaveBeenCalled()
          expect(chat.container.querySelector('.council-attente')?.textContent).toContain(texte)
          await terminer()
        }
        await act(attendreCloture)
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).toHaveBeenCalledTimes(1)
        expect(pilotChat.mock.calls[0][1]).toBe('A')
        expect(pilotChat.mock.calls[0][0].at(-1)).toEqual({
          role: 'user',
          content: visible,
          attachments: jointes
        })
        expect(chat.container.querySelector('.council-attente')).toBeNull()
        expect(chat.textarea().value).toBe('')
        expect(pieceVisible()).toBeUndefined()
        expect(lireBrouillonsComplets().has('A')).toBe(false)
        expect(chat.container.querySelector(recuperer)).toBeNull()
      })

      it.each([false, true])(
        'Stop conserve les deux saisies et leurs pièces, mosaïque %s',
        async (mosaique) => {
          const { api, pilotChat, terminer } = await rechargerEtConfirmer(mosaique)
          await chat.type(texte)
          await joindreTexte()
          await entree()
          await chat.type('Plus récent')
          await collerTexte('nouveau.txt')
          await chat.click(arret)
          await terminer()
          expect(api.cancelPilotChat).toHaveBeenCalledExactlyOnceWith('A')
          expect(api.injectDirective).not.toHaveBeenCalled()
          expect(pilotChat).not.toHaveBeenCalled()
          expect(chat.container.querySelector('.council-attente')).toBeNull()
          expect(chat.textarea().value).toBe('Plus récent\n\n' + texte)
          expect(lireBrouillonsComplets().get('A')?.conseil).toBeUndefined()
          expect(
            Array.from(
              chat.container.querySelectorAll('.pending .attachment-name'),
              (el) => el.textContent
            )
          ).toEqual(['nouveau.txt', 'avis.txt'])
          if (mosaique) await fermer()
          await chat.click('[data-conversation-id="B"] .conv-pick')
          expect(chat.textarea().value).toBe('')
          expect(pieceVisible()).toBeUndefined()
          if (mosaique) await fermer()
          await rouvrir()
          expect(chat.textarea().value).toBe('Plus récent\n\n' + texte)
          expect(pilotChat).not.toHaveBeenCalled()
        }
      )

      it.each([false, true])(
        'fin dans un autre fil sans lui prendre son brouillon, mosaïque %s',
        async (mosaique) => {
          const { api, pilotChat, terminer } = await rechargerEtConfirmer(mosaique)
          const exact = '  ' + texte + '  '
          await chat.type(exact)
          await joindreTexte()
          await entree()
          expect(api.injectDirective).not.toHaveBeenCalled()
          expect(pilotChat).not.toHaveBeenCalled()
          const attente = chat.container.querySelector('.council-attente')
          expect(attente?.textContent).toContain(exact)
          expect(attente?.textContent).toContain('avis.txt')
          if (mosaique) await fermer()
          await chat.click('[data-conversation-id="B"] .conv-pick')
          expect(chat.container.querySelector('.council-attente')).toBeNull()
          await chat.type('Brouillon de B')
          await terminer()
          await act(attendreCloture)
          expect(chat.textarea().value).toBe('Brouillon de B')
          expect(pilotChat).toHaveBeenCalledTimes(1)
          if (mosaique) await fermer()
          await rouvrir()
          await act(attendreCloture)
          expect(chat.container.querySelector('.council-attente')).toBeNull()
          expect(api.injectDirective).not.toHaveBeenCalled()
          expect(pilotChat).toHaveBeenCalledTimes(1)
          expect(pilotChat.mock.calls[0][1]).toBe('A')
          expect(pilotChat.mock.calls[0][0].at(-1)).toEqual({
            role: 'user',
            content: exact,
            attachments: [expect.objectContaining(pieceTexte)]
          })
        }
      )

      it('effacer le texte rouvert ne laisse rien à envoyer', async () => {
        const { api, pilotChat, terminer } = await rechargerEtConfirmer()
        await chat.type(texte)
        await fermer()
        await rouvrir()
        expect.soft(chat.textarea().value).toBe(texte)
        await chat.type('')
        await fermer()
        await rouvrir()
        expect(chat.textarea().value).toBe('')
        await entree()
        await terminer()
        await entree()
        await act(attendreCloture)
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).not.toHaveBeenCalled()
        expect(lireBrouillonsComplets().has('A')).toBe(false)
      })

      it('un second rechargement retrouve le texte seul, sans réexaminer le conseil', async () => {
        const { api, pilotChat } = await rechargerEtConfirmer()
        await chat.type(texte)
        await chat.unmount()
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).not.toHaveBeenCalled()
        const suivant = await ouvrir({}, true)
        expect.soft(chat.textarea().value).toBe(texte)
        await fermer()
        await rouvrir()
        const visible = chat.textarea().value
        expect.soft(visible).toBe(texte)
        expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(menus()).toHaveLength(0)
        expect(suivant.api.pilotChatActive).not.toHaveBeenCalledWith('A', expect.any(String))
        await entree()
        await act(attendreCloture)
        expect(suivant.api.injectDirective).not.toHaveBeenCalled()
        expect
          .soft(suivant.pilotChat)
          .toHaveBeenCalledExactlyOnceWith(
            [{ role: 'user', content: visible, attachments: [] }],
            'A'
          )
        expect(lireBrouillonsComplets().has('A')).toBe(false)
      })

      const question = '/council Autre question'
      const trio = ['Claude Opus 4.8', 'Grok 4.7', 'GPT 5.6 Luna']

      async function saisirSecondConseil(): Promise<void> {
        await chat.type(question)
        for (const [index, nom] of trio.entries()) await choisir(index, nom)
        expect(noms()).toEqual(trio)
      }

      it.each([false, true])(
        'Stop rend la suite ordinaire sans remplacer le trio du second conseil, mosaïque %s',
        async (mosaique) => {
          const { api, pilotChat, terminer } = await rechargerEtConfirmer(mosaique)
          await chat.type(texte)
          await entree()
          expect(chat.container.querySelector('.council-attente')?.textContent).toContain(texte)
          await saisirSecondConseil()
          const contenu = question + '\n\n' + texte
          const verifierBrouillon = () => {
            expect.soft(noms()).toEqual(trio)
            expect(chat.textarea().value).toBe(contenu)
            expect(pilotChat).not.toHaveBeenCalled()
            expect(api.injectDirective).not.toHaveBeenCalled()
          }
          await chat.click(arret)
          verifierBrouillon()
          await terminer()
          verifierBrouillon()
          expect(api.cancelPilotChat).toHaveBeenCalledExactlyOnceWith('A')
          expect(chat.container.querySelector('.council-attente')).toBeNull()
          await entree()
          await act(attendreCloture)
          expect(api.injectDirective).not.toHaveBeenCalled()
          expect(pilotChat).toHaveBeenCalledTimes(1)
          expect(pilotChat.mock.calls[0][1]).toBe('A')
          expect(pilotChat.mock.calls[0][0].at(-1)).toMatchObject({
            role: 'user',
            content: contenu,
            council: [compatibles[0], compatibles[5], compatibles[4]]
          })
        }
      )

      it('le trio de la question suivante reste distinct du conseil accepté', async () => {
        const { api, pilotChat, terminer } = await rechargerEtConfirmer()
        await saisirSecondConseil()
        await fermer()
        await rouvrir()
        await terminer()
        expect(chat.textarea().value).toBe(question)
        expect(noms()).toEqual(trio)
        expect(chat.container.querySelector(recuperer)).toBeNull()
        await entree()
        await act(attendreCloture)
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).toHaveBeenCalledTimes(1)
        expect(pilotChat.mock.calls[0][1]).toBe('A')
        expect(pilotChat.mock.calls[0][0].at(-1)).toMatchObject({
          content: question,
          council: [compatibles[0], compatibles[5], compatibles[4]]
        })
      })
    })

    it.each([
      { decision: 'refus', avant: true },
      { decision: 'refus', avant: false },
      { decision: 'accord', avant: true },
      { decision: 'accord', avant: false }
    ])('$decision, fenêtre rouverte avant la décision : $avant', async ({ decision, avant }) => {
      const { api, pilotChat, refuser, terminer, resumePilotChat } = await conseilEnAttente(true)
      const texte = 'Brouillon de test  \navec une pièce'
      const verifierSaisie = (enVerification: boolean): void => {
        expect.soft(chat.textarea().value).toBe(texte)
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
        const sauvegarde = lireBrouillonsComplets().get('A')
        if (!enVerification && decision === 'accord') expect(sauvegarde).toEqual({ input: texte })
        else {
          expect(sauvegarde).toMatchObject({ input: texte, attente: [{ fil: 'A', saisie }] })
          expect(sauvegarde?.attente?.[0].enVerification).toBe(enVerification || undefined)
        }
      }
      await chat.type(texte)
      await joindreTexte()
      await fermer()
      if (avant) {
        await rouvrir()
        verifierSaisie(true)
      }
      if (decision === 'refus') await refuser()
      else await terminer({ ok: true, cancelled: false, turnId: 'ok' })
      if (!avant) await rouvrir()
      verifierSaisie(false)
      if (decision === 'refus') verifierRefusEnAttente()
      else expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(pilotChat).toHaveBeenCalledTimes(1)
      expect(api.injectDirective).not.toHaveBeenCalled()
      expect(resumePilotChat).not.toHaveBeenCalled()

      const visible = chat.textarea().value
      await entree()
      await act(attendreCloture)
      expect(pilotChat).toHaveBeenCalledTimes(2)
      expect(pilotChat.mock.calls[1][0].at(-1)).toEqual({
        role: 'user',
        content: visible,
        attachments: [expect.objectContaining(pieceTexte)]
      })
      expect(api.injectDirective).not.toHaveBeenCalled()
      expect(chat.textarea().value).toBe('')
      if (decision === 'refus') {
        expect(chat.container.querySelectorAll(recuperer)).toHaveLength(1)
        await chat.click(recuperer)
        expect(chat.textarea().value).toBe(saisie)
        expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
      }
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(lireBrouillonsComplets().get('A')?.attente).toBeUndefined()
      expect(pilotChat).toHaveBeenCalledTimes(2)
    })

    it('deux saisies identiques restent deux messages indépendants après confirmation directe', async () => {
      const { api, pilotChat, terminer } = await conseilEnAttente(true, false, true)
      const texte = 'À envoyer deux fois'
      const premiere = Promise.withResolvers<{ ok: boolean }>()
      pilotChat.mockReturnValueOnce(premiere.promise)
      for (const piece of [true, false]) {
        await chat.type(texte)
        if (piece) await joindreTexte()
        await entree()
      }
      expect(chat.container.querySelectorAll('.council-attente [role="status"]')).toHaveLength(2)
      expect(api.injectDirective).not.toHaveBeenCalled()
      expect(pilotChat).toHaveBeenCalledTimes(1)
      await chat.type('Brouillon plus récent')
      await terminer({ ok: true, cancelled: false, turnId: 'accord' })
      expect(pilotChat).toHaveBeenCalledTimes(2)
      expect(pilotChat.mock.calls[1][0].at(-1)).toEqual({
        role: 'user',
        content: texte,
        attachments: [expect.objectContaining(pieceTexte)]
      })
      expect(chat.container.querySelectorAll('.council-attente [role="status"]')).toHaveLength(1)
      await act(async () => {
        premiere.resolve({ ok: true })
        await attendreCloture()
      })
      await act(attendreCloture)
      expect(pilotChat).toHaveBeenCalledTimes(3)
      expect(pilotChat.mock.calls[2][0].at(-1)).toEqual({
        role: 'user',
        content: texte,
        attachments: []
      })
      expect(chat.container.querySelector('.council-attente')).toBeNull()
      expect(chat.textarea().value).toBe('Brouillon plus récent')
    })

    it('Entrée pendant le contrôle garde la suite en cas de refus après réouverture', async () => {
      const { api, pilotChat, refuser } = await conseilEnAttente(true)
      await chat.type('Brouillon de test')
      await fermer()
      await rouvrir()
      const visible = chat.textarea().value
      expect.soft(visible).toBe('Brouillon de test')
      expect(api.injectDirective).not.toHaveBeenCalled()
      await entree()
      expect.soft(api.injectDirective).not.toHaveBeenCalled()
      await refuser()
      expect(chat.textarea().value).toBe(visible)
      verifierRefusEnAttente()
      await chat.type('')
      await chat.click(recuperer)
      expect(chat.textarea().value).toBe(saisie)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(pilotChat).toHaveBeenCalledTimes(1)
    })

    it('après accord fenêtre fermée, Entrée transmet uniquement le texte visible', async () => {
      const { api, pilotChat, terminer } = await conseilEnAttente(true)
      await chat.type('Brouillon de test')
      await fermer()
      await terminer({ ok: true, cancelled: false, turnId: 'ok' })
      await rouvrir()
      const visible = chat.textarea().value
      expect.soft(visible).toBe('Brouillon de test')
      expect(pilotChat).toHaveBeenCalledTimes(1)
      await entree()
      expect(pilotChat).toHaveBeenCalledTimes(2)
      expect(pilotChat.mock.calls[1][0].at(-1)).toEqual({
        role: 'user',
        content: visible,
        attachments: []
      })
      expect(api.injectDirective).not.toHaveBeenCalled()
    })

    it.each([true, false])(
      'champ libre, un seul retour du trio après refus, réouverture avant : %s',
      async (avant) => {
        const { api, pilotChat, refuser, modelesCouncil } = await conseilEnAttente(true)
        await fermer()
        if (avant) {
          await rouvrir()
          expect(chat.textarea().value).toBe('')
        }
        await refuser()
        modelesCouncil.mockResolvedValue(compatibles)
        if (avant) await fermer()
        await rouvrir()
        expect(chat.textarea().value).toBe(saisie)
        expect(noms()).toEqual(trioManuel)
        expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(lireBrouillonsComplets().get('A')?.attente).toBeUndefined()
        await chat.type('')
        await fermer()
        await rouvrir()
        expect(chat.textarea().value).toBe('')
        expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).toHaveBeenCalledTimes(1)
      }
    )
  })

  it('ultrathink tapé en mosaïque reste actif pour un message ordinaire', async () => {
    const declarerUltrathinkTape = vi.fn().mockResolvedValue(true)
    const { pilotChat } = await ouvrir({ declarerUltrathinkTape }, true)
    const texte = 'ultrathink quel avis ?'
    await taperAuClavier(texte)
    expect(chat.container.querySelector('.composer-ultrathink')?.textContent).toBe(
      'ultrathink réflexion poussée pour ce message'
    )
    await entree()
    expect(declarerUltrathinkTape).toHaveBeenCalledExactlyOnceWith(texte)
    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [{ role: 'user', content: texte, attachments: [] }],
      'A'
    )
  })

  it('Alt+clic en mosaïque garde le trio affiché et transmis dans la fenêtre visée', async () => {
    const { pilotChat } = await ouvrir({}, true)
    await chat.type('/council Quel avis ?')
    await choisir(0, 'Claude Sonnet 4.5')
    await choisir(1, 'Grok 4.7')
    expect(noms()).toEqual(trioManuel)
    await act(async () => {
      poserElementCible({ texte: 'Référence de test', image: null, fenetre: 'A' })
    })
    const content = chat.textarea().value
    expect(content).toContain('Référence de test')
    expect(pilotChat).not.toHaveBeenCalled()
    expect.soft(noms()).toEqual(trioManuel)
    await chat.click('.council-envoi')
    expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
      [
        {
          role: 'user',
          content,
          attachments: [],
          tentativeCouncil: expect.any(String),
          council: [compatibles[1], compatibles[5], compatibles[3]]
        }
      ],
      'A'
    )
  })

  it('une référence avec image bloque seulement A et garde les choix corrigés après refus', async () => {
    const { refuser, pilotChat } = await conseilEnAttente(true)
    await refuser()
    await choisir(0, 'Claude Opus 4.8')
    await choisir(2, 'GPT 5.6 Luna')
    await chat.click('[data-conversation-id="B"] .conv-pick')
    const b = chat.container.querySelector('.chat-mosaic-window[data-conv-id="B"]')!
    const image = new File(['capture'], 'capture.png', { type: 'image/png' })
    vi.spyOn(pieces, 'encodeAttachment').mockResolvedValue({
      name: image.name,
      mimeType: image.type,
      size: image.size,
      kind: 'image',
      content: 'Y2FwdHVyZQ==',
      thumbnail: 'data:image/png;base64,Y2FwdHVyZQ=='
    })
    await act(async () => {
      poserElementCible({ texte: 'Référence illustrée', image, fenetre: 'A' })
    })
    expect(b.querySelector('textarea')?.value).toBe('')
    expect(b.querySelector('.attachment-chip, .council')).toBeNull()
    expect(noms()).toEqual(['Claude Opus 4.8', 'Grok 4.7', 'GPT 5.6 Luna'])
    expect(lireBrouillonsComplets().get('A')).toMatchObject({
      input: expect.stringContaining('Référence illustrée'),
      conseil: {
        refus: { turnId: 'refus', motif },
        choix: [catalogue[0].id, catalogue[5].id, catalogue[4].id]
      }
    })
    expect(localStorage.getItem(CLE_BROUILLONS)).not.toMatch(/Y2FwdHVyZQ|capture\.png|thumbnail/)
    expect(bouton().disabled).toBe(true)
    await chat.click('.council-envoi')
    expect(pilotChat).toHaveBeenCalledTimes(1)
    await chat.click('.pending .attachment-chip button:last-child')
    expect(bouton().disabled).toBe(false)
    await chat.click('.council-envoi')
    expect(pilotChat).toHaveBeenCalledTimes(2)
    expect(pilotChat.mock.calls[1][1]).toBe('A')
    expect(pilotChat.mock.calls[1][0].at(-1)).toMatchObject({
      content: expect.stringContaining('Référence illustrée'),
      attachments: [],
      tentativeCouncil: expect.any(String),
      council: [compatibles[0], compatibles[5], compatibles[4]]
    })
    expect(lireBrouillonsComplets().has('A')).toBe(false)
  })

  it.each([true, false])(
    'création refusée dans Nouveau fil, saisie plus récente : %s',
    async (occupe) => {
      const creation = Promise.withResolvers<ReturnType<typeof conversation>>()
      const { api, pilotChat } = await ouvrir({
        conversationsCreate: vi.fn(() => creation.promise)
      })
      await chat.click('.conv-new-row')
      await chat.type(saisie)
      await choisir(0, 'Claude Sonnet 4.5')
      await choisir(1, 'Grok 4.7')
      await choisir(2, 'GPT 5.6 Luna')
      await chat.click('.council-envoi')
      expect(api.conversationsCreate).toHaveBeenCalledTimes(1)
      if (occupe) {
        await chat.type('Brouillon suivant')
        await joindreTexte()
      }
      await act(async () => creation.reject(new Error('Création impossible')))
      expect(pilotChat).not.toHaveBeenCalled()
      expect(chat.container.querySelectorAll('.msg')).toHaveLength(0)
      if (occupe) {
        expect.soft(chat.textarea().value).toBe('Brouillon suivant')
        expect
          .soft(chat.container.querySelector('.pending .attachment-name')?.textContent)
          .toBe('avis.txt')
        expect(chat.container.querySelector<HTMLButtonElement>(recuperer)?.disabled).toBe(true)
        await chat.click('.council-attente summary')
        expect(chat.container.querySelector('.council-attente details div')?.textContent).toBe(
          saisie
        )
        await chat.type('')
        await chat.click(recuperer)
        expect(chat.textarea().value).toBe('')
        await chat.click('.pending .attachment-chip button')
        await chat.click(recuperer)
        expect(chat.container.querySelector(recuperer)).toBeNull()
      }
      expect.soft(chat.textarea().value).toBe(saisie)
      expect.soft(noms()).toEqual(['Claude Sonnet 4.5', 'Grok 4.7', 'GPT 5.6 Luna'])
      expect(explication()).toContain('Création impossible')
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it('rend le conseil au nouveau fil quitté pendant sa création et laisse B intact', async () => {
    const creation = Promise.withResolvers<ReturnType<typeof conversation>>()
    const { pilotChat } = await ouvrir({ conversationsCreate: vi.fn(() => creation.promise) })
    await chat.click('.conv-new-row')
    await chat.type(saisie)
    await choisir(1, 'Grok 4.7')
    await chat.click('.council-envoi')
    await chat.click('[data-conversation-id="B"] .conv-pick')
    await chat.type('Brouillon de B')
    await act(async () => creation.reject(new Error('Création refusée')))
    expect(chat.textarea().value).toBe('Brouillon de B')
    expect(chat.container.textContent).not.toContain('Création refusée')
    await chat.click('.conv-new-row')
    expect(chat.textarea().value).toBe(saisie)
    expect(noms()).toEqual(['Claude Opus 4.8', 'Grok 4.7', 'GPT 6 Luna'])
    expect(explication()).toContain('Création refusée')
    expect(chat.container.querySelectorAll('.msg')).toHaveLength(0)
    expect(pilotChat).not.toHaveBeenCalled()
  })

  describe.each([
    { vue: 'fil', mosaique: false },
    { vue: 'mosaïque', mosaique: true }
  ])('$vue', ({ mosaique }) => {
    describe('Entrée avant la synthèse', () => {
      const texte = '  Suite de la discussion\nDeuxième ligne  '
      const attente = () => chat.container.querySelector('.council-attente')?.textContent ?? ''
      const message = (piece: boolean) => ({
        role: 'user',
        content: texte,
        attachments: piece ? [expect.objectContaining(pieceTexte)] : []
      })

      it.each([false, true])('avant confirmation, pièce %s', async (piece) => {
        const controle = Promise.withResolvers<{ active: boolean; enregistre: boolean }>()
        const tour = Promise.withResolvers<unknown>()
        const pilote = vi.fn().mockReturnValueOnce(tour.promise).mockResolvedValue({ ok: true })
        const interventions = vi.fn().mockResolvedValue({ ok: true, messageId: 'note-1' })
        let notifier!: (evenement: Record<string, unknown>) => void
        const etat = vi.fn(async (_id: string, t?: string) =>
          t ? controle.promise : { active: false }
        )
        await ouvrir(
          {
            pilotChat: pilote,
            pilotChatActive: etat,
            injectDirective: interventions,
            onAppEvent: (f: typeof notifier) => {
              notifier = f
              return vi.fn()
            }
          },
          mosaique
        )
        await chat.type(saisie)
        await chat.click('.council-envoi')
        expect(etat).toHaveBeenCalledWith('A', pilote.mock.calls[0][0].at(-1).tentativeCouncil)
        await chat.type(texte)
        if (piece) await joindreTexte()
        await entree()
        await act(attendreCloture)
        const notes = interventions.mock.calls.map((appel) => appel[1])
        expect.soft(notes).toEqual([])
        expect.soft(attente()).toContain(texte)
        expect(pilote).toHaveBeenCalledTimes(1)
        await act(async () => {
          controle.resolve({ active: true, enregistre: true })
          await attendreCloture()
          if (notes.length) notifier({ type: 'directives-orphelines', convId: 'A', textes: notes })
          expect(pilote).toHaveBeenCalledTimes(1)
          tour.resolve({ ok: true, cancelled: false, turnId: 'accepte' })
          await attendreCloture()
        })
        await act(attendreCloture)
        expect(pilote.mock.calls.slice(1).map(([m, id]) => [m.at(-1), id])).toEqual([
          [message(piece), 'A']
        ])
      })

      it('refus avec tour ordinaire concurrent, pièce et frappe plus récente', async () => {
        const { api, pilotChat, refuser } = await conseilEnAttente(mosaique)
        api.pilotChatActive = vi.fn().mockResolvedValue({ active: true })
        await chat.type(texte)
        await joindreTexte()
        await entree()
        await chat.type('Plus récent')
        await refuser()
        expect(chat.textarea().value).toBe('Plus récent\n\n' + texte)
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
        verifierRefusEnAttente()
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).toHaveBeenCalledTimes(1)
        await chat.type('Précision ordinaire')
        await chat.click('.pending .attachment-chip button:last-child')
        await entree()
        expect(api.injectDirective).toHaveBeenCalledExactlyOnceWith('A', 'Précision ordinaire')
      })

      it('Stop pendant la vérification rend la suite, même si le trio est finalement accepté', async () => {
        const { api, pilotChat, terminer, resumePilotChat } = await conseilEnAttente(mosaique)
        await chat.type(texte)
        await joindreTexte()
        await entree()
        await chat.click('[data-testid="composer-stop"]')
        await terminer({ ok: true, cancelled: true, turnId: 'annule' })
        expect(api.cancelPilotChat).toHaveBeenCalledExactlyOnceWith('A')
        expect(api.injectDirective).not.toHaveBeenCalled()
        expect(pilotChat).toHaveBeenCalledTimes(1)
        expect(resumePilotChat).not.toHaveBeenCalled()
        expect(attente()).toBe('')
        expect(chat.textarea().value).toBe(texte)
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
      })

      it.each(['termine', 'interrompu', 'remplace'])(
        'rechargement au changement de tour, état %s',
        async (etatConseil) => {
          const premier = await conseilEnAttente(mosaique, false, true)
          const tentative = premier.pilotChat.mock.calls[0][0].at(-1).tentativeCouncil
          await chat.type(texte)
          await joindreTexte()
          await entree()
          await chat.unmount()
          const verification = Promise.withResolvers<unknown>()
          const sonde = vi.fn(async (_id: string, t?: string) =>
            t ? verification.promise : { active: false }
          )
          const suite = await ouvrir({ pilotChatActive: sonde }, mosaique)
          expect(sonde).toHaveBeenCalledWith('A', tentative)
          expect(attente()).toContain(texte)
          expect(suite.pilotChat).not.toHaveBeenCalled()
          await act(async () => {
            verification.resolve({
              active: etatConseil === 'remplace',
              enregistre: true,
              etatConseil
            })
            await attendreCloture()
          })
          expect(attente()).toBe('')
          expect(suite.api.injectDirective).not.toHaveBeenCalled()
          if (etatConseil === 'termine') {
            expect(suite.pilotChat).toHaveBeenCalledTimes(1)
            expect(suite.pilotChat.mock.calls[0][0].at(-1)).toEqual(message(true))
          } else {
            expect(suite.pilotChat).not.toHaveBeenCalled()
            expect(chat.textarea().value).toBe(texte)
            expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
              'avis.txt'
            )
          }
        }
      )

      it('sans confirmation après rechargement, rend la suite sans la lancer', async () => {
        await conseilEnAttente(mosaique, false, true)
        await chat.type(texte)
        await joindreTexte()
        await entree()
        await chat.unmount()
        const suite = await ouvrir(
          {
            pilotChatActive: vi.fn().mockResolvedValue({ active: false })
          },
          mosaique
        )
        expect(chat.textarea().value).toBe(texte)
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
        expect(attente()).toBe('')
        expect(suite.pilotChat).not.toHaveBeenCalled()
        expect(suite.api.injectDirective).not.toHaveBeenCalled()
      })

      it('échec de sauvegarde, champ et pièce restent visibles', async () => {
        const { api, pilotChat } = await conseilEnAttente(mosaique, false, true)
        await chat.type(texte)
        await joindreTexte()
        const ecriture = vi.spyOn(window.sessionStorage, 'setItem').mockImplementation(() => {
          throw new DOMException('QuotaExceededError')
        })
        await entree()
        ecriture.mockRestore()
        expect(chat.textarea().value).toBe(texte)
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
        expect(chat.container.textContent).toContain('Impossible de sauvegarder le message')
        expect(attente()).toBe('')
        expect(pilotChat).toHaveBeenCalledTimes(1)
        expect(api.injectDirective).not.toHaveBeenCalled()
      })

      it.each([
        { piece: false, stop: false, double: false },
        { piece: true, stop: false, double: false },
        { piece: true, stop: false, double: true },
        { piece: true, stop: true, double: false }
      ])(
        'rechargement après Entrée, pièce $piece, Stop $stop, doublé $double',
        async ({ piece, stop, double }) => {
          const premier = await conseilEnAttente(mosaique, false, true)
          const tentative = premier.pilotChat.mock.calls[0][0].at(-1).tentativeCouncil
          await chat.type(texte)
          if (piece) await joindreTexte()
          await entree()
          if (double) {
            await chat.type(texte)
            await entree()
          }
          expect(premier.api.injectDirective).not.toHaveBeenCalled()
          expect(premier.pilotChat).toHaveBeenCalledTimes(1)
          expect(attente()).toContain(texte)
          if (piece) expect(attente()).toContain('avis.txt')
          expect(localStorage.getItem(CLE_BROUILLONS) ?? '').not.toContain('avis.txt')
          await chat.unmount()
          const fil = (id: string) =>
            conversation(
              id,
              id === 'A'
                ? [
                    { role: 'user', content: saisie },
                    {
                      role: 'assistant',
                      content: 'Avis en cours',
                      turnId: 'acc',
                      status: 'streaming',
                      runtime: { tentativeCouncil: tentative },
                      parts: [{ kind: 'text', text: 'Avis en cours' }]
                    }
                  ]
                : []
            )
          let recevoir!: (evenement: Record<string, unknown>) => void
          let actif = true
          const suite = await ouvrir(
            {
              conversations: vi.fn(async () => [fil('A'), fil('B')]),
              conversation: vi.fn(async (id: string) => fil(id)),
              pilotChatActive: vi.fn(async (id: string, t?: string) => ({
                active: actif && id === 'A',
                enregistre: t === tentative
              })),
              onPilotEvent: (f: typeof recevoir) => {
                recevoir = f
                return vi.fn()
              }
            },
            mosaique
          )
          const tour = { conversationId: 'A', streamId: 's1' }
          await act(async () => {
            recevoir({ ...tour, kind: 'status', text: 'Avis en cours' })
            await attendreCloture()
          })
          expect.soft(attente()).toContain(texte)
          if (piece) expect.soft(attente()).toContain('avis.txt')
          expect(chat.textarea().value).toBe('')
          expect(suite.pilotChat).not.toHaveBeenCalled()
          if (stop) {
            await chat.type('Plus récent')
            await chat.click('[data-testid="composer-stop"]')
          }
          actif = false
          await act(async () => {
            recevoir({ ...tour, kind: 'done', text: 'Synthèse' })
            await attendreCloture()
          })
          await act(attendreCloture)
          await act(attendreCloture)
          const envois = suite.pilotChat.mock.calls.map(([m, id]) => [m.at(-1), id])
          expect(envois).toEqual(
            stop ? [] : [[message(piece), 'A'], ...(double ? [[message(false), 'A']] : [])]
          )
          expect(suite.api.injectDirective).not.toHaveBeenCalled()
          expect(attente()).toBe('')
          if (stop) {
            expect(chat.textarea().value).toBe('Plus récent\n\n' + texte)
            expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
              'avis.txt'
            )
          }
          await chat.unmount()
          const suivant = await ouvrir({}, mosaique)
          await act(attendreCloture)
          expect(attente()).toBe('')
          expect(suivant.pilotChat).not.toHaveBeenCalled()
          expect(suivant.api.injectDirective).not.toHaveBeenCalled()
        }
      )
    })

    it.each(['clic', 'Entrée'])('ultrathink reste du texte dans /council par %s', async (geste) => {
      const declarerUltrathinkTape = vi.fn().mockResolvedValue(true)
      const { api, pilotChat } = await ouvrir({ declarerUltrathinkTape }, mosaique)
      const texte = '/council ultrathink quel avis ?'
      await taperAuClavier(texte)
      await choisir(0, 'Claude Sonnet 4.5')
      await choisir(1, 'Grok 4.7')
      expect(chat.textarea().value).toBe(texte)
      expect(noms()).toEqual(trioManuel)
      expect.soft(chat.container.querySelector('.composer-ultrathink')).toBeNull()
      if (geste === 'clic') await chat.click('.council-envoi')
      else await entree()
      expect(declarerUltrathinkTape).not.toHaveBeenCalled()
      expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
        [
          {
            role: 'user',
            content: texte,
            attachments: [],
            tentativeCouncil: expect.any(String),
            council: [compatibles[1], compatibles[5], compatibles[3]]
          }
        ],
        'A'
      )
      expect(api.conversationSetModel).not.toHaveBeenCalled()
      expect(api.setRole).not.toHaveBeenCalled()
    })

    it('rechargement avant le refus, sans retour à la fenêtre détruite', async () => {
      const { pilotChat } = await conseilEnAttente(mosaique)
      await chat.unmount()
      // L’ancienne promesse ne se résoudra jamais dans cette fenêtre.
      const apres = await ouvrir({}, mosaique)
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(trioManuel)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(pilotChat).toHaveBeenCalledTimes(1)
      expect(apres.pilotChat).not.toHaveBeenCalled()
      await chat.unmount()
      const suivant = await ouvrir({}, mosaique)
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(trioManuel)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(suivant.pilotChat).not.toHaveBeenCalled()
      await chat.type('')
      expect(lireBrouillonsComplets().has('A')).toBe(false)
    })

    it.each([true, false])(
      'rechargement pendant le contrôle, inscription effective : %s',
      async (enregistre) => {
        const { pilotChat, refuser } = await conseilEnAttente(mosaique)
        const dernier = pilotChat.mock.calls[0][0].at(-1)
        expect(dernier.tentativeCouncil).toEqual(expect.any(String))
        await chat.unmount()
        const controle = Promise.withResolvers<{
          active: boolean
          enregistre: boolean
          motif?: string
        }>()
        const sonde = vi.fn((_id: string, tentative?: string) =>
          tentative ? controle.promise : Promise.resolve({ active: false })
        )
        const ancien = [
          { role: 'user', content: dernier.content },
          { role: 'assistant', content: 'Ancien conseil', status: 'completed', turnId: 'ancien' }
        ]
        const apres = await ouvrir(
          {
            pilotChatActive: sonde,
            conversation: async (id: string) => conversation(id, ancien)
          },
          mosaique
        )
        expect(sonde).toHaveBeenCalledWith('A', dernier.tentativeCouncil)
        expect(chat.textarea().value).toBe('')
        expect(chat.container.querySelector(recuperer)).toBeNull()
        await chat.type('Brouillon plus récent')
        await joindreTexte()
        await act(async () =>
          controle.resolve({ active: false, enregistre, motif: enregistre ? undefined : motif })
        )
        if (!enregistre) {
          verifierRefusEnAttente()
          await refuser()
          expect(chat.container.querySelectorAll(recuperer)).toHaveLength(1)
        } else expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(chat.textarea().value).toBe('Brouillon plus récent')
        expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
          'avis.txt'
        )
        expect(apres.pilotChat).not.toHaveBeenCalled()
        await chat.unmount()
        const modelesCouncil = vi
          .fn()
          .mockResolvedValue(compatibles.filter((m) => m !== compatibles[1]))
        const suivant = await ouvrir({ modelesCouncil }, mosaique)
        expect(chat.textarea().value).toBe('Brouillon plus récent')
        expect(chat.container.querySelectorAll(recuperer)).toHaveLength(enregistre ? 0 : 1)
        await chat.type('')
        if (!enregistre) {
          await chat.click(recuperer)
          expect(chat.textarea().value).toBe(saisie)
          expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
          expect(explication()).toContain(motif)
          expect(bouton().disabled).toBe(true)
        } else expect(lireBrouillonsComplets().has('A')).toBe(false)
        expect(chat.container.querySelector(recuperer)).toBeNull()
        expect(suivant.pilotChat).not.toHaveBeenCalled()
      }
    )

    it('deux collages simultanés, une erreur ne libère ni la lecture restante ni sa pièce', async () => {
      const { pilotChat } = await ouvrir({}, mosaique)
      await chat.type(saisie)
      const a = Promise.withResolvers<pieces.EncodedChatAttachment>()
      const b = Promise.withResolvers<pieces.EncodedChatAttachment>()
      vi.spyOn(pieces, 'encodeAttachment')
        .mockReturnValueOnce(a.promise)
        .mockReturnValueOnce(b.promise)
      await collerTexte()
      await collerTexte('autre.txt')
      await act(async () => b.reject(new Error('Lecture interrompue')))
      expect(chat.container.querySelector('.attachment-error')?.textContent).toContain(
        'Lecture interrompue'
      )
      expect(bouton().disabled).toBe(true)
      await basculer('A', 'B')
      await chat.type('/council B')
      expect(bouton().disabled).toBe(false)
      await basculer('B', 'A')
      expect(bouton().disabled).toBe(true)
      await entree()
      await act(async () => a.resolve(pieceTexte))
      expect(explication()).toMatch(/retire les pièces/i)
      await chat.click('.pending .attachment-chip button:last-child')
      expect(bouton().disabled).toBe(false)
      expect(pilotChat).not.toHaveBeenCalled()
    })

    it.each(['clic', 'Entrée'])('lecture suspendue avant %s', async (geste) => {
      const { pilotChat } = await ouvrir({}, mosaique)
      await chat.type(saisie)
      await choisir(0, 'Claude Sonnet 4.5')
      await choisir(1, 'Grok 4.7')
      const lecture = Promise.withResolvers<pieces.EncodedChatAttachment>()
      const encoder = vi.spyOn(pieces, 'encodeAttachment').mockReturnValueOnce(lecture.promise)
      await collerTexte()
      expect(encoder).toHaveBeenCalledTimes(1)
      const avant = { bloque: bouton().disabled, motif: explication() }
      if (geste === 'clic') await chat.click('.council-envoi')
      else await entree()
      await act(async () => lecture.resolve(pieceTexte))
      expect.soft(pilotChat).not.toHaveBeenCalled()
      expect.soft(chat.textarea().value).toBe(saisie)
      expect.soft(noms()).toEqual(trioManuel)
      expect.soft(avant.bloque).toBe(true)
      expect.soft(avant.motif).toMatch(/lecture/i)
      expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
        'avis.txt'
      )
      expect(bouton()?.disabled).toBe(true)
      expect(explication()).toMatch(/retire les pièces/i)
      await entree()
      expect(pilotChat).not.toHaveBeenCalled()
      await chat.click('.pending .attachment-chip button:last-child')
      expect(bouton().disabled).toBe(false)
      expect(noms()).toEqual(trioManuel)
    })

    it('après remontage, garde le texte récent et ne rend le refus qu’une fois', async () => {
      const { refuser, pilotChat } = await conseilEnAttente(mosaique)
      await chat.type('Brouillon plus récent')
      await refuser()
      verifierRefusEnAttente()
      expect(pilotChat).toHaveBeenCalledTimes(1)
      await chat.unmount()
      const apres = await ouvrir({}, mosaique)
      expect.soft(chat.textarea().value).toBe('Brouillon plus récent')
      verifierRefusEnAttente()
      await chat.click(recuperer)
      expect(chat.textarea().value).toBe('Brouillon plus récent')
      await chat.type('')
      await chat.click(recuperer)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(trioManuel)
      expect(apres.pilotChat).not.toHaveBeenCalled()
      await chat.unmount()
      const suivant = await ouvrir({}, mosaique)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(trioManuel)
      expect(explication()).toContain(motif)
      expect(suivant.pilotChat).not.toHaveBeenCalled()
      await chat.type('')
      expect(lireBrouillonsComplets().has('A')).toBe(false)
    })

    it('après remontage, retrouve le trio du refus déjà rendu au champ', async () => {
      const { refuser } = await conseilEnAttente(mosaique)
      await refuser()
      expect(chat.textarea().value).toBe(saisie)
      await chat.unmount()
      const { pilotChat } = await ouvrir({}, mosaique)
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(trioManuel)
      expect(explication()).toContain(motif)
      expect(chat.container.querySelector(recuperer)).toBeNull()
      expect(pilotChat).not.toHaveBeenCalled()
    })

    it('relit les choix manuels, revérifie les absents et oublie le trio à la sortie', async () => {
      await ouvrir({}, mosaique)
      await chat.type(saisie)
      await choisir(0, 'Claude Sonnet 4.5')
      await choisir(1, 'Grok 4.7')
      await chat.type(saisie + 'suite')
      await chat.unmount()
      const modelesCouncil = vi
        .fn()
        .mockResolvedValue(compatibles.filter((m) => m !== compatibles[1]))
      const { pilotChat } = await ouvrir({ modelesCouncil }, mosaique)
      expect(modelesCouncil).toHaveBeenCalledWith('A')
      expect(chat.textarea().value).toBe(saisie + 'suite')
      expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
      expect(bouton().disabled).toBe(true)
      await entree()
      expect(pilotChat).not.toHaveBeenCalled()
      await chat.type('Texte ordinaire')
      expect(lireBrouillonsComplets().get('A')).toEqual({ input: 'Texte ordinaire' })
      await chat.type('/council Autre question')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
    })

    async function basculer(de: string, vers: string): Promise<void> {
      if (mosaique) await chat.click(`[data-conversation-id="${de}"] .conv-pick`)
      await chat.click(`[data-conversation-id="${vers}"] .conv-pick`)
    }

    it('retrouve le trio corrigé après un aller-retour de A à B et le transmet', async () => {
      const { refuser, pilotChat } = await conseilEnAttente(mosaique)
      await refuser()
      await choisir(0, 'Claude Opus 4.8')
      await basculer('A', 'B')
      await chat.type('/council Avis B ?')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
      await basculer('B', 'A')
      expect(chat.textarea().value).toBe(saisie)
      expect(noms()).toEqual(['Claude Opus 4.8', 'Grok 4.7', 'GPT 6 Luna'])
      await chat.click('.council-envoi')
      expect(pilotChat).toHaveBeenCalledTimes(2)
      expect(pilotChat.mock.calls[1][1]).toBe('A')
      expect(pilotChat.mock.calls[1][0].at(-1).council).toEqual([
        compatibles[0],
        compatibles[5],
        compatibles[3]
      ])
      await chat.type('/council Autre question')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
      expect(explication()).not.toContain(motif)
    })

    it('garde les choix manuels avant envoi et laisse le siège disparu vacant jusqu’à correction', async () => {
      const modelesCouncil = vi.fn().mockResolvedValue(compatibles)
      const { pilotChat } = await ouvrir({ modelesCouncil }, mosaique)
      await chat.type(saisie)
      await choisir(0, 'Claude Sonnet 4.5')
      await choisir(2, 'GPT 5.6 Luna')
      await basculer('A', 'B')
      await chat.type('/council Avis B ?')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
      await choisir(1, 'Grok 4.7')
      modelesCouncil.mockResolvedValue(compatibles.filter((m) => m !== compatibles[1]))
      await basculer('B', 'A')
      expect(chat.textarea().value).toBe(saisie)
      expect(menus().map((menu) => menu.value)).toEqual(['', catalogue[2].id, catalogue[4].id])
      expect(bouton().disabled).toBe(true)
      await entree()
      expect(pilotChat).not.toHaveBeenCalled()
      await chat.type('Sortie de la commande')
      await chat.type('/council Nouvelle demande')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Gemini 4 Hydrogen', 'GPT 6 Luna'])
      await basculer('A', 'B')
      expect(noms()).toEqual(['Claude Opus 4.8', 'Grok 4.7', 'GPT 6 Luna'])
      await chat.click('.council-envoi')
      expect(pilotChat).toHaveBeenCalledExactlyOnceWith(
        [
          {
            role: 'user',
            content: '/council Avis B ?',
            attachments: [],
            tentativeCouncil: expect.any(String),
            council: [compatibles[0], compatibles[5], compatibles[3]]
          }
        ],
        'B'
      )
    })

    it.each([false, true])(
      'rend le conseil sur refus, puis attend une correction manuelle (champ occupé : %s)',
      async (occupe) => {
        const { api, pilotChat, modelesCouncil, refuser } = await conseilEnAttente(mosaique)
        if (occupe) await chat.type('Brouillon plus récent')
        await refuser()
        if (occupe) {
          expect(chat.textarea().value).toBe('Brouillon plus récent')
          expect(chat.container.querySelector('.composer')?.textContent).toContain(motif)
          await chat.click('.council-attente summary')
          expect(chat.container.querySelector('.council-attente details div')?.textContent).toBe(
            saisie
          )
          expect(
            Array.from(
              chat.container.querySelectorAll('.council-attente li'),
              (li) => li.textContent
            )
          ).toEqual(['Claude Sonnet 4.5', 'Grok 4.7', 'GPT 6 Luna'])
          await chat.click(recuperer)
          expect(chat.textarea().value).toBe('Brouillon plus récent')
          await chat.type('')
          expect(chat.textarea().value).toBe('')
          expect(menus()).toHaveLength(0)
          expect(modelesCouncil).toHaveBeenCalledTimes(1)
          await chat.click(recuperer)
          expect(chat.container.querySelector(recuperer)).toBeNull()
        }
        expect.soft(chat.container.querySelectorAll('.msg.user')).toHaveLength(1)
        expect.soft(chat.container.querySelectorAll('.msg.assistant')).toHaveLength(1)
        expect
          .soft(chat.container.querySelector('.msg.assistant')?.textContent)
          .toContain('Réponse terminée')
        expect.soft(chat.container.querySelectorAll(relances)).toHaveLength(0)
        expect.soft(api.markResponseDisplayed).not.toHaveBeenCalled()
        expect.soft(chat.textarea().value).toBe(saisie)
        expect.soft(chat.container.querySelector('.composer')?.textContent).toContain(motif)
        expect.soft(modelesCouncil).toHaveBeenLastCalledWith('A')
        expect.soft(modelesCouncil).toHaveBeenCalledTimes(2)
        expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
        expect(menus()[0].textContent).not.toContain('Claude Sonnet 4.5')
        expect(explication()).toMatch(/choisis|remplace/i)
        expect(bouton().disabled).toBe(true)
        await entree()
        await chat.click('.council-envoi')
        await choisir(0, 'Claude Opus 4.8')
        expect(pilotChat).toHaveBeenCalledTimes(1)
        expect(bouton().disabled).toBe(false)
        await chat.click('.council-envoi')
        expect(pilotChat).toHaveBeenCalledTimes(2)
        expect(pilotChat).toHaveBeenLastCalledWith(
          [
            ...historique,
            {
              role: 'user',
              content: saisie.trim() + '\n\n[contexte désigné]\n- run a',
              attachments: [],
              tentativeCouncil: expect.any(String),
              council: [compatibles[0], compatibles[5], compatibles[3]]
            }
          ],
          'A'
        )
        expect(chat.textarea().value).toBe('')
        expect(chat.container.textContent).not.toContain(motif)
        expect(api.conversationSetModel).not.toHaveBeenCalled()
      }
    )

    it('préserve aussi la pièce jointe récente et revérifie le catalogue au clic', async () => {
      const { refuser, pilotChat, modelesCouncil } = await conseilEnAttente(mosaique)
      await chat.type('Pièce à relire')
      await joindreTexte()
      if (mosaique) await chat.click('.chat-mosaic-window-close')
      else await chat.click('[data-conversation-id="B"] .conv-pick')
      await refuser()
      expect(chat.container.textContent).not.toContain(motif)
      if (!mosaique) await chat.type('Texte de B')
      await chat.click('[data-conversation-id="A"] .conv-pick')
      expect(chat.textarea().value).toBe('Pièce à relire')
      expect(chat.container.querySelector('.composer')?.textContent).toContain(motif)
      await chat.type('')
      await chat.click(recuperer)
      expect(chat.container.querySelector('.pending .attachment-name')?.textContent).toBe(
        'avis.txt'
      )
      expect(chat.textarea().value).toBe('')
      await chat.click('.pending .attachment-chip button')
      modelesCouncil.mockResolvedValue(compatibles.filter((m) => m !== compatibles[5]))
      await chat.click(recuperer)
      expect(chat.textarea().value).toBe(saisie)
      expect(menus().map((m) => m.value)).toEqual([catalogue[1].id, '', catalogue[3].id])
      expect(pilotChat).toHaveBeenCalledTimes(1)
      if (!mosaique) {
        await chat.click('[data-conversation-id="B"] .conv-pick')
        expect(chat.textarea().value).toBe('Texte de B')
        expect(chat.container.textContent).not.toContain(motif)
      }
    })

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
            tentativeCouncil: expect.any(String),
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
              tentativeCouncil: expect.any(String),
              council: [compatibles[0], compatibles[5], compatibles[3]]
            }
          ],
          'A'
        )
      }
    )
  })

  it('un conseil non enregistré laisse le tour récupéré actif et rend les trois choix', async () => {
    const { terminer, api, resumePilotChat, pilotChat } = await conseilEnAttente(false)
    api.pilotChatActive = vi.fn().mockResolvedValue({ active: true })
    await terminer({
      ok: false,
      cancelled: false,
      turnId: 'refus',
      error: motif,
      councilNonEnregistre: true
    })
    expect(chat.textarea().value).toBe(saisie)
    expect(menus().map((m) => m.value)).toEqual([catalogue[1].id, catalogue[5].id, catalogue[3].id])
    expect(explication()).toContain(motif)
    expect(chat.container.querySelectorAll('.msg.user')).toHaveLength(1)
    expect(chat.container.querySelectorAll('.msg.assistant')).toHaveLength(1)
    expect(chat.container.querySelectorAll(relances)).toHaveLength(0)
    expect(chat.container.querySelector('[data-testid="composer-stop"]')).not.toBeNull()
    expect(bouton().disabled).toBe(true)
    await entree()
    expect(api.markResponseDisplayed).not.toHaveBeenCalled()
    expect(api.injectDirective).not.toHaveBeenCalled()
    expect(resumePilotChat).not.toHaveBeenCalled()
    expect(pilotChat).toHaveBeenCalledTimes(1)
  })

  it('ne reprend pas un conseil accepté puis arrêté', async () => {
    const { terminer, resumePilotChat, pilotChat } = await conseilEnAttente(false)
    await terminer({ ok: true, cancelled: true, turnId: 'arrete' })
    expect(chat.container.querySelectorAll('.msg.user')).toHaveLength(2)
    expect(chat.textarea().value).toBe('')
    const reprise = '[data-mode="reprise"]'
    if (chat.container.querySelector(reprise)) await chat.click(reprise)
    expect.soft(resumePilotChat).not.toHaveBeenCalled()
    expect(pilotChat).toHaveBeenCalledTimes(1)
    expect(chat.container.querySelectorAll(relances)).toHaveLength(0)
  })

  it('un conseil déjà enregistré et en cours reste reconnu au prochain chargement', async () => {
    const messages = [
      { role: 'user', content: saisie },
      {
        role: 'assistant',
        content: '',
        status: 'streaming',
        turnId: 'tour',
        runtime: { tentativeCouncil: crypto.randomUUID(), provider: 'claude' }
      }
    ]
    const { api, pilotChat } = await ouvrir({
      conversation: vi.fn(async (id: string) => conversation(id, id === 'A' ? messages : [])),
      conversations: vi.fn().mockResolvedValue([conversation('A', messages), conversation('B')]),
      pilotChatActive: vi.fn(async (fil: string) => ({ active: fil === 'A' }))
    })
    expect(chat.textarea().placeholder).toBe('Envoyer après le conseil')
    await chat.type('Après la réouverture')
    await entree()
    expect(chat.container.querySelector('.council-attente')?.textContent).toContain(
      'Après la réouverture'
    )
    expect(api.injectDirective).not.toHaveBeenCalled()
    expect(pilotChat).not.toHaveBeenCalled()
  })

  it.each([
    { conseil: true, nombre: 0 },
    { conseil: true, nombre: 1 },
    { conseil: true, nombre: 2 },
    { conseil: false, nombre: 1 }
  ])(
    'réouverture et champ effacé, conseil $conseil, interventions $nombre',
    async ({ conseil, nombre }) => {
      const messages = [
        { role: 'user', content: conseil ? saisie : 'Question ordinaire' },
        ...Array.from({ length: nombre }, () => ({
          role: 'user',
          content: 'Précision',
          orientation: true
        })),
        {
          role: 'assistant',
          status: 'cancelled',
          turnId: 'arrete',
          content: 'Avis interrompus',
          parts: [{ kind: 'text', text: 'Avis interrompus' }]
        }
      ]
      const { pilotChat } = await ouvrir({
        conversation: vi.fn(async (id: string) => conversation(id, id === 'A' ? messages : [])),
        conversations: vi.fn().mockResolvedValue([conversation('A', messages), conversation('B')])
      })
      expect(chat.container.querySelector('.msg.assistant')?.textContent).toContain(
        'Avis interrompus'
      )
      await chat.type('Brouillon')
      expect(chat.container.querySelector('[data-mode="reprise"]')).toBeNull()
      await chat.type('')
      await act(attendreCloture)
      expect(chat.textarea().value).toBe('')
      expect(pilotChat).not.toHaveBeenCalled()
      if (conseil) expect(chat.container.querySelectorAll(relances)).toHaveLength(0)
      else expect(chat.container.querySelector('[data-mode="reprise"]')).not.toBeNull()
    }
  )

  it.each(['cancelled', 'failed', 'interrupted'])(
    'réouverture (%s) : seule la demande ordinaire suivante peut être reprise',
    async (status) => {
      const reponse = {
        role: 'assistant',
        status,
        content: 'Réponse partielle',
        parts: [{ kind: 'text', text: 'Réponse partielle' }]
      }
      const messages = [
        { role: 'user', content: saisie },
        { role: 'user', content: 'Précision', orientation: true },
        reponse
      ]
      const resumePilotChat = vi.fn().mockResolvedValue({ ok: true })
      const { pilotChat } = await ouvrir({
        conversation: vi.fn(async (id: string) => conversation(id, id === 'A' ? messages : [])),
        conversations: vi.fn().mockResolvedValue([conversation('A', messages), conversation('B')]),
        resumePilotChat
      })
      expect(chat.container.querySelector('.msg.assistant')?.textContent).toContain(
        'Réponse partielle'
      )
      expect(chat.container.querySelectorAll(relances)).toHaveLength(0)
      await chat.click('[data-conversation-id="B"] .conv-pick')
      messages.push(historique[0], { ...reponse })
      await chat.click('[data-conversation-id="A"] .conv-pick')
      expect(chat.container.querySelectorAll('.msg.assistant')).toHaveLength(2)
      expect(chat.container.querySelector('.msg.assistant')?.querySelector(relances)).toBeNull()
      await chat.click('[data-mode="reprise"]')
      expect(resumePilotChat).toHaveBeenCalledExactlyOnceWith('A')
      expect(pilotChat).not.toHaveBeenCalled()
    }
  )

  it('une panne après transmission reste inscrite, sans action de relance ordinaire', async () => {
    const { terminer, pilotChat } = await conseilEnAttente(false)
    await terminer(Promise.reject(new Error('Panne de transmission')))
    expect(chat.textarea().value).toBe('')
    expect(menus()).toHaveLength(0)
    expect(chat.container.querySelectorAll('.msg.user')).toHaveLength(2)
    expect(chat.container.querySelectorAll(relances)).toHaveLength(0)
    expect(pilotChat).toHaveBeenCalledTimes(1)
  })

  it.each(['[data-mode="reprise"]', '.msg-error-action'])(
    'ne propose pas %s pour rejouer un refus',
    async (action) => {
      const { refuser, pilotChat, resumePilotChat } = await conseilEnAttente(false)
      await refuser()
      const boutonIndu = chat.container.querySelector(action)
      if (boutonIndu) await chat.click(action)
      expect.soft(resumePilotChat).not.toHaveBeenCalled()
      expect
        .soft(pilotChat.mock.calls.map(([messages]) => messages.at(-1).council?.length ?? 0))
        .toEqual([3])
      expect(boutonIndu).toBeNull()
    }
  )

  it('le refus prend la place réservée même quand elle est la dernière disponible', async () => {
    const attente = Array.from({ length: 31 }, (_, i) => ({
      fil: 'A',
      saisie,
      turnId: 'ancien-' + i,
      membres: compatibles.slice(0, 3)
    }))
    localStorage.setItem(CLE_BROUILLONS, JSON.stringify({ A: { input: '', attente } }))
    const { refuser } = await conseilEnAttente(false)
    await chat.type('Brouillon suivant')
    await refuser()
    const sauve = lireBrouillonsComplets().get('A')
    expect(sauve?.input).toBe('Brouillon suivant')
    expect(sauve?.attente).toHaveLength(32)
    expect(sauve?.attente?.at(-1)).toMatchObject({ saisie, motif, turnId: 'refus' })
  })

  it('rechargement avant la création du fil, la tentative ne part plus de la vue démontée', async () => {
    const creation = Promise.withResolvers<ReturnType<typeof conversation>>()
    const avant = await ouvrir({ conversationsCreate: () => creation.promise })
    await chat.click('.conv-new-row')
    await chat.type(saisie)
    await choisir(0, 'Claude Sonnet 4.5')
    await choisir(1, 'Grok 4.7')
    await chat.click('.council-envoi')
    await chat.unmount()
    const apres = await ouvrir()
    await act(async () => creation.resolve(conversation('C')))
    await chat.click('.conv-new-row')
    expect(chat.textarea().value).toBe(saisie)
    expect(noms()).toEqual(trioManuel)
    expect(chat.container.querySelector(recuperer)).toBeNull()
    expect(avant.pilotChat).not.toHaveBeenCalled()
    expect(apres.pilotChat).not.toHaveBeenCalled()
    expect(apres.api.conversationsCreate).not.toHaveBeenCalled()
  })

  it('rechargement une fois le nouveau fil créé, seul ce fil récupère le conseil', async () => {
    const { pilotChat } = await conseilEnAttente(false, true)
    expect(pilotChat.mock.calls[0][1]).toBe('C')
    await chat.unmount()
    const apres = await ouvrir({
      conversations: async () => [conversation('A'), conversation('C')]
    })
    expect(chat.textarea().value).toBe('')
    await chat.click('[data-conversation-id="C"] .conv-pick')
    expect(chat.textarea().value).toBe(saisie)
    expect(noms()).toEqual(trioManuel)
    await chat.click('.conv-new-row')
    expect(chat.textarea().value).toBe('')
    expect(apres.pilotChat).not.toHaveBeenCalled()
  })

  it('rend le conseil dans le fil créé, sans créer un second fil à la correction', async () => {
    const { refuser, pilotChat, modelesCouncil, api } = await conseilEnAttente(false, true)
    await refuser()
    expect(chat.textarea().value).toBe(saisie)
    expect(modelesCouncil).toHaveBeenLastCalledWith('C')
    expect(chat.container.querySelectorAll('.msg')).toHaveLength(0)
    expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
    await choisir(0, 'Claude Opus 4.8')
    await chat.click('.council-envoi')
    expect(api.conversationsCreate).toHaveBeenCalledTimes(1)
    expect(pilotChat.mock.calls.map(([, id]) => id)).toEqual(['C', 'C'])
  })

  it('rend le refus à A sans toucher au conseil ouvert dans B', async () => {
    const { refuser } = await conseilEnAttente(false)
    await chat.click('[data-conversation-id="B"] .conv-pick')
    await chat.type('/council Autre question')
    await choisir(0, 'GPT 5.6 Luna')
    await refuser()
    expect(chat.textarea().value).toBe('/council Autre question')
    expect(noms()[0]).toBe('GPT 5.6 Luna')
    expect(chat.container.textContent).not.toContain(motif)
    await chat.click('[data-conversation-id="A"] .conv-pick')
    expect(chat.textarea().value).toBe(saisie)
    expect(chat.container.querySelector('.composer')?.textContent).toContain(motif)
    expect(menus().map((m) => m.value)).toEqual(['', catalogue[5].id, catalogue[3].id])
  })

  it('sépare le conseil du brouillon commencé pendant la création du fil', async () => {
    const creation = Promise.withResolvers<ReturnType<typeof conversation>>()
    const pilotChat = vi.fn().mockResolvedValue({
      ok: false,
      cancelled: false,
      turnId: 'refus',
      error: motif,
      councilNonEnregistre: true
    })
    const { api } = await ouvrir({
      conversationsCreate: vi.fn(() => creation.promise),
      pilotChat
    })
    await chat.click('.conv-new-row')
    await chat.type(saisie)
    await choisir(0, 'Claude Sonnet 4.5')
    await chat.click('.council-envoi')
    expect(api.conversationsCreate).toHaveBeenCalledTimes(1)
    await chat.type('Brouillon suivant')
    await act(async () => creation.resolve(conversation('C')))
    expect(chat.textarea().value).toBe('Brouillon suivant')
    expect(chat.container.querySelectorAll('.msg')).toHaveLength(0)
    expect(chat.container.textContent).not.toContain(motif)
    await chat.click('[data-conversation-id="C"] .conv-pick')
    expect(chat.textarea().value).toBe(saisie)
    expect(noms()[0]).toBe('Claude Sonnet 4.5')
    expect(explication()).toContain(motif)
    expect(pilotChat).toHaveBeenCalledTimes(1)
  })

  it('ne substitue pas un autre modèle par défaut et oublie le refus en quittant la commande', async () => {
    const pilotChat = vi.fn().mockResolvedValue({
      ok: false,
      cancelled: false,
      turnId: 'controle',
      error: motif,
      councilNonEnregistre: true
    })
    const models = vi.fn().mockResolvedValue(catalogue)
    const { api } = await ouvrir({ pilotChat, models })
    await chat.type('/council Avis ?')
    models.mockResolvedValue(catalogue.slice(1))
    await chat.click('.council-envoi')
    expect(menus().map((m) => m.value)).toEqual(['', catalogue[2].id, catalogue[3].id])
    expect(explication()).toContain(motif)
    expect(bouton().disabled).toBe(true)
    await chat.type('Autre demande')
    await chat.type('/council Nouvelle question')
    expect(explication()).not.toContain(motif)
    expect(pilotChat).toHaveBeenCalledTimes(1)
    expect(api.conversationSetSubagentModel).not.toHaveBeenCalled()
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

  it('garde les efforts des modèles restants après ajout, retrait et réouverture', async () => {
    const models = vi.fn().mockResolvedValue(
      catalogue.map((m) => ({
        ...m,
        reasoningEfforts: m.provider === 'agy' ? ['low', 'high'] : ['medium', 'high']
      }))
    )
    const { api, pilotChat } = await ouvrir({ models })
    await chat.type('/council Quelle option ?')
    const efforts = (): HTMLSelectElement[] =>
      Array.from(chat.container.querySelectorAll('select.council-effort'))
    const regler = async (rang: number, valeur: string): Promise<void> => {
      await act(async () => {
        const menu = efforts()[rang]
        menu.value = valeur
        menu.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    expect(efforts()).toHaveLength(3)
    expect(Array.from(efforts()[1].options, (o) => o.value)).toEqual(['', 'low', 'high'])
    await regler(0, 'high')
    await regler(1, 'low')
    const remplacer = async (id: string): Promise<void> => {
      await act(async () => {
        const menu = chat.container.querySelectorAll<HTMLSelectElement>('.council-modele')[1]
        menu.value = id
        menu.dispatchEvent(new Event('change', { bubbles: true }))
      })
    }
    await remplacer(catalogue[1].id)
    expect(efforts().map((menu) => menu.value)).toEqual(['high', '', ''])
    await remplacer(catalogue[2].id)
    await regler(1, 'low')
    await chat.click('.council-ajouter')
    await chat.click('.council-ajouter')
    expect(efforts()).toHaveLength(5)
    const dernier = chat.container.querySelectorAll<HTMLSelectElement>('.council-modele')[4].value
    await regler(4, 'medium')
    await chat.click('.council-retirer')
    expect(efforts().map((menu) => menu.value)).toEqual(['high', 'low', '', 'medium'])

    await chat.unmount()
    chat = await mountChat(api)
    await chat.click('[data-conversation-id="A"] .conv-pick')
    expect(efforts().map((menu) => menu.value)).toEqual(['high', 'low', '', 'medium'])
    await entree()
    expect(pilotChat.mock.calls[0][0].at(-1).council).toEqual([
      { ...compatibles[0], reasoningEffort: 'high' },
      { ...compatibles[2], reasoningEffort: 'low' },
      compatibles[3],
      {
        ...compatibles.find((m) => m.provider + '/' + m.model === dernier),
        reasoningEffort: 'medium'
      }
    ])
    expect(api.conversationSetModel).not.toHaveBeenCalled()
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
          tentativeCouncil: expect.any(String),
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
          tentativeCouncil: expect.any(String),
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

describe('Conseil rechargé avec deux fenêtres en mosaïque', () => {
  const resultat = 'Conclusion unique B'
  const temoin = 'Repère A'
  const fenetre = (id: string) => `[data-conv-id="${id}"]`
  const champ = (id: string) =>
    chat.container.querySelector<HTMLTextAreaElement>(`${fenetre(id)} textarea`)!
  const stop = `${fenetre('B')} .composer-stop`
  const suite = '  Suite B\nà transmettre telle quelle  '
  const enCours = { active: true, enregistre: true, etatConseil: 'en-cours' }
  async function ecrire(id: string, texte: string) {
    const cible = champ(id)
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
        cible,
        texte
      )
      cible.dispatchEvent(new Event('input', { bubbles: true }))
      await attendreCloture()
    })
  }
  const textes = (id: string) =>
    Array.from(chat.container.querySelectorAll(`${fenetre(id)} .msg-body`), (e) => e.textContent)
  const selection = () =>
    chat.container
      .querySelector('[data-testid="chat-view"]')
      ?.getAttribute('data-active-conversation-id')

  async function recharger(
    actif: string,
    avecHistorique: boolean,
    ouvertureB?: Promise<Record<string, unknown>>,
    dejaInscrit = false
  ) {
    localStorage.setItem('autowin.chat.conversationsViewMode', 'mosaic')
    localStorage.setItem('autowin.chat.mosaicOpenIds', '["A","B"]')
    let controle = Promise.withResolvers<unknown>()
    const envoi = vi.fn().mockReturnValue(Promise.withResolvers<unknown>().promise)
    const avant = avecHistorique ? historique : []
    let messages: unknown[] = avant
    let actifB = false
    const fil = (id: string) =>
      conversation(id, id === 'A' ? [{ role: 'user', content: temoin }] : messages)
    const lire = vi.fn(async (id: string) => fil(id))
    const options = {
      conversations: vi.fn(async () => [fil('A'), fil('B')]),
      conversation: lire,
      models: vi.fn(async () => catalogue),
      roles: vi.fn(async () => ({ orchestrator: compatibles[3] })),
      providerStatus: vi.fn(async () => connexions),
      modelesCouncil: vi.fn(async () => compatibles),
      pilotChatActive: vi.fn(async (id: string, t?: string) =>
        t ? controle.promise : { active: id === 'B' && actifB }
      ),
      appState: vi.fn(async () => ({ activeConversationId: actif }))
    }
    chat = await mountChat(chatApi({ ...options, pilotChat: envoi }))
    await ecrire('B', saisie)
    await chat.click(`${fenetre('B')} .council-envoi`)
    expect(envoi).toHaveBeenCalledTimes(1)
    expect(envoi.mock.calls[0][1]).toBe('B')
    const tentative = envoi.mock.calls[0][0].at(-1).tentativeCouncil
    expect(tentative).toBeTruthy()
    await chat.unmount()
    expect(lireBrouillonsComplets().get('B')?.attente?.[0]?.turnId).toBe(tentative)

    type Ecouteur = (e: Record<string, unknown>) => void
    const app = new Set<Ecouteur>()
    let pilote!: Ecouteur
    const relance = vi.fn().mockResolvedValue({ ok: true })
    const orientation = vi.fn().mockResolvedValue({ ok: true })
    const annuler = vi.fn().mockResolvedValue({ ok: true })
    if (ouvertureB) lire.mockImplementation(async (id) => (id === 'B' ? ouvertureB : fil(id)))
    if (dejaInscrit) enregistrer(false)
    async function monter() {
      chat = await mountChat(
        chatApi({
          ...options,
          pilotChat: relance,
          injectDirective: orientation,
          cancelPilotChat: annuler,
          onAppEvent: (f: Ecouteur) => {
            app.add(f)
            return () => app.delete(f)
          },
          onPilotEvent: (f: Ecouteur) => {
            pilote = f
            return vi.fn()
          }
        })
      )
      await act(attendreCloture)
    }
    await monter()
    const precedent = avant.map((m) => m.content)
    expect(selection()).toBe(actif)
    expect(textes('A')).toEqual([temoin])
    expect(textes('B')).toEqual(dejaInscrit ? [...precedent, saisie, 'Avis en cours'] : precedent)
    const cible = champ(actif)
    cible.focus()
    if (ouvertureB) {
      expect(lire).toHaveBeenCalledWith('B')
      lire.mockImplementation(async (id) => fil(id))
    }
    lire.mockClear()
    const actualiser = () => app.forEach((f) => f({ type: 'refresh', scope: 'chat', convId: 'B' }))
    const publier = (kind: string, text: string, turnId = 'tour-B') =>
      pilote({ kind, text, conversationId: 'B', turnId, streamId: 's1' })
    function enregistrer(fini: boolean, interrompu = false) {
      actifB = !fini
      const content = interrompu ? 'Avis interrompus' : fini ? resultat : 'Avis en cours'
      messages = [
        ...avant,
        { role: 'user', content: saisie },
        {
          role: 'assistant',
          turnId: 'tour-B',
          runtime: { tentativeCouncil: tentative },
          status: interrompu ? 'interrupted' : fini ? 'completed' : 'streaming',
          content,
          parts: [{ kind: 'text', text: content }]
        }
      ]
    }
    async function inscrire() {
      await act(async () => {
        if (!dejaInscrit) {
          enregistrer(false)
          actualiser()
        }
        controle.resolve(enCours)
        await attendreCloture()
      })
    }
    async function finir() {
      await act(async () => {
        enregistrer(true)
        publier('done', resultat)
        actualiser()
        await attendreCloture()
      })
    }
    async function conclure() {
      await act(async () => {
        publier('provider-status', 'Trois avis')
        publier('delta', resultat)
        await attendreCloture()
      })
      await finir()
      expect(relance).not.toHaveBeenCalled()
      expect(selection()).toBe(actif)
      expect(document.activeElement).toBe(cible)
      expect(textes('A')).toEqual([temoin])
      expect(textes('B')).toEqual([...precedent, saisie, resultat])
    }
    async function rouvrir() {
      await chat.unmount()
      controle = Promise.withResolvers<unknown>()
      options.pilotChatActive.mockClear()
      await monter()
      return controle
    }
    return {
      inscrire,
      conclure,
      lire,
      fil,
      precedent,
      publier,
      actualiser,
      controle,
      rouvrir,
      finir,
      enregistrer,
      tentative,
      sonde: options.pilotChatActive,
      relance,
      orientation,
      annuler
    }
  }

  function verifierA() {
    expect(selection()).toBe('A')
    expect(textes('A')).toEqual([temoin])
    expect(champ('A').value).toBe('Brouillon de A')
  }

  async function ouvrirPendantLesAvis() {
    const b = await recharger('A', false)
    await ecrire('A', 'Brouillon de A')
    await b.inscrire()
    expect(lireBrouillonsComplets().get('B')?.attente).toBeUndefined()
    expect(lireSuitesCouncil().has('B')).toBe(false)
    expect(textes('B')).toEqual([saisie, 'Avis en cours'])
    expect(chat.container.querySelector(stop)).not.toBeNull()
    return b
  }

  async function retenirSuite(b: Awaited<ReturnType<typeof recharger>>) {
    verifierA()
    expect.soft(chat.container.querySelector(stop)).not.toBeNull()
    await ecrire('B', suite)
    await entree(champ('B'))
    await act(attendreCloture)
    expect.soft(b.relance).not.toHaveBeenCalled()
    expect.soft(b.orientation).not.toHaveBeenCalled()
    expect
      .soft(lireSuitesCouncil().get('B'))
      .toMatchObject([{ text: suite, tentativeCouncil: b.tentative }])
    expect(lireConseilsActifs().get('B')).toBe(b.tentative)
    verifierA()
  }

  it.each(['témoin', 'historique retardé', 'vérification rejetée'])(
    'protection dès la réouverture de B, %s',
    async (issue) => {
      const b = await ouvrirPendantLesAvis()
      const histo = Promise.withResolvers<ReturnType<typeof b.fil>>()
      if (issue === 'historique retardé') {
        b.lire.mockImplementation(async (id) => (id === 'B' ? histo.promise : b.fil(id)))
      }
      b.lire.mockClear()
      const controle = await b.rouvrir()
      verifierA()
      if (issue === 'historique retardé') {
        expect(b.lire).toHaveBeenCalledWith('B')
        expect(textes('B')).not.toContain('Avis en cours')
      } else {
        expect(textes('B')).toEqual([saisie, 'Avis en cours'])
        expect(b.sonde).toHaveBeenCalledWith('B', b.tentative)
        expect(chat.container.querySelector(stop)).not.toBeNull()
        await act(async () => {
          if (issue === 'vérification rejetée')
            controle.reject(new Error('Vérification indisponible'))
          else controle.resolve(enCours)
          await attendreCloture()
        })
      }
      await retenirSuite(b)
      if (issue === 'historique retardé') {
        await act(async () => {
          histo.resolve(b.fil('B'))
          controle.resolve(enCours)
          await attendreCloture()
        })
      }
      b.lire.mockImplementation(async (id) => b.fil(id))
      expect(b.relance).not.toHaveBeenCalled()
      await b.finir()
      await act(attendreCloture)
      expect(textes('B')).toContain(resultat)
      expect(b.relance).toHaveBeenCalledTimes(1)
      const [messages, id] = b.relance.mock.calls[0]
      expect(id).toBe('B')
      expect(messages.at(-1)).toEqual({ role: 'user', content: suite, attachments: [] })
      expect(lireSuitesCouncil().has('B')).toBe(false)
      expect(lireConseilsActifs().has('B')).toBe(false)
      await b.rouvrir()
      expect(chat.container.querySelector(stop)).toBeNull()
      expect(b.relance).toHaveBeenCalledTimes(1)
      expect(b.orientation).not.toHaveBeenCalled()
      verifierA()
    }
  )

  it.each(['synthèse', 'Stop'])('historique revenu après %s, sans réarmer B', async (issue) => {
    const b = await ouvrirPendantLesAvis()
    const ancien = b.fil('B')
    const lecture = Promise.withResolvers<typeof ancien>()
    b.lire.mockImplementation(async (id) => (id === 'B' ? lecture.promise : b.fil(id)))
    const verification = await b.rouvrir()
    expect(textes('B')).not.toContain('Avis en cours')
    await retenirSuite(b)
    b.lire.mockImplementation(async (id) => b.fil(id))
    const arret = issue === 'Stop'
    if (arret) {
      b.annuler.mockResolvedValueOnce({ ok: false })
      await chat.click(stop)
      expect(b.annuler).toHaveBeenCalledExactlyOnceWith('B')
      b.enregistrer(true, true)
    } else await b.finir()
    await act(async () => {
      lecture.resolve(ancien)
      verification.resolve(enCours)
      await attendreCloture()
    })
    expect(chat.container.querySelector(stop)).toBeNull()
    expect(lireConseilsActifs().has('B')).toBe(false)
    expect(lireSuitesCouncil().has('B')).toBe(false)
    if (arret) {
      expect(champ('B').value).toBe(suite)
      expect(textes('B')).toEqual([saisie, 'Avis interrompus'])
    } else {
      expect(textes('B')).toContain(resultat)
      expect(b.relance.mock.calls[0][0].at(-1).content).toBe(suite)
    }
    await b.rouvrir()
    expect(b.orientation).not.toHaveBeenCalled()
    expect(b.relance).toHaveBeenCalledTimes(arret ? 0 : 1)
    expect(champ('B').value).toBe(arret ? suite : '')
    verifierA()
  })

  it.each(['termine', 'interrompu', 'remplace', 'Stop'])(
    'après panne, nouvelle vérification de B sur actualisation, %s',
    async (issue) => {
      const b = await ouvrirPendantLesAvis()
      const controle = await b.rouvrir()
      await act(async () => {
        controle.reject(new Error('Lecture indisponible'))
        await attendreCloture()
        b.publier('done', 'Autre synthèse', 'ancien-tour')
        await attendreCloture()
      })
      await retenirSuite(b)
      const sondes = () => b.sonde.mock.calls.filter(([id, t]) => id === 'B' && t === b.tentative)
      expect(sondes()).toHaveLength(1)
      const reprise = Promise.withResolvers<unknown>()
      b.sonde.mockReturnValueOnce(reprise.promise)
      await act(async () => {
        b.actualiser()
        b.actualiser()
        await attendreCloture()
      })
      expect(sondes()).toHaveLength(2)
      expect(b.relance).not.toHaveBeenCalled()
      if (issue === 'Stop') {
        b.annuler.mockResolvedValueOnce({ ok: false })
        await chat.click(stop)
        expect(b.annuler).toHaveBeenCalledExactlyOnceWith('B')
      }
      const succes = issue === 'termine'
      b.enregistrer(true, !succes)
      await act(async () => {
        reprise.resolve({
          active: issue === 'remplace',
          enregistre: true,
          etatConseil: issue === 'Stop' ? 'termine' : issue
        })
        await attendreCloture()
      })
      expect(lireConseilsActifs().has('B')).toBe(false)
      expect(lireSuitesCouncil().has('B')).toBe(false)
      if (succes) {
        expect(textes('B')).toContain(resultat)
        expect(b.relance.mock.calls[0][0].at(-1).content).toBe(suite)
      } else expect(champ('B').value).toBe(suite)
      await b.rouvrir()
      expect(b.relance).toHaveBeenCalledTimes(succes ? 1 : 0)
      expect(b.orientation).not.toHaveBeenCalled()
      expect(chat.container.querySelector(stop)).toBeNull()
      verifierA()
    }
  )

  it.each([
    { passe: false, dejaInscrit: false, issue: 'Entrée avant confirmation' },
    { passe: true, dejaInscrit: false, issue: 'fin avant confirmation' },
    { passe: false, dejaInscrit: true, issue: 'Stop' },
    { passe: true, dejaInscrit: true, issue: 'Entrée après confirmation' }
  ])(
    'double reprise sans suite, historique $passe, déjà inscrit $dejaInscrit, $issue',
    async ({ passe, dejaInscrit, issue }) => {
      const b = await recharger('A', passe, undefined, dejaInscrit)
      await ecrire('A', 'Brouillon de A')
      await b.inscrire()
      expect(lireBrouillonsComplets().get('B')?.attente).toBeUndefined()
      expect(lireSuitesCouncil().has('B')).toBe(false)
      const verification = await b.rouvrir()
      const confirmer = () =>
        act(async () => {
          verification.resolve(enCours)
          await attendreCloture()
        })
      verifierA()
      expect(textes('B')).toEqual([...b.precedent, saisie, 'Avis en cours'])
      expect.soft(chat.container.querySelector(stop)).not.toBeNull()
      expect.soft(b.sonde).toHaveBeenCalledWith('B', b.tentative)
      if (issue === 'Entrée après confirmation') await confirmer()
      await ecrire('B', suite)
      await entree(champ('B'))
      await act(attendreCloture)
      expect.soft(b.relance).not.toHaveBeenCalled()
      expect(b.orientation).not.toHaveBeenCalled()
      expect(lireSuitesCouncil().get('B')).toMatchObject([
        { text: suite, tentativeCouncil: b.tentative }
      ])
      if (issue === 'Stop') {
        b.annuler.mockResolvedValueOnce({ ok: false })
        await chat.click(stop)
        expect(b.annuler).toHaveBeenCalledExactlyOnceWith('B')
        await confirmer()
        expect(champ('B').value).toBe(suite)
        expect(b.relance).not.toHaveBeenCalled()
      } else {
        if (issue === 'Entrée avant confirmation') await confirmer()
        expect(b.relance).not.toHaveBeenCalled()
        await b.finir()
        if (issue === 'fin avant confirmation') await confirmer()
        await act(attendreCloture)
        expect(b.relance).toHaveBeenCalledTimes(1)
        const [messages, id] = b.relance.mock.calls[0]
        expect(id).toBe('B')
        expect(messages.at(-1)).toEqual({ role: 'user', content: suite, attachments: [] })
        expect(textes('B')).toContain(resultat)
      }
      expect(b.orientation).not.toHaveBeenCalled()
      expect(lireSuitesCouncil().has('B')).toBe(false)
      expect(chat.container.querySelector(stop)).toBeNull()
      verifierA()
    }
  )

  it('la synthèse enregistrée prime sur une confirmation de départ encore en vol', async () => {
    const b = await recharger('A', false)
    b.enregistrer(true)
    const verification = await b.rouvrir()
    expect(textes('B')).toEqual([saisie, resultat])
    expect.soft(chat.container.querySelector(stop)).toBeNull()
    await act(async () => {
      verification.resolve(enCours)
      await attendreCloture()
    })
    expect(chat.container.querySelector(stop)).toBeNull()
    expect(b.relance).not.toHaveBeenCalled()
    expect(b.orientation).not.toHaveBeenCalled()
  })

  it('un conseil déjà terminé à la réouverture ne retient pas le prochain message', async () => {
    const b = await recharger('A', true)
    await b.inscrire()
    b.enregistrer(true)
    await b.rouvrir()
    expect(textes('B')).toEqual([...b.precedent, saisie, resultat])
    expect(b.sonde).not.toHaveBeenCalledWith('B', b.tentative)
    expect(chat.container.querySelector(stop)).toBeNull()
    await ecrire('B', 'Message libre')
    await entree(champ('B'))
    await act(attendreCloture)
    expect(b.relance).toHaveBeenCalledTimes(1)
    expect(b.relance.mock.calls[0][0].at(-1).content).toBe('Message libre')
    expect(b.orientation).not.toHaveBeenCalled()
  })

  it.each(['interrompu', 'remplace', 'termine'])(
    'le conseil relu a changé pendant la vérification, état %s',
    async (etatConseil) => {
      const b = await recharger('A', false)
      await ecrire('A', 'Brouillon de A')
      await b.inscrire()
      const verification = await b.rouvrir()
      await ecrire('B', suite)
      await entree(champ('B'))
      expect(b.relance).not.toHaveBeenCalled()
      await act(async () => {
        if (etatConseil === 'termine') b.enregistrer(true)
        verification.resolve({ active: etatConseil === 'remplace', enregistre: true, etatConseil })
        await attendreCloture()
      })
      expect(b.orientation).not.toHaveBeenCalled()
      expect(lireSuitesCouncil().has('B')).toBe(false)
      if (etatConseil === 'termine') {
        expect(b.relance).toHaveBeenCalledTimes(1)
        expect(b.relance.mock.calls[0][0].at(-1).content).toBe(suite)
        expect(textes('B')).toContain(resultat)
      } else {
        expect(b.relance).not.toHaveBeenCalled()
        expect(champ('B').value).toBe(suite)
        if (etatConseil === 'remplace') {
          await ecrire('B', 'Précision ordinaire')
          await entree(champ('B'))
          expect(b.orientation).toHaveBeenCalledTimes(1)
        } else expect(chat.container.querySelector(stop)).toBeNull()
      }
      verifierA()
    }
  )

  it.each([
    { actif: 'B', passe: false },
    { actif: 'A', passe: false },
    { actif: 'A', passe: true }
  ])(
    'inscription puis synthèse unique, $actif actif, historique = $passe',
    async ({ actif, passe }) => {
      const { inscrire, conclure, precedent, lire } = await recharger(actif, passe)
      await inscrire()
      expect.soft(textes('B')).toEqual([...precedent, saisie, 'Avis en cours'])
      await conclure()
      expect(lire).not.toHaveBeenCalledWith('A')
    }
  )

  it('une lecture en retard ne remplace ni la synthèse ni la réponse précédente', async () => {
    const { inscrire, conclure, lire, fil, precedent } = await recharger('A', true)
    const lecture = Promise.withResolvers<Record<string, unknown>>()
    lire.mockReturnValueOnce(lecture.promise)
    await inscrire()
    const ancien = fil('B')
    expect.soft(lire).toHaveBeenCalledWith('B')
    await conclure()
    await act(async () => {
      lecture.resolve(ancien)
      await attendreCloture()
    })
    expect(textes('B')).toEqual([...precedent, saisie, resultat])
  })

  it('rattache la question au texte reçu pendant la lecture sans le remplacer', async () => {
    const { inscrire, lire, fil, publier } = await recharger('A', false)
    const lecture = Promise.withResolvers<Record<string, unknown>>()
    lire.mockReturnValueOnce(lecture.promise)
    await inscrire()
    await act(async () => {
      publier('delta', 'Avis plus récent')
      await attendreCloture()
      lecture.resolve(fil('B'))
      await attendreCloture()
    })
    expect(textes('B')).toEqual([saisie, 'Avis plus récent'])
  })

  it('une confirmation retardée après la fin ne remet pas B en cours', async () => {
    const { conclure, controle } = await recharger('A', false)
    await conclure()
    await act(async () => {
      controle.resolve({ active: true, enregistre: true, etatConseil: 'en-cours' })
      await attendreCloture()
    })
    expect(chat.container.querySelector(`${fenetre('B')} .composer-stop`)).toBeNull()
    expect(textes('B')).toEqual([saisie, resultat])
  })

  it('le retour tardif de la fenêtre vide ne masque pas le conseil inscrit', async () => {
    const ouverture = Promise.withResolvers<Record<string, unknown>>()
    const { inscrire, conclure } = await recharger('A', false, ouverture.promise)
    await inscrire()
    await act(async () => {
      ouverture.resolve(conversation('B'))
      await attendreCloture()
    })
    expect(textes('B')).toEqual([saisie, 'Avis en cours'])
    await conclure()
  })
})
