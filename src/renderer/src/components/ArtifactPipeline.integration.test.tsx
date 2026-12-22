// @vitest-environment happy-dom
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { AgentPilot } from '../../../main/agent-pilot/agent-pilot'
import { normalizeProviderArtifacts } from '../../../main/providers/artifacts'
import { CodexAdapter } from '../../../main/providers/codex'
import type { Message, SendOptions, SendResult, StreamChunk } from '../../../main/providers/types'
import {
  materializeChatArtifact,
  readConversationArtifact
} from '../../../main/store/chat-artifact-store'
import { ConversationStore } from '../../../main/store/conversations'
import { ArtifactPreview } from './ArtifactPreview'
import { groupAssistantActivity } from './chat-view-model'

let documents: string
vi.mock('electron', () => ({ app: { getPath: () => documents } }))

;(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }
).IS_REACT_ACT_ENVIRONMENT = true

function sseResponse(events: string[]): Response {
  const encoder = new TextEncoder()
  let index = 0
  return {
    ok: true,
    status: 200,
    body: {
      getReader: () => ({
        read: async () =>
          index < events.length
            ? { done: false, value: encoder.encode(events[index++]) }
            : { done: true, value: undefined }
      })
    }
  } as unknown as Response
}

describe('pipeline artefact provider -> chat rechargé -> renderer', () => {
  const sorties = ['rapport', 'photo par lien', 'photo générée directement']
  it.each(sorties)('affiche après rechargement : %s', async (cas) => {
    const base = mkdtempSync(join(tmpdir(), 'autowin-artifact-pipeline-'))
    onTestFinished(() => rmSync(base, { recursive: true, force: true }))
    documents = join(base, 'Documents')
    const dossier = join(documents, 'Autowin', 'Portrait')
    const photo = join(dossier, 'groupe.png')
    const png =
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    const lien = `[Ouvrir la photo en pleine résolution — 1536 × 1024](${photo.replaceAll('\\', '/')})`
    const demande = cas === 'rapport' ? 'Génère un rapport' : 'Génère une photo'
    const adapter = new CodexAdapter({
      loadTokensFn: () => ({
        accessToken: 'token',
        refreshToken: 'refresh',
        obtainedAt: Date.now(),
        expiresInSec: 3600
      }),
      fetchFn: vi.fn(async () => {
        const fin = 'data: {"type":"response.completed","response":{"id":"resp-roundtrip"}}\n'
        if (cas === 'photo par lien') {
          mkdirSync(dossier, { recursive: true })
          writeFileSync(photo, Buffer.from(png, 'base64'))
          return sseResponse([
            `data: ${JSON.stringify({ type: 'response.output_text.delta', delta: `${lien}\n${lien}` })}\n`,
            fin
          ])
        }
        if (cas === 'photo générée directement')
          return sseResponse([
            `data: {"type":"response.output_item.done","item":{"id":"img_1","type":"image_generation_call","result":"${png}"}}\n`,
            fin
          ])
        return sseResponse([
          'data: {"type":"response.output_text.delta","delta":"Rapport prêt"}\n',
          'data: {"type":"response.output_item.done","item":{"id":"report-1","type":"message","content":[{"type":"output_file","filename":"rapport.md","mime_type":"text/markdown","file_data":"data:text/markdown;base64,IyBMaXZyYWlzb24KClZlcmlmaWVl"}]}}\n',
          fin
        ])
      }) as unknown as typeof fetch
    })
    const registry = {
      describePrompt: vi.fn(() => ({ provider: 'codex', messages: [], transport: 'test' })),
      send: async (
        _provider: string,
        messages: Message[],
        options: SendOptions,
        onChunk: (chunk: StreamChunk) => void
      ): Promise<SendResult> => {
        const generator = adapter.send(messages, options)
        let step = await generator.next()
        while (!step.done) {
          onChunk(step.value)
          step = await generator.next()
        }
        return step.value
      }
    }
    const roles = {
      getBinding: vi.fn(() => ({ provider: 'codex', model: 'gpt-roundtrip' }))
    }
    const bus = {
      catalog: vi.fn(() => []),
      snapshotForPrompt: vi.fn(async () => ({ tab: 'chat' })),
      exec: vi.fn()
    }
    const store = new ConversationStore(() => 1)
    const conversation = store.create({ title: 'Pipeline', provider: 'codex' })
    const turnId = 'turn-roundtrip'
    store.beginTurn(conversation.id, { content: demande }, { turnId })

    await new AgentPilot(registry as never, roles as never, bus as never).chat(
      [{ role: 'user', content: demande }],
      (event) => {
        if (event.kind === 'artifact' && event.artifact) {
          const stored = materializeChatArtifact(event.artifact, conversation.id, turnId, base)
          store.applyTurnEvent(conversation.id, turnId, { kind: 'artifact', artifact: stored })
        }
        if (event.kind === 'done') store.applyTurnEvent(conversation.id, turnId, { kind: 'done' })
      },
      undefined,
      2,
      conversation.id,
      undefined,
      undefined,
      undefined,
      turnId
    )

    const reloaded = new ConversationStore(() => 2)
    reloaded.hydrate(JSON.parse(JSON.stringify(store.list())))
    const parts =
      reloaded
        .get(conversation.id)
        ?.messages.find((message) => message.turnId === turnId)
        ?.parts?.filter((part) => part.kind === 'artifact') ?? []
    expect(parts).toHaveLength(1)
    const [storedPart] = parts
    if (cas === 'photo par lien') expect(storedPart.artifact.source.originalPath).toBe(photo)
    else
      expect(storedPart.artifact.source).toEqual(
        expect.objectContaining({ provider: 'codex', model: 'gpt-roundtrip' })
      )

    const read = vi.fn(async () =>
      readConversationArtifact(reloaded.get(conversation.id), turnId, storedPart.artifact.id, base)
    )
    vi.stubGlobal('api', { readChatArtifact: read })
    vi.stubGlobal('IntersectionObserver', undefined)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    onTestFinished(() => {
      act(() => root.unmount())
      container.remove()
    })
    await act(async () => {
      root.render(
        <ArtifactPreview
          artifact={storedPart.artifact}
          conversationId={conversation.id}
          turnId={turnId}
        />
      )
    })
    // Le fichier se lit sur le disque sans bloquer : l'aperçu paraît quand il arrive.
    await act(async () => void (await read.mock.results[0]?.value))

    expect(read).toHaveBeenCalledWith(conversation.id, turnId, storedPart.artifact.id)
    if (cas === 'rapport') {
      expect(container.querySelector('.brain-markdown h1')?.textContent).toBe('Livraison')
      expect(container.textContent).toContain('codex · gpt-roundtrip')
    } else {
      expect(container.querySelector('img')?.src).toBe(`data:image/png;base64,${png}`)
      const [capture] = normalizeProviderArtifacts(
        [{ name: 'capture.png', content: png, tool: 'Read' }],
        { provider: 'codex' }
      )
      expect(capture.openInChat).toBeFalsy()
      expect(
        groupAssistantActivity([{ kind: 'artifact', artifact: capture }, storedPart])
      ).toHaveLength(2)
      act(() => container.querySelector('summary')?.click())
      expect(container.querySelector('img')).toBeNull()
    }
  })
})
