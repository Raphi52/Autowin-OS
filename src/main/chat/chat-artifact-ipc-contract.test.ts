import { describe, expect, it, vi } from 'vitest'
import { fenetre, intrus, pontDeLaFenetre } from './electron-simule.test-helpers'
import type { ChatArtifact } from '../../shared/artifacts'
import { registerChatArtifactsIpc } from '../ipc/chat-artifacts'
import { MAX_ARTIFACT_PREVIEW_BYTES } from '../store/chat-artifact-store'
import { ConversationStore } from '../store/conversations'

// Le protocole vidéo se branche sur Electron ; il a ses propres tests.
vi.mock('./chat-media-protocol', () => ({
  brancherMediaDuFil: vi.fn(),
  resoudreMediaConserve: vi.fn()
}))

const LIRE = 'os:chatArtifact:read'
type Lecture = { ok: boolean; content?: string; error?: string }

/** Un fil dont chaque tour porte un artefact de même identifiant, et une fenêtre pour le lire. */
function monter(tours: Record<string, string>) {
  const conversations = new ConversationStore(() => 1)
  const fil = conversations.create({ title: 'Banc', provider: 'claude' }).id
  for (const [turnId, content] of Object.entries(tours)) {
    conversations.beginTurn(fil, { content: 'Fais-le' }, { turnId })
    const artifact = {
      id: 'rapport',
      name: 'rapport.txt',
      kind: 'text',
      mimeType: 'text/plain',
      content
    } as ChatArtifact
    conversations.applyTurnEvent(fil, turnId, { kind: 'artifact', artifact })
    conversations.applyTurnEvent(fil, turnId, { kind: 'done' })
  }
  registerChatArtifactsIpc({ os: { conversations } as never })
  let fermer = (): void => undefined
  const sender = { id: 7, once: (_evenement: string, f: () => void) => void (fermer = f) }
  const ecran = fenetre({ sender })
  return {
    fil,
    lire: (turnId: string) => ecran(LIRE, fil, turnId, 'rapport') as Promise<Lecture>,
    ecran,
    fermerLaFenetre: () => fermer()
  }
}

describe('IPC des artefacts du chat', () => {
  it('retrouve l’artefact par son fil, son tour et son identifiant, jamais ailleurs', async () => {
    const { fil, lire, ecran } = monter({ un: 'premier', deux: 'second' })
    expect(await lire('un')).toMatchObject({ ok: true, content: 'premier' })
    expect(await lire('deux')).toMatchObject({ ok: true, content: 'second' })
    for (const identite of [
      ['autre-fil', 'un', 'rapport'],
      [fil, 'trois', 'rapport'],
      [fil, 'un', 'C:/Windows/win.ini']
    ])
      expect(await ecran(LIRE, ...identite)).toMatchObject({ ok: false })
  })

  it('refuse une page étrangère et une identité qui n’est pas un texte', async () => {
    const { fil, ecran } = monter({ un: 'premier' })
    await expect(intrus(LIRE, fil, 'un', 'rapport')).rejects.toThrow('expéditeur refusé')
    for (const identite of [
      [{ path: 'x' }, 'un', 'rapport'],
      [fil, 1, 'rapport'],
      [fil, 'un', undefined]
    ])
      await expect(ecran(LIRE, ...identite)).rejects.toThrow('string attendue')
  })

  it('plafonne le total lu par une fenêtre, sans refacturer une relecture, et le libère à sa fermeture', async () => {
    const plein = 'x'.repeat(MAX_ARTIFACT_PREVIEW_BYTES)
    // Quatre aperçus au maximum remplissent le budget ; tous portent le même identifiant d'artefact.
    const { lire, fermerLaFenetre } = monter({ a: plein, b: plein, c: plein, d: plein, e: 'trop' })
    for (const tour of ['a', 'b', 'c', 'd']) expect((await lire(tour)).ok).toBe(true)
    expect(await lire('e')).toMatchObject({ ok: false, error: 'Budget cumulé des aperçus atteint' })
    expect((await lire('a')).ok).toBe(true)
    fermerLaFenetre()
    expect((await lire('e')).ok).toBe(true)
  })

  it('le pont n’envoie que le triplet d’identité', async () => {
    const { api, envois } = await pontDeLaFenetre()
    await api.readChatArtifact('fil', 'tour', 'rapport', 'C:/Windows/win.ini')
    expect(envois).toEqual([[LIRE, 'fil', 'tour', 'rapport']])
  })
})
