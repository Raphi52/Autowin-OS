import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import { setNativeEnablement } from '../app/native-registry'
import { bilanGrowAttendu, enregistrerBilanGrow } from '../chat/grow-avant-travail'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import type { Message, SendResult } from '../providers/types'
import { forgetChatSession } from '../runs/chat-session-store'
import { oublierCompteRenduNonVu } from '../runs/compte-rendu-non-vu-store'
import { bilanSansManque } from '../__fixtures__/bilan-grow'

/**
 * GROW AVANT LE TRAVAIL, SUR UN VRAI TOUR (`AgentPilot.chat`) : seul le modèle est faux. On lit l'état
 * que le contrôle avant outil lira (`garde-grow-avant-travail.test.ts` joue ce contrôle), puis ce que
 * devient un `orchestrate` écrit en texte, que ce contrôle ne voit pas.
 */
const CONV = `conv-grow-avant-travail-${process.pid}`
const BILAN = bilanSansManque()
const cmd = (name: string, args: unknown): string => `<cmd>${JSON.stringify({ name, args })}</cmd>`

function banc(reponses: string[], outils = ['get_state', 'grow_bilan', 'orchestrate']) {
  const recus: string[] = []
  const verrouAuDepart: boolean[] = []
  const registry = {
    send: vi.fn(async (_p: string, messages: Message[]): Promise<SendResult> => {
      verrouAuDepart.push(bilanGrowAttendu(CONV))
      recus.push(messages.map((m) => String(m.content)).join('\n'))
      return { text: reponses.shift() ?? 'Terminé.', provider: 'claude' } as SendResult
    }),
    describePrompt: vi.fn(() => ({ provider: 'claude', messages: [], transport: 't' })),
    honoursSessionResume: vi.fn(() => false)
  }
  const roles = { getBinding: vi.fn(() => ({ provider: 'claude', model: 'opus-5' })) }
  const bus = {
    catalog: vi.fn(() => outils.map((name) => ({ name, args: {}, description: name }))),
    snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
    exec: vi.fn(async (name: string, args: Record<string, unknown>) => ({
      ok: true,
      data: name === 'grow_bilan' ? enregistrerBilanGrow(CONV, args) : { ok: true }
    }))
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pilote = new AgentPilot(registry as any, roles as any, bus as any)
  const jouer = (texte: string): Promise<void> =>
    pilote.chat([{ role: 'user', content: texte } as Message], () => {}, undefined, 4, CONV)
  const lances = (): string[] => bus.exec.mock.calls.map(([nom]) => nom)
  return { jouer, lances, recus, verrouAuDepart }
}

let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'grow-avant-travail-'))
  configureAutowinAppDataBase(racine)
})
afterEach(async () => {
  forgetChatSession(CONV)
  oublierCompteRenduNonVu(CONV)
  await attendreFichier()
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true })
})

describe('grow passe avant le travail', () => {
  it.each([
    ['demande d’action', 'corrige le bouton Envoyer du chat, il reste gris'],
    ['symptôme nu', 'le bouton Envoyer ne marche plus'],
    ['/grow tapé', '/grow sur la demande que tu viens de terminer']
  ])('%s → le verrou est posé AVANT que le modèle parte', async (_cas, demande) => {
    const b = banc(['Je regarde.'])
    await b.jouer(demande)
    expect(b.verrouAuDepart[0]).toBe(true)
  })

  it('une question n’est pas verrouillée, même si un bilan était resté dû', async () => {
    await banc(['Je regarde.']).jouer('corrige le bouton Envoyer du chat')
    expect(bilanGrowAttendu(CONV)).toBe(true)

    const b = banc(['Parce que.'])
    await b.jouer('pourquoi le bouton Envoyer reste gris ?')
    expect(b.verrouAuDepart[0]).toBe(false)
  })

  it('aucun verrou sans l’outil pour le lever, ni si grow est désactivée', async () => {
    const sansOutil = banc(['Je regarde.'], ['get_state'])
    await sansOutil.jouer('corrige le bouton Envoyer du chat')
    expect(sansOutil.verrouAuDepart[0]).toBe(false)

    setNativeEnablement('skills', 'grow', false)
    const desactivee = banc(['Je regarde.'])
    await desactivee.jouer('corrige le bouton Envoyer du chat')
    expect(desactivee.verrouAuDepart[0]).toBe(false)
  })

  it('un run écrit en texte avant le bilan n’est pas lancé ; après le bilan, il part', async () => {
    const b = banc([
      cmd('orchestrate', { task: 'corriger' }),
      `${cmd('grow_bilan', BILAN)}${cmd('orchestrate', { task: 'corriger' })}`
    ])
    await b.jouer('corrige le bouton Envoyer du chat, il reste gris')

    expect(b.recus[1]).toContain('NON LANCÉ')
    expect(b.lances()).toEqual(['grow_bilan', 'orchestrate'])
  })
})
