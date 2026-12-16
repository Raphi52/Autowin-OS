// @vitest-environment happy-dom
/**
 * RÉPONSE REMPLACÉE PAR UNE RELANCE, REPLIÉE DANS LE FIL (2026-11-11) : l'ancienne réponse ne
 * disparaît plus sans trace. Elle se montre repliée à sa place, et la nouvelle réponse se lit en dessous.
 *
 * Entrées qui feraient échouer une correction fausse :
 *  - aucun bloc replié (la réponse remplacée a disparu, comme avant) ;
 *  - le bloc ouvert par défaut (il prendrait la place de la nouvelle réponse) ;
 *  - le bloc placé après la nouvelle réponse (ordre d'écriture inversé) ;
 *  - le texte remplacé mêlé au corps de la nouvelle réponse.
 */
import { describe, expect, it } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ChatMessageRow } from './ChatMessageRow'
import type { DirectiveReceipt, Msg } from './chat-view-types'
import type { ChatPart } from './chat-view-model'
;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const DEBUT = 1_790_000_000_000

async function rendre(
  message: Record<string, unknown>,
  directiveReceipts: DirectiveReceipt[] = []
): Promise<Element> {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(
      createElement(ChatMessageRow, {
        message: message as unknown as Msg,
        conversationId: 'conv-test',
        directiveReceipts
      } as never)
    )
  })
  const copie = host.querySelector('.msg.assistant')!.cloneNode(true) as Element
  await act(async () => root.unmount())
  host.remove()
  return copie
}

const texte = (streamId: string, text: string): ChatPart => ({
  kind: 'text',
  streamId,
  text,
  at: DEBUT
})
const action: ChatPart = { kind: 'action', name: 'Bash', actionId: 'a1', ok: true, at: DEBUT }

const message = (parts: ChatPart[], reponsesRemplacees: unknown[]): Record<string, unknown> => ({
  role: 'assistant',
  content: '',
  turnId: 't1',
  done: true,
  status: 'completed',
  debutDuTour: DEBUT,
  parts,
  reponsesRemplacees
})

describe('réponse remplacée par une relance, repliée dans le fil', () => {
  const bilan = (resultat: string) =>
    `## ✅ Fait\n\n1. Tests rejoués.\n\n## 📍 Maintenant\n\n${resultat}\n\n## ⏳ Reste à faire\n\nRedémarrage.\n\n## 👉 Recommandé\n\nAttendre.\n\nAUTOWIN_BESOIN_V1: suite`
  const precedent = texte('0:0', bilan('333 tests'))
  const dernier = texte('1:0', bilan('143 tests'))
  const echec: ChatPart = { kind: 'action', actionId: 'natif:0:8', name: 'verify', ok: false }

  it('rouvre un ancien tour relancé après échec avec le seul bilan final ouvert (conv-2601)', async () => {
    const parts = [echec, precedent, action, dernier]
    const tour = await rendre(message(parts, []))
    const ancien = tour.querySelector('details.msg-remplacee:not([open])')
    expect(ancien?.textContent).toContain('333 tests')
    expect(ancien?.textContent).not.toContain('143 tests')
    const ouverts = tour.querySelectorAll('.md-final-summary:not(details *)')
    expect(ouverts).toHaveLength(1)
    expect(ouverts[0].textContent).toContain('143 tests')
    expect(parts).toEqual([echec, precedent, action, dernier])
  })

  it('replie aussi le bilan qui disait indisponible un outil finalement utilisé', async () => {
    const indisponible = texte(
      'fallback:0',
      bilan('La connexion locale à `restart_app` est indisponible.')
    )
    const tour = await rendre(
      message([indisponible, { kind: 'action', name: 'restart_app', ok: true }, dernier], [])
    )
    expect(tour.querySelector('details.msg-remplacee')?.textContent).toContain('indisponible')
    expect(tour.querySelector('.md-final-summary:not(details *)')?.textContent).toContain(
      '143 tests'
    )
  })

  it('garde les deux bilans sans échec, dans la même réponse ou après une nouvelle consigne', async () => {
    const consigne: DirectiveReceipt = {
      id: 1,
      text: 'Autre demande',
      status: 'sent',
      afterPartIndex: 1,
      afterMessageIndex: 0
    }
    for (const tour of [
      await rendre(message([action, precedent, dernier], [])),
      await rendre(message([echec, precedent, texte('0:0', bilan('143 tests'))], [])),
      await rendre(message([echec, precedent, action, dernier], []), [consigne])
    ]) {
      expect(tour.querySelector('details.msg-remplacee')).toBeNull()
      expect(tour.textContent).toContain('333 tests')
      expect(tour.textContent).toContain('143 tests')
    }
  })

  it('se montre repliée, avant la nouvelle réponse, sans se confondre avec elle', async () => {
    const tour = await rendre(
      message(
        [texte('1:0', 'Le chiffre est 17, vérifié.')],
        [{ rang: 0, parts: [{ kind: 'text', streamId: '0:0', text: 'Le chiffre est 42.' }] }]
      )
    )
    const repliee = tour.querySelector('details.msg-remplacee')
    expect(repliee, 'la réponse remplacée doit rester visible').not.toBeNull()
    expect(repliee?.hasAttribute('open'), 'repliée par défaut').toBe(false)
    expect(repliee?.querySelector('summary')?.textContent).toBe('Réponse remplacée par une relance')
    expect(repliee?.textContent).toContain('Le chiffre est 42.')

    const nouvelle = Array.from(tour.querySelectorAll('.msg-body')).find(
      (corps) => corps.closest('.msg-remplacee') === null
    )
    expect(nouvelle?.textContent).toBe('Le chiffre est 17, vérifié.')
    expect(
      repliee!.compareDocumentPosition(nouvelle!) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
  })

  it('se place à son rang : après la part qui la précède, avant celle qui la suit', async () => {
    const tour = await rendre(
      message(
        [texte('0:0', 'Début.'), action, texte('2:0', 'Fin.')],
        [{ rang: 2, parts: [{ kind: 'text', streamId: '1:0', text: 'Ancien milieu.' }] }]
      )
    )
    const repliee = tour.querySelector('details.msg-remplacee')!
    const debut = Array.from(tour.querySelectorAll('.msg-body')).find((corps) =>
      corps.textContent?.includes('Début.')
    )!
    const fin = Array.from(tour.querySelectorAll('.msg-body')).find((corps) =>
      corps.textContent?.includes('Fin.')
    )!
    expect(debut.compareDocumentPosition(repliee) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(repliee.compareDocumentPosition(fin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
