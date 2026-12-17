import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentPilot } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import type { Message, SendOptions, SendResult } from '../providers/types'

/**
 * Une image jointe a un tour PASSE doit rester visible au tour suivant.
 *
 * Symptome vecu (2026-08-27) : l'utilisateur joint une image, en reparle au tour suivant, et
 * l'orchestrateur repond qu'aucune image ne lui est parvenue. L'image etait bien dans
 * l'historique recu par le pilote — mais seul `history.at(-1)` portait ses pieces jointes dans
 * le prompt, donc toute piece jointe d'un tour anterieur etait jetee en silence.
 */
describe('AgentPilot — pieces jointes de l historique', () => {
  const image = (name: string, content: string) => ({
    name,
    mimeType: 'image/png',
    kind: 'image' as const,
    size: 3,
    content
  })

  const harness = () => {
    const sent: Message[][] = []
    const registry = {
      send: vi.fn(
        async (
          _provider: string,
          messages: Message[],
          _options: SendOptions
        ): Promise<SendResult> => {
          sent.push(messages)
          return { text: 'Vu.', provider: 'codex', systemInjected: true } as SendResult
        }
      ),
      describePrompt: vi.fn(() => ({ provider: 'codex', messages: [], transport: 'test' }))
    }
    const roles = { getBinding: vi.fn(() => ({ provider: 'codex', model: 'gpt-test' })) }
    const bus = {
      catalog: vi.fn(() => []),
      snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
      exec: vi.fn()
    }
    return { sent, registry, roles, bus }
  }

  it('transmet une image jointe a un message ANTERIEUR', async () => {
    const { sent, registry, roles, bus } = harness()

    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      [
        { role: 'user', content: 'Voici la maquette', attachments: [image('maquette.png', 'YWJj')] },
        { role: 'assistant', content: 'Bien recu.' },
        { role: 'user', content: 'reprends la palette de l image' }
      ] as never,
      () => {},
      undefined,
      1,
      'conv-image-passee'
    )

    const attachments = sent.at(0)?.[0]?.attachments ?? []
    expect(attachments.map((a) => a.name)).toEqual([
      'maquette.png (jointe a un message precedent)'
    ])
    // Champ STRUCTURE lu par le provider pour la ranger a part (tour 1bf1ae63).
    expect(attachments.map((a) => a.provenance)).toEqual(['message-precedent'])
  })

  it('donne la priorite a la piece jointe du tour courant et borne le total a 8', async () => {
    const { sent, registry, roles, bus } = harness()
    const history = Array.from({ length: 12 }, (_, i) => ({
      role: 'user' as const,
      content: `tour ${i}`,
      attachments: [image(`vieille-${i}.png`, `Y${i}`)]
    }))
    history.push({
      role: 'user' as const,
      content: 'et celle-ci',
      attachments: [image('courante.png', 'Zzz')]
    })

    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      history as never,
      () => {},
      undefined,
      1,
      'conv-image-bornee'
    )

    const names = (sent.at(0)?.[0]?.attachments ?? []).map((a) => a.name)
    expect(names.length).toBeLessThanOrEqual(8)
    expect(names).toContain('courante.png')  // le message COURANT garde son nom nu
    // La plus ANCIENNE est celle qu'on sacrifie, jamais la plus recente.
    expect(names.some((n) => n.startsWith('vieille-0.png'))).toBe(false)
  })

  it('ne duplique pas une piece jointe presente deux fois dans le fil', async () => {
    const { sent, registry, roles, bus } = harness()

    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      [
        { role: 'user', content: 'la voila', attachments: [image('memo.png', 'YWJj')] },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'je la remets', attachments: [image('memo.png', 'YWJj')] }
      ] as never,
      () => {},
      undefined,
      1,
      'conv-image-doublon'
    )

    const names = (sent.at(0)?.[0]?.attachments ?? []).map((a) => a.name)
    expect(names.filter((n) => n.startsWith('memo.png'))).toHaveLength(1)
  })

  it('ecarte une piece jointe sans binaire et se replie sur sa miniature', async () => {
    const { sent, registry, roles, bus } = harness()

    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      [
        // Fil REHYDRATE depuis le disque : `AttachmentMeta` ne persiste pas le contenu original.
        {
          role: 'user',
          content: 'la maquette d hier',
          attachments: [
            { name: 'perdue.png', mimeType: 'image/png', kind: 'image', size: 9 },
            {
              name: 'gardee.png',
              mimeType: 'image/png',
              kind: 'image',
              size: 9,
              thumbnail: 'data:image/png;base64,bWluaQ=='
            }
          ]
        },
        { role: 'assistant', content: 'ok' },
        { role: 'user', content: 'et la palette ?' }
      ] as never,
      () => {},
      undefined,
      1,
      'conv-image-rehydratee'
    )

    const jointes = sent.at(0)?.[0]?.attachments ?? []
    // Aucune piece jointe vide ne part : elle ferait ecrire un fichier de 0 octet chez le provider.
    expect(jointes.every((a) => (a.content ?? '').length > 0)).toBe(true)
    expect(jointes.some((a) => a.name.startsWith('perdue.png'))).toBe(false)
    const miniature = jointes.find((a) => a.name.startsWith('gardee.png'))
    expect(miniature?.content).toBe('bWluaQ==')
    // Jamais presentee comme l original.
    expect(miniature?.name).toContain('miniature')
  })

  describe('session reprise', () => {
    afterEach(() => configureAutowinAppDataBase(undefined))

    /**
     * La session ne porte que le CHEMIN de l'image : le CLI efface le fichier à la fin de chaque appel. Au
     * message suivant, « reprends la palette de l'image » resterait sans image si le rappel ne partait pas.
     * Dans le même tour, en revanche, rien ne se repaie d'un appel à l'autre.
     */
    it('l image d un message passe est rappelee une fois par message, jamais a chaque appel', async () => {
      configureAutowinAppDataBase(mkdtempSync(join(tmpdir(), 'aos-image-session-')))
      const { sent, registry, roles, bus } = harness()
      const commande = '<cmd>{"name":"get_state","args":{}}</cmd>'
      registry.send.mockImplementation(async (_provider, messages) => {
        sent.push(messages)
        const text = sent.length % 2 ? commande : 'Vu.'
        return { text, provider: 'claude', sessionId: 's1' } as SendResult
      })
      roles.getBinding.mockReturnValue({ provider: 'claude', model: 'opus-5' })
      const pilote = new AgentPilot(
        { ...registry, honoursSessionResume: () => true } as never,
        roles as never,
        {
          ...bus,
          catalog: () => [{ name: 'get_state', description: 'etat', args: {} }],
          exec: async () => ({ ok: true })
        } as never
      )
      const premier = {
        role: 'user',
        content: 'Voici la maquette',
        attachments: [image('maquette.png', 'YWJj')]
      }
      const suite = [
        { role: 'assistant', content: 'Bien recu.' },
        { role: 'user', content: 'reprends la palette de l image' }
      ]
      const jouer = (fil: unknown[]): Promise<unknown> =>
        pilote.chat(fil as never, () => {}, undefined, 2, 'conv-image-session')
      await jouer([premier])
      await jouer([premier, ...suite])

      expect(registry.send.mock.calls[2]?.[2].resumeSessionId).toBe('s1')
      expect(sent.map(([m]) => (m?.attachments ?? []).map((a) => a.name))).toEqual([
        ['maquette.png'],
        [],
        ['maquette.png (jointe a un message precedent)'],
        []
      ])
    })
  })
})
