import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PEREMPTION_REPRISE_MS } from '../app/redemarrage-reprise'
import { anciennesReprises, type MessageDuFil } from './reprises-du-fil'

const d = vi.hoisted(() => ({
  racine: '',
  saisie: undefined as undefined | Record<string, unknown>
}))
vi.mock('../app/app-data', async (importer) => ({
  ...(await importer<typeof import('../app/app-data')>()),
  autowinAppDataRoot: () => d.racine
}))
vi.mock('../store/journal-saisie', async (importer) => ({
  ...(await importer<typeof import('../store/journal-saisie')>()),
  saisieDuTour: () => d.saisie
}))

/** Un arrêt demandé par l’agent à cette seconde-là, comme l’app l’écrit dans son journal. */
const ARRET = Date.parse('2026-12-01T10:00:05')
const CONSIGNE = 'reprends le lot 3'
let base: string
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'reprises-'))
  d.racine = join(base, 'autowin-os')
  mkdirSync(d.racine)
  writeFileSync(
    join(dirname(d.racine), 'app-exits.log'),
    '2026-12-01T10:00:05 fermeture demandee-par=restart_app (conv-1)\n' +
      '2026-12-01T10:00:05 fermeture demandee-par=inconnue (conv-2)\n'
  )
  d.saisie = { voie: 'message', texte: CONSIGNE, ts: ARRET + 1_000 }
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(base, { recursive: true, force: true })
})

function fil(action: object = {}, message: object = {}, suite: object = {}): MessageDuFil[] {
  return [
    {
      role: 'assistant',
      content: '',
      messageId: 'a',
      parts: [
        {
          kind: 'action',
          name: 'restart_app',
          ok: true,
          at: ARRET - 2_000,
          data: { conversationId: 'conv-1', consigne: CONSIGNE, redemarre: true },
          ...action
        }
      ]
    },
    { role: 'user', content: CONSIGNE, messageId: 'b', parentMessageId: 'a', ...message },
    { role: 'assistant', content: '', messageId: 'c', parentMessageId: 'b', turnId: 't', ...suite }
  ] as MessageDuFil[]
}
const reconnue = (messages = fil(), conv = 'conv-1'): boolean =>
  anciennesReprises(conv, messages).has(messages[1])

describe('anciennesReprises : reconnaître un message écrit par l’app, pas par l’utilisateur', () => {
  it('commande, arrêt et saisie qui se suivent : reconnue, jusqu’au dernier message', () => {
    expect(reconnue()).toBe(true)
    expect(anciennesReprises('conv-1', fil().slice(0, 2)).size).toBe(0)
    expect(anciennesReprises('conv-1', []).size).toBe(0)
  })

  it('l’arrêt vient au plus tôt la seconde de la commande, au plus tard à la saisie', () => {
    expect(reconnue(fil({ at: ARRET }))).toBe(true)
    expect(reconnue(fil({ at: ARRET + 999 }))).toBe(true)
    expect(reconnue(fil({ at: ARRET + 1_000 }))).toBe(false)
    d.saisie!.ts = ARRET
    expect(reconnue()).toBe(true)
    d.saisie!.ts = ARRET - 1
    expect(reconnue()).toBe(false)
  })

  it('la saisie suit l’arrêt de quinze minutes au plus', () => {
    d.saisie!.ts = ARRET + PEREMPTION_REPRISE_MS
    expect(reconnue()).toBe(true)
    d.saisie!.ts = ARRET + PEREMPTION_REPRISE_MS + 1
    expect(reconnue()).toBe(false)
  })

  it('un seul maillon qui manque, et le message reste celui de l’utilisateur', () => {
    const data = { conversationId: 'conv-1', consigne: CONSIGNE, redemarre: true }
    const enFile = { data: { ...data, redemarre: undefined, enFile: true } }
    expect(reconnue(fil(enFile))).toBe(true)
    for (const messages of [
      fil({ ok: false }),
      fil({ at: undefined }),
      fil({ name: 'autre' }),
      fil({ data: { ...data, conversationId: 'conv-9' } }),
      fil({ data: { ...data, consigne: 'autre' } }),
      fil({ data: { ...data, redemarre: false } }),
      fil({ data: undefined }),
      fil({}, { orientation: true }),
      fil({}, { attachments: [{}] }),
      fil({}, { parentMessageId: 'z' }),
      fil({}, { role: 'assistant' }),
      fil({}, {}, { turnId: undefined }),
      fil({}, {}, { parentMessageId: 'z' }),
      fil({}, {}, { role: 'user' })
    ])
      expect(reconnue(messages)).toBe(false)
    for (const champs of [{ voie: 'orientation' }, { origine: 'mode-auto' }, { texte: 'autre' }]) {
      d.saisie = { voie: 'message', texte: CONSIGNE, ts: ARRET + 1_000, ...champs }
      expect(reconnue()).toBe(false)
    }
    d.saisie = undefined
    expect(reconnue()).toBe(false)
  })

  it('un arrêt demandé par un autre fil ne compte pas', () => {
    const autre = { conversationId: 'conv-2', consigne: CONSIGNE, redemarre: true }
    expect(reconnue(fil({ data: autre }), 'conv-2')).toBe(false)
  })

  it('journal des arrêts absent : silence ; illisible : l’app le dit. Rien n’est reconnu', () => {
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const journalA = (nom: string, poser: (chemin: string) => void): void => {
      mkdirSync(join(base, nom))
      d.racine = join(base, nom, 'autowin-os')
      poser(join(base, nom, 'app-exits.log'))
    }
    journalA('absent', () => undefined)
    expect(reconnue()).toBe(false)
    expect(avertir).not.toHaveBeenCalled()
    journalA('illisible', (chemin) => mkdirSync(chemin))
    expect(reconnue()).toBe(false)
    expect(avertir).toHaveBeenCalledOnce()
  })
})
