import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SendOptions } from './types'

/**
 * Texte de réponse EN DIRECT, sur demande : la vue « UI générative » affiche la page pendant que le
 * modèle l'écrit. Le CLI émet chaque `text_delta` ; l'adaptateur ne les relayait jamais (la réponse
 * part de l'événement `assistant`, en bloc, pour ne pas être comptée deux fois). Avec
 * `texteEnDirect`, ils sortent en `apercu`, et la réponse, `delta` et `text`, reste celle d'avant.
 *
 * ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CE TEST : un `apercu` émis sans l'option (le chat recevrait un
 * champ qu'il ne lit pas, pour rien) ; un texte compté deux fois dans `delta` ou `text`.
 */
const spawnCapture = vi.hoisted(() => ({
  stdoutEvents: [] as Array<Record<string, unknown>>
}))
vi.mock('node:child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:child_process')>()),
  spawn: () => {
    const child = new EventEmitter() as EventEmitter & Record<string, unknown>
    const stdout = new EventEmitter()
    child.stdout = stdout
    child.stderr = new EventEmitter()
    child.stdin = { end: (): void => {} }
    child.kill = (): boolean => true
    child.unref = (): void => {}
    child.exitCode = null
    setTimeout(() => {
      for (const event of spawnCapture.stdoutEvents.splice(0))
        stdout.emit('data', Buffer.from(`${JSON.stringify(event)}\n`))
      child.emit('close', 0)
    }, 0)
    return child
  }
}))

const delta = (text: string): Record<string, unknown> => ({
  type: 'stream_event',
  event: { type: 'content_block_delta', delta: { type: 'text_delta', text } }
})

beforeEach(() => {
  spawnCapture.stdoutEvents = [
    delta('```jsx\n'),
    delta('function App() {}'),
    {
      type: 'assistant',
      message: { model: 'm', content: [{ type: 'text', text: '```jsx\nfunction App() {}' }] }
    },
    {
      type: 'result',
      subtype: 'success',
      result: '```jsx\nfunction App() {}',
      session_id: 's',
      is_error: false,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0 }
    }
  ]
})

async function drainer(
  opts: SendOptions
): Promise<{ apercus: string[]; deltas: string[]; text: string }> {
  const { ClaudeCliAdapter } = await import('./claude')
  const gen = new ClaudeCliAdapter({ bin: 'claude' }).send([{ role: 'user', content: 'x' }], opts)
  const apercus: string[] = []
  const deltas: string[] = []
  let step = await gen.next()
  while (!step.done) {
    if (step.value.apercu) apercus.push(step.value.apercu)
    if (step.value.delta) deltas.push(step.value.delta)
    step = await gen.next()
  }
  return { apercus, deltas, text: step.value.text }
}

describe('ClaudeCliAdapter — texte en direct', () => {
  it('avec l’option : chaque morceau en aperçu, la réponse inchangée', async () => {
    const { apercus, deltas, text } = await drainer({
      toolProfile: 'sans-outil',
      texteEnDirect: true
    })
    expect(apercus).toEqual(['```jsx\n', 'function App() {}'])
    expect(deltas.join('')).toBe('```jsx\nfunction App() {}')
    expect(text).toBe('```jsx\nfunction App() {}')
  })

  it('sans l’option : aucun aperçu', async () => {
    const { apercus, text } = await drainer({ toolProfile: 'sans-outil' })
    expect(apercus).toEqual([])
    expect(text).toBe('```jsx\nfunction App() {}')
  })
})
