import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs'
import * as fsp from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { FluxClaude } from '../providers/claude-evenements'
import { JOURNAL_CAPTURES } from './captures-de-bureau-cache'

/**
 * UNE IMAGE OUVERTE PAR UN AGENT NE TIENT PAS LA FENÊTRE. Savoir si elle vient d'un bureau caché demande
 * le journal des captures : lu en bloquant à l'arrivée de l'image, il a figé l'app 10 s d'un coup
 * (`gels.jsonl`, 2026-12-22). Il se lit maintenant quand l'agent DEMANDE l'image, pendant qu'elle vient.
 */
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs')>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>()
  return { ...original, readFile: vi.fn(original.readFile) }
})

/**
 * L'image revient après la lecture du journal : l'agent l'ouvre, l'encode et la rend. On attend la fin
 * RÉELLE de cette lecture : un délai fixe la croyait finie, et tombait sur un poste chargé.
 */
async function journalLu(): Promise<void> {
  const lectures = vi.mocked(fsp.readFile).mock
  expect(lectures.calls.some(([chemin]) => String(chemin).endsWith(JOURNAL_CAPTURES))).toBe(true)
  await Promise.allSettled(lectures.results.map((r) => r.value))
  await new Promise((r) => setImmediate(r))
}

const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
const IMAGE = [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }]

function fluxQuiCompte(publier: (nombre: number) => void): FluxClaude {
  return new FluxClaude(
    { opts: {} as never, workflow: false, configDesEtapes: {} },
    {
      diffuser: (morceau) => publier((morceau as { artifacts?: unknown[] }).artifacts?.length ?? 0),
      tenirEnVie: () => undefined,
      armerFin: () => undefined,
      interrompre: () => undefined
    }
  )
}
const dire = (flux: FluxClaude, type: string, content: unknown[]): void =>
  flux.lire(`${JSON.stringify({ type, message: { content } })}\n`)

const dossiers: string[] = []
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.mocked(fsp.readFile).mockClear()
  // La relecture du journal peut le tenir encore : la suppression attend sans tenir la boucle.
  for (const d of dossiers.splice(0)) await supprimerArbreAsync(d)
})

async function ouvrir(chemin: string, notees: string[]): Promise<number> {
  const local = mkdtempSync(join(tmpdir(), 'captures-sans-gel-'))
  dossiers.push(local)
  vi.stubEnv('LOCALAPPDATA', local)
  mkdirSync(join(local, 'autowin-hdesk'))
  writeFileSync(
    join(local, 'autowin-hdesk', JOURNAL_CAPTURES),
    notees.map((c) => `${JSON.stringify({ chemin: c })}\n`).join('')
  )
  let publies = 0
  const flux = fluxQuiCompte((n) => (publies += n))
  vi.mocked(fs.readFileSync).mockClear()
  dire(flux, 'assistant', [
    { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: chemin } }
  ])
  await journalLu()
  dire(flux, 'user', [{ type: 'tool_result', tool_use_id: 't1', content: IMAGE }])
  return publies
}
const lecturesDuJournal = (): unknown[] =>
  vi
    .mocked(fs.readFileSync)
    .mock.calls.filter(([chemin]) => String(chemin).endsWith(JOURNAL_CAPTURES))

describe('une image ouverte par un agent — sans gel', () => {
  it('capture et ouverture demandées ensemble : l’image reste hors du fil', async () => {
    const local = mkdtempSync(join(tmpdir(), 'captures-sans-gel-'))
    dossiers.push(local)
    vi.stubEnv('LOCALAPPDATA', local)
    mkdirSync(join(local, 'autowin-hdesk'))
    let publies = 0
    const flux = fluxQuiCompte((n) => (publies += n))
    const outil = (id: string, name: string, input: unknown): unknown => ({
      type: 'tool_use',
      id,
      name,
      input
    })
    dire(flux, 'assistant', [
      outil('t1', 'Bash', { command: 'node scripts/ui-capture.mjs' }),
      outil('t2', 'Read', { file_path: 'D:/x/capture.png' })
    ])
    // Le journal est lu une première fois, encore vide ; la capture se note ensuite.
    await journalLu()
    writeFileSync(
      join(local, 'autowin-hdesk', JOURNAL_CAPTURES),
      `${JSON.stringify({ chemin: 'D:\\x\\capture.png' })}\n`
    )
    dire(flux, 'user', [{ type: 'tool_result', tool_use_id: 't1', content: 'capture faite' }])
    dire(flux, 'user', [{ type: 'tool_result', tool_use_id: 't2', content: IMAGE }])
    expect(publies).toBe(0)
  })

  it('une capture de bureau caché reste hors du fil, sans lecture bloquante', async () => {
    expect(await ouvrir('D:/x/capture.png', ['D:\\x\\capture.png'])).toBe(0)
    expect(lecturesDuJournal()).toEqual([])
  })

  it('une autre image va dans le fil, sans lecture bloquante', async () => {
    expect(await ouvrir('D:/x/photo.png', ['D:\\x\\capture.png'])).toBe(1)
    expect(lecturesDuJournal()).toEqual([])
  })
})
