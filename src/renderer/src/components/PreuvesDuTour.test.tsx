// @vitest-environment happy-dom
/**
 * LES PREUVES D'UN TOUR, sous sa réponse. Ce qu'une correction fausse laisserait passer : un rouge
 * rejoué vert encore compté rouge (ou l'inverse), une issue inconnue comptée réussie, « aucune preuve »
 * sur un ancien message, une ligne qui disparaît au rechargement du fil, un verdict que le Board dément.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { ChatMessageRow } from './ChatMessageRow'
import { preuvesDuTour, resumeDesPreuves } from './bilan-tour'
import { carteDuFil } from './carte-du-fil'
import { hydrateStoredAssistant, reduceAssistantPilotEvent } from './chat-view-model'
import type { AsstMsg, Msg } from './chat-view-types'
import { applyTurnEventToMessages, type Msg as StoredMsg } from '../../../main/store/conversations'
import { loadConversations } from '../../../main/store/conversations-disk'
import { autresPreuvesDesTraces } from '../../../main/chat/chat-turn-messages'
import { preuveDuTerminal } from '../../../main/chat/pilot-fichiers'
import type { ExecutionEvidence } from '../../../main/providers/types'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const A = 'npx vitest run src/a.test.ts'
const RIEN = { sansIssue: [], captures: [] }
const tour = (partiel: Partial<AsstMsg> = {}): AsstMsg => ({
  role: 'assistant',
  turnId: 't1',
  status: 'completed',
  done: true,
  parts: [{ kind: 'text', text: 'Fait, 99 tests verts.' }] as AsstMsg['parts'],
  fichiersEcrits: ['src/a.ts'],
  autresPreuves: RIEN,
  ...partiel
})
const test = (commande: string, codeDeSortie: number, at: number) => ({
  commande,
  codeDeSortie,
  at
})
const phrase = (message: AsstMsg): string | undefined => {
  const preuves = preuvesDuTour(message)
  return (
    preuves &&
    resumeDesPreuves(preuves)
      .map((m) => m.texte)
      .join(' · ')
  )
}
const board = (message: AsstMsg): string =>
  carteDuFil({ fil: [{ role: 'user', content: 'corrige a' } as Msg, message] }).etapes[0].statut

describe('preuvesDuTour — les faits du tour, avec la règle du Board', () => {
  it.each([
    ['verts', [test(A, 0, 1), test('npm run lint', 0, 2)], '2 tests verts · 1 fichier', 'prouve'],
    ['rouge puis vert', [test(A, 1, 1), test(A, 0, 2)], '1 test vert · 1 fichier', 'prouve'],
    [
      'rouge couvert par un vert plus large',
      [test(A, 1, 1), test('npx vitest run src/a.test.ts src/b.test.ts', 0, 2)],
      '1 test vert · 1 fichier',
      'prouve'
    ],
    [
      'rouge restant, dit en premier',
      [test('npm run typecheck', 1, 1), test('npm test', 0, 2)],
      '1 test rouge · 1 test vert · 1 fichier',
      'refuse'
    ],
    ['vert puis rouge', [test(A, 0, 1), test(A, 1, 2)], '1 test rouge · 1 fichier', 'refuse'],
    ['aucune preuve', [], 'aucune preuve · 1 fichier', 'sans-preuve']
  ])('%s', (_cas, testsDuTerminal, attendu, statut) => {
    const message = tour({ testsDuTerminal })
    expect(phrase(message)).toBe(attendu)
    expect(board(message)).toBe(statut)
  })

  it('un `verify` rouge puis le même test vert au terminal compte vert', () => {
    const verify = {
      kind: 'action',
      name: 'verify',
      ok: false,
      at: 1,
      data: { allowed: true, command: 'npm test', exitCode: 1, ok: false }
    }
    const parts = [verify] as AsstMsg['parts']
    expect(phrase(tour({ parts }))).toBe('1 test rouge · 1 fichier')
    expect(phrase(tour({ parts, testsDuTerminal: [test('npm test', 0, 2)] }))).toBe(
      '1 test vert · 1 fichier'
    )
  })

  it('une issue inconnue reste inconnue, jusqu’à ce qu’une issue lue PLUS TARD la remplace', () => {
    const autresPreuves = { sansIssue: [{ commande: A, at: 5 }], captures: [] }
    expect(phrase(tour({ autresPreuves }))).toBe('1 test à l’issue inconnue · 1 fichier')
    expect(phrase(tour({ autresPreuves, testsDuTerminal: [test('npm test', 0, 6)] }))).toBe(
      '1 test vert · 1 fichier'
    )
    expect(phrase(tour({ autresPreuves, testsDuTerminal: [test(A, 0, 4)] }))).toBe(
      '1 test à l’issue inconnue · 1 test vert · 1 fichier'
    )
    const parts = [{ kind: 'action', name: 'verify', interrupted: true }] as AsstMsg['parts']
    expect(phrase(tour({ parts }))).toBe('1 test à l’issue inconnue · 1 fichier')
  })

  it('n’affiche rien : tour sans modification, tour en cours, ancien message sans données', () => {
    const verts = [test(A, 0, 1)]
    expect(preuvesDuTour(tour({ fichiersEcrits: [], testsDuTerminal: verts }))).toBeUndefined()
    expect(preuvesDuTour(tour({ done: false, testsDuTerminal: verts }))).toBeUndefined()
    expect(preuvesDuTour(tour({ fichiersEcrits: undefined }))).toBeUndefined()
    expect(preuvesDuTour(tour({ autresPreuves: undefined }))).toBeUndefined()
    // Jumeau : le même ancien message, avec un test gardé, a une preuve à montrer.
    expect(phrase(tour({ autresPreuves: undefined, testsDuTerminal: verts }))).toBe(
      '1 test vert · 1 fichier'
    )
  })
})

describe('autresPreuvesDesTraces — ce que le terminal montre sans code de test', () => {
  const trace = (partiel: Partial<ExecutionEvidence>): ExecutionEvidence => ({
    type: 'Bash',
    kind: 'verification',
    status: 'completed',
    ok: true,
    summary: '',
    ...partiel
  })
  const capture = 'node scripts/ui-capture.mjs --view chat --out a.png'

  it.each([
    [capture, '', RIEN.sansIssue, [capture]],
    [`${capture} | tail -5`, '{ "ok": true }', [], [`${capture} | tail -5`]],
    [`${capture} | tail -5`, 'coupé', [{ commande: `${capture} | tail -5` }], []],
    [capture, '{ "ok": false }', [], []],
    ['cat scripts/ui-capture.mjs', '', [], []],
    ['npx vitest run scripts/ui-capture.vues.test.mjs', '', [], []]
  ])('%s (sortie « %s »)', (command, stdout, sansIssue, captures) => {
    expect(autresPreuvesDesTraces([trace({ command, stdout })])).toEqual({ sansIssue, captures })
  })

  it('un test illisible rejoué avec un code lu n’est plus inconnu ; l’inverse le reste', () => {
    const illisible = trace({ testsNonComptes: [A] })
    const lu = trace({ testsLus: [{ commande: A, codeDeSortie: 0 }] })
    expect(autresPreuvesDesTraces([illisible, lu]).sansIssue).toEqual([])
    expect(autresPreuvesDesTraces([lu, illisible]).sansIssue).toEqual([{ commande: A }])
  })
})

describe('la ligne dans le fil', () => {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-preuves-du-tour-'))
  afterAll(() => rmSync(racine, { recursive: true, force: true }))
  afterEach(() => document.body.replaceChildren())

  async function rendre(message: AsstMsg, onOpenImage = vi.fn()): Promise<HTMLElement> {
    const hote = document.createElement('div')
    document.body.appendChild(hote)
    await act(async () =>
      createRoot(hote).render(
        createElement(ChatMessageRow, { message, conversationId: 'c', onOpenImage } as never)
      )
    )
    return hote
  }

  it('repliée puis dépliée : la commande, son résultat, et la vignette qui s’agrandit', async () => {
    const ouvrir = vi.fn()
    const image = {
      id: 'cap',
      name: 'page.png',
      mimeType: 'image/png',
      kind: 'image',
      size: 4,
      createdAt: 1,
      encoding: 'base64',
      content: 'iVBORw==',
      source: { provider: 'claude', tool: 'navigateur_capture' }
    }
    const parts = [
      { kind: 'action', name: 'navigateur_capture', ok: true },
      { kind: 'artifact', artifact: image },
      { kind: 'text', text: 'Fait.' }
    ] as AsstMsg['parts']
    const hote = await rendre(tour({ parts, testsDuTerminal: [test(A, 0, 1)] }), ouvrir)
    const ligne = hote.querySelector<HTMLDetailsElement>('[data-testid="preuves-tour"]')!
    expect(ligne.textContent).toBe('Preuves : 1 test vert · 1 capture · 1 fichier')
    expect(ligne.querySelector('img')).toBeNull()
    await act(async () => {
      ligne.open = true
      ligne.dispatchEvent(new Event('toggle'))
    })
    expect(ligne.querySelector('code')?.textContent).toBe(`${A} → exit 0`)
    await act(async () => ligne.querySelector<HTMLElement>('.artifact-pile__vignette')!.click())
    expect(ouvrir).toHaveBeenCalledWith({ src: 'data:image/png;base64,iVBORw==', name: 'page.png' })
  })

  it('aucune ligne pour un tour qui n’a rien modifié, ni pour un ancien message', async () => {
    for (const message of [tour({ fichiersEcrits: [] }), tour({ autresPreuves: undefined })]) {
      const hote = await rendre(message)
      expect(hote.querySelector('[data-testid="preuves-tour"]')).toBeNull()
    }
  })

  it('tient après un redémarrage : même phrase en direct et relue du disque', () => {
    const messages = [
      { role: 'assistant', content: '', ts: 2, turnId: 't1', status: 'streaming', parts: [] }
    ] as StoredMsg[]
    let direct = hydrateStoredAssistant({
      content: '',
      turnId: 't1',
      status: 'streaming',
      parts: []
    })
    const evenements = [
      { kind: 'fichiers-ecrits', data: ['src/a.ts', 'src/b.ts'], at: 1 },
      { kind: 'tests-du-terminal', data: [{ commande: A, codeDeSortie: 1 }], at: 2 },
      { kind: 'tests-du-terminal', data: [{ commande: A, codeDeSortie: 0 }], at: 3 },
      {
        kind: 'tests-du-terminal',
        data: [],
        autresPreuves: { sansIssue: [{ commande: 'npm test' }], captures: ['node ui-capture.mjs'] },
        at: 4
      }
    ] as const
    for (const evenement of evenements) {
      direct = reduceAssistantPilotEvent(direct, { ...evenement, turnId: 't1' } as never)
      applyTurnEventToMessages(messages, 't1', preuveDuTerminal(evenement as never)!)
    }
    direct = reduceAssistantPilotEvent(direct, { kind: 'done', turnId: 't1' })
    applyTurnEventToMessages(messages, 't1', { kind: 'done' })

    const relireDuDisque = (reponse: unknown): AsstMsg => {
      const fichier = join(racine, 'conversations.json')
      const conv = {
        schemaVersion: 3,
        id: 'conv-1',
        title: 'Preuves',
        category: 'claude',
        provider: 'claude',
        messages: [{ role: 'user', content: 'q', ts: 1 }, reponse],
        workspaceId: 'workspace-conv-1',
        createdAt: 1,
        updatedAt: 2
      }
      writeFileSync(fichier, JSON.stringify([conv]), 'utf8')
      return hydrateStoredAssistant(loadConversations(fichier)[0].messages[1] as never)
    }
    const attendu = '1 test à l’issue inconnue · 1 test vert · 1 capture · 2 fichiers'
    expect(phrase(direct)).toBe(attendu)
    expect(phrase(relireDuDisque(messages[0]))).toBe(attendu)
    // Un relevé d'une autre forme est refusé comme les autres champs du tour, jamais lu de travers.
    expect(() => relireDuDisque({ ...messages[0], autresPreuves: { captures: [1] } })).toThrow()
  })
})
